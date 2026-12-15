/**
 * LPIPS method labelling + optional real-LPIPS path.
 *
 * The ONNX tests run only when onnxruntime-node is installed AND
 * GRIDSTAMP_LPIPS_ONNX points at a model exported with
 * scripts/export-lpips-onnx.py. Otherwise they are skipped (reported as skipped,
 * never silently passed with the approximation).
 */
import { describe, it, expect } from 'vitest';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { computeLpips, onnxLpips } from '../../src/verification/lpips.js';
import { approximateLPIPS, rgbToGrayscale } from '../../src/verification/spatial-proof.js';
import { verifyAgainstReferenceMap } from '../../src/verification/reference-verify.js';
import { buildRoomScene, captureFrame, poseAt, TEST_INTRINSICS } from '../helpers/synthetic-scene.js';

const W = 160, H = 120;
function mk(fn: (x: number, y: number, c: number) => number): Uint8Array {
  const a = new Uint8Array(W * H * 3);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) for (let c = 0; c < 3; c++) a[(y * W + x) * 3 + c] = fn(x, y, c);
  return a;
}
const A = mk((x, y, c) => (x * 7 + y * 13 + c * 50) % 256);
const B = mk((x, y, c) => (x * 5 + y * 11 + c * 80 + 30) % 256);

const MODEL = process.env['GRIDSTAMP_LPIPS_ONNX'];
let hasOrt = false;
try {
  createRequire(import.meta.url).resolve('onnxruntime-node');
  hasOrt = true;
} catch { /* optional peer dependency not installed */ }
const onnxReady = hasOrt && !!MODEL && existsSync(MODEL);

describe('computeLpips fallback', () => {
  it('labels the approximation and says why ONNX was not used', async () => {
    const r = await computeLpips(A, B, W, H, { modelPath: 'definitely/missing/lpips-alex.onnx' });
    expect(r.method).toBe('approx');
    expect(r.fallbackReason).toBeTruthy();
    expect(r.value).toBeCloseTo(approximateLPIPS(rgbToGrayscale(A, W, H), rgbToGrayscale(B, W, H), W, H), 12);
  });

  it('useOnnx: false never attempts ONNX', async () => {
    const r = await computeLpips(A, B, W, H, { useOnnx: false });
    expect(r).toMatchObject({ method: 'approx', fallbackReason: 'ONNX disabled' });
  });

  it('onnxLpips throws instead of falling back', async () => {
    await expect(onnxLpips(A, B, W, H, { modelPath: 'definitely/missing.onnx' })).rejects.toThrow();
  });

  it('proofs record which LPIPS ran (approx when no model is configured)', async () => {
    const room = buildRoomScene(1);
    const pose = poseAt(0.3, 0, 0.5);
    const frame = captureFrame(room, pose, 'x'.repeat(32), 5);
    const proof = await verifyAgainstReferenceMap({
      robotId: 'r', claimedPose: pose, frame, referenceMap: room, intrinsics: TEST_INTRINSICS,
      hmacSecret: 'x'.repeat(32), lpips: { modelPath: 'definitely/missing.onnx' },
    });
    expect(proof.metrics.lpipsMethod).toBe('approx');
  });
});

describe.skipIf(!onnxReady)('real LPIPS via onnxruntime-node (GRIDSTAMP_LPIPS_ONNX)', () => {
  it('matches the PyTorch reference on a fixed pair (0.185869 for lpips 0.1.4 alex)', async () => {
    const r = await onnxLpips(A, B, W, H, { modelPath: MODEL });
    expect(r.method).toBe('onnx-alexnet');
    expect(r.value).toBeCloseTo(0.18586872518062592, 4);
    expect((await onnxLpips(A, A, W, H, { modelPath: MODEL })).value).toBeCloseTo(0, 6);
  });

  it('discriminates true pose vs wrong pose vs wrong scene with real LPIPS', async () => {
    const secret = 'y'.repeat(32);
    const room = buildRoomScene(1);
    const other = buildRoomScene(2);
    const poseA = poseAt(0.3, 0, 0.5);
    const frame = captureFrame(room, poseA, secret, 11);
    const run = (claimed: typeof poseA, f = frame) => verifyAgainstReferenceMap({
      robotId: 'r', claimedPose: claimed, frame: f, referenceMap: room, intrinsics: TEST_INTRINSICS,
      hmacSecret: secret, lpips: { modelPath: MODEL },
    });
    const ok = await run(poseA);
    const moved = await run(poseAt(2.3, 0, 0.5));
    const rotated = await run(poseAt(0.3, 0, 0.5, 30));
    const foreign = await run(poseA, captureFrame(other, poseA, secret, 12));
    for (const [label, p] of [['true pose', ok], ['+2 m', moved], ['yaw 30', rotated], ['other scene', foreign]] as const) {
      console.log(`[onnx ${label}] passed=${p.passed} ssim=${p.metrics.ssim.toFixed(3)} lpips=${p.metrics.lpips.toFixed(3)} depthMAE=${p.metrics.depthMAE.toFixed(3)} composite=${p.metrics.composite.toFixed(3)}`);
      expect(p.metrics.lpipsMethod).toBe('onnx-alexnet');
    }
    expect(ok.passed).toBe(true);
    expect(moved.passed).toBe(false);
    expect(rotated.passed).toBe(false);
    expect(foreign.passed).toBe(false);
    expect(ok.metrics.lpips).toBeLessThan(moved.metrics.lpips);
    expect(ok.metrics.lpips).toBeLessThan(foreign.metrics.lpips);
  });
});
