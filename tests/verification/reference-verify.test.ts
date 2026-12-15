/**
 * Proof-of-location must DISCRIMINATE: a frame verifies at the pose it was
 * captured from, and fails at a different claimed pose or against a different
 * place. These tests render a synthetic splat room, "capture" a noisy frame at
 * pose A, then verify it against several claims.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import {
  verifyAgainstReferenceMap,
  ReferenceMapStore,
} from '../../src/verification/reference-verify.js';
import { verifySpatialProofIntegrity, createSettlement } from '../../src/verification/spatial-proof.js';
import { createAgent, verifySpatialProofSignature, toPublicKeyObject } from '../../src/index.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import nodePath from 'node:path';
import type { CameraDriver } from '../../src/perception/camera.js';
import type { CameraFrame, Pose, SpatialProof, SplatScene } from '../../src/types/index.js';
import { CameraType } from '../../src/types/index.js';
import { renderSplatScene } from '../../src/render/splat-renderer.js';
import {
  buildRoomScene,
  captureFrame,
  poseAt,
  TEST_INTRINSICS,
} from '../helpers/synthetic-scene.js';

const SECRET = 'reference-verify-test-secret-0123456789';

function fmt(p: SpatialProof): string {
  const m = p.metrics;
  return `passed=${p.passed} ssim=${m.ssim.toFixed(3)} lpips=${m.lpips.toFixed(3)}(${m.lpipsMethod}) depthMAE=${m.depthMAE.toFixed(3)} composite=${m.composite.toFixed(3)}`;
}

describe('verifyAgainstReferenceMap — discrimination', () => {
  let room: SplatScene;
  let otherRoom: SplatScene;
  let poseA: Pose;
  let frameA: CameraFrame;

  beforeAll(() => {
    room = buildRoomScene(1);
    otherRoom = buildRoomScene(2);
    poseA = poseAt(0.3, 0, 0.5, 0);
    frameA = captureFrame(room, poseA, SECRET, 11);
  });

  const verify = (claimed: Pose, map: SplatScene | ReferenceMapStore | undefined, frame = frameA) =>
    verifyAgainstReferenceMap({
      robotId: 'robot-1',
      claimedPose: claimed,
      frame,
      referenceMap: map,
      intrinsics: TEST_INTRINSICS,
      hmacSecret: SECRET,
      lpips: false,
    });

  it('scene has a few hundred Gaussians', () => {
    expect(room.count).toBeGreaterThan(300);
    expect(room.count).toBeLessThan(2000);
  });

  it('PASSES at the true pose A', async () => {
    const proof = await verify(poseA, room);
    console.log(`[true pose A]          ${fmt(proof)}`);
    expect(proof.verification).toBe('reference_map');
    expect(proof.referenceMapId).toBe(room.id);
    expect(proof.metrics.lpipsMethod).toBe('approx');
    expect(proof.passed).toBe(true);
    expect(proof.actualFrame).toBe(frameA); // original frame kept
    expect(verifySpatialProofIntegrity(proof, SECRET).valid).toBe(true);
  });

  it('FAILS when the claimed pose is 2 m away from where the frame was taken', async () => {
    const claimed = poseAt(poseA.position.x + 2, 0, poseA.position.z, 0);
    const proof = await verify(claimed, room);
    console.log(`[claimed +2 m in x]    ${fmt(proof)}`);
    expect(proof.passed).toBe(false);
  });

  it('FAILS when the claimed pose is 2 m further forward', async () => {
    const claimed = poseAt(poseA.position.x, 0, poseA.position.z + 2, 0);
    const proof = await verify(claimed, room);
    console.log(`[claimed +2 m in z]    ${fmt(proof)}`);
    expect(proof.passed).toBe(false);
  });

  it('FAILS when the claimed heading is rotated 30 degrees', async () => {
    const claimed = poseAt(poseA.position.x, 0, poseA.position.z, 30);
    const proof = await verify(claimed, room);
    console.log(`[claimed yaw +30 deg]  ${fmt(proof)}`);
    expect(proof.passed).toBe(false);
  });

  it('FAILS for a frame captured in a different scene', async () => {
    const foreign = captureFrame(otherRoom, poseA, SECRET, 12);
    const proof = await verify(poseA, room, foreign);
    console.log(`[different scene]      ${fmt(proof)}`);
    expect(proof.passed).toBe(false);
  });

  it('still PASSES a second independent capture at pose A (not a one-off)', async () => {
    const again = captureFrame(room, poseA, SECRET, 99);
    const proof = await verify(poseA, room, again);
    console.log(`[true pose A, seed 99] ${fmt(proof)}`);
    expect(proof.passed).toBe(true);
  });

  it('downsamples a higher-resolution capture to the render size', async () => {
    const intr2x = { fx: 240, fy: 240, cx: 159.5, cy: 119.5, width: 320, height: 240 };
    const hi = captureFrame(room, poseA, SECRET, 13, intr2x);
    const proof = await verifyAgainstReferenceMap({
      robotId: 'robot-1', claimedPose: poseA, frame: hi, referenceMap: room,
      intrinsics: intr2x, hmacSecret: SECRET, lpips: false, renderWidth: 160,
    });
    console.log(`[320x240 capture]      ${fmt(proof)}`);
    expect(proof.expectedRender.width).toBe(160);
    expect(proof.actualFrame.width).toBe(320);
    expect(proof.passed).toBe(true);
  });

  it('uses the ReferenceMapStore entry covering the claimed pose', async () => {
    const store = new ReferenceMapStore();
    store.add(room);
    const proof = await verify(poseA, store);
    expect(proof.referenceMapId).toBe(room.id);
    expect(proof.passed).toBe(true);
  });
});

describe('verifyAgainstReferenceMap — no reference map', () => {
  it('does NOT self-verify: marks the proof no_reference_map and fails it', async () => {
    const room = buildRoomScene(1);
    const pose = poseAt(0, 0, 0.5);
    const frame = captureFrame(room, pose, SECRET, 3);
    const store = new ReferenceMapStore();
    store.add(room, { margin: 1 });

    for (const map of [undefined, store]) {
      // Claimed pose 50 m away: no map covers it
      const proof = await verifyAgainstReferenceMap({
        robotId: 'robot-1',
        claimedPose: map ? poseAt(50, 0, 50) : pose,
        frame,
        referenceMap: map,
        intrinsics: TEST_INTRINSICS,
        hmacSecret: SECRET,
      });
      expect(proof.verification).toBe('no_reference_map');
      expect(proof.passed).toBe(false);
      expect(proof.metrics.composite).toBe(0);
      expect(proof.metrics.lpipsMethod).toBe('none');
      expect(proof.verificationNote).toMatch(/No reference map/);
      // Still a validly signed (failing) proof, and settlement refuses it
      expect(verifySpatialProofIntegrity(proof, SECRET).valid).toBe(true);
      expect(createSettlement(proof, 10, 'USD', 'payee', SECRET).status).toBe('failed');
    }
  });
});

describe('createAgent().verifySpatial — wired to the reference map', () => {
  const room = buildRoomScene(1);
  const truePose = poseAt(0.3, 0, 0.5);
  // Ed25519 key for the agent lives in a temp dir, not ~/.gridstamp
  let keyDir: string;
  beforeAll(() => { keyDir = mkdtempSync(nodePath.join(tmpdir(), 'gs-agent-key-')); });
  afterAll(() => { rmSync(keyDir, { recursive: true, force: true }); });

  function driverAt(pose: Pose): CameraDriver {
    let n = 0;
    return {
      type: CameraType.SIMULATED,
      async initialize() {},
      async captureRGB() {
        const f = captureFrame(room, pose, SECRET, 21 + n++);
        return { data: f.rgb, width: f.width, height: f.height };
      },
      async captureDepth() {
        const v = renderSplatScene(room, TEST_INTRINSICS, pose);
        // ~5% invalid pixels like a real stereo sensor
        const d = Float32Array.from(v.depth, (x, i) => (i % 20 === 0 ? 0 : x));
        return { data: d, width: v.width, height: v.height, minDepth: 0.2, maxDepth: 20 };
      },
      async getPose() { return pose; },
      async shutdown() {},
    };
  }

  const cameras = [{
    type: CameraType.SIMULATED,
    role: 'foveal' as const,
    stereo: { baseline: 0.075, intrinsics: TEST_INTRINSICS, minDepth: 0.2, maxDepth: 20 },
    fps: 30,
    autoExposure: true,
  }];

  it('without a map: verifySpatial fails with no_reference_map (was: always passed)', async () => {
    const agent = createAgent({ robotId: 'r1', cameras, hmacSecret: SECRET, signing: { persistDir: keyDir } }, driverAt(truePose));
    await agent.see();
    const proof = await agent.verifySpatial();
    expect(proof.verification).toBe('no_reference_map');
    expect(proof.passed).toBe(false);
    // Authentic-but-failed: Ed25519-signed by default and verifies with the public key
    const pub = toPublicKeyObject(agent.getSigningPublicKey!()!.pem);
    expect(verifySpatialProofSignature(proof, pub).valid).toBe(true);
    await agent.shutdown();
  });

  it('with a map: passes at the true pose, fails at a claimed pose 2 m away', async () => {
    const agent = createAgent(
      { robotId: 'r1', cameras, hmacSecret: SECRET, referenceMap: room, verificationOptions: { lpips: false }, signing: { persistDir: keyDir } },
      driverAt(truePose),
    );
    await agent.see();
    const ok = await agent.verifySpatial();
    console.log(`[agent, true pose]     ${fmt(ok)}`);
    expect(ok.verification).toBe('reference_map');
    expect(ok.passed).toBe(true);
    expect(verifySpatialProofSignature(ok, agent.getSigningPublicKey!()!.pem).valid).toBe(true);
    const bad = await agent.verifySpatial(poseAt(2.3, 0, 0.5));
    console.log(`[agent, claimed +2 m]  ${fmt(bad)}`);
    expect(bad.passed).toBe(false);
    await agent.shutdown();
  });
});
