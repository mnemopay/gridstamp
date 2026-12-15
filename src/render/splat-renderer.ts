/**
 * CPU Gaussian-splat renderer (3DGS forward pass, pure TypeScript).
 *
 * Renders the view a camera at a given pose SHOULD see, from a stored
 * SplatScene. This is the "expected view" that spatial verification compares
 * a captured camera frame against. No GPU, no native dependencies.
 *
 * Written from scratch in TypeScript from the published algorithm (Kerbl et
 * al., "3D Gaussian Splatting for Real-Time Radiance Field Rendering",
 * SIGGRAPH 2023; EWA splatting, Zwicker et al. 2001). No code from the
 * non-commercial Inria reference implementation — see THIRD_PARTY_LICENSES.md.
 * Forward pass only:
 *   1. Transform each Gaussian mean into the camera frame.
 *   2. Build its 3D covariance  Σ = R S Sᵀ Rᵀ  (S = diag(exp(logScale))).
 *   3. Project to a 2D covariance with the perspective Jacobian (EWA splatting):
 *      Σ' = J W Σ Wᵀ Jᵀ + 0.3·I   (small screen-space low-pass, a common 3DGS choice).
 *   4. Sort by camera depth, then alpha-composite front to back per pixel:
 *      α = min(0.99, opacity · exp(-½ dᵀ Σ'⁻¹ d)),  C += T·α·c,  T *= (1-α).
 *      Contributions below 1/255 are skipped; a pixel stops at T < 1e-4.
 *
 * Colour: spherical-harmonics degree 0 only (view-independent base colour,
 * c = 0.5 + C0·dc). Higher SH bands (view-dependent effects) are ignored —
 * documented future work; for proof-of-location the base colour carries the
 * structure that SSIM/LPIPS compare.
 *
 * Conventions (same as the 3DGS reference / COLMAP / OpenCV):
 *   - Camera frame: +x right, +y down, +z forward (looking direction).
 *   - Pose = camera-to-world: `pose.position` is the camera centre in world
 *     coordinates and `pose.orientation` rotates camera-frame vectors into the
 *     world frame (the same convention as `egoToAllo` in utils/math).
 *   - Pixel (px, py) has its centre at image coordinate (px, py):
 *     u = fx·x/z + cx,  v = fy·y/z + cy.
 *   - Depth output is z-depth (distance along the optical axis) in metres,
 *     alpha-weighted and normalised; 0 where the map has no coverage.
 */
import type {
  CameraIntrinsics,
  GaussianSplat,
  Pose,
  RenderedView,
  SplatScene,
} from '../types/index.js';

/** Zeroth-order real spherical-harmonics constant: 1 / (2·sqrt(pi)). */
export const SH_C0 = 0.28209479177387814;

export interface SplatRenderOptions {
  /** Background RGB in [0,255] composited behind the splats. Default black. */
  readonly background?: readonly [number, number, number];
  /** Near clip plane in metres. Default 0.05. */
  readonly near?: number;
  /** Far clip plane in metres. Default 1000. */
  readonly far?: number;
  /** Accumulated opacity below which a pixel's depth is reported as 0 (no data). Default 0.5. */
  readonly minDepthOpacity?: number;
}

/** A Gaussian after projection, ready for rasterisation. */
interface Projected {
  depth: number;
  u: number;
  v: number;
  // inverse 2D covariance (conic): [a b; b c]
  a: number;
  b: number;
  c: number;
  radius: number;
  opacity: number;
  r: number;
  g: number;
  bl: number;
}

/** Base colour [0,1] of a splat from its SH degree-0 coefficients. */
export function splatBaseColor(splat: GaussianSplat): [number, number, number] {
  const sh = splat.shCoeffs;
  const dc0 = sh.length > 0 ? sh[0]! : 0;
  const dc1 = sh.length > 1 ? sh[1]! : 0;
  const dc2 = sh.length > 2 ? sh[2]! : 0;
  return [
    clamp01(0.5 + SH_C0 * dc0),
    clamp01(0.5 + SH_C0 * dc1),
    clamp01(0.5 + SH_C0 * dc2),
  ];
}

