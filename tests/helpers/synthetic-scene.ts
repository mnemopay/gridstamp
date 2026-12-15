/**
 * Deterministic synthetic Gaussian-splat scenes for verification tests.
 *
 * World frame matches the renderer's camera convention at identity pose:
 * +x right, +y DOWN, +z forward. The floor is at y = +1.5 (1.5 m below a
 * camera at y = 0).
 */
import type { CameraFrame, CameraIntrinsics, GaussianSplat, Pose, Quaternion, SplatScene } from '../../src/types/index.js';
import { createSplatScene } from '../../src/render/splat-loader.js';
import { renderSplatScene, rgbToShDC } from '../../src/render/splat-renderer.js';
import { quatFromAxisAngle, quatMultiply } from '../../src/utils/math.js';
import { signFrame, generateNonce } from '../../src/utils/crypto.js';

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function gaussianNoise(rand: () => number): number {
  const u = Math.max(1e-12, rand());
  const v = rand();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

export function makeSplat(
  pos: [number, number, number],
  rgb01: [number, number, number],
  sigma: [number, number, number],
  opacity = 0.95,
  rotation: Quaternion = { w: 1, x: 0, y: 0, z: 0 },
): GaussianSplat {
  const sh = new Float32Array(3);
  sh[0] = rgbToShDC(rgb01[0]);
  sh[1] = rgbToShDC(rgb01[1]);
  sh[2] = rgbToShDC(rgb01[2]);
  return {
    position: { x: pos[0], y: pos[1], z: pos[2] },
    scale: { x: Math.log(sigma[0]), y: Math.log(sigma[1]), z: Math.log(sigma[2]) },
    rotation,
    opacity,
    shCoeffs: sh,
  };
}

/** Pseudo-random palette colour for a tile, seeded so two scenes can differ. */
function tileColour(i: number, j: number, seed: number): [number, number, number] {
  const r = mulberry32((i * 73856093) ^ (j * 19349663) ^ (seed * 83492791));
  return [0.15 + 0.8 * r(), 0.15 + 0.8 * r(), 0.15 + 0.8 * r()];
}

/**
 * A walled room (back wall, side walls, floor) with 1 m coloured tiles plus
 * two solid boxes. ~800 Gaussians.
 */
export function buildRoomScene(seed = 1, id = `room-${seed}`): SplatScene {
  const splats: GaussianSplat[] = [];
  const step = 0.4;
  const disc = 0.22;
  const thin = 0.02;
  // Back wall z = 6, x in [-4, 4], y in [-2.5, 1.5]
  for (let x = -4 + step / 2; x < 4; x += step) {
    for (let y = -2.5 + step / 2; y < 1.5; y += step) {
      splats.push(makeSplat([x, y, 6], tileColour(Math.floor(x), Math.floor(y), seed), [disc, disc, thin]));
    }
  }
  // Side walls x = -4 and x = 4, z in [0, 6]
  for (const wx of [-4, 4]) {
    for (let z = step / 2; z < 6; z += step) {
      for (let y = -2.5 + step / 2; y < 1.5; y += step) {
        splats.push(makeSplat([wx, y, z], tileColour(Math.floor(z) + (wx > 0 ? 50 : 100), Math.floor(y), seed), [thin, disc, disc]));
      }
    }
  }
  // Floor y = 1.5
  for (let x = -4 + step / 2; x < 4; x += step) {
    for (let z = step / 2; z < 6; z += step) {
      splats.push(makeSplat([x, 1.5, z], tileColour(Math.floor(x) + 200, Math.floor(z), seed), [disc, thin, disc]));
    }
  }
  // Two boxes (solid colour volumes of small Gaussians)
  const boxes: { c: [number, number, number]; size: number; col: [number, number, number] }[] = seed === 1
    ? [{ c: [-1.2, 1.1, 3], size: 0.8, col: [0.9, 0.1, 0.1] }, { c: [1.6, 0.9, 4.2], size: 1.2, col: [0.1, 0.2, 0.9] }]
    : [{ c: [1.0, 1.0, 2.5], size: 1.0, col: [0.1, 0.8, 0.2] }, { c: [-2.0, 0.6, 4.5], size: 1.6, col: [0.9, 0.8, 0.1] }];
  for (const b of boxes) {
    const n = 4;
    const h = b.size / 2;
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) for (let k = 0; k < n; k++) {
      const p: [number, number, number] = [
        b.c[0] - h + (i + 0.5) * b.size / n,
        b.c[1] - h + (j + 0.5) * b.size / n,
        b.c[2] - h + (k + 0.5) * b.size / n,
      ];
      const s = b.size / n * 0.6;
      splats.push(makeSplat(p, b.col, [s, s, s], 0.9));
    }
  }
  return createSplatScene(splats, id);
}

export const TEST_INTRINSICS: CameraIntrinsics = {
  fx: 120, fy: 120, cx: 79.5, cy: 59.5, width: 160, height: 120,
};

export function poseAt(
  x: number, y: number, z: number,
  yawDeg = 0,
  timestamp = Date.now(),
): Pose {
  // Yaw about the world "down" axis (+y), i.e. turning left/right.
  const q = quatFromAxisAngle({ x: 0, y: 1, z: 0 }, (yawDeg * Math.PI) / 180);
  return { position: { x, y, z }, orientation: q, timestamp };
}

export function perturb(pose: Pose, rand: () => number, posSigma: number, rotSigmaDeg: number): Pose {
  const axis = { x: gaussianNoise(rand), y: gaussianNoise(rand), z: gaussianNoise(rand) };
  const dq = quatFromAxisAngle(axis, (gaussianNoise(rand) * rotSigmaDeg * Math.PI) / 180);
  return {
    position: {
      x: pose.position.x + gaussianNoise(rand) * posSigma,
      y: pose.position.y + gaussianNoise(rand) * posSigma,
      z: pose.position.z + gaussianNoise(rand) * posSigma,
    },
    orientation: quatMultiply(pose.orientation, dq),
    timestamp: pose.timestamp,
  };
}

/**
 * Simulate a camera capture: render the scene at `truePose` (with small pose
 * error), add sensor noise to RGB (sigma 4/255) and depth (1 cm), sign it.
 */
export function captureFrame(
  scene: SplatScene,
  truePose: Pose,
  secret: string,
  seed = 7,
  intrinsics: CameraIntrinsics = TEST_INTRINSICS,
): CameraFrame {
  const rand = mulberry32(seed);
  const actualPose = perturb(truePose, rand, 0.01, 0.3);
  const view = renderSplatScene(scene, intrinsics, actualPose);
  const rgb = new Uint8Array(view.rgb.length);
  for (let i = 0; i < rgb.length; i++) {
    rgb[i] = Math.max(0, Math.min(255, Math.round(view.rgb[i]! + 4 * gaussianNoise(rand))));
  }
  const depth = new Float32Array(view.depth.length);
  for (let i = 0; i < depth.length; i++) {
    depth[i] = view.depth[i]! > 0 ? view.depth[i]! + 0.01 * gaussianNoise(rand) : 0;
  }
  const timestamp = Date.now();
  const seq = 1;
  return {
    id: generateNonce(8),
    timestamp,
    rgb,
    width: view.width,
    height: view.height,
    depth,
    pose: truePose,
    hmac: signFrame(rgb, timestamp, seq, secret),
    sequenceNumber: seq,
  };
}
