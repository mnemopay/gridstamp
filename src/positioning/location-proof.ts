/**
 * Signed location proofs — "prove I'm where I say".
 *
 * A location proof is a gridstamp-receipt/v1 of type 'location-fix', signed
 * with the robot's Ed25519 provenance key (same key, same signing domain
 * scheme, same `verifyReceipt` / `gridstamp-verify` path as spatial proofs and
 * MCP stamps). It records the FUSED estimate, its 95% accuracy and the
 * integrity verdict at the time, and links to the previous proof by hash so a
 * robot's position history is a tamper-evident chain (like ProofChain).
 *
 * `passed` is true only when integrity was 'nominal' or 'degraded' (not
 * 'suspect' / 'unavailable') AND the 95% horizontal radius was within the
 * requested bound. Suspect fixes are still signed, with passed: false, so the
 * record of the anomaly itself is evidence.
 *
 * What it proves: the holder of the robot's key asserted this estimate, with
 * this uncertainty and these flags, and nothing was changed afterwards. It does
 * NOT prove the sensors told the truth. For that, pair it with a map-based
 * spatial proof (verifySpatial) referenced via `spatialProofHash`.
 */
import { createHash, randomBytes } from 'node:crypto';
import { canonicalJson } from '../provenance/canonical.js';
import {
  createReceipt,
  verifyReceipt,
  type SignedReceipt,
  type ReceiptVerification,
} from '../provenance/signature.js';
import type { ProvenanceKey, PublicKeyInput } from '../provenance/keys.js';
import type { PositionEstimate, IntegrityStatus, IntegrityFlag } from './positioning.js';

export interface LocationFixPayload {
  readonly v: 1;
  readonly id: string;
  readonly robotId: string;
  /** Estimate time, Unix ms. */
  readonly timestamp: number;
  readonly lat: number;
  readonly lon: number;
  readonly alt: number;
  readonly accuracy: { readonly horizontal95: number; readonly vertical95: number; readonly cep50: number };
  readonly integrity: { readonly status: IntegrityStatus; readonly flags: readonly IntegrityFlag[] };
  readonly speed: number;
  readonly sources: {
    readonly lastGnssAcceptedAt: number | null;
    readonly lastOdometryAt: number | null;
    readonly lastAnchorAt: number | null;
  };
  /** Max 95% radius the caller required for `passed` (m). */
  readonly requiredAccuracy: number;
  readonly passed: boolean;
  readonly nonce: string;
  /** SHA-256 of the previous location receipt (chain link), or null for the first. */
  readonly prevFixHash: string | null;
  /** Optional: SHA-256 of a map-based spatial proof made at the same time. */
  readonly spatialProofHash: string | null;
  /** Optional free-text label (e.g. "dock B7"). */
  readonly label: string | null;
  /**
   * Present only when a map-based visual check ran at the fused pose (see
   * visual-backstop.ts). Absent on plain proofs, so their payloads are unchanged.
   */
  readonly visual?: LocationVisualSummary;
}

/** The visual cross-check recorded inside a location proof. */
export interface LocationVisualSummary {
  /** confirmed: the camera agrees within the 95% radius; suspect: it does not, or GNSS integrity is suspect; unverified: no map / not comparable. */
  readonly verdict: 'confirmed' | 'suspect' | 'unverified';
  /** Id of the linked Ed25519-signed spatial proof. Its hash is `spatialProofHash`. */
  readonly spatialProofId: string;
  readonly referenceMapId: string | null;
  /** Did the frame match the map view rendered at the fused pose itself? */
  readonly passedAtFusedPose: boolean;
  /** Composite score of the signed spatial proof. */
  readonly composite: number;
  /** Horizontal distance (m) from the fused pose to the best matching pose found, null if none matched. */
  readonly offsetM: number | null;
  /** Radius (m) searched for a matching view (the 95% radius, or more if asked). */
  readonly searchedRadiusM: number;
  readonly reasons: readonly string[];
}

export type LocationProof = SignedReceipt<LocationFixPayload>;

export interface CreateLocationProofOptions {
  readonly robotId: string;
  readonly key: ProvenanceKey;
  /** 95% horizontal radius (m) the proof must meet to pass. Default 10. */
  readonly requiredAccuracy?: number;
  readonly prev?: LocationProof | null;
  readonly spatialProofHash?: string;
  /** Visual cross-check summary. A 'suspect' verdict makes `passed` false. */
  readonly visual?: LocationVisualSummary;
  readonly label?: string;
  /** Override the id / nonce (tests). */
  readonly id?: string;
  readonly nonce?: string;
}

