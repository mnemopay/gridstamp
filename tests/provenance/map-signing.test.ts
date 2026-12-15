/**
 * Ed25519 signatures must cover the map-verification fields added in 2.0:
 * verification, metrics.lpipsMethod, referenceMapId, verificationNote and the
 * expected render (pixel/depth digests + pose). A no_reference_map proof is
 * signed and verifies as authentic-but-failed.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { verifyAgainstReferenceMap } from '../../src/verification/reference-verify.js';
import type { CameraFrame, Pose, SpatialProof, SplatScene } from '../../src/types/index.js';
import {
  generateProvenanceKey,
  exportPublicKeyPem,
  signSpatialProof,
  verifySpatialProofSignature,
  toSpatialProofReceipt,
  verifyReceipt,
} from '../../src/provenance/index.js';
import { buildRoomScene, captureFrame, poseAt, TEST_INTRINSICS } from '../helpers/synthetic-scene.js';

const SECRET = 'map-signing-test-secret-0123456789abcdef';
const key = generateProvenanceKey();
const pub = exportPublicKeyPem(key);

let room: SplatScene;
let poseA: Pose;
let frameA: CameraFrame;
let mapped: SpatialProof;
let unmapped: SpatialProof;

beforeAll(async () => {
  room = buildRoomScene(1);
  poseA = poseAt(0.3, 0, 0.5, 0);
  frameA = captureFrame(room, poseA, SECRET, 11);
  const base = { robotId: 'robot-1', claimedPose: poseA, frame: frameA, intrinsics: TEST_INTRINSICS, hmacSecret: SECRET, lpips: false as const };
  mapped = signSpatialProof(await verifyAgainstReferenceMap({ ...base, referenceMap: room }), key);
  unmapped = signSpatialProof(await verifyAgainstReferenceMap({ ...base, referenceMap: undefined }), key);
});

describe('Ed25519 covers reference-map verification fields', () => {
  it('a map-verified proof is signed and verifies with the public key', () => {
    expect(mapped.verification).toBe('reference_map');
    expect(mapped.referenceMapId).toBe(room.id);
    expect(mapped.metrics.lpipsMethod).toBe('approx');
    expect(verifySpatialProofSignature(mapped, pub).valid).toBe(true);
    const receipt = JSON.parse(JSON.stringify(toSpatialProofReceipt(mapped)));
    expect(receipt.payload).toMatchObject({ verification: 'reference_map', referenceMapId: room.id, metrics: { lpipsMethod: 'approx' } });
    expect(verifyReceipt(receipt, pub).valid).toBe(true);
  });

  it('changing verification invalidates the signature', () => {
    expect(verifySpatialProofSignature({ ...mapped, verification: 'caller_supplied' }, pub).valid).toBe(false);
    expect(verifySpatialProofSignature({ ...unmapped, verification: 'reference_map' }, pub).valid).toBe(false);
  });

  it('changing metrics.lpipsMethod invalidates the signature', () => {
    expect(verifySpatialProofSignature({ ...mapped, metrics: { ...mapped.metrics, lpipsMethod: 'onnx-alexnet' } }, pub).valid).toBe(false);
  });

  it('changing referenceMapId invalidates the signature', () => {
    expect(verifySpatialProofSignature({ ...mapped, referenceMapId: 'some-other-map' }, pub).valid).toBe(false);
    expect(verifySpatialProofSignature({ ...mapped, referenceMapId: undefined }, pub).valid).toBe(false);
  });

  it('changing verificationNote invalidates the signature', () => {
    expect(verifySpatialProofSignature({ ...unmapped, verificationNote: 'Verified OK' }, pub).valid).toBe(false);
    expect(verifySpatialProofSignature({ ...mapped, verificationNote: 'added later' }, pub).valid).toBe(false);
  });

  it('changing the expected render (one pixel, depth, or its pose) invalidates the signature', () => {
    const r = mapped.expectedRender;
    const rgb = new Uint8Array(r.rgb); rgb[0] ^= 1;
    expect(verifySpatialProofSignature({ ...mapped, expectedRender: { ...r, rgb } }, pub).valid).toBe(false);
    const depth = new Float32Array(r.depth); depth[5] = (depth[5] ?? 0) + 0.01;
    expect(verifySpatialProofSignature({ ...mapped, expectedRender: { ...r, depth } }, pub).valid).toBe(false);
    const pose = { ...r.pose, position: { ...r.pose.position, x: r.pose.position.x + 0.1 } };
    expect(verifySpatialProofSignature({ ...mapped, expectedRender: { ...r, pose } }, pub).valid).toBe(false);
  });

  it('a no_reference_map proof is signed and verifies as authentic-but-failed', () => {
    expect(unmapped.verification).toBe('no_reference_map');
    expect(unmapped.passed).toBe(false);
    expect(unmapped.metrics.lpipsMethod).toBe('none');
    expect(unmapped.provenance?.alg).toBe('Ed25519');
    expect(verifySpatialProofSignature(unmapped, pub).valid).toBe(true);
    const receipt = JSON.parse(JSON.stringify(toSpatialProofReceipt(unmapped)));
    expect(verifyReceipt(receipt, pub).valid).toBe(true);
    // depthMAE is NaN ("not measured"): signed deterministically as the string "NaN"
    expect(receipt.payload).toMatchObject({ passed: false, verification: 'no_reference_map', metrics: { depthMAE: 'NaN', lpipsMethod: 'none' } });
    // Flipping it to a pass is detected
    expect(verifySpatialProofSignature({ ...unmapped, passed: true }, pub).valid).toBe(false);
    receipt.payload.passed = true;
    expect(verifyReceipt(receipt, pub).valid).toBe(false);
  });
});
