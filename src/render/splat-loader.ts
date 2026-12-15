/**
 * Load Gaussian-splat maps into a SplatScene for rendering.
 *
 *  - SPZ (Niantic, MIT): version 4 (32-byte header + ZSTD streams, validated
 *    with `parseSpz` from evidence/splat.ts) and legacy versions 2-3 (gzip).
 *    Decoding follows nianticlabs/spz src/cc/load-spz.cc + splat-utils.h.
 *    Version 4 needs a Node.js build with zlib ZSTD (Node >= 22.15 / 23.8).
 *  - PLY: the standard 3DGS training output (binary_little_endian or ascii,
 *    properties x y z, f_dc_0..2, f_rest_*, opacity, scale_0..2, rot_0..3).
 *
 * Output convention (GaussianSplat):
 *  - scale: log-scale (as stored by 3DGS)
 *  - opacity: sigmoid-activated, [0,1]
 *  - rotation: unit quaternion (w,x,y,z)
 *  - shCoeffs: [dc_r, dc_g, dc_b, ...rest]. "rest" keeps the SOURCE layout
 *    (SPZ: coefficient-major / channel-minor; PLY: channel-major f_rest_*).
 *    The renderer only uses the first three (degree 0).
 *
 * Coordinates are loaded as stored. SPZ files written by the Niantic library
 * default to RUB (OpenGL: +y up, +z back) while 3DGS PLY output is RDF
 * (OpenCV: +y down, +z forward), which is what the renderer's camera expects.
 * Pass `{ convert: 'rub-to-rdf' }` for an RUB file. (Only degree-0 colour is
 * exact under this conversion; higher SH bands are not rotated.)
 */
import { gunzipSync } from 'node:zlib';
import * as zlib from 'node:zlib';
import type { AABB, GaussianSplat, SplatScene } from '../types/index.js';
import { parseSpz, SPZ_MAGIC } from '../evidence/splat.js';
import { sha256 } from '../utils/crypto.js';

export interface SplatLoadOptions {
  /** Scene id. Defaults to `spz:<sha256 prefix>` / `ply:<sha256 prefix>`. */
  readonly id?: string;
  /** Coordinate conversion applied at load. Default 'none'. */
  readonly convert?: 'none' | 'rub-to-rdf';
  /** Refuse files claiming more points than this (memory guard). Default 5,000,000. */
  readonly maxPoints?: number;
}

const SPZ_COLOR_SCALE = 0.15;
const SQRT1_2 = Math.SQRT1_2;

function dimForDegree(degree: number): number {
  switch (degree) {
    case 0: return 0;
    case 1: return 3;
    case 2: return 8;
    case 3: return 15;
    case 4: return 24;
    default: throw new Error(`SPZ: unsupported SH degree ${degree}`);
  }
}

function sigmoid(x: number): number {
  return 1 / (1 + Math.exp(-x));
}

/** Compute the axis-aligned bounding box of splat centres. */
export function computeSceneBounds(splats: readonly GaussianSplat[]): AABB {
  if (splats.length === 0) return { min: { x: 0, y: 0, z: 0 }, max: { x: 0, y: 0, z: 0 } };
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const s of splats) {
    const p = s.position;
    if (p.x < minX) minX = p.x; if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y; if (p.y > maxY) maxY = p.y;
    if (p.z < minZ) minZ = p.z; if (p.z > maxZ) maxZ = p.z;
  }
  return { min: { x: minX, y: minY, z: minZ }, max: { x: maxX, y: maxY, z: maxZ } };
}

/** Build a SplatScene from splats (computes bounds). */
export function createSplatScene(
  splats: GaussianSplat[],
  id: string,
  merkleRoot?: string,
): SplatScene {
  return {
    id,
    splats,
    count: splats.length,
    boundingBox: computeSceneBounds(splats),
    createdAt: Date.now(),
    merkleRoot,
  };
}

/** Apply a 180° rotation about X (RUB <-> RDF) to a splat. */
function rubToRdf(s: GaussianSplat): GaussianSplat {
  const q = s.rotation;
  // r = (w=0, x=1, y=0, z=0);  r * q
  return {
    ...s,
    position: { x: s.position.x, y: -s.position.y, z: -s.position.z },
    rotation: { w: -q.x, x: q.w, y: -q.z, z: q.y },
  };
}

