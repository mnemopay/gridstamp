/**
 * Deterministic trajectory + sensor simulator for positioning tests.
 * Seeded PRNG so every run sees the same noise.
 */
import type { Vec3 } from '../../src/types/index.js';
import { LocalFrame, type Geodetic } from '../../src/positioning/geodesy.js';
import type { GnssFix, OdometryReading } from '../../src/positioning/positioning.js';

/** mulberry32 */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Standard normal via Box-Muller. */
export function gauss(r: () => number): number {
  let u = 0;
  while (u === 0) u = r();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * r());
}

export const ORIGIN: Geodetic = { lat: 6.5244, lon: 3.3792, alt: 40 }; // Lagos
export const T0 = 1_766_000_000_000;

export interface TruthSample {
  t: number; // Unix ms
  pos: Vec3; // ENU
  vel: Vec3; // ENU
}

/** Piecewise trajectory: list of (durationS, velocity ENU). Sampled every dtMs. */
export function trajectory(legs: { durationS: number; vel: Vec3 }[], dtMs = 100, start: Vec3 = { x: 0, y: 0, z: 0 }): TruthSample[] {
  const out: TruthSample[] = [];
  let p = { ...start };
  let t = T0;
  out.push({ t, pos: { ...p }, vel: legs[0]?.vel ?? { x: 0, y: 0, z: 0 } });
  for (const leg of legs) {
    const steps = Math.round((leg.durationS * 1000) / dtMs);
    for (let i = 0; i < steps; i++) {
      t += dtMs;
      p = { x: p.x + leg.vel.x * dtMs / 1000, y: p.y + leg.vel.y * dtMs / 1000, z: p.z + leg.vel.z * dtMs / 1000 };
      out.push({ t, pos: { ...p }, vel: leg.vel });
    }
  }
  return out;
}

export function gnssFix(frame: LocalFrame, s: TruthSample, sigmaH: number, r: () => number, offset: Vec3 = { x: 0, y: 0, z: 0 }, sigmaV = sigmaH * 1.5): GnssFix {
  const enu = {
    x: s.pos.x + offset.x + sigmaH * gauss(r),
    y: s.pos.y + offset.y + sigmaH * gauss(r),
    z: s.pos.z + offset.z + sigmaV * gauss(r),
  };
  const g = frame.toGeodetic(enu);
  return { timestamp: s.t, lat: g.lat, lon: g.lon, alt: g.alt, horizontalAccuracy: sigmaH, verticalAccuracy: sigmaV };
}

export function odometry(s: TruthSample, sigma: number, r: () => number): OdometryReading {
  return {
    timestamp: s.t,
    velocity: { x: s.vel.x + sigma * gauss(r), y: s.vel.y + sigma * gauss(r), z: s.vel.z + sigma * gauss(r) },
    sigma,
  };
}

export function horizErr(a: Vec3, b: Vec3): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}