/** Inverse of splatBaseColor: SH degree-0 coefficient for a target colour in [0,1]. */
export function rgbToShDC(rgb01: number): number {
  return (rgb01 - 0.5) / SH_C0;
}

function clamp01(x: number): number {
  return x < 0 ? 0 : x > 1 ? 1 : x;
}

/** Row-major 3x3 rotation matrix from a (w,x,y,z) quaternion (normalised first). */
function quatToMat3(w: number, x: number, y: number, z: number): number[] {
  const n = Math.sqrt(w * w + x * x + y * y + z * z) || 1;
  w /= n; x /= n; y /= n; z /= n;
  return [
    1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y),
    2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x),
    2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y),
  ];
}

/** Project every splat into the camera. Exported for tests. */
export function projectSplats(
  scene: SplatScene,
  intrinsics: CameraIntrinsics,
  pose: Pose,
  options: SplatRenderOptions = {},
): Projected[] {
  const near = options.near ?? 0.05;
  const far = options.far ?? 1000;
  const { fx, fy, cx, cy, width, height } = intrinsics;

  // Camera-to-world rotation Rc; world-to-camera is Rcᵀ.
  const o = pose.orientation;
  const Rc = quatToMat3(o.w, o.x, o.y, o.z);
  // W = Rcᵀ (row-major)
  const W = [
    Rc[0]!, Rc[3]!, Rc[6]!,
    Rc[1]!, Rc[4]!, Rc[7]!,
    Rc[2]!, Rc[5]!, Rc[8]!,
  ];
  const tx = pose.position.x, ty = pose.position.y, tz = pose.position.z;

  // Frustum guard: clamp x/z, y/z to 1.3·tan(fov/2) so the linearised Jacobian
  // stays bounded for Gaussians far outside the view.
  const limX = 1.3 * (Math.max(cx, width - cx) / fx);
  const limY = 1.3 * (Math.max(cy, height - cy) / fy);

  const out: Projected[] = [];
  for (const s of scene.splats) {
    const opacity = s.opacity;
    if (!(opacity > 1 / 255)) continue;

    const dx = s.position.x - tx, dy = s.position.y - ty, dz = s.position.z - tz;
    const x = W[0]! * dx + W[1]! * dy + W[2]! * dz;
    const y = W[3]! * dx + W[4]! * dy + W[5]! * dz;
    const z = W[6]! * dx + W[7]! * dy + W[8]! * dz;
    if (z < near || z > far) continue;

    // 3D covariance in world: M = R·S, Σ = M Mᵀ
    const R = quatToMat3(s.rotation.w, s.rotation.x, s.rotation.y, s.rotation.z);
    const sx = Math.exp(s.scale.x), sy = Math.exp(s.scale.y), sz = Math.exp(s.scale.z);
    const M = [
      R[0]! * sx, R[1]! * sy, R[2]! * sz,
      R[3]! * sx, R[4]! * sy, R[5]! * sz,
      R[6]! * sx, R[7]! * sy, R[8]! * sz,
    ];
    // T = J·W·M  (2x3), then Σ2D = T Tᵀ. Avoids forming the 3x3 Σ explicitly.
    const txz = Math.min(limX, Math.max(-limX, x / z)) * z;
    const tyz = Math.min(limY, Math.max(-limY, y / z)) * z;
    const iz = 1 / z;
    const j00 = fx * iz, j02 = -fx * txz * iz * iz;
    const j11 = fy * iz, j12 = -fy * tyz * iz * iz;
    // JW rows (2x3)
    const a0 = j00 * W[0]! + j02 * W[6]!;
    const a1 = j00 * W[1]! + j02 * W[7]!;
    const a2 = j00 * W[2]! + j02 * W[8]!;
    const b0 = j11 * W[3]! + j12 * W[6]!;
    const b1 = j11 * W[4]! + j12 * W[7]!;
    const b2 = j11 * W[5]! + j12 * W[8]!;
    // T = JW · M
    const t00 = a0 * M[0]! + a1 * M[3]! + a2 * M[6]!;
    const t01 = a0 * M[1]! + a1 * M[4]! + a2 * M[7]!;
    const t02 = a0 * M[2]! + a1 * M[5]! + a2 * M[8]!;
    const t10 = b0 * M[0]! + b1 * M[3]! + b2 * M[6]!;
    const t11 = b0 * M[1]! + b1 * M[4]! + b2 * M[7]!;
    const t12 = b0 * M[2]! + b1 * M[5]! + b2 * M[8]!;
    const cxx = t00 * t00 + t01 * t01 + t02 * t02 + 0.3;
    const cxy = t00 * t10 + t01 * t11 + t02 * t12;
    const cyy = t10 * t10 + t11 * t11 + t12 * t12 + 0.3;

    const det = cxx * cyy - cxy * cxy;
    if (!(det > 0)) continue;
    const invDet = 1 / det;

    const mid = 0.5 * (cxx + cyy);
    const lambda1 = mid + Math.sqrt(Math.max(0.1, mid * mid - det));
    const radius = Math.ceil(3 * Math.sqrt(lambda1));

    const u = fx * x * iz + cx;
    const v = fy * y * iz + cy;
    if (u + radius < 0 || u - radius > width - 1 || v + radius < 0 || v - radius > height - 1) continue;

    const [r, g, bl] = splatBaseColor(s);
    out.push({
      depth: z,
      u,
      v,
      a: cyy * invDet,
      b: -cxy * invDet,
      c: cxx * invDet,
      radius,
      opacity: Math.min(1, opacity),
      r,
      g,
      bl,
    });
  }
  out.sort((p, q) => p.depth - q.depth);
  return out;
}

