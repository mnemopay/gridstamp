/**
 * Ed25519 signing core + portable signed receipts.
 *
 * Signed bytes = "gridstamp:<type>:v1\n" || canonicalJson(payload)
 *
 * The type prefix is domain separation: a signature over a frame payload can
 * never be replayed as a spatial-proof or stamp signature, and none of these
 * can collide with the Remote ID signing blob (which starts with a binary
 * F3411 header byte).
 *
 * A SignedReceipt is the portable form a third party (e.g. an insurer) checks
 * with verifyReceipt(receipt, publicKey). It needs nothing else: no shared
 * secret, no GridStamp server, no network.
 */
import { sign as nodeSign, verify as nodeVerify, type KeyObject } from 'node:crypto';
import type { ProvenanceSignature } from '../types/index.js';
import { canonicalJson } from './canonical.js';
import { keyIdFromPublicKey } from '../remoteid/f3411.js';
import { toPublicKeyObject, type ProvenanceKey, type PublicKeyInput } from './keys.js';

export type { ProvenanceSignature } from '../types/index.js';

/** Receipt types GridStamp signs. Each has its own signing domain. */
export type ReceiptType =
  | 'frame'
  | 'spatial-proof'
  | 'chain-head'
  | 'stamp'
  | 'stamp-chain'
  | 'image-evidence'
  | 'location-fix';

export const RECEIPT_TYPES: readonly ReceiptType[] = [
  'frame', 'spatial-proof', 'chain-head', 'stamp', 'stamp-chain', 'image-evidence', 'location-fix',
];

export const RECEIPT_FORMAT = 'gridstamp-receipt/v1' as const;

/** Portable, self-describing signed evidence object. */
export interface SignedReceipt<T = unknown> {
  readonly format: typeof RECEIPT_FORMAT;
  readonly type: ReceiptType;
  readonly payload: T;
  readonly signature: ProvenanceSignature;
}

export interface ReceiptVerification {
  readonly valid: boolean;
  readonly reason?: string;
  readonly type?: ReceiptType;
  readonly keyId?: string;
}

/** The exact bytes that are signed for a payload of the given type. */
export function signingBytes(type: ReceiptType, payload: unknown): Buffer {
  return Buffer.concat([
    Buffer.from(`gridstamp:${type}:v1\n`, 'utf8'),
    Buffer.from(canonicalJson(payload), 'utf8'),
  ]);
}

/** Sign a payload with an Ed25519 private key. */
export function signPayload(type: ReceiptType, payload: unknown, key: ProvenanceKey): ProvenanceSignature {
  if (!key || !key.privateKey || key.privateKey.type !== 'private') {
    throw new Error('signPayload requires a ProvenanceKey with a private key');
  }
  if (key.privateKey.asymmetricKeyType !== 'ed25519') {
    throw new Error('signPayload requires an Ed25519 key');
  }
  const sig = nodeSign(null, signingBytes(type, payload), key.privateKey);
  return { alg: 'Ed25519', kid: key.keyId, sig: sig.toString('hex') };
}

/** Normalise a single key or a keyring into public KeyObjects. */
function toKeyring(keys: PublicKeyInput | readonly PublicKeyInput[]): KeyObject[] {
  const list = Array.isArray(keys) ? keys : [keys as PublicKeyInput];
  return list.map(k => toPublicKeyObject(k as PublicKeyInput));
}

/**
 * Verify a payload signature with PUBLIC key(s) only. With a keyring (e.g.
 * current + retired keys after rotation) the key whose id matches `kid` is used.
 */
export function verifyPayload(
  type: ReceiptType,
  payload: unknown,
  signature: ProvenanceSignature | undefined,
  keys: PublicKeyInput | readonly PublicKeyInput[],
): ReceiptVerification {
  if (!signature) return { valid: false, reason: 'No Ed25519 signature present', type };
  if (signature.alg !== 'Ed25519') {
    return { valid: false, reason: `Unsupported signature algorithm: ${String(signature.alg)}`, type };
  }
  if (typeof signature.sig !== 'string' || !/^[0-9a-f]{128}$/i.test(signature.sig)) {
    return { valid: false, reason: 'Malformed signature (expected 64 bytes hex)', type };
  }
  let ring: KeyObject[];
  try {
    ring = toKeyring(keys);
  } catch (e) {
    return { valid: false, reason: `Bad public key: ${(e as Error).message}`, type };
  }
  const key = ring.find(k => keyIdFromPublicKey(k) === signature.kid);
  if (!key) {
    return { valid: false, reason: `Signed by key ${signature.kid}, which is not the supplied public key`, type, keyId: signature.kid };
  }
  let bytes: Buffer;
  try {
    bytes = signingBytes(type, payload);
  } catch (e) {
    return { valid: false, reason: `Payload cannot be canonicalised: ${(e as Error).message}`, type };
  }
  let ok = false;
  try {
    ok = nodeVerify(null, bytes, key, Buffer.from(signature.sig, 'hex'));
  } catch {
    ok = false;
  }
  return ok
    ? { valid: true, type, keyId: signature.kid }
    : { valid: false, reason: 'Ed25519 signature does not match payload (tampered or wrong key)', type, keyId: signature.kid };
}

/** Build a SignedReceipt by signing `payload`. */
export function createReceipt<T>(type: ReceiptType, payload: T, key: ProvenanceKey): SignedReceipt<T> {
  return { format: RECEIPT_FORMAT, type, payload, signature: signPayload(type, payload, key) };
}

/**
 * Verify a SignedReceipt with only the signer's public key (or a keyring).
 * This is the function a third party runs. It checks authenticity and
 * integrity of the payload; it does NOT judge freshness or whether the
 * spatial claim itself was a pass — read those from the verified payload.
 */
export function verifyReceipt(
  receipt: unknown,
  keys: PublicKeyInput | readonly PublicKeyInput[],
): ReceiptVerification {
  if (!receipt || typeof receipt !== 'object') return { valid: false, reason: 'Receipt is not an object' };
  const r = receipt as Partial<SignedReceipt>;
  if (r.format !== RECEIPT_FORMAT) return { valid: false, reason: `Unknown receipt format: ${String(r.format)}` };
  if (!r.type || !RECEIPT_TYPES.includes(r.type)) return { valid: false, reason: `Unknown receipt type: ${String(r.type)}` };
  if (r.payload === undefined) return { valid: false, reason: 'Receipt has no payload', type: r.type };
  return verifyPayload(r.type, r.payload, r.signature, keys);
}
