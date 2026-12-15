/**
 * Ed25519 provenance: third-party verification with the public key only.
 *
 * The properties an insurer needs:
 *  - a receipt verifies with nothing but the robot's public key;
 *  - changing any byte / coordinate / metric makes it fail;
 *  - a different key makes it fail;
 *  - holding the public key does not let you produce a valid signature.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createPrivateKey, sign as nodeSign } from 'node:crypto';
import { generateSpatialProof, verifySpatialProofIntegrity } from '../../src/verification/index.js';
import { verifyProofChain } from '../../src/verification/proof-chain.js';
import { hashProof } from '../../src/verification/proof-chain.js';
import { signFrame, generateNonce } from '../../src/utils/crypto.js';
import { FrameCapture, type CameraDriver } from '../../src/perception/index.js';
import { FrameIntegrityChecker } from '../../src/antispoofing/index.js';
import type { CameraFrame, RenderedView, Pose, SpatialProof, CameraConfig } from '../../src/types/index.js';
import {
  canonicalJson,
  generateProvenanceKey,
  loadOrCreateProvenanceKey,
  rotateProvenanceKey,
  loadProvenanceKeyring,
  exportPublicKeyJwk,
  exportPublicKeyPem,
  exportPublicKeyring,
  toPublicKeyObject,
  signPayload,
  verifyReceipt,
  createReceipt,
  signSpatialProof,
  verifySpatialProofSignature,
  toSpatialProofReceipt,
  verifyFrameSignature,
  withFrameSignature,
  toFrameReceipt,
  signProofChainHead,
  verifySignedProofChain,
  createImageEvidenceSidecar,
  verifyImageEvidence,
  verifyReceiptText,
  type ProvenanceKey,
  type SignedReceipt,
} from '../../src/provenance/index.js';
import { main as verifyCliMain } from '../../src/provenance/verify-cli.js';

const SECRET = 'k'.repeat(48);
const POSE: Pose = { position: { x: 12.5, y: -3.25, z: 0.5 }, orientation: { w: 1, x: 0, y: 0, z: 0 }, timestamp: 1_765_000_000_000 };

function makeFrame(seed = 7, key?: ProvenanceKey): CameraFrame {
  const w = 32, h = 24;
  const rgb = new Uint8Array(w * h * 3);
  for (let i = 0; i < rgb.length; i++) rgb[i] = (i * 17 + seed * 31) % 256;
  const depth = new Float32Array(w * h);
  for (let i = 0; i < depth.length; i++) depth[i] = 1 + ((i * 7 + seed) % 40) / 10;
  const timestamp = Date.now();
  const frame: CameraFrame = {
    id: generateNonce(8), timestamp, rgb, width: w, height: h, depth, pose: POSE,
    hmac: signFrame(rgb, timestamp, seed, SECRET), sequenceNumber: seed,
  };
  return key ? withFrameSignature(frame, key) : frame;
}

function makeProof(key: ProvenanceKey | undefined, prev?: string, robotId = 'DLV-001'): SpatialProof {
  const frame = makeFrame(Math.floor(Math.random() * 1000) + 1, key);
  const render: RenderedView = { rgb: frame.rgb, depth: frame.depth!, width: frame.width, height: frame.height, pose: POSE, renderTimeMs: 2 };
  const p = generateSpatialProof(robotId, POSE, frame, render, 'merkle-root-abc', ['sib1', 'sib2'], SECRET, undefined, 'hw-attest-1', prev);
  return key ? signSpatialProof(p, key) : p;
}

/** Deep-ish clone that keeps typed arrays as copies. */
function cloneProof(p: SpatialProof): SpatialProof {
  return {
    ...p,
    claimedPose: { ...p.claimedPose, position: { ...p.claimedPose.position }, orientation: { ...p.claimedPose.orientation } },
    metrics: { ...p.metrics },
    actualFrame: { ...p.actualFrame, rgb: new Uint8Array(p.actualFrame.rgb), depth: p.actualFrame.depth ? new Float32Array(p.actualFrame.depth) : undefined },
    expectedRender: { ...p.expectedRender, rgb: new Uint8Array(p.expectedRender.rgb), depth: new Float32Array(p.expectedRender.depth) },
  };
}

