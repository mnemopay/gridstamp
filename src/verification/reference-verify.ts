/**
 * Proof-of-location against a stored Gaussian-splat map.
 *
 * 1. Find the reference map covering the CLAIMED pose.
 * 2. Render the expected view from that map at the claimed pose (CPU 3DGS).
 * 3. Compare it with the captured frame (SSIM + LPIPS + depth MAE).
 *
 * If no map covers the claimed pose, nothing is compared: the proof is
 * returned with `verification: 'no_reference_map'` and `passed: false`.
 * There is no self-verification fallback.
 */
import type {
  CameraFrame,
  CameraIntrinsics,
  Pose,
  SpatialMetrics,
  SpatialProof,
  SplatScene,
  VerificationThresholds,
} from '../types/index.js';
import {
  renderSplatScene,
  resampleImage,
  scaleIntrinsics,
  type SplatRenderOptions,
} from '../render/splat-renderer.js';
import { computeLpips, type LpipsOptions } from './lpips.js';
import {
  DEFAULT_VERIFICATION_THRESHOLDS,
  generateSpatialProof,
} from './spatial-proof.js';
import { sha256 } from '../utils/crypto.js';

/** Supplies the stored map for a claimed pose (undefined = no map for that area). */
export interface ReferenceMapProvider {
  findScene(pose: Pose): SplatScene | undefined | Promise<SplatScene | undefined>;
}

/**
 * In-memory reference-map registry. A scene covers a pose when the claimed
 * camera position lies inside the scene's bounding box grown by `margin`
 * metres. When several scenes cover it, the smallest (most specific) wins.
 */
export class ReferenceMapStore implements ReferenceMapProvider {
  private readonly scenes = new Map<string, { scene: SplatScene; margin: number }>();

  /** Register a map. `margin` (default 1 m) extends coverage beyond the splat bounds. */
  add(scene: SplatScene, options: { margin?: number } = {}): void {
    if (scene.count === 0 || scene.splats.length === 0) throw new Error('Cannot register an empty reference map');
    this.scenes.set(scene.id, { scene, margin: options.margin ?? 1 });
  }

  remove(sceneId: string): boolean {
    return this.scenes.delete(sceneId);
  }

  get size(): number {
    return this.scenes.size;
  }

  findScene(pose: Pose): SplatScene | undefined {
    const p = pose.position;
    let best: SplatScene | undefined;
    let bestVolume = Infinity;
    for (const { scene, margin } of this.scenes.values()) {
      const { min, max } = scene.boundingBox;
      if (
        p.x >= min.x - margin && p.x <= max.x + margin &&
        p.y >= min.y - margin && p.y <= max.y + margin &&
        p.z >= min.z - margin && p.z <= max.z + margin
      ) {
        const vol = (max.x - min.x + 2 * margin) * (max.y - min.y + 2 * margin) * (max.z - min.z + 2 * margin);
        if (vol < bestVolume) { best = scene; bestVolume = vol; }
      }
    }
    return best;
  }
}

export interface ReferenceVerifyParams {
  readonly robotId: string;
  /** The pose the robot CLAIMS. The expected view is rendered here. */
  readonly claimedPose: Pose;
  /** The HMAC-signed captured frame. */
  readonly frame: CameraFrame;
  /** The stored map: a provider, a single scene, or undefined (= no map). */
  readonly referenceMap?: ReferenceMapProvider | SplatScene;
  /** Intrinsics of the camera that produced `frame` (at intrinsics.width x height). */
  readonly intrinsics?: CameraIntrinsics;
  readonly hmacSecret: string;
  readonly thresholds?: Partial<VerificationThresholds>;
  /** Render width in pixels (height keeps the frame's aspect). Default 160, capped at frame width. */
  readonly renderWidth?: number;
  readonly renderOptions?: SplatRenderOptions;
  /** LPIPS configuration. `false` = use the labelled approximation without trying ONNX. */
  readonly lpips?: LpipsOptions | false;
  readonly prevProofHash?: string;
  readonly hardwareAttestation?: string;
  readonly confidence?: number;
}

function isScene(x: ReferenceMapProvider | SplatScene): x is SplatScene {
  return Array.isArray((x as SplatScene).splats);
}