// ============================================================
// SPZ
// ============================================================

interface PackedSpz {
  numPoints: number;
  shDegree: number;
  fractionalBits: number;
  smallestThree: boolean;
  positions: Uint8Array;
  alphas: Uint8Array;
  colors: Uint8Array;
  scales: Uint8Array;
  rotations: Uint8Array;
  sh: Uint8Array;
}

function zstdDecompress(buf: Uint8Array): Buffer {
  const fn = (zlib as unknown as { zstdDecompressSync?: (b: Uint8Array) => Buffer }).zstdDecompressSync;
  if (typeof fn !== 'function') {
    throw new Error('SPZ v4 needs zlib ZSTD support (Node.js >= 22.15 or >= 23.8)');
  }
  return fn(buf);
}

function readSpzV4(data: Buffer, maxPoints: number): PackedSpz {
  const parsed = parseSpz(data);
  if (!parsed.ok) throw new Error(`SPZ parse failed: ${parsed.reason}`);
  const { pointCount: numPoints, shDegree, fractionalBits, streamCount } = parsed.evidence;
  if (numPoints > maxPoints) throw new Error(`SPZ: ${numPoints} points exceeds maxPoints ${maxPoints}`);
  const tocOffset = data.readUInt32LE(16);
  if (tocOffset < 32) throw new Error('SPZ: TOC offset inside header');
  const tocEnd = tocOffset + streamCount * 16;
  if (tocEnd > data.length) throw new Error('SPZ: TOC past end of file');

  const shDim = dimForDegree(shDegree);
  const expected = [
    numPoints * 9, // positions (24-bit fixed point)
    numPoints, // alphas
    numPoints * 3, // colors
    numPoints * 3, // scales
    numPoints * 4, // rotations (smallest-three)
    numPoints * shDim * 3, // sh
  ];
  const nonEmpty = expected.map((size, i) => ({ size, i })).filter(e => e.size > 0);
  if (nonEmpty.length !== streamCount) {
    throw new Error(`SPZ: expected ${nonEmpty.length} streams, header says ${streamCount}`);
  }
  const buffers: Uint8Array[] = expected.map(() => new Uint8Array(0));
  let offset = tocEnd;
  for (let k = 0; k < streamCount; k++) {
    const e = tocOffset + k * 16;
    const compressed = Number(data.readBigUInt64LE(e));
    const uncompressed = Number(data.readBigUInt64LE(e + 8));
    if (offset + compressed > data.length) throw new Error('SPZ: stream extends past end of file');
    const slot = nonEmpty[k]!;
    if (uncompressed !== slot.size) {
      throw new Error(`SPZ: stream ${k} size ${uncompressed} != expected ${slot.size}`);
    }
    const out = zstdDecompress(data.subarray(offset, offset + compressed));
    // Trailing skippable extension frames decompress to nothing; take our bytes.
    if (out.length < slot.size) throw new Error(`SPZ: stream ${k} decompressed short`);
    buffers[slot.i] = new Uint8Array(out.buffer, out.byteOffset, slot.size);
    offset += compressed;
  }
  if (offset !== data.length) throw new Error('SPZ: compressed data size mismatch');
  return {
    numPoints, shDegree, fractionalBits, smallestThree: true,
    positions: buffers[0]!, alphas: buffers[1]!, colors: buffers[2]!,
    scales: buffers[3]!, rotations: buffers[4]!, sh: buffers[5]!,
  };
}