let tmp: string;
beforeAll(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gs-prov-')); });
afterAll(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

describe('canonical JSON', () => {
  it('sorts keys, omits undefined, rejects non-finite numbers', () => {
    expect(canonicalJson({ b: 1, a: [true, null, 'x'], c: undefined })).toBe('{"a":[true,null,"x"],"b":1}');
    expect(() => canonicalJson({ a: NaN })).toThrow(/non-finite/);
    expect(() => canonicalJson({ a: new Uint8Array(1) })).toThrow(/plain objects/);
  });
});

describe('key management', () => {
  it('persists, reloads the same key, and never exports private material', () => {
    const dir = path.join(tmp, 'keys1');
    const k1 = loadOrCreateProvenanceKey(dir);
    const k2 = loadOrCreateProvenanceKey(dir);
    expect(k2.keyId).toBe(k1.keyId);
    expect(k1.keyId).toMatch(/^[0-9a-f]{32}$/);
    expect(fs.existsSync(path.join(dir, 'provenance-ed25519.key'))).toBe(true);
    expect(fs.existsSync(path.join(dir, 'provenance-ed25519.pub'))).toBe(true);

    const jwk = exportPublicKeyJwk(k1) as unknown as Record<string, unknown>;
    expect(jwk.d).toBeUndefined();
    expect(jwk).toMatchObject({ kty: 'OKP', crv: 'Ed25519', kid: k1.keyId });
    // Even when handed the PRIVATE key, exports contain only the public half.
    expect(exportPublicKeyPem(k1.privateKey)).toContain('BEGIN PUBLIC KEY');
    expect(exportPublicKeyPem(k1.privateKey)).not.toContain('PRIVATE');
    const privB64 = (k1.privateKey.export({ format: 'der', type: 'pkcs8' }) as Buffer).toString('base64');
    expect(JSON.stringify(k1)).not.toContain(privB64.slice(-30));
    expect(JSON.stringify(exportPublicKeyring(dir))).not.toContain(privB64.slice(-30));
  });

  it('rotation retires the old key but old receipts still verify via the keyring', () => {
    const dir = path.join(tmp, 'keys-rot');
    const oldKey = loadOrCreateProvenanceKey(dir);
    const oldReceipt = createReceipt('stamp', { hello: 'world' }, oldKey);
    const { key: newKey, retiredKeyId } = rotateProvenanceKey(dir);
    expect(retiredKeyId).toBe(oldKey.keyId);
    expect(newKey.keyId).not.toBe(oldKey.keyId);
    // private key of the retired key is gone from disk
    expect(loadOrCreateProvenanceKey(dir).keyId).toBe(newKey.keyId);
    const ring = loadProvenanceKeyring(dir);
    expect(ring.map(k => k.status).sort()).toEqual(['current', 'retired']);
    expect(verifyReceipt(oldReceipt, ring.map(k => k.publicKey)).valid).toBe(true);
    expect(verifyReceipt(oldReceipt, newKey.publicKey).valid).toBe(false);
  });

  it('concurrent first use converges on one key', () => {
    const dir = path.join(tmp, 'keys-race');
    const ids = new Set(Array.from({ length: 5 }, () => loadOrCreateProvenanceKey(dir).keyId));
    expect(ids.size).toBe(1);
  });
});

describe('spatial proof receipts (third-party verification)', () => {
  const robotKey = generateProvenanceKey();
  const otherKey = generateProvenanceKey();
  const publicPem = exportPublicKeyPem(robotKey);

  it('verifies with ONLY the public key (PEM, JWK, raw hex)', () => {
    const proof = makeProof(robotKey);
    expect(proof.provenance?.alg).toBe('Ed25519');
    expect(proof.provenance?.kid).toBe(robotKey.keyId);
    expect(verifySpatialProofSignature(proof, publicPem).valid).toBe(true);
    expect(verifySpatialProofSignature(proof, exportPublicKeyJwk(robotKey)).valid).toBe(true);
    expect(verifySpatialProofSignature(proof, robotKey.publicKeyHex).valid).toBe(true);

    // Portable receipt survives a JSON round trip (what an insurer receives)
    const receipt = JSON.parse(JSON.stringify(toSpatialProofReceipt(proof)));
    expect(verifyReceipt(receipt, publicPem)).toMatchObject({ valid: true, type: 'spatial-proof', keyId: robotKey.keyId });
  });

  it('fails when one pixel byte of the captured frame is flipped', () => {
    const proof = cloneProof(makeProof(robotKey));
    (proof.actualFrame.rgb as Uint8Array)[100] ^= 0x01;
    const r = verifySpatialProofSignature(proof, publicPem);
    expect(r.valid).toBe(false);
  });

  it('fails when a claimed-pose coordinate is changed (HMAC never covered the pose)', () => {
    const proof = makeProof(robotKey);
    const moved: SpatialProof = { ...proof, claimedPose: { ...proof.claimedPose, position: { ...proof.claimedPose.position, x: 12.6 } } };
    expect(verifySpatialProofSignature(moved, publicPem).valid).toBe(false);
    // the legacy HMAC check does not notice this change: that is the gap Ed25519 closes
    expect(verifySpatialProofIntegrity(moved, SECRET).valid).toBe(true);
  });

  it('fails when a metric, pass flag, or chain link is changed', () => {
    const proof = makeProof(robotKey);
    expect(verifySpatialProofSignature({ ...proof, metrics: { ...proof.metrics, ssim: 0.5 } }, publicPem).valid).toBe(false);
    expect(verifySpatialProofSignature({ ...proof, passed: !proof.passed }, publicPem).valid).toBe(false);
    expect(verifySpatialProofSignature({ ...proof, prevProofHash: 'f'.repeat(64) }, publicPem).valid).toBe(false);
  });

  it('fails when one byte of the detached receipt payload or signature changes', () => {
    const receipt = JSON.parse(JSON.stringify(toSpatialProofReceipt(makeProof(robotKey))));
    const r1 = JSON.parse(JSON.stringify(receipt));
    r1.payload.claimedPose.position.y += 0.001;
    expect(verifyReceipt(r1, publicPem).valid).toBe(false);
    const r2 = JSON.parse(JSON.stringify(receipt));
    r2.payload.frame.rgbSha256 = (r2.payload.frame.rgbSha256[0] === 'a' ? 'b' : 'a') + r2.payload.frame.rgbSha256.slice(1);
    expect(verifyReceipt(r2, publicPem).valid).toBe(false);
    const r3 = JSON.parse(JSON.stringify(receipt));
    const last = r3.signature.sig.slice(-1);
    r3.signature.sig = r3.signature.sig.slice(0, -1) + (last === '0' ? '1' : '0');
    expect(verifyReceipt(r3, publicPem).valid).toBe(false);
  });

  it('fails with a different public key', () => {
    const proof = makeProof(robotKey);
    const r = verifySpatialProofSignature(proof, exportPublicKeyPem(otherKey));
    expect(r.valid).toBe(false);
    expect(r.reason).toMatch(/not the supplied public key/);
    expect(verifyReceipt(toSpatialProofReceipt(proof), otherKey.publicKey).valid).toBe(false);
  });

  it('a holder of only the public key cannot produce a valid signature', () => {
    const pubOnly = toPublicKeyObject(publicPem);
    // 1. The public key cannot be used (or converted) to sign.
    expect(() => signPayload('spatial-proof', { a: 1 }, { privateKey: pubOnly, publicKey: pubOnly, publicKeyHex: robotKey.publicKeyHex, keyId: robotKey.keyId })).toThrow();
    expect(() => nodeSign(null, Buffer.from('x'), pubOnly)).toThrow();
    expect(() => createPrivateKey(publicPem)).toThrow();

    // 2. Forging: alter a genuine receipt and re-sign with the attacker's own key while
    //    claiming the robot's key id. Verification against the robot's key fails.
    const genuine = toSpatialProofReceipt(makeProof(robotKey));
    const forgedPayload = { ...genuine.payload, claimedPose: { ...genuine.payload.claimedPose, position: { x: 0, y: 0, z: 0 } } };
    const attackerSig = signPayload('spatial-proof', forgedPayload, otherKey);
    const forged: SignedReceipt = { ...genuine, payload: forgedPayload, signature: { ...attackerSig, kid: robotKey.keyId } };
    expect(verifyReceipt(forged, publicPem).valid).toBe(false);

    // 3. Reusing the robot's genuine signature on altered content fails.
    expect(verifyReceipt({ ...genuine, payload: forgedPayload }, publicPem).valid).toBe(false);

    // 4. Cross-type replay: a valid frame signature is not a valid proof signature.
    const frame = makeFrame(3, robotKey);
    expect(verifyReceipt({ ...toFrameReceipt(frame), type: 'spatial-proof' }, publicPem).valid).toBe(false);
  });

  it('keeps legacy HMAC working: unsigned proofs verify with the secret, and are reported as unsigned', () => {
    const legacy = makeProof(undefined);
    expect(legacy.provenance).toBeUndefined();
    expect(verifySpatialProofIntegrity(legacy, SECRET).valid).toBe(true);
    const r = verifySpatialProofSignature(legacy, publicPem);
    expect(r.valid).toBe(false);
    expect(r.reason).toMatch(/No Ed25519 signature/);
    // signed proofs still pass the legacy HMAC check too
    expect(verifySpatialProofIntegrity(makeProof(robotKey), SECRET).valid).toBe(true);
  });
});

describe('signed camera frames', () => {
  const key = generateProvenanceKey();

  function driver(): CameraDriver {
    let n = 0;
    return {
      type: 'simulated' as CameraDriver['type'],
      async initialize() {},
      async captureRGB() {
        n++;
        const data = new Uint8Array(16 * 12 * 3);
        for (let i = 0; i < data.length; i++) data[i] = (i * 3 + n * 11) % 256;
        return { data, width: 16, height: 12 };
      },
      async captureDepth() {
        const data = new Float32Array(16 * 12);
        for (let i = 0; i < data.length; i++) data[i] = 1 + ((i + n) % 50) / 10;
        return { data, width: 16, height: 12, minDepth: 0.2, maxDepth: 8 };
      },
      async getPose() { return POSE; },
      async shutdown() {},
    };
  }

  it('FrameCapture signs every frame with Ed25519 when given a key', async () => {
    const cap = new FrameCapture(driver(), {} as CameraConfig, SECRET, key);
    await cap.initialize();
    const frame = await cap.capture();
    expect(frame.hmac).toBeTruthy();
    expect(frame.signature?.kid).toBe(key.keyId);
    expect(verifyFrameSignature(frame, exportPublicKeyPem(key)).valid).toBe(true);
    expect(verifyReceipt(JSON.parse(JSON.stringify(toFrameReceipt(frame))), key.publicKeyHex).valid).toBe(true);

    const tampered = { ...frame, rgb: new Uint8Array(frame.rgb) };
    tampered.rgb[0] ^= 0xff;
    expect(verifyFrameSignature(tampered, key.publicKey).valid).toBe(false);
    const moved = { ...frame, pose: { ...POSE, position: { ...POSE.position, z: 9 } } };
    expect(verifyFrameSignature(moved, key.publicKey).valid).toBe(false);
  });

  it('without a key FrameCapture behaves as before (HMAC only)', async () => {
    const cap = new FrameCapture(driver(), {} as CameraConfig, SECRET);
    await cap.initialize();
    const frame = await cap.capture();
    expect(frame.hmac).toBeTruthy();
    expect(frame.signature).toBeUndefined();
  });

  it('FrameIntegrityChecker with a verify key flags tampered and stripped signatures as critical', async () => {
    const cap = new FrameCapture(driver(), {} as CameraConfig, SECRET, key);
    await cap.initialize();
    const frame = await cap.capture();
    const crit = (f: CameraFrame) => new FrameIntegrityChecker(SECRET, 30, key.publicKey).check(f)
      .threats.filter(t => t.severity === 'critical' && t.details.includes('Ed25519'));
    expect(crit(frame)).toHaveLength(0);
    expect(crit({ ...frame, signature: undefined })).toHaveLength(1);
    expect(crit({ ...frame, pose: { ...POSE, position: { x: 0, y: 0, z: 0 } } })).toHaveLength(1);
  });
});

describe('proof chains: signed links and heads', () => {
  const key = generateProvenanceKey();
  const pub = exportPublicKeyPem(key);

  function chain(n: number): SpatialProof[] {
    const out: SpatialProof[] = [];
    for (let i = 0; i < n; i++) out.push(makeProof(key, i === 0 ? undefined : hashProof(out[i - 1]!)));
    return out;
  }

  it('verifies a signed chain and head with the public key only', () => {
    const proofs = chain(4);
    const head = JSON.parse(JSON.stringify(signProofChainHead(proofs, key)));
    const r = verifySignedProofChain(proofs, pub, head);
    expect(r.valid).toBe(true);
    expect(r.headValid).toBe(true);
    expect(verifyProofChain(proofs).valid).toBe(true); // legacy structure check unchanged
  });

  it('detects a tampered proof, truncation, and a wrong key', () => {
    const proofs = chain(4);
    const head = signProofChainHead(proofs, key);
    const tampered = [...proofs];
    tampered[2] = { ...proofs[2]!, claimedPose: { ...POSE, position: { x: 99, y: 0, z: 0 } } };
    const r1 = verifySignedProofChain(tampered, pub, head);
    expect(r1.valid).toBe(false);
    expect(r1.badSignatures).toEqual([2]);

    const r2 = verifySignedProofChain(proofs.slice(0, 3), pub, head);
    expect(r2.valid).toBe(false);
    expect(r2.headValid).toBe(false);

    const r3 = verifySignedProofChain(proofs, exportPublicKeyPem(generateProvenanceKey()), head);
    expect(r3.valid).toBe(false);
    expect(r3.badSignatures).toEqual([0, 1, 2, 3]);
  });

  it('rejects unsigned (legacy) proofs in a signed-chain check', () => {
    const legacy = makeProof(undefined);
    expect(verifySignedProofChain([legacy], pub).valid).toBe(false);
  });
});

describe('image evidence sidecar (NOT C2PA)', () => {
  it('binds exact image bytes; any change fails', () => {
    const key = generateProvenanceKey();
    const frame = makeFrame(5, key);
    const image = Buffer.from('pretend-png-bytes-' + 'x'.repeat(100));
    const sidecar = createImageEvidenceSidecar(image, 'image/png', frame, key, { robotId: 'DLV-001', proofHash: 'ab'.repeat(32) });
    expect(sidecar.payload.kind).toContain('not C2PA');
    expect(verifyImageEvidence(image, sidecar, key.publicKey).valid).toBe(true);
    const changed = Buffer.from(image); changed[3] ^= 1;
    expect(verifyImageEvidence(changed, sidecar, key.publicKey).valid).toBe(false);
    expect(verifyImageEvidence(image, sidecar, generateProvenanceKey().publicKey).valid).toBe(false);
  });
});

describe('gridstamp-verify (standalone verifier)', () => {
  const key = generateProvenanceKey();

  it('verifies receipts from files with PEM, JWK and JWKS keys; exit codes 0/1/2', () => {
    const dir = path.join(tmp, 'cli');
    fs.mkdirSync(dir, { recursive: true });
    const receipt = toSpatialProofReceipt(makeProof(key));
    const receiptPath = path.join(dir, 'receipt.json');
    const pemPath = path.join(dir, 'robot.pem');
    const jwkPath = path.join(dir, 'robot.jwk.json');
    const jwksPath = path.join(dir, 'jwks.json');
    const wrongPath = path.join(dir, 'wrong.pem');
    fs.writeFileSync(receiptPath, JSON.stringify(receipt));
    fs.writeFileSync(pemPath, exportPublicKeyPem(key));
    fs.writeFileSync(jwkPath, JSON.stringify(exportPublicKeyJwk(key)));
    fs.writeFileSync(jwksPath, JSON.stringify({ keys: [exportPublicKeyJwk(generateProvenanceKey()), exportPublicKeyJwk(key)] }));
    fs.writeFileSync(wrongPath, exportPublicKeyPem(generateProvenanceKey()));

    expect(verifyReceiptText(fs.readFileSync(receiptPath, 'utf8'), fs.readFileSync(jwkPath, 'utf8'))[0]!.valid).toBe(true);
    expect(verifyReceiptText(fs.readFileSync(receiptPath, 'utf8'), fs.readFileSync(jwksPath, 'utf8'))[0]!.valid).toBe(true);

    const out: string[] = [];
    const origOut = process.stdout.write.bind(process.stdout);
    const origErr = process.stderr.write.bind(process.stderr);
    (process.stdout as any).write = (s: string) => { out.push(String(s)); return true; };
    (process.stderr as any).write = (s: string) => { out.push(String(s)); return true; };
    try {
      expect(verifyCliMain(['node', 'gridstamp-verify', receiptPath, '--key', pemPath])).toBe(0);
      expect(verifyCliMain(['node', 'gridstamp-verify', receiptPath, '--key', wrongPath])).toBe(1);
      expect(verifyCliMain(['node', 'gridstamp-verify', receiptPath])).toBe(2);
    } finally {
      (process.stdout as any).write = origOut;
      (process.stderr as any).write = origErr;
    }
    const first = JSON.parse(out[0]!);
    expect(first).toMatchObject({ valid: true, type: 'spatial-proof', summary: { robotId: 'DLV-001' } });
  });
});
