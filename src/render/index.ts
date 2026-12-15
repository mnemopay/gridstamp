/**
 * Expected-view rendering from stored Gaussian-splat maps (CPU, pure TS).
 */
export {
  SH_C0,
  splatBaseColor,
  rgbToShDC,
  projectSplats,
  renderSplatScene,
  scaleIntrinsics,
  resampleImage,
} from './splat-renderer.js';
export type { SplatRenderOptions } from './splat-renderer.js';
export {
  loadSpzScene,
  loadPlyScene,
  loadSplatScene,
  createSplatScene,
  computeSceneBounds,
} from './splat-loader.js';
export type { SplatLoadOptions } from './splat-loader.js';
