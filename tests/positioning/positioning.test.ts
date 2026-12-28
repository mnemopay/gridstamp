import { describe, it, expect } from 'vitest';
import { Positioning, type PositionEstimate } from '../../src/positioning/positioning.js';
import { LocalFrame } from '../../src/positioning/geodesy.js';
import { ConstantVelocityKalman } from '../../src/positioning/kalman.js';
import {
  rng,
  gnssFix,
  odometry,
  trajectory,
  horizErr,
  ORIGIN,
  T0,
  type TruthSample,
} from '../helpers/trajectory.js';

const frame = new LocalFrame(ORIGIN);

/** Drive a Positioning engine through a truth trajectory. GNSS every gnssEveryMs, odometry every sample. */
function run(
  truth: TruthSample[],
  opts: {
    seed?: number;
    sigmaH?: number;
    gnssEveryMs?: number;
    odoSigma?: number | null; // null = no odometry
    gnssOffset?: (s: TruthSample) => { x: number; y: number; z: number } | null; // null = outage
    engine?: Positioning;
  } = {},
) {
  const r = rng(opts.seed ?? 1);
  const sigmaH = opts.sigmaH ?? 3;
  const every = opts.gnssEveryMs ?? 1000;
  const eng = opts.engine ?? new Positioning({ origin: ORIGIN });
  const fused: { s: TruthSample; est: PositionEstimate }[] = [];
  const raw: number[] = [];
  const assessments: { t: number; accepted: boolean; flags: readonly string[]; threats: number }[] = [];
  for (const s of truth) {
    if (opts.odoSigma !== null && eng.initialized) eng.addOdometry(odometry(s, opts.odoSigma ?? 0.1, r));
    if ((s.t - T0) % every === 0) {
      const off = opts.gnssOffset ? opts.gnssOffset(s) : { x: 0, y: 0, z: 0 };
      if (off) {
        const fix = gnssFix(frame, s, sigmaH, r, off);
        raw.push(horizErr(frame.toEnu(fix), s.pos));
        const a = eng.addGnssFix(fix);
        assessments.push({ t: s.t, accepted: a.accepted, flags: a.flags, threats: a.threats.length });
      }
    }
    const est = eng.estimate(s.t);
    if (est) fused.push({ s, est });
  }
  return { eng, fused, raw, assessments };
}

const rms = (xs: number[]) => Math.sqrt(xs.reduce((a, b) => a + b * b, 0) / xs.length);

describe('ConstantVelocityKalman', () => {
  it('variance shrinks with repeated measurements and grows when only predicting', () => {
    const kf = new ConstantVelocityKalman();
    kf.initialize(0, { x: 0, y: 0, z: 0 }, { x: 10, y: 10, z: 10 });
    let prev = kf.snapshot().positionVariance.x;
    for (let i = 1; i <= 10; i++) {
      kf.predict(i * 1000);
      kf.updatePosition({ x: 0, y: 0, z: 0 }, { x: 3, y: 3, z: 3 });
      const v = kf.snapshot().positionVariance.x;
      expect(v).toBeLessThan(prev + 1e-9);
      prev = v;
    }
    const before = kf.snapshot().positionVariance.x;
    expect(kf.snapshot(20_000).positionVariance.x).toBeGreaterThan(before);
    // snapshot(at) does not mutate
    expect(kf.snapshot().positionVariance.x).toBe(before);
  });

  it('velocity measurement makes the filter track a constant-velocity target', () => {
    const kf = new ConstantVelocityKalman();
    kf.initialize(0, { x: 0, y: 0, z: 0 }, { x: 1, y: 1, z: 1 });
    for (let i = 1; i <= 100; i++) {
      kf.predict(i * 100);
      kf.updateVelocity({ x: 2, y: -1, z: 0 }, { x: 0.05, y: 0.05, z: 0.05 });
    }
    const s = kf.snapshot();
    expect(s.velocity.x).toBeCloseTo(2, 2);
    expect(s.position.x).toBeCloseTo(20, 0);
    expect(s.position.y).toBeCloseTo(-10, 0);
  });
});