/**
 * Render a SplatScene from `pose` with pinhole `intrinsics`.
 * Output resolution is `intrinsics.width x intrinsics.height`; scale the
 * intrinsics (see `scaleIntrinsics`) to render at a lower resolution.
 */
export function renderSplatScene(
  scene: SplatScene,
  intrinsics: CameraIntrinsics,
  pose: Pose,
  options: SplatRenderOptions = {},
): RenderedView {
  const start = performance.now();
  const width = Math.round(intrinsics.width);
  const height = Math.round(intrinsics.height);
  if (!(width > 0 && height > 0)) throw new Error('Render size must be positive');
  const n = width * height;

  const projected = projectSplats(scene, intrinsics, pose, options);

  const T = new Float32Array(n).fill(1);
  const accR = new Float32Array(n);
  const accG = new Float32Array(n);
  const accB = new Float32Array(n);
  const accD = new Float32Array(n);
  const done = new Uint8Array(n);

  for (const p of projected) {
    const x0 = Math.max(0, Math.floor(p.u - p.radius));
    const x1 = Math.min(width - 1, Math.ceil(p.u + p.radius));
    const y0 = Math.max(0, Math.floor(p.v - p.radius));
    const y1 = Math.min(height - 1, Math.ceil(p.v + p.radius));
    for (let py = y0; py <= y1; py++) {
      const dy = py - p.v;
      const row = py * width;
      for (let px = x0; px <= x1; px++) {
        const idx = row + px;
        if (done[idx]) continue;
        const dx = px - p.u;
        const power = -0.5 * (p.a * dx * dx + p.c * dy * dy) - p.b * dx * dy;
        if (power > 0) continue;
        const alpha = Math.min(0.99, p.opacity * Math.exp(power));
        if (alpha < 1 / 255) continue;
        const t = T[idx]!;
        const w = alpha * t;
        accR[idx] = accR[idx]! + w * p.r;
        accG[idx] = accG[idx]! + w * p.g;
        accB[idx] = accB[idx]! + w * p.bl;
        accD[idx] = accD[idx]! + w * p.depth;
        const nt = t * (1 - alpha);
        T[idx] = nt;
        if (nt < 1e-4) done[idx] = 1;
      }
    }
  }

  const bg = options.background ?? [0, 0, 0];
  const minDepthOpacity = options.minDepthOpacity ?? 0.5;
  const rgb = new Uint8Array(n * 3);
  const depth = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = T[i]!;
    rgb[i * 3] = toByte(accR[i]! * 255 + t * bg[0]);
    rgb[i * 3 + 1] = toByte(accG[i]! * 255 + t * bg[1]);
    rgb[i * 3 + 2] = toByte(accB[i]! * 255 + t * bg[2]);
    const opacity = 1 - t;
    depth[i] = opacity >= minDepthOpacity ? accD[i]! / opacity : 0;
  }

  return {
    rgb,
    depth,
    width,
    height,
    pose,
    renderTimeMs: performance.now() - start,
  };
}

