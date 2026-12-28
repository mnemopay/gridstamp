/**
 * Replay of a REAL receiver log excerpt (UrbanNav Medium-Urban-1, u-blox F9P,
 * Hong Kong, MIT licence) against its SPAN-CPT ground truth. The numbers
 * asserted here are the measured ones, with margin; see docs/GPS-DESIGN.md 5.1
 * for the full-length runs.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseNmea, parseUbx } from '../../src/positioning/gnss-logs.js';
import { replay, parseUrbanNavTruth, TruthTrack } from '../../src/positioning/replay.js';
import { SLICE1_POSITIONING, TUNED_POSITIONING } from '../../src/positioning/presets.js';
import { Positioning } from '../../src/positioning/positioning.js';
import { LocalFrame } from '../../src/positioning/geodesy.js';
import { ORIGIN, T0 } from '../helpers/trajectory.js';

const FX = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'gnss');
const epochs = parseNmea(readFileSync(path.join(FX, 'urbannav-mu1-f9p-excerpt.nmea'), 'latin1')).epochs;
const truth = parseUrbanNavTruth(readFileSync(path.join(FX, 'urbannav-mu1-gt-excerpt.txt'), 'latin1'));
const odometry = { sigma: 0.1, rateHz: 10, seed: 1 };
const tuned = { positioning: TUNED_POSITIONING.positioning, fix: TUNED_POSITIONING.fix, truth };
const slice1 = { positioning: SLICE1_POSITIONING.positioning, fix: SLICE1_POSITIONING.fix, truth };

describe('ground truth', () => {
  it('parses UrbanNav D M S truth and interpolates in ENU, refusing gaps', () => {
    expect(truth.length).toBe(201);
    expect(truth[0]!.t).toBe(1_621_218_775_000);
    expect(truth[0]!.lat).toBeCloseTo(22 + 18 / 60 + 4.31949 / 3600, 9);
    expect(truth[0]!.lon).toBeCloseTo(114 + 10 / 60 + 44.60559 / 3600, 9);
    const frame = new LocalFrame({ lat: truth[0]!.lat, lon: truth[0]!.lon, alt: 0 });
    const at = (t: number, x: number) => ({ t, ...frame.toGeodetic({ x, y: 0, z: 0 }) });
    const tr = new TruthTrack([at(0, 0), at(1000, 10), at(2000, 20), at(10_000, 100)], frame);
    expect(tr.at(500)!.pos.x).toBeCloseTo(5, 6);
    expect(tr.at(500)!.vel.x).toBeCloseTo(10, 6); // differentiated: UrbanNav velocity is body-frame
    expect(tr.at(5000)).toBeNull(); // 8 s gap > 2 s
    expect(tr.at(-1)).toBeNull();
  });
});

describe('real-log replay (UrbanNav F9P excerpt, 200 s)', () => {
  it('raw receiver error and fused error vs ground truth; tuned 95% radius is honest', () => {
    const r = replay(epochs, { ...tuned, odometry });
    expect(r.truthMatched).toBe(r.fixesUsed);
    expect(r.raw!.rms).toBeGreaterThan(1);   // real urban error, not a toy
    expect(r.raw!.rms).toBeLessThan(6);
    expect(r.fused!.rms).toBeLessThan(r.raw!.rms * 1.1);
    expect(r.coverage95!).toBeGreaterThan(0.9);
    expect(r.falseAlarms.transitions).toBe(0);
  });

  it('the slice-1 white-noise model is overconfident on real data once odometry is fused', () => {
    const r = replay(epochs, { ...slice1, odometry });
    // Measured: the radius shrinks to ~1 m while real error stays ~2-3 m.
    expect(r.coverage95!).toBeLessThan(0.5);
  });

  it('a 150 m jump spoof on the real log is flagged at once and the estimate stays on dead reckoning', () => {
    const r = replay(epochs, { ...tuned, odometry, spoof: { kind: 'jump', startMs: 60_000, offset: { x: 90, y: 120, z: 0 } } });
    expect(r.detection!.detected).toBe(true);
    expect(r.detection!.latencyS).toBe(0);
    expect(r.detection!.suspectFractionAfter).toBe(1);
    expect(r.detection!.maxFusedErrAfterM!).toBeLessThan(10);
    expect(r.falseAlarms.transitions).toBe(0);
  });

  it('a 1 m/s drift on the real log is caught with odometry, and the estimate is not dragged along', () => {
    const r = replay(epochs, { ...tuned, odometry, spoof: { kind: 'drift', startMs: 60_000, rateMps: 1, direction: { x: 0.6, y: 0.8 } } });
    expect(r.detection!.detected).toBe(true);
    expect(r.detection!.latencyS!).toBeLessThan(45);
    expect(r.detection!.maxFusedErrAfterM!).toBeLessThan(25); // the spoofer reaches ~140 m
    expect(r.detection!.endStatus).toBe('suspect');
  });

  it('KNOWN LIMIT: the same drift with GNSS only is not detected on the real log', () => {
    const r = replay(epochs, { ...tuned, spoof: { kind: 'drift', startMs: 60_000, rateMps: 1, direction: { x: 0.6, y: 0.8 } } });
    expect(r.detection!.detected).toBe(false);
    expect(r.detection!.maxFusedErrAfterM!).toBeGreaterThan(100);
  });

  it('is deterministic', () => {
    const a = replay(epochs, { ...tuned, odometry });
    const b = replay(epochs, { ...tuned, odometry });
    expect(a.fused).toEqual(b.fused);
  });
});

describe('receiver integrity flags into Positioning', () => {
  const fix = (i: number, receiver?: object) => ({ timestamp: T0 + i * 1000, lat: ORIGIN.lat, lon: ORIGIN.lon, alt: ORIGIN.alt, horizontalAccuracy: 2, receiver });

  it('spoofDetState >= 2: fix rejected, suspect; clears once the receiver reports clean for 3 fixes', () => {
    const eng = new Positioning({ origin: ORIGIN });
    for (let i = 0; i < 5; i++) eng.addGnssFix(fix(i, { spoofDetState: 1 }));
    expect(eng.estimate()!.integrity.status).toBe('nominal');
    const a = eng.addGnssFix(fix(5, { spoofDetState: 2 }));
    expect(a.accepted).toBe(false);
    expect(a.flags).toContain('receiver-spoofing');
    expect(eng.estimate()!.integrity.status).toBe('suspect');
    eng.addGnssFix(fix(6, { spoofDetState: 3 }));
    // fields absent: no news either way, the spoofing state persists
    expect(eng.addGnssFix(fix(7)).accepted).toBe(false);
    for (let i = 8; i < 10; i++) eng.addGnssFix(fix(i, { spoofDetState: 1 }));
    expect(eng.estimate()!.integrity.status).toBe('suspect');
    eng.addGnssFix(fix(10, { spoofDetState: 1 }));
    expect(eng.estimate()!.integrity.status).toBe('nominal');
  });

  it("policy 'flag' fuses the fix but still reports suspect; mock locations count as spoofing", () => {
    const eng = new Positioning({ origin: ORIGIN, receiverSpoofPolicy: 'flag' });
    eng.addGnssFix(fix(0));
    expect(eng.addGnssFix(fix(1, { spoofDetState: 2 })).accepted).toBe(true);
    expect(eng.estimate()!.integrity.status).toBe('suspect');
    const m = new Positioning({ origin: ORIGIN });
    m.addGnssFix(fix(0));
    expect(m.addGnssFix(fix(1, { mockLocation: true })).flags).toContain('receiver-spoofing');
    expect(m.estimate()!.integrity.status).toBe('suspect');
  });

  it('jamming warning/critical degrades the status; ok restores it', () => {
    const eng = new Positioning({ origin: ORIGIN });
    eng.addGnssFix(fix(0, { jammingState: 1 }));
    expect(eng.estimate()!.integrity.status).toBe('nominal');
    eng.addGnssFix(fix(1, { jammingState: 2, jamInd: 180 }));
    expect(eng.estimate()!.integrity.status).toBe('degraded');
    expect(eng.estimate()!.integrity.flags).toContain('receiver-jamming');
    eng.addGnssFix(fix(2, { jammingState: 1 }));
    expect(eng.estimate()!.integrity.status).toBe('nominal');
  });

  it('a real UBX capture with spoofDetState=1 replays without receiver alarms', () => {
    const ubx = parseUbx(readFileSync(path.join(FX, 'pyubx2-pygpsdata-MIXED.log'))).epochs;
    const r = replay(ubx, {});
    expect(r.fixesUsed).toBeGreaterThan(30);
    expect(r.flagCounts['receiver-spoofing'] ?? 0).toBe(0);
  });
});
