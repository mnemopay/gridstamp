/**
 * Ed25519 signatures for spatial proofs.
 *
 * The legacy HMAC `proof.signature` covers only id, robotId, timestamp, nonce,
 * passed, composite, Merkle root, frame id and prevProofHash; it does NOT cover
 * the claimed pose, the other metrics or the verification mode, and anyone who
 * can check it can forge it. The Ed25519 `proof.provenance` signature covers
 * the whole evidentiary content of the proof: claimed pose, every metric and
 * lpipsMethod, pass/fail, verification mode, reference map id and note, Merkle
 * data, chain link, the captured frame (digests + its own signature) and the
 * expected render (digests + pose). Sign the FINAL proof, after
 * verifyAgainstReferenceMap has set verification/referenceMapId/note.
 */
import type { RenderedView, SpatialProof, ProvenanceSignature } from '../types/index.js';
import { jsonNumber } from './canonical.js';
import { digestBytes, framePayload, posePayload, type FramePayload, type PosePayload } from './frames.js';
import type { ProvenanceKey, PublicKeyInput } from './keys.js';
import {
  signPayload,
  verifyPayload,
  RECEIPT_FORMAT,
  type ReceiptVerification,
  type SignedReceipt,
} from './signature.js';

export interface RenderPayload {
  width: number;
  height: number;
  rgbSha256: string;
  depthSha256: string;
  pose: PosePayload;
  renderTimeMs: number | string;
}

export interface SpatialProofPayload {
  v: 1;
  id: string;
  robotId: string;
  timestamp: number | string;
  nonce: string;
  passed: boolean;
  claimedPose: PosePayload;
  metrics: {
    ssim: number | string;
    lpips: number | string;
    depthMAE: number | string;
    composite: number | string;
    /** Which metric produced `lpips` (null on proofs that predate the field). */
    lpipsMethod: string | null;
  };
  /** What the frame was verified against: 'reference_map' | 'no_reference_map' | 'caller_supplied' (null if absent). */
  verification: string | null;
  referenceMapId: string | null;
  verificationNote: string | null;
  memoryMerkleRoot: string;
  merkleProof: string[];
  hardwareAttestation: string | null;
  prevProofHash: string | null;
  /** The legacy HMAC signature, bound in so the two cannot be mixed between proofs. */
  hmacSignature: string;
  frame: FramePayload;
  frameSignature: ProvenanceSignature | null;
  expectedRender: RenderPayload;
}

function renderPayload(r: RenderedView): RenderPayload {
  return {
    width: r.width,
    height: r.height,
    rgbSha256: digestBytes(r.rgb),
    depthSha256: digestBytes(r.depth),
    pose: posePayload(r.pose),
    renderTimeMs: jsonNumber(r.renderTimeMs),
  };
}

/** Canonical payload that a proof's Ed25519 signature covers. */
export function spatialProofPayload(proof: SpatialProof): SpatialProofPayload {
  return {
    v: 1,
    id: proof.id,
    robotId: proof.robotId,
    timestamp: jsonNumber(proof.timestamp),
    nonce: proof.nonce,
    passed: proof.passed,
    claimedPose: posePayload(proof.claimedPose),
    metrics: {
      ssim: jsonNumber(proof.metrics.ssim),
      lpips: jsonNumber(proof.metrics.lpips),
      depthMAE: jsonNumber(proof.metrics.depthMAE),
      composite: jsonNumber(proof.metrics.composite),
      lpipsMethod: proof.metrics.lpipsMethod ?? null,
    },
    verification: proof.verification ?? null,
    referenceMapId: proof.referenceMapId ?? null,
    verificationNote: proof.verificationNote ?? null,
    memoryMerkleRoot: proof.memoryMerkleRoot,
    merkleProof: [...proof.merkleProof],
    hardwareAttestation: proof.hardwareAttestation ?? null,
    prevProofHash: proof.prevProofHash ?? null,
    hmacSignature: proof.signature,
    frame: framePayload(proof.actualFrame),
    frameSignature: proof.actualFrame.signature ?? null,
    expectedRender: renderPayload(proof.expectedRender),
  };
}

/** Return a copy of `proof` with an Ed25519 `provenance` signature attached. */
export function signSpatialProof(proof: SpatialProof, key: ProvenanceKey): SpatialProof {
  return { ...proof, provenance: signPayload('spatial-proof', spatialProofPayload(proof), key) };
}

/**
 * Verify a proof's Ed25519 signature with only the public key. Recomputes the
 * payload from the proof as held (including hashing the frame and render
 * pixels), so any change to pose, metrics, pixels or chain link fails.
 * Does not check proof age: evidence is verified long after it was made.
 */
export function verifySpatialProofSignature(
  proof: SpatialProof,
  publicKey: PublicKeyInput | readonly PublicKeyInput[],
): ReceiptVerification {
  let payload: SpatialProofPayload;
  try {
    payload = spatialProofPayload(proof);
  } catch (e) {
    return { valid: false, reason: `Malformed proof: ${(e as Error).message}`, type: 'spatial-proof' };
  }
  return verifyPayload('spatial-proof', payload, proof.provenance, publicKey);
}

/** Portable receipt for a signed proof (digests only, no pixels). */
export function toSpatialProofReceipt(proof: SpatialProof): SignedReceipt<SpatialProofPayload> {
  if (!proof.provenance) throw new Error('Proof has no Ed25519 provenance signature');
  return { format: RECEIPT_FORMAT, type: 'spatial-proof', payload: spatialProofPayload(proof), signature: proof.provenance };
}