function toByte(x: number): number {
  return x <= 0 ? 0 : x >= 255 ? 255 : Math.round(x);
}

/** Scale pinhole intrinsics to a new image size (distortion is dropped). */
export function scaleIntrinsics(
  intrinsics: CameraIntrinsics,
  width: number,
  height: number,
): CameraIntrinsics {
  const sx = width / intrinsics.width;
  const sy = height / intrinsics.height;
  return {
    fx: intrinsics.fx * sx,
    fy: intrinsics.fy * sy,
    // Pixel-centre-at-integer convention: centre maps as (c + 0.5)·s - 0.5.
    cx: (intrinsics.cx + 0.5) * sx - 0.5,
    cy: (intrinsics.cy + 0.5) * sy - 0.5,
    width,
    height,
  };
}

/**
 * Area-average downsample (or nearest upsample) of an RGB image and optional
 * depth map to `width x height`. Depth averages ignore zero / non-finite
 * pixels (no reading).
 */
export function resampleImage(
  rgb: Uint8Array,
  srcW: number,
  srcH: number,
  width: number,
  height: number,
  depth?: Float32Array,
): { rgb: Uint8Array; depth?: Float32Array } {
  if (srcW === width && srcH === height) return { rgb, depth };
  const out = new Uint8Array(width * height * 3);
  const outD = depth ? new Float32Array(width * height) : undefined;
  const fx = srcW / width;
  const fy = srcH / height;
  for (let y = 0; y < height; y++) {
    const sy0 = Math.floor(y * fy);
    const sy1 = Math.max(sy0 + 1, Math.min(srcH, Math.floor((y + 1) * fy)));
    for (let x = 0; x < width; x++) {
      const sx0 = Math.floor(x * fx);
      const sx1 = Math.max(sx0 + 1, Math.min(srcW, Math.floor((x + 1) * fx)));
      let r = 0, g = 0, b = 0, cnt = 0, dSum = 0, dCnt = 0;
      for (let sy = sy0; sy < sy1; sy++) {
        for (let sx = sx0; sx < sx1; sx++) {
          const si = sy * srcW + sx;
          r += rgb[si * 3]!;
          g += rgb[si * 3 + 1]!;
          b += rgb[si * 3 + 2]!;
          cnt++;
          if (depth) {
            const d = depth[si]!;
            if (d > 0 && Number.isFinite(d)) { dSum += d; dCnt++; }
          }
        }
      }
      const di = y * width + x;
      out[di * 3] = Math.round(r / cnt);
      out[di * 3 + 1] = Math.round(g / cnt);
      out[di * 3 + 2] = Math.round(b / cnt);
      if (outD) outD[di] = dCnt > 0 ? dSum / dCnt : 0;
    }
  }
  return { rgb: out, depth: outD };
}
