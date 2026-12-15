import { describe, it, expect } from 'vitest';
import { zstdCompressSync, gzipSync } from 'node:zlib';
import * as zlib from 'node:zlib';
import {
  renderSplatScene,
  projectSplats,
  scaleIntrinsics,
  resampleImage,
  splatBaseColor,
} from '../../src/render/splat-renderer.js';
import {
  createSplatScene,
  loadSpzScene,
  loadPlyScene,
  loadSplatScene,
} from '../../src/render/splat-loader.js';
import { SPZ_MAGIC } from '../../src/evidence/splat.js';
import type { CameraIntrinsics, Pose } from '../../src/types/index.js';
import { makeSplat } from '../helpers/synthetic-scene.js';

const INTR: CameraIntrinsics = { fx: 100, fy: 100, cx: 40, cy: 30, width: 80, height: 60 };
const IDENTITY: Pose = { position: { x: 0, y: 0, z: 0 }, orientation: { w: 1, x: 0, y: 0, z: 0 }, timestamp: 0 };

function px(view: { rgb: Uint8Array; width: number }, x: number, y: number): [number, number, number] {
  const i = (y * view.width + x) * 3;
  return [view.rgb[i]!, view.rgb[i + 1]!, view.rgb[i + 2]!];
}

describe('renderSplatScene — single Gaussian', () => {
  it('lands at the projected pixel with the expected colour and depth', () => {
    // Point at camera-frame (0.5, -0.3, 5): u = 100*0.5/5 + 40 = 50, v = 100*-0.3/5 + 30 = 24
    const scene = createSplatScene([makeSplat([0.5, -0.3, 5], [1, 0, 0], [0.05, 0.05, 0.05], 0.99)], 's1');
    const view = renderSplatScene(scene, INTR, IDENTITY);
    expect(view.width).toBe(80);
    expect(view.height).toBe(60);

    // Brightest pixel is exactly the projected one
    let best = -1, bx = -1, by = -1;
    for (let y = 0; y < 60; y++) for (let x = 0; x < 80; x++) {
      const r = px(view, x, y)[0];
      if (r > best) { best = r; bx = x; by = y; }
    }
    expect([bx, by]).toEqual([50, 24]);
    // Colour at the centre: alpha capped at 0.99 -> 0.99 * 255 red, no green/blue
    expect(px(view, 50, 24)).toEqual([252, 0, 0]);
    expect(view.depth[24 * 80 + 50]).toBeCloseTo(5, 5);
    // Far from the splat: background, no depth
    expect(px(view, 5, 5)).toEqual([0, 0, 0]);
    expect(view.depth[5 * 80 + 5]).toBe(0);
  });

  it('follows the pose: the same point moves when the camera moves', () => {
    const scene = createSplatScene([makeSplat([0, 0, 5], [0, 1, 0], [0.05, 0.05, 0.05], 0.99)], 's2');
    // Camera moved +1 m in x -> point is 1 m to the camera's left: u = 100*-1/5 + 40 = 20
    const moved: Pose = { ...IDENTITY, position: { x: 1, y: 0, z: 0 } };
    const p = projectSplats(scene, INTR, moved);
    expect(p).toHaveLength(1);
    expect(p[0]!.u).toBeCloseTo(20, 6);
    expect(p[0]!.v).toBeCloseTo(30, 6);
    // Camera yawed 90° about +y: the point is now beside the camera, outside the view
    const s = Math.SQRT1_2;
    const yawed: Pose = { ...IDENTITY, orientation: { w: s, x: 0, y: s, z: 0 } };
    expect(renderSplatScene(scene, INTR, yawed).rgb.some(v => v > 0)).toBe(false);
  });

  it('culls Gaussians behind the camera', () => {
    const scene = createSplatScene([makeSplat([0, 0, -5], [1, 1, 1], [0.5, 0.5, 0.5], 0.99)], 's3');
    expect(projectSplats(scene, INTR, IDENTITY)).toHaveLength(0);
  });

  it('projected footprint matches the 3D scale (sigma_px = f * sigma / z)', () => {
    const scene = createSplatScene([makeSplat([0, 0, 4], [1, 1, 1], [0.2, 0.2, 0.2], 0.99)], 's4');
    const [p] = projectSplats(scene, INTR, IDENTITY);
    // sigma_px = 100 * 0.2 / 4 = 5 -> variance 25 (+0.3 low-pass); conic a = 1/25.3
    expect(p!.a).toBeCloseTo(1 / 25.3, 6);
    expect(p!.c).toBeCloseTo(1 / 25.3, 6);
    expect(p!.b).toBeCloseTo(0, 9);
  });
});

