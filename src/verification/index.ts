export {
  computeSSIM,
  rgbToGrayscale,
  approximateLPIPS,
  computeSpatialMetrics,
  generateSpatialProof,
  verifySpatialProofIntegrity,
  createSettlement,
  DEFAULT_VERIFICATION_THRESHOLDS,
} from './spatial-proof.js';
export type { SpatialProofOptions } from './spatial-proof.js';

export { computeLpips, onnxLpips } from './lpips.js';
export type { LpipsOptions, LpipsResult } from './lpips.js';

export {
  ReferenceMapStore,
  verifyAgainstReferenceMap,
  generateUnverifiedProof,
  sceneContentHash,
} from './reference-verify.js';
export type { ReferenceMapProvider, ReferenceVerifyParams } from './reference-verify.js';

export {
  hashProof,
  ProofChain,
  verifyProofChain,
} from './proof-chain.js';
