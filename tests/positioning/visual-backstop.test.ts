/**
 * The visual backstop catches what GNSS + odometry cannot: a slow drift that
 * stays inside their consistency checks. Uses the existing synthetic splat
 * room and capture utilities (tests/helpers/synthetic-scene.ts).
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { Positioning, type PositionEstimate } from '../../src/positioning/positioning.js';
import { LocalFrame } from '../../src/positioning/geodesy.js';
import {
  proveLocationWithVisual,
  mapPoseFromEnu,
  verifyLocationVisualLink,
  hashSpatialProof,
} from '../../src/positioning/visual-backstop.js';
import { verifyLocationChain } from '../../src/positioning/location-proof.js';
import { generateProvenanceKey, exportPublicKeyPem, toSpatialProofReceipt } from '../../src/provenance/index.js';
import { ReferenceMapStore } from '../../src/verification/reference-verify.js';
import { GpsToolSession } from '../../src/mcp/gps-tools.js';
import { buildRoomScene, captureFrame, poseAt, TEST_INTRINSICS } from '../helpers/synthetic-scene.js';
import { rng, gauss, ORIGIN } from '../helpers/trajectory.js';
import type { CameraFrame, SplatScene } from '../../src/types/index.js';

const SECRET = 'visual-backstop-test-secret-0123456789ab';
const key = generateProvenanceKey();
const pub = exportPublicKeyPem(key);
const frame = new LocalFrame(ORIGIN);
// Robot standing at ENU (0.3, 0.5): map (x 0.3, z 0.5), camera 1.5 m above the room's floor (map y = 1.5), looking north.
const TRUE_ENU = { x: 0.3, y: 0.5, z: 0 };
const toMapPose = mapPoseFromEnu({ headingRad: 0, cameraHeightM: 1.5, floorMapY: 1.5 });

/**
 * 120 s of RTK-class GNSS (sigma 0.3 m) + honest odometry (robot still).
 * driftMps > 0: the GNSS position walks east that fast from t = 10 s, slower
 * than the GNSS/odometry consistency test can resolve.
 */
function run(driftMps: number, seed = 3): { eng: Positioning; est: PositionEstimate; flagged: boolean } {
  const r = rng(seed);
  const eng = new Positioning({ origin: ORIGIN });
  const t0 = Date.now() - 125_000;
  let flagged = false;
  for (let k = 0; k <= 1200; k++) {
    const t = t0 + k * 100;
    if (eng.initialized) eng.addOdometry({ timestamp: t, velocity: { x: 0.05 * gauss(r), y: 0.05 * gauss(r), z: 0 }, sigma: 0.05 });
    if (k % 10 === 0) {
      const off = k >= 100 ? driftMps * (k - 100) / 10 : 0;
      const g = frame.toGeodetic({ x: TRUE_ENU.x + off + 0.3 * gauss(r), y: TRUE_ENU.y + 0.3 * gauss(r), z: 0.45 * gauss(r) });
      const a = eng.addGnssFix({ timestamp: t, lat: g.lat, lon: g.lon, alt: g.alt, horizontalAccuracy: 0.3, verticalAccuracy: 0.45 });
      if (a.flags.some(f => f !== 'gnss-fix-excluded')) flagged = true;
    }
  }
  return { eng, est: eng.estimate()!, flagged };
}