describe('renderSplatScene — occlusion order', () => {
  it('composites front to back regardless of input order', () => {
    const near = makeSplat([0, 0, 2], [1, 0, 0], [0.3, 0.3, 0.05], 0.99); // red, in front
    const far = makeSplat([0, 0, 6], [0, 0, 1], [1.0, 1.0, 0.05], 0.99); // blue, behind
    for (const order of [[near, far], [far, near]]) {
      const view = renderSplatScene(createSplatScene(order, 'occ'), INTR, IDENTITY);
      const [r, g, b] = px(view, 40, 30);
      expect(r).toBeGreaterThan(245);
      expect(b).toBeLessThan(5);
      expect(g).toBe(0);
      expect(view.depth[30 * 80 + 40]).toBeCloseTo(2, 1);
    }
    // Looking from the other side (camera at z=8 facing -z), blue is in front
    const behind: Pose = { position: { x: 0, y: 0, z: 8 }, orientation: { w: 0, x: 0, y: 1, z: 0 }, timestamp: 0 };
    const view = renderSplatScene(createSplatScene([near, far], 'occ2'), INTR, behind);
    const [r, , b] = px(view, 40, 30);
    expect(b).toBeGreaterThan(245);
    expect(r).toBeLessThan(5);
  });

  it('semi-transparent front splat blends with the one behind', () => {
    const front = makeSplat([0, 0, 2], [1, 0, 0], [0.3, 0.3, 0.05], 0.5);
    const back = makeSplat([0, 0, 6], [0, 0, 1], [1.0, 1.0, 0.05], 0.99);
    const view = renderSplatScene(createSplatScene([back, front], 'blend'), INTR, IDENTITY);
    const [r, , b] = px(view, 40, 30);
    expect(r).toBeCloseTo(128, -1); // 0.5 * 255
    expect(b).toBeCloseTo(126, -1); // 0.5 * 0.99 * 255
  });
});

describe('helpers', () => {
  it('splatBaseColor inverts rgbToShDC', () => {
    const c = splatBaseColor(makeSplat([0, 0, 0], [0.2, 0.5, 0.9], [1, 1, 1]));
    expect(c[0]).toBeCloseTo(0.2, 6);
    expect(c[1]).toBeCloseTo(0.5, 6);
    expect(c[2]).toBeCloseTo(0.9, 6);
  });

  it('scaleIntrinsics keeps the principal point consistent', () => {
    const s = scaleIntrinsics({ fx: 600, fy: 600, cx: 319.5, cy: 239.5, width: 640, height: 480 }, 160, 120);
    expect(s.fx).toBe(150);
    expect(s.cx).toBeCloseTo(79.5, 9);
    expect(s.cy).toBeCloseTo(59.5, 9);
  });

  it('resampleImage area-averages RGB and ignores zero depth', () => {
    const rgb = new Uint8Array([0, 0, 0, 100, 100, 100, 200, 200, 200, 100, 100, 100]);
    const depth = new Float32Array([1, 0, 3, 0]);
    const out = resampleImage(rgb, 2, 2, 1, 1, depth);
    expect(Array.from(out.rgb)).toEqual([100, 100, 100]);
    expect(out.depth![0]).toBeCloseTo(2, 6);
  });
});

// ------------------------------------------------------------------
// Loaders
// ------------------------------------------------------------------

