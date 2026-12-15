/**
 * C2PA round trip: embed a manifest in an exported frame and read it back.
 *
 * Needs the optional peer dependency @contentauth/c2pa-node (native binary).
 * If it cannot load on this machine the C2PA cases are SKIPPED with the reason
 * printed; the rest of GridStamp does not depend on it.
 *
 * Fixtures in tests/fixtures/c2pa are TEST-ONLY certificates
 * (scripts/gen-c2pa-test-cert.sh); signer.key is public on purpose.
 */
import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CameraFrame } from '../../src/types/index.js';
import {
  c2paStatus,
  exportFrameWithC2pa,
  readC2paManifest,
  encodeFrameImage,
  generateProvenanceKey,
  withFrameSignature,
  GRIDSTAMP_ASSERTION_LABEL,
  type C2paSigningConfig,
} from '../../src/provenance/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixtures = path.join(here, '..', 'fixtures', 'c2pa');
const signing: C2paSigningConfig = {
  certificateChainPem: fs.readFileSync(path.join(fixtures, 'chain.pem')),
  privateKeyPem: fs.readFileSync(path.join(fixtures, 'signer.key')),
  alg: 'ed25519',
};
const rootPem = fs.readFileSync(path.join(fixtures, 'root.pem'), 'utf8');

const status = await c2paStatus();
if (!status.available) {
  // Visible in the test output so a skip is never silent.
  console.warn(`[c2pa.test] SKIPPING C2PA round-trip: ${status.reason}`);
}

function frame(): CameraFrame {
  const w = 24, h = 16;
  const rgb = new Uint8Array(w * h * 3);
  for (let i = 0; i < rgb.length; i++) rgb[i] = (i * 29) % 256;
  return withFrameSignature({
    id: 'frame-c2pa-1',
    timestamp: Date.UTC(2026, 11, 14, 12, 0, 0),
    rgb, width: w, height: h, sequenceNumber: 42,
    pose: { position: { x: 1.5, y: 2.5, z: 0 }, orientation: { w: 1, x: 0, y: 0, z: 0 }, timestamp: Date.UTC(2026, 11, 14, 12, 0, 0) },
  }, generateProvenanceKey());
}

describe('frame image encoding', () => {
  it('encodes a raw RGB frame as PNG and JPEG', async () => {
    const f = frame();
    const png = await encodeFrameImage(f, 'image/png');
    const jpg = await encodeFrameImage(f, 'image/jpeg');
    expect(png.subarray(1, 4).toString('ascii')).toBe('PNG');
    expect(jpg[0]).toBe(0xff);
    expect(jpg[1]).toBe(0xd8);
  });
});

describe.skipIf(!status.available)('C2PA content credentials (@contentauth/c2pa-node)', () => {
  for (const mimeType of ['image/png', 'image/jpeg'] as const) {
    it(`embeds and reads back a GridStamp manifest (${mimeType})`, async () => {
      const f = frame();
      const proofHash = 'cd'.repeat(32);
      const out = await exportFrameWithC2pa(f, { robotId: 'DLV-001', signing, mimeType, proofHash });
      const read = await readC2paManifest(out.image, mimeType);
      expect(read).not.toBeNull();
      // Crypto + hash bindings valid; the only notice is that the TEST cert is not on a trust list.
      expect(read!.validationState).toBe('Valid');
      expect(read!.validationStatus.map(s => s.code)).toEqual(['signingCredential.untrusted']);
      expect(read!.gridstamp).toMatchObject({
        robotId: 'DLV-001',
        captureTime: '2026-12-14T12:00:00.000Z',
        proofHash,
        frameId: 'frame-c2pa-1',
        sequenceNumber: 42,
        gridstampKeyId: f.signature!.kid,
        claimedPose: { position: { x: 1.5, y: 2.5, z: 0 } },
      });
      expect(read!.signatureInfo).toMatchObject({ alg: 'Ed25519' });
      const store = read!.manifestStore as any;
      const labels = store.manifests[store.active_manifest].assertions.map((a: any) => a.label);
      expect(labels).toContain(GRIDSTAMP_ASSERTION_LABEL);
    });
  }

  it('reports Trusted when the test root is supplied as a trust anchor', async () => {
    const out = await exportFrameWithC2pa(frame(), { robotId: 'DLV-001', signing });
    const read = await readC2paManifest(out.image, 'image/png', { trustAnchorsPem: rootPem });
    expect(read!.validationState).toBe('Trusted');
  });

  it('reports Invalid when the signed image is modified', async () => {
    const out = await exportFrameWithC2pa(frame(), { robotId: 'DLV-001', signing, mimeType: 'image/jpeg' });
    const tampered = Buffer.from(out.image);
    tampered[tampered.length - 10] ^= 0xff; // inside the JPEG scan data, after the manifest
    const read = await readC2paManifest(tampered, 'image/jpeg');
    expect(read!.validationState).toBe('Invalid');
    expect(read!.validationStatus.map(s => s.code)).toContain('assertion.dataHash.mismatch');
  });

  it('returns null for an image with no manifest', async () => {
    const plain = await encodeFrameImage(frame(), 'image/png');
    expect(await readC2paManifest(plain, 'image/png')).toBeNull();
  });
});
