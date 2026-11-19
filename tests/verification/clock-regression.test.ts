import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  ProofChain,
  generateSpatialProof,
  verifySpatialProofIntegrity,
  hashProof,
} from '../../src/verification/index.js';
import { nextProofTimestamp } from '../../src/verification/spatial-proof.js';
import { signFrame, generateNonce } from '../../src/utils/crypto.js';
import type { CameraFrame, RenderedView, Pose, SpatialProof } from '../../src/types/index.js';

const SECRET = 'b'.repeat(32);
const POSE: Pose = { position: { x: 1, y: 2, z: 0 }, orientation: { w: 1, x: 0, y: 0, z: 0 }, timestamp: 0 };

function frame(): CameraFrame {
  const rgb = new Uint8Array(32 * 32 * 3).map((_, i) => (i * 17) % 256);
  const ts = 1;
  return { id: generateNonce(8), timestamp: ts, rgb, width: 32, height: 32, depth: new Float32Array(32 * 32).fill(2), pose: POSE, hmac: signFrame(rgb, ts, 1, SECRET), sequenceNumber: 1 };
}
function proof(prev?: string): SpatialProof {
  const f = frame();
  const render: RenderedView = { rgb: f.rgb, depth: f.depth!, width: 32, height: 32, pose: POSE, renderTimeMs: 1 };
  return generateSpatialProof('robot-1', POSE, f, render, 'root', [], SECRET, undefined, undefined, prev);
}

describe('wall-clock steps backwards (NTP / OS time sync)', () => {
  afterEach(() => vi.restoreAllMocks());

  it('CONTROL: a chain whose timestamps go backwards fails verification (what a raw Date.now() produced)', () => {
    const a = proof();
    const b = { ...proof(hashProof(a)), timestamp: a.timestamp - 5 };
    const chain = new ProofChain([a], { skipValidate: true });
    chain.append({ ...b, prevProofHash: hashProof(a) });
    expect(chain.verify().valid).toBe(false);
  });

  it('a 5 ms backward clock step between two proofs no longer breaks the chain', () => {
    const base = Date.now() + 10_000; // ahead of any timestamp issued earlier in this process
    const now = vi.spyOn(Date, 'now');
    now.mockReturnValue(base);
    const a = proof();
    now.mockReturnValue(base - 5); // the OS corrected the clock backwards by 5 ms
    const b = proof(hashProof(a));
    expect(b.timestamp).toBeGreaterThanOrEqual(a.timestamp);
    const chain = new ProofChain();
    chain.append(a);
    chain.append(b);
    expect(chain.verify().valid).toBe(true);
    // Verified right away on the same (corrected) clock: within the skew tolerance, and the signature still holds.
    expect(verifySpatialProofIntegrity(b, SECRET)).toEqual({ valid: true });
  });

  it('timestamps are non-decreasing across any clock sequence', () => {
    const base = Date.now() + 20_000;
    const seq = [0, 3, -2, -10, 7, 7, -1, 50].map((d) => base + d);
    const out = seq.map((t) => nextProofTimestamp(t));
    for (let i = 1; i < out.length; i++) expect(out[i]).toBeGreaterThanOrEqual(out[i - 1]!);
    expect(out[out.length - 1]).toBe(base + 50);
  });

  it('a proof further in the future than the tolerance is still rejected', () => {
    const p = proof();
    const future = { ...p, timestamp: Date.now() + 5_000 };
    expect(verifySpatialProofIntegrity(future, SECRET).valid).toBe(false);
    expect(verifySpatialProofIntegrity(future, SECRET).reason).toMatch(/future/);
    // ...unless the caller allows that much skew (signature is checked next, and fails because the timestamp was edited).
    expect(verifySpatialProofIntegrity(future, SECRET, 300_000, 10_000).reason).toMatch(/HMAC/);
  });
});