describe('Positioning: convergence and honest uncertainty', () => {
  it('converges from a coarse first fix and reports an accuracy that contains the truth', () => {
    const truth = trajectory([{ durationS: 120, vel: { x: 0, y: 0, z: 0 } }]);
    const eng = new Positioning({ origin: ORIGIN });
    // Coarse first fix (cell-tower class, 40 m off, sigma 50 m), then a 3 m receiver.
    eng.addGnssFix({ ...gnssFix(frame, truth[0]!, 3, rng(9), { x: 40, y: -25, z: 0 }), horizontalAccuracy: 50 });
    const first = eng.estimate()!;
    expect(first.accuracy.horizontal95).toBeGreaterThan(100);
    const { fused, raw } = run(truth.slice(1), { engine: eng, odoSigma: null, seed: 2 });
    const at10s = fused.find(f => f.s.t >= T0 + 10_000)!;
    const end = fused[fused.length - 1]!;
    // Accuracy collapses from >100 m to receiver level within 10 s
    expect(at10s.est.accuracy.horizontal95).toBeLessThan(12);
    expect(end.est.accuracy.horizontal95).toBeLessThan(first.accuracy.horizontal95 / 10);
    // and the estimate is no worse than the raw fixes. Without odometry the
    // constant-velocity model cannot know the robot is standing still, so the
    // smoothing is modest (~7% here); odometry is what buys real accuracy (next test).
    const errs = fused.filter(f => f.s.t >= T0 + 30_000 && (f.s.t - T0) % 1000 === 0).map(f => horizErr(f.est.enu, f.s.pos));
    expect(rms(errs)).toBeLessThan(rms(raw));
    // Consistency: truth inside the reported 95% radius at >= 90% of epochs after warm-up
    const inside = fused.filter(f => f.s.t >= T0 + 10_000).filter(f => horizErr(f.est.enu, f.s.pos) <= f.est.accuracy.horizontal95);
    expect(inside.length / fused.filter(f => f.s.t >= T0 + 10_000).length).toBeGreaterThan(0.9);
    expect(end.est.integrity.status).toBe('nominal');
  });

  it('fusing odometry beats raw GNSS on a moving robot and stays consistent', () => {
    // L-shaped delivery route at 1.5 m/s with a stop.
    const truth = trajectory([
      { durationS: 60, vel: { x: 1.5, y: 0, z: 0 } },
      { durationS: 10, vel: { x: 0, y: 0, z: 0 } },
      { durationS: 60, vel: { x: 0, y: 1.5, z: 0 } },
    ]);
    const { fused, raw, assessments } = run(truth, { seed: 3 });
    const fusedErr = fused.filter(f => (f.s.t - T0) % 1000 === 0).map(f => horizErr(f.est.enu, f.s.pos));
    expect(rms(fusedErr)).toBeLessThan(0.6 * rms(raw));
    const inside = fused.filter(f => horizErr(f.est.enu, f.s.pos) <= f.est.accuracy.horizontal95).length / fused.length;
    expect(inside).toBeGreaterThan(0.9);
    // No false alarms on a clean run
    expect(assessments.every(a => a.accepted)).toBe(true);
    expect(fused[fused.length - 1]!.est.integrity.status).toBe('nominal');
  });

  it('no false spoof alarms on noisy GNSS without odometry (several seeds)', () => {
    const truth = trajectory([
      { durationS: 40, vel: { x: 1, y: 0.5, z: 0 } },
      { durationS: 40, vel: { x: -0.5, y: 1, z: 0 } },
    ]);
    for (const seed of [11, 12, 13, 14, 15]) {
      const { assessments } = run(truth, { seed, odoSigma: null, sigmaH: 4 });
      expect(assessments.filter(a => !a.accepted)).toHaveLength(0);
      expect(assessments.filter(a => a.threats > 0)).toHaveLength(0);
    }
  });

  it('dead reckoning through a GNSS outage: uncertainty grows, truth stays inside it', () => {
    const truth = trajectory([{ durationS: 120, vel: { x: 1.2, y: 0.4, z: 0 } }]);
    const { fused } = run(truth, {
      seed: 4,
      gnssOffset: s => (s.t >= T0 + 40_000 && s.t < T0 + 100_000 ? null : { x: 0, y: 0, z: 0 }),
    });
    const outage = fused.filter(f => f.s.t >= T0 + 41_000 && f.s.t < T0 + 100_000);
    // grows monotonically during the outage
    for (let i = 1; i < outage.length; i++) {
      expect(outage[i]!.est.accuracy.horizontal95).toBeGreaterThanOrEqual(outage[i - 1]!.est.accuracy.horizontal95 - 1e-9);
    }
    expect(outage[outage.length - 1]!.est.accuracy.horizontal95).toBeGreaterThan(outage[0]!.est.accuracy.horizontal95);
    const insideFrac = outage.filter(f => horizErr(f.est.enu, f.s.pos) <= f.est.accuracy.horizontal95).length / outage.length;
    expect(insideFrac).toBeGreaterThan(0.9);
    const mid = outage.find(f => f.s.t >= T0 + 70_000)!;
    expect(mid.est.integrity.status).toBe('degraded');
    expect(mid.est.integrity.flags).toContain('dead-reckoning');
    // GNSS returns: back to nominal
    expect(fused[fused.length - 1]!.est.integrity.status).toBe('nominal');
  });

  it('with no measurements at all for a while the position becomes unavailable', () => {
    const eng = new Positioning({ origin: ORIGIN });
    expect(eng.estimate()).toBeNull();
    eng.addGnssFix({ timestamp: T0, lat: ORIGIN.lat, lon: ORIGIN.lon, alt: ORIGIN.alt, horizontalAccuracy: 3 });
    expect(eng.estimate(T0)!.integrity.status).toBe('nominal');
    const later = eng.estimate(T0 + 60_000)!;
    expect(later.integrity.status).toBe('unavailable');
    expect(later.accuracy.horizontal95).toBeGreaterThan(100);
  });
});