describe('visual backstop at the fused pose', () => {
  let room: SplatScene;
  let shot: CameraFrame;
  beforeAll(() => {
    room = buildRoomScene(1);
    shot = captureFrame(room, poseAt(TRUE_ENU.x, 0, TRUE_ENU.y), SECRET, 41);
  });
  const opts = () => ({ robotId: 'r1', key, hmacSecret: SECRET, frame: shot, referenceMap: room, intrinsics: TEST_INTRINSICS, toMapPose, lpips: false as const });

  it('honest run: GNSS + odometry and the camera agree -> confirmed, both receipts cross-linked', async () => {
    const { est } = run(0);
    expect(est.integrity.status).toBe('nominal');
    expect(Math.hypot(est.enu.x - TRUE_ENU.x, est.enu.y - TRUE_ENU.y)).toBeLessThan(0.3);
    const r = await proveLocationWithVisual(est, opts());
    expect(r.verdict).toBe('confirmed');
    expect(r.location.payload.passed).toBe(true);
    expect(r.location.payload.visual!.passedAtFusedPose).toBe(true);
    expect(r.location.payload.spatialProofHash).toBe(hashSpatialProof(r.spatial));
    expect(r.spatial.verificationNote).toContain(`location-fix:${r.location.payload.id}`);
    expect(verifyLocationVisualLink(r.location, r.spatial, pub)).toEqual({ valid: true, verdict: 'confirmed' });
    // the portable receipt (no pixels) verifies the same link
    expect(verifyLocationVisualLink(r.location, toSpatialProofReceipt(r.spatial), pub).valid).toBe(true);
  });

  it('slow drift that fools GNSS + odometry (nominal, ~2 m off) is caught by the camera -> suspect', async () => {
    const { est, flagged } = run(0.02);
    // GNSS + odometry are fooled: no alarm, tight radius, but ~2 m from the truth.
    expect(flagged).toBe(false);
    expect(est.integrity.status).toBe('nominal');
    const err = Math.hypot(est.enu.x - TRUE_ENU.x, est.enu.y - TRUE_ENU.y);
    expect(err).toBeGreaterThan(1.5);
    expect(est.accuracy.horizontal95).toBeLessThan(err / 2); // confidently wrong
    const r = await proveLocationWithVisual(est, { ...opts(), locateBeyondM: 3 });
    console.log(`[drift] fused err ${err.toFixed(2)} m, r95 ${est.accuracy.horizontal95.toFixed(2)} m -> ${r.verdict}; ${r.reasons.join('; ')} (${r.candidates} renders)`);
    expect(r.verdict).toBe('suspect');
    expect(r.location.payload.passed).toBe(false);
    expect(r.location.payload.integrity.status).toBe('nominal'); // GNSS alone would have passed it
    expect(r.location.payload.visual!.passedAtFusedPose).toBe(false);
    // the camera's own best match is roughly where the robot really is
    expect(r.location.payload.visual!.offsetM).not.toBeNull();
    expect(Math.abs(r.location.payload.visual!.offsetM! - err)).toBeLessThan(0.75);
    expect(verifyLocationVisualLink(r.location, r.spatial, pub)).toEqual({ valid: true, verdict: 'suspect' });
  });

  it('a match inside the 95% radius counts as agreement (not suspect)', async () => {
    const { est } = run(0);
    // Pretend the estimate is 0.4 m off but only claims 1.5 m accuracy.
    const shifted: PositionEstimate = { ...est, enu: { ...est.enu, x: est.enu.x + 0.6 }, accuracy: { ...est.accuracy, horizontal95: 1.5 } };
    const r = await proveLocationWithVisual(shifted, { ...opts(), searchStepM: 0.3 });
    expect(r.verdict).toBe('confirmed');
    expect(r.location.payload.visual!.passedAtFusedPose).toBe(false);
    expect(r.location.payload.visual!.offsetM).toBeGreaterThan(0);
    expect(r.location.payload.visual!.offsetM).toBeLessThanOrEqual(1.5);
  });

  it('no map at the pose -> unverified (GNSS verdict stands, but it is labelled)', async () => {
    const { est } = run(0);
    const store = new ReferenceMapStore();
    store.add(room);
    const far = mapPoseFromEnu({ headingRad: 0, cameraHeightM: 1.5, floorMapY: 1.5, site: undefined });
    const r = await proveLocationWithVisual(est, { ...opts(), referenceMap: store, toMapPose: e => far({ ...e, x: e.x + 100 }) });
    expect(r.verdict).toBe('unverified');
    expect(r.location.payload.passed).toBe(true);
    expect(r.location.payload.visual!.verdict).toBe('unverified');
  });

  it('GNSS integrity suspect stays suspect even if the camera agrees', async () => {
    const { est } = run(0);
    const sus: PositionEstimate = { ...est, integrity: { ...est.integrity, status: 'suspect', flags: ['gnss-innovation-outlier'] } };
    const r = await proveLocationWithVisual(sus, opts());
    expect(r.verdict).toBe('suspect');
    expect(r.location.payload.passed).toBe(false);
  });

  it('the link detects tampering and mismatched pairs', async () => {
    const { est } = run(0);
    const a = await proveLocationWithVisual(est, opts());
    const b = await proveLocationWithVisual(est, opts());
    expect(verifyLocationVisualLink(a.location, b.spatial, pub).valid).toBe(false);
    const edited = { ...a.location, payload: { ...a.location.payload, visual: { ...a.location.payload.visual!, verdict: 'confirmed' as const, offsetM: 0 } } };
    expect(verifyLocationVisualLink(edited, a.spatial, pub).valid).toBe(true); // nothing changed: same values
    const flipped = { ...a.location, payload: { ...a.location.payload, passed: false } };
    expect(verifyLocationVisualLink(flipped, a.spatial, pub).valid).toBe(false);
    const receipt = toSpatialProofReceipt(a.spatial);
    const noteless = { ...receipt, payload: { ...receipt.payload, verificationNote: null } };
    expect(verifyLocationVisualLink(a.location, noteless, pub).valid).toBe(false);
  });
});

