import { describe, it, expect } from 'vitest';
import {
  geodeticToEcef,
  ecefToGeodetic,
  geodeticToEnu,
  enuToGeodetic,
  haversineMeters,
  LocalFrame,
  SiteFrame,
  WGS84_A,
  WGS84_B,
} from '../../src/positioning/geodesy.js';

describe('WGS84 <-> ECEF', () => {
  it('matches closed-form reference points', () => {
    const eq = geodeticToEcef({ lat: 0, lon: 0, alt: 0 });
    expect(eq.x).toBeCloseTo(WGS84_A, 6);
    expect(eq.y).toBeCloseTo(0, 6);
    expect(eq.z).toBeCloseTo(0, 6);
    const lon90 = geodeticToEcef({ lat: 0, lon: 90, alt: 100 });
    expect(lon90.x).toBeCloseTo(0, 6);
    expect(lon90.y).toBeCloseTo(WGS84_A + 100, 6);
    const pole = geodeticToEcef({ lat: 90, lon: 0, alt: 0 });
    expect(pole.z).toBeCloseTo(WGS84_B, 6);
    expect(Math.hypot(pole.x, pole.y)).toBeLessThan(1e-6);
  });

  it('round-trips to sub-millimetre across the globe and heights', () => {
    for (const lat of [-89.9, -60, -33.9, 0, 6.52, 45, 78.2, 89.99]) {
      for (const lon of [-179.9, -122.4, 0, 3.38, 151.2, 180]) {
        for (const alt of [-100, 0, 40, 8848, 35_786_000]) {
          const back = ecefToGeodetic(geodeticToEcef({ lat, lon, alt }));
          const d = Math.hypot(
            ...Object.values(geodeticToEcef(back)).map((v, i) => v - Object.values(geodeticToEcef({ lat, lon, alt }))[i]!),
          );
          expect(d).toBeLessThan(1e-3);
          expect(back.alt).toBeCloseTo(alt, 3);
        }
      }
    }
  });

  it('handles points on the polar axis', () => {
    const g = ecefToGeodetic({ x: 0, y: 0, z: -(WGS84_B + 12) });
    expect(g.lat).toBe(-90);
    expect(g.alt).toBeCloseTo(12, 6);
  });
});

describe('ENU', () => {
  const origin = { lat: 6.5244, lon: 3.3792, alt: 40 };

  it('axes point east, north, up', () => {
    const north = geodeticToEnu({ lat: origin.lat + 0.001, lon: origin.lon, alt: 40 }, origin);
    expect(north.y).toBeGreaterThan(110);
    expect(Math.abs(north.x)).toBeLessThan(1e-6);
    const east = geodeticToEnu({ lat: origin.lat, lon: origin.lon + 0.001, alt: 40 }, origin);
    expect(east.x).toBeGreaterThan(100);
    expect(Math.abs(east.y)).toBeLessThan(0.01); // curvature makes this tiny, not zero
    const up = geodeticToEnu({ ...origin, alt: 140 }, origin);
    expect(up.z).toBeCloseTo(100, 6);
  });

  it('round-trips ENU -> WGS84 -> ENU to sub-millimetre within 20 km', () => {
    for (const v of [{ x: 0, y: 0, z: 0 }, { x: 1234.5, y: -987.6, z: 12 }, { x: -20_000, y: 15_000, z: -30 }]) {
      const back = geodeticToEnu(enuToGeodetic(v, origin), origin);
      expect(Math.hypot(back.x - v.x, back.y - v.y, back.z - v.z)).toBeLessThan(1e-3);
    }
  });

  it('ENU horizontal distance agrees with haversine to < 0.5% at 1 km', () => {
    const p = enuToGeodetic({ x: 600, y: 800, z: 0 }, origin);
    expect(haversineMeters(origin, p)).toBeGreaterThan(995);
    expect(haversineMeters(origin, p)).toBeLessThan(1005);
  });
});

describe('SiteFrame', () => {
  const frame = new LocalFrame({ lat: 37.7749, lon: -122.4194, alt: 10 });

  it('site <-> ENU <-> WGS84 round-trips with rotation, translation and scale', () => {
    const site = new SiteFrame('wh-1', frame, Math.PI / 6, { x: 50, y: -20, z: 1.5 }, 1.0);
    const p = { x: 12.3, y: 45.6, z: 0.8 };
    const back = site.geodeticToSite(site.siteToGeodetic(p));
    expect(Math.hypot(back.x - p.x, back.y - p.y, back.z - p.z)).toBeLessThan(1e-3);
    // site +x is rotated 30 deg CCW from east
    const e = site.siteToEnu({ x: 1, y: 0, z: 0 });
    expect(e.x - 50).toBeCloseTo(Math.cos(Math.PI / 6), 9);
    expect(e.y + 20).toBeCloseTo(Math.sin(Math.PI / 6), 9);
  });

  it('fits yaw / translation / scale from surveyed control points', () => {
    const truth = new SiteFrame('truth', frame, -0.7, { x: -30, y: 80, z: 2 }, 1.02);
    const sitePts = [{ x: 0, y: 0, z: 0 }, { x: 40, y: 0, z: 0 }, { x: 40, y: 25, z: 0 }, { x: 0, y: 25, z: 0 }];
    const fit = SiteFrame.fromControlPoints('fit', frame, sitePts.map(s => ({ site: s, geodetic: truth.siteToGeodetic(s) })));
    expect(fit.yawRad).toBeCloseTo(-0.7, 6);
    expect(fit.scale).toBeCloseTo(1.02, 6);
    expect(fit.translation.x).toBeCloseTo(-30, 3);
    expect(fit.translation.y).toBeCloseTo(80, 3);
    expect(fit.translation.z).toBeCloseTo(2, 3);
  });

  it('rejects degenerate input', () => {
    expect(() => SiteFrame.fromControlPoints('x', frame, [{ site: { x: 0, y: 0, z: 0 }, geodetic: frame.origin }])).toThrow(/at least 2/);
    expect(() => new SiteFrame('x', frame, 0, { x: 0, y: 0, z: 0 }, 0)).toThrow(/scale/);
    expect(() => new LocalFrame({ lat: 91, lon: 0 })).toThrow(/latitude/i);
  });
});