/** Deterministic content hash of a splat map (used when the scene carries no merkleRoot). */
export function sceneContentHash(scene: SplatScene): string {
  const per = 11;
  const buf = new Float32Array(scene.splats.length * per);
  scene.splats.forEach((s, i) => {
    const o = i * per;
    buf[o] = s.position.x; buf[o + 1] = s.position.y; buf[o + 2] = s.position.z;
    buf[o + 3] = s.scale.x; buf[o + 4] = s.scale.y; buf[o + 5] = s.scale.z;
    buf[o + 6] = s.rotation.w; buf[o + 7] = s.rotation.x; buf[o + 8] = s.rotation.y; buf[o + 9] = s.rotation.z;
    buf[o + 10] = s.opacity;
  });
  const colours = new Float32Array(scene.splats.length * 3);
  scene.splats.forEach((s, i) => {
    colours[i * 3] = s.shCoeffs[0] ?? 0;
    colours[i * 3 + 1] = s.shCoeffs[1] ?? 0;
    colours[i * 3 + 2] = s.shCoeffs[2] ?? 0;
  });
  return sha256(Buffer.concat([Buffer.from(buf.buffer), Buffer.from(colours.buffer)]));
}

const sceneHashCache = new WeakMap<SplatScene, string>();
function sceneRoot(scene: SplatScene): string {
  if (scene.merkleRoot) return scene.merkleRoot;
  let h = sceneHashCache.get(scene);
  if (!h) { h = sceneContentHash(scene); sceneHashCache.set(scene, h); }
  return h;
}

/** Signed, failing proof for a claim that could not be checked against any map. */
export function generateUnverifiedProof(
  params: Pick<ReferenceVerifyParams, 'robotId' | 'claimedPose' | 'frame' | 'hmacSecret' | 'prevProofHash' | 'hardwareAttestation'>,
  note: string,
): SpatialProof {
  const metrics: SpatialMetrics = { ssim: 0, lpips: 1, depthMAE: NaN, composite: 0, lpipsMethod: 'none' };
  const emptyRender = {
    rgb: new Uint8Array(0),
    depth: new Float32Array(0),
    width: 0,
    height: 0,
    pose: params.claimedPose,
    renderTimeMs: 0,
  };
  const proof = generateSpatialProof(
    params.robotId,
    params.claimedPose,
    params.frame,
    emptyRender,
    'no-reference-map',
    [],
    params.hmacSecret,
    DEFAULT_VERIFICATION_THRESHOLDS,
    params.hardwareAttestation,
    params.prevProofHash,
    undefined,
    undefined,
    { unverifiedMetrics: metrics },
  );
  return { ...proof, verification: 'no_reference_map', verificationNote: note };
}

/**
 * Verify a captured frame against the expected view rendered from a stored
 * splat map at the claimed pose. See module docs.
 */
export async function verifyAgainstReferenceMap(params: ReferenceVerifyParams): Promise<SpatialProof> {
  const { frame, claimedPose } = params;
  const source = params.referenceMap;
  const scene = source === undefined
    ? undefined
    : isScene(source) ? source : await source.findScene(claimedPose);

  if (!scene || scene.splats.length === 0) {
    return generateUnverifiedProof(
      params,
      'No reference map covers the claimed pose; the frame was not compared against anything.',
    );
  }
  if (!params.intrinsics) {
    throw new Error('Camera intrinsics are required to render the expected view from a reference map');
  }

  const renderWidth = Math.max(8, Math.min(params.renderWidth ?? 160, frame.width));
  const renderHeight = Math.max(8, Math.round(renderWidth * frame.height / frame.width));
  // Intrinsics describe the sensor at intrinsics.width x height; map them to the render size.
  const intr = scaleIntrinsics(params.intrinsics, renderWidth, renderHeight);
  const expected = renderSplatScene(scene, intr, claimedPose, params.renderOptions);

  const small = resampleImage(frame.rgb, frame.width, frame.height, renderWidth, renderHeight, frame.depth);
  const compareFrame: CameraFrame = {
    ...frame,
    rgb: small.rgb,
    depth: small.depth,
    width: renderWidth,
    height: renderHeight,
  };

  const lpips = await computeLpips(
    expected.rgb,
    compareFrame.rgb,
    renderWidth,
    renderHeight,
    params.lpips === false ? { useOnnx: false } : params.lpips,
  );

  const thresholds: VerificationThresholds = { ...DEFAULT_VERIFICATION_THRESHOLDS, ...params.thresholds };
  const proof = generateSpatialProof(
    params.robotId,
    claimedPose,
    compareFrame,
    expected,
    sceneRoot(scene),
    [],
    params.hmacSecret,
    thresholds,
    params.hardwareAttestation,
    params.prevProofHash,
    params.confidence,
    undefined,
    { lpips: { value: lpips.value, method: lpips.method } },
  );
  // The signature binds actualFrame.id (unchanged); keep the original full-resolution frame.
  return { ...proof, actualFrame: frame, verification: 'reference_map', referenceMapId: scene.id };
}