/** Encode splats as SPZ streams following nianticlabs/spz save path. */
function packSpzStreams(points: { pos: number[]; alpha: number; rgb: number[]; logScale: number[]; quatXYZW: number[] }[], fractionalBits: number) {
  const n = points.length;
  const positions = new Uint8Array(n * 9);
  const alphas = new Uint8Array(n);
  const colors = new Uint8Array(n * 3);
  const scales = new Uint8Array(n * 3);
  const rotations = new Uint8Array(n * 4);
  points.forEach((p, i) => {
    for (let k = 0; k < 3; k++) {
      const fixed = Math.round(p.pos[k]! * (1 << fractionalBits));
      const b = (i * 3 + k) * 3;
      positions[b] = fixed & 0xff; positions[b + 1] = (fixed >> 8) & 0xff; positions[b + 2] = (fixed >> 16) & 0xff;
      colors[i * 3 + k] = Math.round(((p.rgb[k]! - 0.5) / 0.28209479177387814) * 0.15 * 255 + 127.5);
      scales[i * 3 + k] = Math.round((p.logScale[k]! + 10) * 16);
    }
    alphas[i] = Math.round(p.alpha * 255);
    // smallest-three: largest component index in top 2 bits; others 9-bit magnitude + sign
    const q = p.quatXYZW;
    let largest = 0;
    for (let k = 1; k < 4; k++) if (Math.abs(q[k]!) > Math.abs(q[largest]!)) largest = k;
    const sign = q[largest]! < 0 ? -1 : 1;
    let comp = largest;
    for (let k = 0; k < 4; k++) {
      if (k === largest) continue;
      const v = q[k]! * sign;
      const mag = Math.round(((1 << 9) - 1) * (Math.abs(v) / Math.SQRT1_2));
      comp = (comp << 10) | ((v < 0 ? 1 : 0) << 9) | mag;
    }
    rotations[i * 4] = comp & 0xff; rotations[i * 4 + 1] = (comp >>> 8) & 0xff;
    rotations[i * 4 + 2] = (comp >>> 16) & 0xff; rotations[i * 4 + 3] = (comp >>> 24) & 0xff;
  });
  return [positions, alphas, colors, scales, rotations];
}

const SPZ_POINTS = [
  { pos: [1.25, -0.5, 4], alpha: 0.8, rgb: [0.9, 0.2, 0.1], logScale: [-2, -2.5, -3], quatXYZW: [0, 0, 0, 1] },
  { pos: [-2, 0.75, 7.5], alpha: 0.5, rgb: [0.1, 0.6, 0.3], logScale: [-1, -1, -4], quatXYZW: [0, Math.SQRT1_2, 0, Math.SQRT1_2] },
];

function checkSpzPoints(scene: ReturnType<typeof loadSpzScene>) {
  expect(scene.count).toBe(2);
  const [a, b] = scene.splats;
  expect(a!.position.x).toBeCloseTo(1.25, 3);
  expect(a!.position.y).toBeCloseTo(-0.5, 3);
  expect(a!.position.z).toBeCloseTo(4, 3);
  expect(b!.position.x).toBeCloseTo(-2, 3);
  expect(a!.opacity).toBeCloseTo(0.8, 2);
  expect(a!.scale.x).toBeCloseTo(-2, 1);
  expect(a!.scale.z).toBeCloseTo(-3, 1);
  expect(a!.rotation.w).toBeCloseTo(1, 3);
  expect(b!.rotation.y).toBeCloseTo(Math.SQRT1_2, 2);
  expect(b!.rotation.w).toBeCloseTo(Math.SQRT1_2, 2);
  const col = splatBaseColor(a!);
  expect(col[0]).toBeCloseTo(0.9, 1);
  expect(col[1]).toBeCloseTo(0.2, 1);
}

const hasZstd = typeof (zlib as unknown as { zstdCompressSync?: unknown }).zstdCompressSync === 'function';