describe('Positioning: integrity and anti-spoofing', () => {
  const route = () => trajectory([{ durationS: 120, vel: { x: 1.5, y: 0.5, z: 0 } }]);

  it('flags an injected 150 m spoof jump, rejects it, and keeps navigating on odometry', () => {
    const truth = route();
    const spoofAt = T0 + 60_000;
    const { fused, assessments } = run(truth, {
      seed: 5,
      gnssOffset: s => (s.t >= spoofAt ? { x: 150, y: 40, z: 0 } : { x: 0, y: 0, z: 0 }),
    });
    const first = assessments.find(a => a.t === spoofAt)!;
    expect(first.accepted).toBe(false);
    expect(first.flags).toContain('gnss-innovation-outlier');
    expect(first.flags).toContain('gnss-kinematic-spoof'); // LocationSpoofDetector: teleport
    // Every spoofed fix is rejected while odometry contradicts it; no silent reacquire.
    expect(assessments.filter(a => a.t >= spoofAt).every(a => !a.accepted)).toBe(true);
    const after = fused.filter(f => f.s.t >= spoofAt);
    expect(after.every(f => f.est.integrity.status === 'suspect')).toBe(true);
    // The estimate is not dragged toward the spoofer: stays near truth on dead reckoning
    expect(Math.max(...after.map(f => horizErr(f.est.enu, f.s.pos)))).toBeLessThan(6);
    expect(fused[fused.length - 1]!.est.integrity.threats.some(t => /Teleport|exceeds max/i.test(t.details))).toBe(true);
  });

  it('catches a 25 m jump the kinematic gate alone would pass (innovation gate)', () => {
    const truth = route();
    const spoofAt = T0 + 50_000;
    const { assessments } = run(truth, {
      seed: 6,
      gnssOffset: s => (s.t >= spoofAt ? { x: 0, y: 25, z: 0 } : { x: 0, y: 0, z: 0 }),
    });
    const first = assessments.find(a => a.t === spoofAt)!;
    expect(first.accepted).toBe(false);
    expect(first.flags).toContain('gnss-innovation-outlier');
  });

  it('without odometry, a persistent jump is re-acquired after N consistent fixes and REPORTED', () => {
    const truth = trajectory([{ durationS: 60, vel: { x: 0, y: 0, z: 0 } }]);
    const { fused, assessments } = run(truth, {
      seed: 7,
      odoSigma: null,
      gnssOffset: s => (s.t >= T0 + 20_000 ? { x: 200, y: 0, z: 0 } : { x: 0, y: 0, z: 0 }),
    });
    const spoofed = assessments.filter(a => a.t >= T0 + 20_000);
    expect(spoofed.slice(0, 4).every(a => !a.accepted)).toBe(true);
    const re = spoofed.find(a => a.flags.includes('reacquired'));
    expect(re).toBeDefined();
    const right = fused.find(f => f.s.t === re!.t)!;
    expect(right.est.integrity.status).toBe('suspect');
    expect(right.est.integrity.flags).toContain('reacquired');
  });

  it('detects a slow pull-off drift (0.5 m/s) when odometry contradicts it', () => {
    const truth = trajectory([{ durationS: 150, vel: { x: 1.0, y: 0, z: 0 } }]);
    const start = T0 + 40_000;
    const drift = (s: TruthSample) => ({ x: 0, y: s.t >= start ? 0.5 * (s.t - start) / 1000 : 0, z: 0 });
    const { assessments, fused } = run(truth, { seed: 8, gnssOffset: drift });
    const firstFlag = assessments.find(a => a.flags.includes('gnss-odometry-drift') || a.flags.includes('gnss-innovation-outlier'));
    expect(firstFlag).toBeDefined();
    // flagged before the spoofer has pulled the robot 30 m off
    expect((firstFlag!.t - start) / 1000 * 0.5).toBeLessThan(30);
    expect(fused[fused.length - 1]!.est.integrity.status).toBe('suspect');
  });

  it('KNOWN LIMIT: without an independent sensor the same slow drift is not detected', () => {
    const truth = trajectory([{ durationS: 150, vel: { x: 1.0, y: 0, z: 0 } }]);
    const start = T0 + 40_000;
    const drift = (s: TruthSample) => ({ x: 0, y: s.t >= start ? 0.5 * (s.t - start) / 1000 : 0, z: 0 });
    const { assessments, fused } = run(truth, { seed: 8, gnssOffset: drift, odoSigma: null });
    expect(assessments.every(a => a.accepted)).toBe(true);
    const end = fused[fused.length - 1]!;
    // The estimate followed the spoofer ~50 m north and still reports nominal.
    expect(horizErr(end.est.enu, end.s.pos)).toBeGreaterThan(40);
    expect(end.est.integrity.status).toBe('nominal');
  });

  it('a single mild outlier is excluded without an alarm; a repeat within 10 s raises one', () => {
    const eng = new Positioning({ origin: ORIGIN });
    const at = (i: number, east = 0) => {
      const g = frame.toGeodetic({ x: east, y: 0, z: 0 });
      return { timestamp: T0 + i * 1000, lat: g.lat, lon: g.lon, alt: g.alt, horizontalAccuracy: 3, verticalAccuracy: 3 };
    };
    for (let i = 0; i < 30; i++) {
      eng.addGnssFix(at(i));
      eng.addOdometry({ timestamp: T0 + i * 1000 + 500, velocity: { x: 0, y: 0, z: 0 }, sigma: 0.05 });
    }
    // Offset chosen so NIS = d^2 / (P + R) = 20: between the 99.9% exclusion
    // gate (16.27) and the 99.999% alarm gate (25.9).
    const p = eng.estimate(T0 + 30_000)!.sigma.x ** 2;
    const d = Math.sqrt(20 * (p + 9));
    const one = eng.addGnssFix(at(30, d));
    expect(one.accepted).toBe(false);
    expect(one.nis!).toBeGreaterThan(16.27);
    expect(one.nis!).toBeLessThan(25.9);
    expect(one.flags).toContain('gnss-fix-excluded');
    expect(eng.estimate()!.integrity.status).toBe('nominal');
    eng.addGnssFix(at(31));
    const p2 = eng.estimate(T0 + 32_000)!.sigma.x ** 2;
    const two = eng.addGnssFix(at(32, Math.sqrt(20 * (p2 + 9))));
    expect(two.nis!).toBeLessThan(25.9); // alarm comes from the repeat, not the size
    expect(two.flags).toContain('gnss-innovation-outlier');
    expect(eng.estimate()!.integrity.status).toBe('suspect');
  });

  it('rejects a fix whose time runs backwards', () => {
    const eng = new Positioning({ origin: ORIGIN });
    eng.addGnssFix({ timestamp: T0 + 5000, lat: ORIGIN.lat, lon: ORIGIN.lon, horizontalAccuracy: 3 });
    const r = eng.addGnssFix({ timestamp: T0 + 1000, lat: ORIGIN.lat, lon: ORIGIN.lon, horizontalAccuracy: 3 });
    expect(r.accepted).toBe(false);
    expect(r.flags).toContain('gnss-time-regression');
    expect(eng.estimate()!.integrity.status).toBe('suspect');
  });

  it('clears the suspect latch once GNSS agrees with the filter again', () => {
    const truth = trajectory([{ durationS: 60, vel: { x: 1, y: 0, z: 0 } }]);
    // 3 s spoof burst, then honest again
    const { fused } = run(truth, {
      seed: 10,
      gnssOffset: s => (s.t >= T0 + 20_000 && s.t < T0 + 23_000 ? { x: 80, y: 0, z: 0 } : { x: 0, y: 0, z: 0 }),
    });
    expect(fused.find(f => f.s.t === T0 + 21_000)!.est.integrity.status).toBe('suspect');
    expect(fused[fused.length - 1]!.est.integrity.status).toBe('nominal');
  });

  it('flags poor receiver accuracy as degraded', () => {
    const eng = new Positioning({ origin: ORIGIN });
    eng.addGnssFix({ timestamp: T0, lat: ORIGIN.lat, lon: ORIGIN.lon, horizontalAccuracy: 35 });
    const e = eng.estimate()!;
    expect(e.integrity.status).toBe('degraded');
    expect(e.integrity.flags).toContain('gnss-accuracy-poor');
  });

  it('validates inputs', () => {
    const eng = new Positioning();
    expect(() => eng.addGnssFix({ timestamp: T0, lat: 100, lon: 0, horizontalAccuracy: 3 })).toThrow(/latitude/i);
    expect(() => eng.addGnssFix({ timestamp: T0, lat: 0, lon: 0, horizontalAccuracy: 0 })).toThrow(/horizontalAccuracy/);
    expect(eng.addOdometry({ timestamp: T0, velocity: { x: 1, y: 0, z: 0 } }).flags).toContain('not-initialized');
  });
});

