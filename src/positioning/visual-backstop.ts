/**
 * Visual backstop for location proofs.
 *
 * GNSS + odometry cannot see a spoofer who moves both consistently (or a slow
 * drift that stays inside their noise). GridStamp already has an independent
 * sensor that can: the camera, checked against a stored Gaussian-splat map
 * (verifyAgainstReferenceMap). This module runs that check AT THE FUSED POSE
 * and signs both results, cross-linked:
 *
 *   1. Render the map at the fused pose and compare the captured frame.
 *   2. If that fails, search for a matching view within the fused 95% radius
 *      (the position is only claimed to that accuracy, so a match anywhere in
 *      it is agreement). Optionally search further to estimate the offset.
 *   3. Verdict:
 *        confirmed   the camera agrees with the fused pose within its radius
 *        suspect     it does not (GNSS/visual disagreement beyond the
 *                    uncertainty), or GNSS integrity was already suspect
 *        unverified  no map covers the pose; the GNSS verdict stands alone
 *   4. Sign the spatial proof (Ed25519) with the location-proof id in its
 *      signed note, then sign the location proof carrying the spatial proof's
 *      hash and the verdict. Each receipt names the other.
 *
 * Limits: the visual check is only as good as the map (coverage, staleness)
 * and needs the camera heading; a search over position only is done here, not
 * over heading. It proves the camera saw what the map shows at that pose, not
 * that the camera feed itself is authentic (that is the frame HMAC / hardware
 * attestation's job).
 */
import { createHash, randomBytes } from 'node:crypto';
import type { CameraFrame, CameraIntrinsics, Pose, SpatialProof, SplatScene, Vec3, VerificationThresholds } from '../types/index.js';
import type { ProvenanceKey, PublicKeyInput } from '../provenance/keys.js';
import { canonicalJson } from '../provenance/canonical.js';
import {
  signSpatialProof,
  spatialProofPayload,
  verifySpatialProofSignature,
  type SpatialProofPayload,
} from '../provenance/spatial-proof.js';
import { verifyReceipt, type SignedReceipt } from '../provenance/signature.js';
import { verifyAgainstReferenceMap, type ReferenceMapProvider } from '../verification/reference-verify.js';
import type { LpipsOptions } from '../verification/lpips.js';
import { quatFromAxisAngle } from '../utils/math.js';
import type { SiteFrame } from './geodesy.js';
import type { PositionEstimate } from './positioning.js';
import {
  createLocationProof,
  verifyLocationProof,
  type LocationProof,
  type LocationVisualSummary,
} from './location-proof.js';

export type VisualVerdict = LocationVisualSummary['verdict'];

/** Marker placed in the spatial proof's signed note, naming the linked location proof. */
const LINK_PREFIX = 'location-fix:';

export interface VisualBackstopOptions {
  readonly robotId: string;
  /** Ed25519 key: signs both the spatial proof and the location proof. */
  readonly key: ProvenanceKey;
  /** Frame HMAC secret (the captured frame's existing authenticity check). */
  readonly hmacSecret: string;
  /** Frame captured at (or very near) the estimate's time. */
  readonly frame: CameraFrame;
  readonly referenceMap: ReferenceMapProvider | SplatScene;
  readonly intrinsics: CameraIntrinsics;
  /** Engine ENU position -> camera pose in the map's frame (see mapPoseFromEnu). */
  readonly toMapPose: (enu: Vec3) => Pose;
  /** 95% radius (m) required for `passed`. Default 10. */
  readonly requiredAccuracy?: number;
  readonly prev?: LocationProof | null;
  readonly label?: string;
  /** Coarse grid step (m) for the search inside the 95% radius. Default max(0.2, r95 / 4), then refined. */
  readonly searchStepM?: number;
  /**
   * Also search up to this radius (m) beyond the 95% radius, to estimate where
   * the camera actually is when it disagrees. Default 0 (off). Costs one render
   * per candidate.
   */
  readonly locateBeyondM?: number;
  /** Cap on rendered candidates (each is a CPU render, ~50 ms at 160x120 on the test room). Default 160. */
  readonly maxCandidates?: number;
  readonly thresholds?: Partial<VerificationThresholds>;
  readonly lpips?: LpipsOptions | false;
  readonly renderWidth?: number;
}

