/**
 * Detached, Ed25519-signed evidence sidecar for an exported image.
 *
 * THIS IS NOT C2PA. It is a GridStamp receipt (type 'image-evidence') that
 * binds the SHA-256 of the exact image file bytes to the same facts the C2PA
 * assertion carries (robot id, capture time, claimed pose, proof hash). It
 * needs no native code and no X.509 certificate, so it works everywhere, but
 * no C2PA/Content Credentials tool will read it: a verifier must use
 * verifyImageEvidence() (or verifyReceipt + a SHA-256 of the file).
 */
import { createHash } from 'node:crypto';
import type { CameraFrame, Pose } from '../types/index.js';
import { frameAssertion, type GridStampC2paAssertion } from './c2pa.js';
import type { ProvenanceKey, PublicKeyInput } from './keys.js';
import { createReceipt, verifyReceipt, type ReceiptVerification, type SignedReceipt } from './signature.js';

export interface ImageEvidencePayload extends GridStampC2paAssertion {
  v: 1;
  kind: 'gridstamp-image-evidence (not C2PA)';
  mimeType: string;
  imageSha256: string;
  imageBytes: number;
}

/** Sign a sidecar receipt for an exported image of `frame`. */
export function createImageEvidenceSidecar(
  image: Buffer,
  mimeType: string,
  frame: CameraFrame,
  key: ProvenanceKey,
  opts: { robotId: string; claimedPose?: Pose; proofHash?: string },
): SignedReceipt<ImageEvidencePayload> {
  const payload: ImageEvidencePayload = {
    v: 1,
    kind: 'gridstamp-image-evidence (not C2PA)',
    mimeType,
    imageSha256: createHash('sha256').update(image).digest('hex'),
    imageBytes: image.length,
    ...frameAssertion(frame, opts),
  };
  return createReceipt('image-evidence', payload, key);
}

/** Verify a sidecar against the image bytes and the signer's public key. */
export function verifyImageEvidence(
  image: Buffer,
  sidecar: SignedReceipt<ImageEvidencePayload>,
  publicKey: PublicKeyInput | readonly PublicKeyInput[],
): ReceiptVerification {
  const sig = verifyReceipt(sidecar, publicKey);
  if (!sig.valid) return sig;
  if (sidecar.type !== 'image-evidence') return { valid: false, reason: 'Not an image-evidence receipt', type: sidecar.type };
  const digest = createHash('sha256').update(image).digest('hex');
  if (digest !== sidecar.payload.imageSha256) {
    return { valid: false, reason: 'Image bytes do not match the signed SHA-256', type: 'image-evidence', keyId: sig.keyId };
  }
  return sig;
}