function readSpzLegacy(gz: Buffer, maxPoints: number): PackedSpz {
  const data = gunzipSync(gz);
  if (data.length < 16) throw new Error('SPZ: legacy header truncated');
  if (data.readUInt32LE(0) !== SPZ_MAGIC) throw new Error('SPZ: bad magic in legacy header');
  const version = data.readUInt32LE(4);
  if (version < 2 || version > 3) throw new Error(`SPZ: unsupported legacy version ${version}`);
  const numPoints = data.readUInt32LE(8);
  if (numPoints > maxPoints) throw new Error(`SPZ: ${numPoints} points exceeds maxPoints ${maxPoints}`);
  const shDegree = data.readUInt8(12);
  const fractionalBits = data.readUInt8(13);
  const smallestThree = version >= 3;
  const shDim = dimForDegree(shDegree);
  const sizes = [numPoints * 9, numPoints, numPoints * 3, numPoints * 3,
    numPoints * (smallestThree ? 4 : 3), numPoints * shDim * 3];
  const total = 16 + sizes.reduce((a, b) => a + b, 0);
  if (data.length < total) throw new Error('SPZ: legacy body truncated');
  const parts: Uint8Array[] = [];
  let o = 16;
  for (const sz of sizes) {
    parts.push(new Uint8Array(data.buffer, data.byteOffset + o, sz));
    o += sz;
  }
  return {
    numPoints, shDegree, fractionalBits, smallestThree,
    positions: parts[0]!, alphas: parts[1]!, colors: parts[2]!,
    scales: parts[3]!, rotations: parts[4]!, sh: parts[5]!,
  };
}

function unpackSpz(p: PackedSpz): GaussianSplat[] {
  const splats: GaussianSplat[] = new Array(p.numPoints);
  const posScale = 1 / (1 << p.fractionalBits);
  const shDim = dimForDegree(p.shDegree);
  const cMask = (1 << 9) - 1;
  for (let i = 0; i < p.numPoints; i++) {
    const pos = [0, 0, 0];
    for (let k = 0; k < 3; k++) {
      const b = (i * 3 + k) * 3;
      let fixed = p.positions[b]! | (p.positions[b + 1]! << 8) | (p.positions[b + 2]! << 16);
      if (fixed & 0x800000) fixed |= 0xff000000;
      pos[k] = (fixed | 0) * posScale;
    }
    const rot = [0, 0, 0, 0]; // x, y, z, w
    if (p.smallestThree) {
      const b = i * 4;
      let comp = (p.rotations[b]! | (p.rotations[b + 1]! << 8) | (p.rotations[b + 2]! << 16) | (p.rotations[b + 3]! << 24)) >>> 0;
      const largest = comp >>> 30;
      let sumSq = 0;
      for (let k = 3; k >= 0; k--) {
        if (k === largest) continue;
        const mag = comp & cMask;
        const neg = (comp >>> 9) & 1;
        comp = comp >>> 10;
        let v = SQRT1_2 * mag / cMask;
        if (neg) v = -v;
        rot[k] = v;
        sumSq += v * v;
      }
      rot[largest] = Math.sqrt(Math.max(0, 1 - sumSq));
    } else {
      const b = i * 3;
      const x = p.rotations[b]! / 127.5 - 1;
      const y = p.rotations[b + 1]! / 127.5 - 1;
      const z = p.rotations[b + 2]! / 127.5 - 1;
      rot[0] = x; rot[1] = y; rot[2] = z;
      rot[3] = Math.sqrt(Math.max(0, 1 - (x * x + y * y + z * z)));
    }
    const sh = new Float32Array(3 + shDim * 3);
    for (let k = 0; k < 3; k++) {
      sh[k] = (p.colors[i * 3 + k]! / 255 - 0.5) / SPZ_COLOR_SCALE;
    }
    for (let k = 0; k < shDim * 3; k++) {
      sh[3 + k] = (p.sh[i * shDim * 3 + k]! - 128) / 128;
    }
    splats[i] = {
      position: { x: pos[0]!, y: pos[1]!, z: pos[2]! },
      scale: {
        x: p.scales[i * 3]! / 16 - 10,
        y: p.scales[i * 3 + 1]! / 16 - 10,
        z: p.scales[i * 3 + 2]! / 16 - 10,
      },
      rotation: { w: rot[3]!, x: rot[0]!, y: rot[1]!, z: rot[2]! },
      // SPZ stores sigmoid(opacity)·255; GaussianSplat.opacity is sigmoid-activated.
      opacity: p.alphas[i]! / 255,
      shCoeffs: sh,
    };
  }
  return splats;
}