describe('MCP prove_location { visual: true }', () => {
  it('signs a chained location proof cross-linked to a spatial receipt, with the combined verdict', async () => {
    const room = buildRoomScene(1);
    const store: any[] = [];
    let t = Date.now() - 20_000;
    const s = new GpsToolSession({
      robotId: 'mcp-robot',
      signingKey: key,
      now: () => t,
      positioning: { origin: ORIGIN },
      persist: { load: () => [...store], save: p => { store.length = 0; store.push(...p); } },
      visual: {
        captureFrame: () => captureFrame(room, poseAt(TRUE_ENU.x, 0, TRUE_ENU.y), SECRET, 5),
        referenceMap: room,
        intrinsics: TEST_INTRINSICS,
        hmacSecret: SECRET,
        toMapPose,
        lpips: false,
      },
    });
    const g = frame.toGeodetic(TRUE_ENU);
    for (let i = 0; i < 15; i++) {
      s.handle('report_odometry', { east: 0, north: 0, sigma: 0.05 });
      s.handle('report_gnss_fix', { lat: g.lat, lon: g.lon, alt: g.alt, horizontalAccuracy: 0.3, verticalAccuracy: 0.45 });
      t += 1000;
    }
    expect(s.handle('prove_location', { visual: true })!.isError).toBe(true); // sync path refuses, points to handleAsync
    const res = await s.handleAsync('prove_location', { visual: true, label: 'dock B7' });
    expect(res!.isError).toBeFalsy();
    const out = JSON.parse(res!.content[0]!.text);
    expect(out.verdict).toBe('confirmed');
    expect(verifyLocationVisualLink(out.locationProof, out.spatialReceipt, pub)).toEqual({ valid: true, verdict: 'confirmed' });
    expect(verifyLocationChain(store, pub).valid).toBe(true);

    const plain = new GpsToolSession({ robotId: 'r', signingKey: key });
    plain.handle('report_gnss_fix', { lat: 0, lon: 0, horizontalAccuracy: 3 });
    const noCam = await plain.handleAsync('prove_location', { visual: true });
    expect(noCam!.isError).toBe(true);
    expect(noCam!.content[0]!.text).toMatch(/No camera/);
  });
});
