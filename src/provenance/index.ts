/**
 * GridStamp provenance: Ed25519 public-key signatures for evidence receipts,
 * public-key export, third-party verification, and optional C2PA Content
 * Credentials on exported frames.
 *
 * HMAC (shared secret) signatures are still produced and still verify, but they
 * only prove integrity to someone who holds the secret, and anyone who can check
 * them can forge them. Ed25519 receipts can be checked by a third party with the
 * PUBLIC key alone, and cannot be produced without the private key.
 */
export { canonicalJson, jsonNumber } from './canonical.js';
export {
  generateProvenanceKey,
  loadOrCreateProvenanceKey,
  rotateProvenanceKey,
  loadProvenanceKeyring,
  toPublicKeyObject,
  keyIdOf,
  publicKeyFingerprint,
  exportPublicKeyJwk,
  exportPublicKeyPem,
  exportPublicKeyring,
  type ProvenanceKey,
  type PublicKeyInput,
  type Ed25519PublicJwk,
} from './keys.js';
export {
  signingBytes,
  signPayload,
  verifyPayload,
  createReceipt,
  verifyReceipt,
  RECEIPT_FORMAT,
  RECEIPT_TYPES,
  type ReceiptType,
  type SignedReceipt,
  type ReceiptVerification,
  type ProvenanceSignature,
} from './signature.js';
export {
  digestBytes,
  posePayload,
  framePayload,
  signFrameEd25519,
  withFrameSignature,
  verifyFrameSignature,
  toFrameReceipt,
  type FramePayload,
  type PosePayload,
} from './frames.js';
export {
  spatialProofPayload,
  signSpatialProof,
  verifySpatialProofSignature,
  toSpatialProofReceipt,
  type SpatialProofPayload,
} from './spatial-proof.js';
export {
  signProofChainHead,
  verifySignedProofChain,
  type ChainHeadPayload,
  type SignedChainVerification,
} from './chain.js';
export {
  C2PA_PACKAGE,
  GRIDSTAMP_ASSERTION_LABEL,
  C2paUnavailableError,
  loadC2pa,
  c2paStatus,
  encodeFrameImage,
  frameAssertion,
  attachC2paManifest,
  readC2paManifest,
  exportFrameWithC2pa,
  type C2paImageMime,
  type C2paSigningConfig,
  type C2paReadResult,
  type GridStampC2paAssertion,
} from './c2pa.js';
export {
  createImageEvidenceSidecar,
  verifyImageEvidence,
  type ImageEvidencePayload,
} from './sidecar.js';
export { verifyReceiptText, readPublicKeyFile } from './verify-cli.js';