/** Decode an SPZ file (v4 ZSTD, or legacy v2/v3 gzip) into a SplatScene. */
export function loadSpzScene(buf: Buffer | Uint8Array, options: SplatLoadOptions = {}): SplatScene {
  const data = Buffer.isBuffer(buf) ? buf : Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength);
  const maxPoints = options.maxPoints ?? 5_000_000;
  const packed = data.length >= 2 && data[0] === 0x1f && data[1] === 0x8b
    ? readSpzLegacy(data, maxPoints)
    : readSpzV4(data, maxPoints);
  let splats = unpackSpz(packed);
  if (options.convert === 'rub-to-rdf') splats = splats.map(rubToRdf);
  const hash = sha256(data);
  return createSplatScene(splats, options.id ?? `spz:${hash.slice(0, 16)}`, hash);
}

// ============================================================
// PLY (3DGS training output)
// ============================================================

const PLY_TYPES: Record<string, { size: number; read: (d: DataView, o: number) => number }> = {
  char: { size: 1, read: (d, o) => d.getInt8(o) },
  int8: { size: 1, read: (d, o) => d.getInt8(o) },
  uchar: { size: 1, read: (d, o) => d.getUint8(o) },
  uint8: { size: 1, read: (d, o) => d.getUint8(o) },
  short: { size: 2, read: (d, o) => d.getInt16(o, true) },
  int16: { size: 2, read: (d, o) => d.getInt16(o, true) },
  ushort: { size: 2, read: (d, o) => d.getUint16(o, true) },
  uint16: { size: 2, read: (d, o) => d.getUint16(o, true) },
  int: { size: 4, read: (d, o) => d.getInt32(o, true) },
  int32: { size: 4, read: (d, o) => d.getInt32(o, true) },
  uint: { size: 4, read: (d, o) => d.getUint32(o, true) },
  uint32: { size: 4, read: (d, o) => d.getUint32(o, true) },
  float: { size: 4, read: (d, o) => d.getFloat32(o, true) },
  float32: { size: 4, read: (d, o) => d.getFloat32(o, true) },
  double: { size: 8, read: (d, o) => d.getFloat64(o, true) },
  float64: { size: 8, read: (d, o) => d.getFloat64(o, true) },
};