export interface VisualBackstopResult {
  readonly verdict: VisualVerdict;
  readonly reasons: readonly string[];
  /** Ed25519-signed spatial proof (its signed note names the location proof id). */
  readonly spatial: SpatialProof;
  /** Signed location proof with spatialProofHash + the visual summary. */
  readonly location: LocationProof;
  /** Rendered candidates (cost). */
  readonly candidates: number;
}

/**
 * Build `toMapPose` for a splat map in GridStamp's camera convention (+x
 * right, +y DOWN, +z forward). Site (x east-ish, y north-ish, z up) maps to
 * map (x, floorMapY - cameraHeightM, y). `headingRad` is the camera heading
 * (0 = looking along site +y, positive = turning toward +x), from a compass,
 * IMU or visual odometry. Height is taken from the robot's camera mount, not
 * from GNSS altitude (too noisy for a view render).
 */
export function mapPoseFromEnu(opts: {
  readonly site?: SiteFrame;
  readonly headingRad: number;
  readonly cameraHeightM?: number;
  readonly floorMapY?: number;
  readonly timestamp?: number;
}): (enu: Vec3) => Pose {
  const q = quatFromAxisAngle({ x: 0, y: 1, z: 0 }, opts.headingRad);
  const y = (opts.floorMapY ?? 0) - (opts.cameraHeightM ?? 0);
  return (enu: Vec3) => {
    const s = opts.site ? opts.site.enuToSite(enu) : enu;
    return { position: { x: s.x, y, z: s.y }, orientation: q, timestamp: opts.timestamp ?? Date.now() };
  };
}

/** SHA-256 over a signed spatial proof's Ed25519 payload and signature (the link hash). */
export function hashSpatialProof(p: SpatialProof): string {
  if (!p.provenance) throw new Error('spatial proof has no Ed25519 provenance signature');
  return createHash('sha256').update(canonicalJson(spatialProofPayload(p))).update('|').update(p.provenance.sig).digest('hex');
}

interface Cand { x: number; y: number; d: number; proof: SpatialProof }

/**
 * Coarse-to-fine search for a matching view in the annulus inner < d <= radius
 * around the fused pose. The map check only passes within a few decimetres of
 * the true pose (measured on the test room: ~0.2-0.3 m sideways, < 0.2 m
 * forward), so a coarse grid alone can step over the match. Instead: a coarse
 * grid, then hill-climb on the composite score with a halving step down to
 * 5 cm. Stops at the first pass. Every evaluation is one CPU render.
 */
async function searchDisc(
  evalAt: (x: number, y: number) => Promise<Cand | null>,
  radius: number,
  inner: number,
  coarseStep: number | undefined,
  seed: Cand | null,
): Promise<{ pass: Cand | null; best: Cand | null }> {
  let best = seed;
  const better = (c: Cand) => !best || c.proof.metrics.composite > best.proof.metrics.composite;
  let s = coarseStep ?? Math.max(0.2, radius / 4);
  for (const g of discGrid(radius, s, inner)) {
    const c = await evalAt(g.x, g.y);
    if (!c) return { pass: null, best };
    if (c.proof.passed) return { pass: c, best: c };
    if (better(c)) best = c;
  }
  while (best && s / 2 >= 0.05) {
    s /= 2;
    let moved = true;
    while (moved) {
      moved = false;
      const from: Cand = best;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]] as const) {
        const x = from.x + dx * s, y = from.y + dy * s, d = Math.hypot(x, y);
        if (d > radius + 1e-9 || d <= inner + 1e-9) continue;
        const c = await evalAt(x, y);
        if (!c) return { pass: null, best };
        if (c.proof.passed) return { pass: c, best: c };
        if (better(c)) { best = c; moved = true; }
      }
    }
  }
  return { pass: null, best };
}