describe('loadSpzScene', () => {
  it.skipIf(!hasZstd)('decodes an SPZ v4 (ZSTD) file', () => {
    const streams = packSpzStreams(SPZ_POINTS, 12);
    const compressed = streams.map(s => zstdCompressSync(s));
    const header = Buffer.alloc(32);
    header.writeUInt32LE(SPZ_MAGIC, 0);
    header.writeUInt32LE(4, 4);
    header.writeUInt32LE(SPZ_POINTS.length, 8);
    header.writeUInt8(0, 12); // shDegree
    header.writeUInt8(12, 13);
    header.writeUInt8(0, 14);
    header.writeUInt8(compressed.length, 15);
    header.writeUInt32LE(32, 16);
    const toc = Buffer.alloc(16 * compressed.length);
    compressed.forEach((c, i) => {
      toc.writeBigUInt64LE(BigInt(c.length), i * 16);
      toc.writeBigUInt64LE(BigInt(streams[i]!.length), i * 16 + 8);
    });
    const file = Buffer.concat([header, toc, ...compressed]);
    const scene = loadSpzScene(file);
    checkSpzPoints(scene);
    expect(scene.merkleRoot).toMatch(/^[0-9a-f]{64}$/);
    expect(loadSplatScene(file).count).toBe(2);
  });

  it('decodes a legacy SPZ v3 (gzip) file', () => {
    const streams = packSpzStreams(SPZ_POINTS, 12);
    const header = Buffer.alloc(16);
    header.writeUInt32LE(SPZ_MAGIC, 0);
    header.writeUInt32LE(3, 4);
    header.writeUInt32LE(SPZ_POINTS.length, 8);
    header.writeUInt8(0, 12);
    header.writeUInt8(12, 13);
    const file = gzipSync(Buffer.concat([header, ...streams]));
    checkSpzPoints(loadSpzScene(file));
  });

  it('rub-to-rdf flips y and z', () => {
    const streams = packSpzStreams(SPZ_POINTS, 12);
    const header = Buffer.alloc(16);
    header.writeUInt32LE(SPZ_MAGIC, 0);
    header.writeUInt32LE(3, 4);
    header.writeUInt32LE(SPZ_POINTS.length, 8);
    header.writeUInt8(12, 13);
    const scene = loadSpzScene(gzipSync(Buffer.concat([header, ...streams])), { convert: 'rub-to-rdf' });
    expect(scene.splats[0]!.position.y).toBeCloseTo(0.5, 3);
    expect(scene.splats[0]!.position.z).toBeCloseTo(-4, 3);
  });

  it('rejects malformed input', () => {
    expect(() => loadSpzScene(Buffer.alloc(8))).toThrow(/SPZ/);
  });
});

describe('loadPlyScene', () => {
  it('decodes a binary 3DGS PLY (logit opacity, log scale, wxyz rotation)', () => {
    const props = ['x', 'y', 'z', 'nx', 'ny', 'nz', 'f_dc_0', 'f_dc_1', 'f_dc_2', 'opacity', 'scale_0', 'scale_1', 'scale_2', 'rot_0', 'rot_1', 'rot_2', 'rot_3'];
    const header = `ply\nformat binary_little_endian 1.0\nelement vertex 1\n${props.map(p => `property float ${p}`).join('\n')}\nend_header\n`;
    const body = Buffer.alloc(props.length * 4);
    const vals = [1, 2, 3, 0, 0, 0, 1.0, -1.0, 0.5, 0 /* logit 0 -> 0.5 */, -2, -3, -4, 2, 0, 0, 0 /* unnormalised */];
    vals.forEach((v, i) => body.writeFloatLE(v, i * 4));
    const scene = loadPlyScene(Buffer.concat([Buffer.from(header, 'latin1'), body]));
    const s = scene.splats[0]!;
    expect(s.position).toEqual({ x: 1, y: 2, z: 3 });
    expect(s.opacity).toBeCloseTo(0.5, 6);
    expect(s.scale.y).toBeCloseTo(-3, 6);
    expect(s.rotation.w).toBeCloseTo(1, 6);
    expect(s.shCoeffs[0]).toBeCloseTo(1, 6);
    expect(scene.boundingBox.max).toEqual({ x: 1, y: 2, z: 3 });
  });

  it('decodes an ascii PLY', () => {
    const ply = 'ply\nformat ascii 1.0\nelement vertex 2\nproperty float x\nproperty float y\nproperty float z\nproperty float opacity\nend_header\n0 0 1 10\n1 1 2 -10\n';
    const scene = loadSplatScene(Buffer.from(ply));
    expect(scene.count).toBe(2);
    expect(scene.splats[0]!.opacity).toBeGreaterThan(0.99);
    expect(scene.splats[1]!.opacity).toBeLessThan(0.01);
  });
});