/** Decode a 3DGS .ply (binary_little_endian or ascii) into a SplatScene. */
export function loadPlyScene(buf: Buffer | Uint8Array, options: SplatLoadOptions = {}): SplatScene {
  const data = Buffer.isBuffer(buf) ? buf : Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength);
  const headerEnd = data.indexOf('end_header');
  if (data.subarray(0, 3).toString('latin1') !== 'ply' || headerEnd < 0) {
    throw new Error('PLY: missing ply magic or end_header');
  }
  let bodyStart = headerEnd + 'end_header'.length;
  if (data[bodyStart] === 0x0d) bodyStart++;
  if (data[bodyStart] === 0x0a) bodyStart++;
  const header = data.subarray(0, headerEnd).toString('latin1').split(/\r?\n/);

  let format = '';
  let vertexCount = -1;
  let current = '';
  let elementIndex = 0;
  const props: { name: string; type: string }[] = [];
  for (const line of header) {
    const t = line.trim().split(/\s+/);
    if (t[0] === 'format') format = t[1] ?? '';
    else if (t[0] === 'element') {
      current = t[1] ?? '';
      if (current === 'vertex') {
        // Elements are stored in header order; only a leading vertex block is supported.
        if (elementIndex > 0) throw new Error('PLY: vertex element must come first');
        vertexCount = Number(t[2]);
      }
      elementIndex++;
    } else if (t[0] === 'property' && current === 'vertex') {
      if (t[1] === 'list') throw new Error('PLY: list properties not supported in vertex element');
      props.push({ type: t[1]!, name: t[2]! });
    }
  }
  if (!(vertexCount >= 0)) throw new Error('PLY: no vertex element');
  if (vertexCount > (options.maxPoints ?? 5_000_000)) throw new Error(`PLY: ${vertexCount} points exceeds maxPoints`);

  const index = new Map<string, number>();
  props.forEach((p, i) => index.set(p.name, i));
  for (const req of ['x', 'y', 'z']) {
    if (!index.has(req)) throw new Error(`PLY: missing property ${req}`);
  }
  const restNames = props.map(p => p.name).filter(n => /^f_rest_\d+$/.test(n))
    .sort((a, b) => Number(a.slice(7)) - Number(b.slice(7)));

  const rows: Float64Array[] = [];
  if (format === 'binary_little_endian') {
    const types = props.map(p => {
      const ty = PLY_TYPES[p.type];
      if (!ty) throw new Error(`PLY: unsupported type ${p.type}`);
      return ty;
    });
    const stride = types.reduce((a, t) => a + t.size, 0);
    if (bodyStart + stride * vertexCount > data.length) throw new Error('PLY: body truncated');
    const view = new DataView(data.buffer, data.byteOffset + bodyStart, stride * vertexCount);
    for (let i = 0; i < vertexCount; i++) {
      let o = i * stride;
      const row = new Float64Array(props.length);
      for (let k = 0; k < types.length; k++) {
        row[k] = types[k]!.read(view, o);
        o += types[k]!.size;
      }
      rows.push(row);
    }
  } else if (format === 'ascii') {
    const lines = data.subarray(bodyStart).toString('latin1').split(/\r?\n/).filter(l => l.trim().length > 0);
    if (lines.length < vertexCount) throw new Error('PLY: body truncated');
    for (let i = 0; i < vertexCount; i++) {
      const parts = lines[i]!.trim().split(/\s+/).map(Number);
      rows.push(Float64Array.from(parts.slice(0, props.length)));
    }
  } else {
    throw new Error(`PLY: unsupported format ${format}`);
  }

  const get = (row: Float64Array, name: string, fallback: number): number => {
    const k = index.get(name);
    return k === undefined ? fallback : row[k]!;
  };
  const hasDC = index.has('f_dc_0');
  const hasRGB = index.has('red');
  let splats: GaussianSplat[] = rows.map(row => {
    const sh = new Float32Array(3 + restNames.length);
    if (hasDC) {
      sh[0] = get(row, 'f_dc_0', 0); sh[1] = get(row, 'f_dc_1', 0); sh[2] = get(row, 'f_dc_2', 0);
    } else if (hasRGB) {
      // Plain point-cloud colours: convert 0-255 RGB to an SH DC coefficient.
      sh[0] = (get(row, 'red', 128) / 255 - 0.5) / 0.28209479177387814;
      sh[1] = (get(row, 'green', 128) / 255 - 0.5) / 0.28209479177387814;
      sh[2] = (get(row, 'blue', 128) / 255 - 0.5) / 0.28209479177387814;
    }
    restNames.forEach((n, k) => { sh[3 + k] = get(row, n, 0); });
    const w = get(row, 'rot_0', 1), qx = get(row, 'rot_1', 0), qy = get(row, 'rot_2', 0), qz = get(row, 'rot_3', 0);
    const qn = Math.sqrt(w * w + qx * qx + qy * qy + qz * qz) || 1;
    return {
      position: { x: get(row, 'x', 0), y: get(row, 'y', 0), z: get(row, 'z', 0) },
      // 3DGS stores log-scale; default ~1 cm when absent.
      scale: { x: get(row, 'scale_0', -4.6), y: get(row, 'scale_1', -4.6), z: get(row, 'scale_2', -4.6) },
      rotation: { w: w / qn, x: qx / qn, y: qy / qn, z: qz / qn },
      // 3DGS stores pre-sigmoid opacity (logit).
      opacity: index.has('opacity') ? sigmoid(get(row, 'opacity', 0)) : 1,
      shCoeffs: sh,
    };
  });
  if (options.convert === 'rub-to-rdf') splats = splats.map(rubToRdf);
  const hash = sha256(data);
  return createSplatScene(splats, options.id ?? `ply:${hash.slice(0, 16)}`, hash);
}

/** Load a splat map by sniffing the content (SPZ v4 / legacy gzip SPZ / PLY). */
export function loadSplatScene(buf: Buffer | Uint8Array, options: SplatLoadOptions = {}): SplatScene {
  const head = Buffer.from(buf.buffer, buf.byteOffset, Math.min(4, buf.byteLength));
  if (head.length >= 3 && head.toString('latin1', 0, 3) === 'ply') return loadPlyScene(buf, options);
  return loadSpzScene(buf, options);
}
