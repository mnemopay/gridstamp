/**
 * Signing and verification for the MCP server's location stamps and stamp chains.
 *
 * New stamps/chains are Ed25519-signed (`alg: "Ed25519"`, `keyId`, hex
 * `signature`) and can be checked by anyone with the server's public key
 * (MCP tool `export_public_key`, or a receipt from `export_receipt`).
 * Stamps/chains without an `alg` field are legacy HMAC-SHA256 records and are
 * still verified with the shared secret.
 *
 * Kept separate from server.ts (which starts a server on import) so it can be
 * unit-tested.
 */
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { canonicalJson } from '../provenance/canonical.js';
import type { ProvenanceKey, PublicKeyInput } from '../provenance/keys.js';
import {
  signPayload,
  verifyPayload,
  RECEIPT_FORMAT,
  type SignedReceipt,
} from '../provenance/signature.js';
import { buildMerkleRootFromLeaves, type AuditPathStep } from '../remoteid/merkle-cose.js';

export interface StampFields {
  id: string;
  robotId: string;
  lat: number;
  lng: number;
  alt: number;
  label: string | null;
  timestamp: string;
  nonce: string;
}

export interface Stamp extends StampFields {
  /** 'Ed25519' for public-key stamps; absent on legacy HMAC stamps. */
  alg?: 'Ed25519';
  keyId?: string;
  /** Ed25519 signature (hex) when alg is set, else HMAC-SHA256 (hex). */
  signature: string;
}

export interface StampSigner {
  /** Ed25519 key. When present, new stamps are Ed25519-signed. */
  key?: ProvenanceKey;
  /** Shared secret for legacy HMAC stamps (used only when no key is given). */
  hmacSecret?: string;
}

export interface StampVerifier {
  /** Public key(s) for Ed25519 stamps. */
  publicKey?: PublicKeyInput | readonly PublicKeyInput[];
  /** Shared secret for legacy HMAC stamps. */
  hmacSecret?: string;
}

export interface StampVerification {
  valid: boolean;
  alg: 'Ed25519' | 'HMAC-SHA256';
  reason?: string;
}

// ─── Payloads ───────────────────────────────────────────────────────────────

export function stampPayload(s: StampFields) {
  return {
    v: 1 as const,
    id: s.id,
    robotId: s.robotId,
    lat: s.lat,
    lng: s.lng,
    alt: s.alt,
    label: s.label ?? null,
    timestamp: s.timestamp,
    nonce: s.nonce,
  };
}

/** Legacy HMAC payload string (pre-Ed25519 stamps). Does not cover `label`. */
export function legacyStampPayload(s: StampFields): string {
  return `${s.id}|${s.robotId}|${s.lat}|${s.lng}|${s.alt}|${s.timestamp}|${s.nonce}`;
}

function hmacHex(data: string, secret: string): string {
  return createHmac('sha256', secret).update(data).digest('hex');
}

function hmacEqual(data: string, signature: string, secret: string): boolean {
  const expected = Buffer.from(hmacHex(data, secret), 'hex');
  const actual = Buffer.from(String(signature), 'hex');
  if (expected.length !== actual.length) return false;
  return timingSafeEqual(expected, actual);
}

// ─── Stamps ─────────────────────────────────────────────────────────────────

export function signStamp(fields: StampFields, signer: StampSigner): Stamp {
  if (signer.key) {
    const sig = signPayload('stamp', stampPayload(fields), signer.key);
    return { ...fields, alg: 'Ed25519', keyId: sig.kid, signature: sig.sig };
  }
  if (!signer.hmacSecret) throw new Error('signStamp needs an Ed25519 key or an HMAC secret');
  return { ...fields, signature: hmacHex(legacyStampPayload(fields), signer.hmacSecret) };
}

export function verifyStamp(stamp: Stamp, verifier: StampVerifier): StampVerification {
  if (stamp.alg === 'Ed25519') {
    if (!verifier.publicKey) return { valid: false, alg: 'Ed25519', reason: 'No public key supplied' };
    const r = verifyPayload(
      'stamp',
      stampPayload(stamp),
      { alg: 'Ed25519', kid: String(stamp.keyId ?? ''), sig: String(stamp.signature ?? '') },
      verifier.publicKey,
    );
    return { valid: r.valid, alg: 'Ed25519', reason: r.reason };
  }
  if (stamp.alg !== undefined) return { valid: false, alg: 'Ed25519', reason: `Unsupported alg ${String(stamp.alg)}` };
  if (!verifier.hmacSecret) return { valid: false, alg: 'HMAC-SHA256', reason: 'Legacy HMAC stamp and no secret supplied' };
  const ok = hmacEqual(legacyStampPayload(stamp), stamp.signature, verifier.hmacSecret);
  return { valid: ok, alg: 'HMAC-SHA256', reason: ok ? undefined : 'HMAC mismatch' };
}

/** Portable receipt for an Ed25519 stamp; verify with verifyReceipt(receipt, publicKey). */
export function stampReceipt(stamp: Stamp): SignedReceipt<ReturnType<typeof stampPayload>> {
  if (stamp.alg !== 'Ed25519' || !stamp.keyId) {
    throw new Error('Only Ed25519 stamps can be exported as third-party receipts (legacy HMAC stamps need the shared secret)');
  }
  return {
    format: RECEIPT_FORMAT,
    type: 'stamp',
    payload: stampPayload(stamp),
    signature: { alg: 'Ed25519', kid: stamp.keyId, sig: stamp.signature },
  };
}

/** Leaf hash binding a stamp's signed content and its signature. */
export function stampLeafHash(stamp: Stamp): string {
  return createHash('sha256')
    .update(canonicalJson(stampPayload(stamp)))
    .update('|')
    .update(String(stamp.alg ?? 'HMAC-SHA256'))
    .update('|')
    .update(String(stamp.signature))
    .digest('hex');
}