describe('Positioning: anchors (UWB / landmarks)', () => {
  it('an indoor UWB anchor keeps accuracy tight with no GNSS at all', () => {
    const eng = new Positioning({ origin: ORIGIN });
    const r = rng(21);
    const truth = trajectory([{ durationS: 60, vel: { x: 0.5, y: 0.2, z: 0 } }]);
    for (const s of truth) {
      if (eng.initialized) eng.addOdometry(odometry(s, 0.05, r));
      if ((s.t - T0) % 500 === 0) {
        eng.addAnchorFix({ timestamp: s.t, source: 'uwb', accuracy: 0.15, enu: { x: s.pos.x + 0.15 * (r() - 0.5) * 3.4, y: s.pos.y + 0.15 * (r() - 0.5) * 3.4, z: 0 } });
      }
    }
    const e = eng.estimate()!;
    expect(e.accuracy.horizontal95).toBeLessThan(0.5);
    const last = truth[truth.length - 1]!;
    expect(horizErr(e.enu, last.pos)).toBeLessThan(0.5);
    expect(e.integrity.status).toBe('nominal'); // anchors count as a fresh absolute source
    expect(e.integrity.flags).toContain('gnss-stale');
  });

  it('gates an anchor outlier (wrong landmark match)', () => {
    const eng = new Positioning({ origin: ORIGIN });
    eng.addAnchorFix({ timestamp: T0, source: 'visual-anchor', accuracy: 0.5, enu: { x: 0, y: 0, z: 0 } });
    const r = eng.addAnchorFix({ timestamp: T0 + 1000, source: 'visual-anchor', accuracy: 0.5, enu: { x: 30, y: 0, z: 0 } });
    expect(r.accepted).toBe(false);
    expect(r.flags).toContain('anchor-outlier');
  });
});