/** Candidate horizontal offsets on a grid inside a disc, nearest first. */
function discGrid(radius: number, step: number, inner = 0): { x: number; y: number; d: number }[] {
  const out: { x: number; y: number; d: number }[] = [];
  const n = Math.floor(radius / step);
  for (let i = -n; i <= n; i++) for (let j = -n; j <= n; j++) {
    const x = i * step, y = j * step, d = Math.hypot(x, y);
    if (d > 0 && d <= radius + 1e-9 && d > inner + 1e-9) out.push({ x, y, d });
  }
  return out.sort((a, b) => a.d - b.d);
}

/**
 * Run the map-based visual check at the fused pose and produce the two
 * cross-linked signed receipts with a combined verdict. See module docs.
 */
export async function proveLocationWithVisual(est: PositionEstimate, o: VisualBackstopOptions): Promise<VisualBackstopResult> {
  const r95 = est.accuracy.horizontal95;
  const locationId = `loc_${randomBytes(8).toString('hex')}`;
  const verify = (enu: Vec3) => verifyAgainstReferenceMap({
    robotId: o.robotId,
    claimedPose: o.toMapPose(enu),
    frame: o.frame,
    referenceMap: o.referenceMap,
    intrinsics: o.intrinsics,
    hmacSecret: o.hmacSecret,
    thresholds: o.thresholds,
    lpips: o.lpips,
    renderWidth: o.renderWidth,
  });

  const reasons: string[] = [];
  const budget = { left: (o.maxCandidates ?? 160) - 1 };
  const atFused = await verify(est.enu);
  let chosen: SpatialProof = atFused;
  let offsetM: number | null = atFused.passed ? 0 : null;
  let verdict: VisualVerdict;
  const searched = r95 + (o.locateBeyondM ?? 0);
  const evalAt = async (x: number, y: number): Promise<Cand | null> => {
    if (budget.left <= 0) return null;
    budget.left--;
    return { x, y, d: Math.hypot(x, y), proof: await verify({ x: est.enu.x + x, y: est.enu.y + y, z: est.enu.z }) };
  };

  if (atFused.verification === 'no_reference_map') {
    verdict = 'unverified';
    reasons.push('no reference map covers the fused pose; visual check not possible');
  } else if (atFused.passed) {
    verdict = 'confirmed';
  } else {
    // Search inside the claimed uncertainty first: a match there is agreement.
    const start: Cand = { x: 0, y: 0, d: 0, proof: atFused };
    const inside = await searchDisc(evalAt, r95, 0, o.searchStepM, start);
    if (inside.pass) {
      verdict = 'confirmed';
      chosen = inside.pass.proof;
      offsetM = inside.pass.d;
      reasons.push(`camera matches the map ${inside.pass.d.toFixed(2)} m from the fused pose, inside the 95% radius (${r95.toFixed(2)} m)`);
    } else {
      verdict = 'suspect';
      reasons.push(`camera view does not match the map anywhere within the 95% radius (${r95.toFixed(2)} m) of the fused pose`);
      if ((o.locateBeyondM ?? 0) > 0) {
        const beyond = await searchDisc(evalAt, searched, r95, undefined, null);
        if (beyond.pass) {
          offsetM = beyond.pass.d;
          reasons.push(`the camera matches the map ${beyond.pass.d.toFixed(2)} m from the fused pose`);
        } else if (beyond.best) {
          reasons.push(`no match within ${searched.toFixed(2)} m; closest view ${beyond.best.d.toFixed(2)} m away (composite ${beyond.best.proof.metrics.composite.toFixed(3)})`);
        }
      }
    }
  }
  const candidates = (o.maxCandidates ?? 160) - budget.left;
  if (est.integrity.status === 'suspect') {
    verdict = 'suspect';
    reasons.push(`GNSS integrity is suspect (${est.integrity.flags.join(', ')})`);
  }

  // Spatial proof first, naming the location proof id in its Ed25519-signed note.
  const note = [chosen.verificationNote, `${LINK_PREFIX}${locationId}`].filter(Boolean).join(' | ');
  const spatial = signSpatialProof({ ...chosen, verificationNote: note }, o.key);
  const location = createLocationProof(est, {
    robotId: o.robotId,
    key: o.key,
    id: locationId,
    requiredAccuracy: o.requiredAccuracy,
    prev: o.prev,
    label: o.label,
    spatialProofHash: hashSpatialProof(spatial),
    visual: {
      verdict,
      spatialProofId: spatial.id,
      referenceMapId: spatial.referenceMapId ?? null,
      passedAtFusedPose: atFused.passed,
      composite: Number.isFinite(spatial.metrics.composite) ? spatial.metrics.composite : 0,
      offsetM,
      searchedRadiusM: atFused.verification === 'no_reference_map' ? 0 : searched,
      reasons,
    },
  });
  return { verdict, reasons, spatial, location, candidates };
}

