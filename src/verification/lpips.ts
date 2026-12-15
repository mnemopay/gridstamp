/**
 * LPIPS — Learned Perceptual Image Patch Similarity (Zhang et al., CVPR 2018).
 *
 * Real LPIPS runs an ONNX export of the reference network through
 * `onnxruntime-node`, which is an OPTIONAL peer dependency. GridStamp never
 * bundles or downloads the model: you export it once with
 * `scripts/export-lpips-onnx.py` and point GridStamp at it with
 * `{ modelPath }` or the GRIDSTAMP_LPIPS_ONNX environment variable.
 *
 * When the runtime or the model is not available, `computeLpips` falls back to
 * `approximateLPIPS` (a hand-written edge/texture/histogram heuristic, NOT a
 * learned metric) and reports `method: 'approx'` plus the reason. Callers must
 * never present an 'approx' value as LPIPS.
 */
import type { LpipsMethod } from '../types/index.js';
import { approximateLPIPS, rgbToGrayscale } from './spatial-proof.js';

export type { LpipsMethod };

export interface LpipsResult {
  readonly value: number;
  readonly method: LpipsMethod;
  /** Why the ONNX path was not used (only set when method === 'approx'). */
  readonly fallbackReason?: string;
}

export interface LpipsOptions {
  /** Path to an LPIPS ONNX model (see scripts/export-lpips-onnx.py). Falls back to GRIDSTAMP_LPIPS_ONNX. */
  readonly modelPath?: string;
  /** Backbone of the model at modelPath. Inferred from the file name when omitted. */
  readonly net?: 'alex' | 'squeeze' | 'vgg';
  /** Set false to skip the ONNX attempt entirely. Default true. */
  readonly useOnnx?: boolean;
}

interface OrtTensorCtor {
  new (type: 'float32', data: Float32Array, dims: readonly number[]): unknown;
}
interface OrtSession {
  run(feeds: Record<string, unknown>): Promise<Record<string, { data: ArrayLike<number> }>>;
}
interface OrtModule {
  InferenceSession: { create(path: string): Promise<OrtSession> };
  Tensor: OrtTensorCtor;
}

const sessionCache = new Map<string, Promise<{ ort: OrtModule; session: OrtSession }>>();

/** Minimum side length the AlexNet/SqueezeNet/VGG trunks accept meaningfully. */
const MIN_SIDE = 32;

function methodFor(modelPath: string, net?: LpipsOptions['net']): LpipsMethod {
  const n = net ?? (/alex/i.test(modelPath) ? 'alex' : /squeeze/i.test(modelPath) ? 'squeeze' : /vgg/i.test(modelPath) ? 'vgg' : undefined);
  if (n === 'alex') return 'onnx-alexnet';
  if (n === 'squeeze') return 'onnx-squeezenet';
  if (n === 'vgg') return 'onnx-vgg';
  return 'onnx-unknown';
}

async function loadSession(modelPath: string): Promise<{ ort: OrtModule; session: OrtSession }> {
  let cached = sessionCache.get(modelPath);
  if (!cached) {
    cached = (async () => {
      // Variable specifier: onnxruntime-node is an optional peer dependency and
      // must not be required at type-check or bundle time.
      const specifier = 'onnxruntime-node';
      const mod = (await import(specifier)) as OrtModule & { default?: OrtModule };
      const ort: OrtModule = mod.InferenceSession ? mod : (mod.default as OrtModule);
      const session = await ort.InferenceSession.create(modelPath);
      return { ort, session };
    })();
    sessionCache.set(modelPath, cached);
    cached.catch(() => sessionCache.delete(modelPath));
  }
  return cached;
}

/** RGB bytes (HWC) -> float32 NCHW in [-1, 1]. */
function toTensorData(rgb: Uint8Array, width: number, height: number): Float32Array {
  const plane = width * height;
  const out = new Float32Array(3 * plane);
  for (let i = 0; i < plane; i++) {
    out[i] = rgb[i * 3]! / 127.5 - 1;
    out[plane + i] = rgb[i * 3 + 1]! / 127.5 - 1;
    out[2 * plane + i] = rgb[i * 3 + 2]! / 127.5 - 1;
  }
  return out;
}

/**
 * Run real LPIPS through onnxruntime-node. Throws when the runtime or model is
 * unavailable — use `computeLpips` for the fall-back-and-label behaviour.
 */
export async function onnxLpips(
  rgbA: Uint8Array,
  rgbB: Uint8Array,
  width: number,
  height: number,
  options: LpipsOptions = {},
): Promise<LpipsResult> {
  const modelPath = options.modelPath ?? process.env['GRIDSTAMP_LPIPS_ONNX'];
  if (!modelPath) throw new Error('no LPIPS model configured (modelPath / GRIDSTAMP_LPIPS_ONNX)');
  if (rgbA.length !== width * height * 3 || rgbB.length !== width * height * 3) {
    throw new Error('Image dimensions must match for LPIPS');
  }
  if (width < MIN_SIDE || height < MIN_SIDE) throw new Error(`image smaller than ${MIN_SIDE}px`);
  const { ort, session } = await loadSession(modelPath);
  const dims = [1, 3, height, width] as const;
  const out = await session.run({
    in0: new ort.Tensor('float32', toTensorData(rgbA, width, height), dims),
    in1: new ort.Tensor('float32', toTensorData(rgbB, width, height), dims),
  });
  const tensor = out['distance'] ?? Object.values(out)[0];
  const value = tensor ? Number(tensor.data[0]) : NaN;
  if (!Number.isFinite(value)) throw new Error('LPIPS model returned a non-finite distance');
  return { value, method: methodFor(modelPath, options.net) };
}

/**
 * LPIPS distance between two RGB images (lower = more similar).
 * Uses the ONNX model when configured and loadable, otherwise the labelled
 * approximation.
 */
export async function computeLpips(
  rgbA: Uint8Array,
  rgbB: Uint8Array,
  width: number,
  height: number,
  options: LpipsOptions = {},
): Promise<LpipsResult> {
  let fallbackReason = 'ONNX disabled';
  if (options.useOnnx !== false) {
    try {
      return await onnxLpips(rgbA, rgbB, width, height, options);
    } catch (err) {
      fallbackReason = err instanceof Error ? err.message : String(err);
    }
  }
  const value = approximateLPIPS(
    rgbToGrayscale(rgbA, width, height),
    rgbToGrayscale(rgbB, width, height),
    width,
    height,
  );
  return { value, method: 'approx', fallbackReason };
}