/** Round to a fixed number of decimals so the signed JSON is stable and compact. */
function round(n: number, d: number): number {
  const f = 10 ** d;
  return Math.round(n * f) / f;
}

/** SHA-256 over a location receipt's canonical payload and signature (chain link hash). */
export function hashLocationProof(p: LocationProof): string {
  return createHash('sha256')
    .update(canonicalJson(p.payload))
    .update('|')
    .update(p.signature.sig)
    .digest('hex');
}

/** Sign the current estimate as a location proof. */
export function createLocationProof(est: PositionEstimate, opts: CreateLocationProofOptions): LocationProof {
  if (!opts.robotId) throw new Error('robotId is required');
  const required = opts.requiredAccuracy ?? 10;
  if (!(required > 0)) throw new Error('requiredAccuracy must be > 0');
  const status = est.integrity.status;
  const passed = (status === 'nominal' || status === 'degraded') && est.accuracy.horizontal95 <= required
    && opts.visual?.verdict !== 'suspect';
  const payload: LocationFixPayload = {
    v: 1,
    id: opts.id ?? `loc_${randomBytes(8).toString('hex')}`,
    robotId: opts.robotId,
    timestamp: est.timestamp,
    // 1e-8 deg ~ 1 mm; heights and accuracies to the mm
    lat: round(est.wgs84.lat, 8),
    lon: round(est.wgs84.lon, 8),
    alt: round(est.wgs84.alt, 3),
    accuracy: {
      horizontal95: round(est.accuracy.horizontal95, 3),
      vertical95: round(est.accuracy.vertical95, 3),
      cep50: round(est.accuracy.cep50, 3),
    },
    integrity: { status, flags: [...est.integrity.flags].sort() },
    speed: round(est.speed, 3),
    sources: {
      lastGnssAcceptedAt: est.sources.lastGnssAcceptedAt,
      lastOdometryAt: est.sources.lastOdometryAt,
      lastAnchorAt: est.sources.lastAnchorAt,
    },
    requiredAccuracy: required,
    passed,
    nonce: opts.nonce ?? randomBytes(16).toString('hex'),
    prevFixHash: opts.prev ? hashLocationProof(opts.prev) : null,
    spatialProofHash: opts.spatialProofHash ?? null,
    label: opts.label ? opts.label.slice(0, 200) : null,
    ...(opts.visual ? {
      visual: {
        ...opts.visual,
        composite: round(opts.visual.composite, 4),
        offsetM: opts.visual.offsetM === null ? null : round(opts.visual.offsetM, 3),
        searchedRadiusM: round(opts.visual.searchedRadiusM, 3),
        reasons: opts.visual.reasons.map(r => r.slice(0, 300)),
      },
    } : {}),
  };
  return createReceipt('location-fix', payload, opts.key);
}

/** Verify one location proof with the robot's public key (or keyring). */
export function verifyLocationProof(
  proof: unknown,
  keys: PublicKeyInput | readonly PublicKeyInput[],
): ReceiptVerification {
  const r = verifyReceipt(proof, keys);
  if (!r.valid) return r;
  if (r.type !== 'location-fix') return { valid: false, reason: `Expected a location-fix receipt, got ${r.type}`, type: r.type, keyId: r.keyId };
  return r;
}

export interface LocationChainVerification {
  readonly valid: boolean;
  readonly length: number;
  /** Index of the first bad proof, if any. */
  readonly brokenAt?: number;
  readonly reason?: string;
}

/**
 * Verify an ordered list of location proofs: every signature, every
 * prevFixHash link, and non-decreasing timestamps. Detects edits, drops,
 * insertions and reordering (the first proof must have prevFixHash null).
 */
export function verifyLocationChain(
  proofs: readonly LocationProof[],
  keys: PublicKeyInput | readonly PublicKeyInput[],
): LocationChainVerification {
  for (let i = 0; i < proofs.length; i++) {
    const p = proofs[i]!;
    const sig = verifyLocationProof(p, keys);
    if (!sig.valid) return { valid: false, length: proofs.length, brokenAt: i, reason: sig.reason };
    const expectedPrev = i === 0 ? null : hashLocationProof(proofs[i - 1]!);
    if (p.payload.prevFixHash !== expectedPrev) {
      return { valid: false, length: proofs.length, brokenAt: i, reason: 'prevFixHash does not match the previous proof' };
    }
    if (i > 0 && p.payload.timestamp < proofs[i - 1]!.payload.timestamp) {
      return { valid: false, length: proofs.length, brokenAt: i, reason: 'timestamp goes backwards' };
    }
  }
  return { valid: true, length: proofs.length };
}