export interface VisualLinkVerification {
  readonly valid: boolean;
  readonly reason?: string;
  readonly verdict?: VisualVerdict;
}

/**
 * Check that a location proof and a spatial proof are a genuine pair: both
 * Ed25519 signatures verify, the location proof carries the spatial proof's
 * hash and id, the spatial proof's signed note names the location proof, same
 * robot, and their timestamps are within `maxSkewMs` (default 10 s).
 */
export function verifyLocationVisualLink(
  location: LocationProof,
  spatial: SpatialProof | SignedReceipt<SpatialProofPayload>,
  keys: PublicKeyInput | readonly PublicKeyInput[],
  maxSkewMs = 10_000,
): VisualLinkVerification {
  const l = verifyLocationProof(location, keys);
  if (!l.valid) return { valid: false, reason: `location proof: ${l.reason}` };
  // Accept the full proof (pixels re-hashed) or its portable receipt (digests only).
  let sp: SpatialProofPayload;
  let sig: string;
  if ('format' in spatial && 'payload' in spatial) {
    const s = verifyReceipt(spatial, keys);
    if (!s.valid || s.type !== 'spatial-proof') return { valid: false, reason: `spatial receipt: ${s.reason ?? `type ${s.type}`}` };
    sp = spatial.payload;
    sig = spatial.signature.sig;
  } else {
    const s = verifySpatialProofSignature(spatial, keys);
    if (!s.valid) return { valid: false, reason: `spatial proof: ${s.reason}` };
    sp = spatialProofPayload(spatial);
    sig = spatial.provenance!.sig;
  }
  const p = location.payload;
  if (!p.visual) return { valid: false, reason: 'location proof has no visual cross-check' };
  const h = createHash('sha256').update(canonicalJson(sp)).update('|').update(sig).digest('hex');
  if (p.spatialProofHash !== h) return { valid: false, reason: 'spatialProofHash does not match the spatial proof' };
  if (p.visual.spatialProofId !== sp.id) return { valid: false, reason: 'spatial proof id mismatch' };
  if (!(sp.verificationNote ?? '').split(' | ').includes(`${LINK_PREFIX}${p.id}`)) {
    return { valid: false, reason: 'spatial proof does not name this location proof' };
  }
  if (sp.robotId !== p.robotId) return { valid: false, reason: 'robot id mismatch' };
  const frameT = Number(sp.frame.timestamp);
  if (Math.abs(Number(sp.timestamp) - p.timestamp) > maxSkewMs && Math.abs(frameT - p.timestamp) > maxSkewMs) {
    return { valid: false, reason: 'spatial and location proofs are too far apart in time' };
  }
  return { valid: true, verdict: p.visual.verdict };
}