// ─── Chains ─────────────────────────────────────────────────────────────────

export interface ChainSegment { from: string; to: string; distanceKm: number; timeMs: number }

export interface StampChain {
  id: string;
  robotId: string;
  stamps: string[];
  totalDistanceKm: number;
  segments: ChainSegment[];
  timestamp: string;
  /** Ed25519 chains only. */
  alg?: 'Ed25519';
  keyId?: string;
  leafHashes?: string[];
  merkleRoot?: string;
  auditPaths?: Array<{ stampId: string; leafIndex: number; auditPath: readonly AuditPathStep[] }>;
  signature: string;
}

export function chainPayload(c: StampChain) {
  return {
    v: 1 as const,
    id: c.id,
    robotId: c.robotId,
    stamps: [...c.stamps],
    leafHashes: [...(c.leafHashes ?? [])],
    merkleRoot: c.merkleRoot ?? null,
    totalDistanceKm: c.totalDistanceKm,
    segments: c.segments.map(s => ({ ...s })),
    timestamp: c.timestamp,
  };
}

function legacyChainPayload(c: StampChain): string {
  return `${c.id}|${c.stamps.join(',')}|${c.totalDistanceKm}`;
}

/**
 * Sign a chain over `stamps` (already ordered). Ed25519 chains commit to each
 * stamp's content+signature via a Merkle tree (same construction as Remote ID
 * batches) and carry each stamp's audit path.
 */
export function signStampChain(
  base: Omit<StampChain, 'signature' | 'alg' | 'keyId' | 'leafHashes' | 'merkleRoot' | 'auditPaths'>,
  stamps: readonly Stamp[],
  signer: StampSigner,
): StampChain {
  if (signer.key) {
    const leafHashes = stamps.map(stampLeafHash);
    const tree = buildMerkleRootFromLeaves(leafHashes);
    const draft: StampChain = { ...base, leafHashes, merkleRoot: tree.root, signature: '' };
    const sig = signPayload('stamp-chain', chainPayload(draft), signer.key);
    return {
      ...draft,
      alg: 'Ed25519',
      keyId: sig.kid,
      auditPaths: stamps.map((s, i) => ({ stampId: s.id, leafIndex: i, auditPath: tree.inclusion_proof(i).audit_path })),
      signature: sig.sig,
    };
  }
  if (!signer.hmacSecret) throw new Error('signStampChain needs an Ed25519 key or an HMAC secret');
  const draft: StampChain = { ...base, signature: '' };
  return { ...draft, signature: hmacHex(legacyChainPayload(draft), signer.hmacSecret) };
}

export interface StampChainVerification {
  chainValid: boolean;
  alg: 'Ed25519' | 'HMAC-SHA256';
  reason?: string;
  stamps: Array<{ id: string; valid: boolean; reason?: string }>;
}

export function verifyStampChain(
  chain: StampChain,
  lookup: (id: string) => Stamp | undefined,
  verifier: StampVerifier,
): StampChainVerification {
  const stampResults = chain.stamps.map(id => {
    const s = lookup(id);
    if (!s) return { id, valid: false, reason: 'not found' };
    const r = verifyStamp(s, verifier);
    return { id, valid: r.valid, reason: r.reason };
  });

  if (chain.alg === 'Ed25519') {
    if (!verifier.publicKey) return { chainValid: false, alg: 'Ed25519', reason: 'No public key supplied', stamps: stampResults };
    const sig = verifyPayload(
      'stamp-chain',
      chainPayload(chain),
      { alg: 'Ed25519', kid: String(chain.keyId ?? ''), sig: String(chain.signature ?? '') },
      verifier.publicKey,
    );
    if (!sig.valid) return { chainValid: false, alg: 'Ed25519', reason: sig.reason, stamps: stampResults };
    // The signed leaf hashes must match the stamps as they exist now.
    const leaves = chain.leafHashes ?? [];
    if (leaves.length !== chain.stamps.length) {
      return { chainValid: false, alg: 'Ed25519', reason: 'Leaf count does not match stamp count', stamps: stampResults };
    }
    for (let i = 0; i < chain.stamps.length; i++) {
      const s = lookup(chain.stamps[i]!);
      if (!s || stampLeafHash(s) !== leaves[i]) {
        return { chainValid: false, alg: 'Ed25519', reason: `Stamp ${chain.stamps[i]} differs from the one the chain signed`, stamps: stampResults };
      }
    }
    if (buildMerkleRootFromLeaves(leaves).root !== chain.merkleRoot) {
      return { chainValid: false, alg: 'Ed25519', reason: 'Merkle root mismatch', stamps: stampResults };
    }
    return { chainValid: true, alg: 'Ed25519', stamps: stampResults };
  }

  if (!verifier.hmacSecret) return { chainValid: false, alg: 'HMAC-SHA256', reason: 'Legacy HMAC chain and no secret supplied', stamps: stampResults };
  const ok = hmacEqual(legacyChainPayload(chain), chain.signature, verifier.hmacSecret);
  return { chainValid: ok, alg: 'HMAC-SHA256', reason: ok ? undefined : 'HMAC mismatch', stamps: stampResults };
}

/** Portable receipt for an Ed25519 chain. */
export function stampChainReceipt(chain: StampChain): SignedReceipt<ReturnType<typeof chainPayload>> {
  if (chain.alg !== 'Ed25519' || !chain.keyId) {
    throw new Error('Only Ed25519 chains can be exported as third-party receipts');
  }
  return {
    format: RECEIPT_FORMAT,
    type: 'stamp-chain',
    payload: chainPayload(chain),
    signature: { alg: 'Ed25519', kid: chain.keyId, sig: chain.signature },
  };
}
