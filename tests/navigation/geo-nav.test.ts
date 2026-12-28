import { describe, it, expect } from 'vitest';
import {
  checkGeofences,
  planRoute,
  remainingRoute,
  StubMapProvider,
  NoRouteError,
  signedDistanceToPolygon,
  type Geofence,
} from '../../src/navigation/geo-nav.js';
import { LocalFrame } from '../../src/positioning/geodesy.js';

const frame = new LocalFrame({ lat: 51.5007, lon: -0.1246, alt: 20 });
const geo = (x: number, y: number) => frame.toGeodetic({ x, y, z: 0 });

describe('geofences', () => {
  const yard: Geofence = {
    id: 'yard',
    kind: 'keep-in',
    shape: { type: 'polygon', vertices: [geo(0, 0), geo(100, 0), geo(100, 60), geo(0, 60)] },
  };
  const pond: Geofence = { id: 'pond', kind: 'keep-out', shape: { type: 'circle', center: geo(50, 30), radiusM: 10 } };

  it('signed distance to a polygon is positive inside, negative outside', () => {
    const sq = [{ x: 0, y: 0, z: 0 }, { x: 10, y: 0, z: 0 }, { x: 10, y: 10, z: 0 }, { x: 0, y: 10, z: 0 }];
    expect(signedDistanceToPolygon({ x: 5, y: 5, z: 0 }, sq)).toBeCloseTo(5, 9);
    expect(signedDistanceToPolygon({ x: 13, y: 5, z: 0 }, sq)).toBeCloseTo(-3, 9);
  });

  it('ok well inside the yard and away from the pond', () => {
    const r = checkGeofences({ x: 20, y: 20, z: 0 }, 2, [yard, pond], frame);
    expect(r.status).toBe('ok');
    expect(r.fences.find(f => f.id === 'yard')!.relation).toBe('inside');
    expect(r.fences.find(f => f.id === 'pond')!.relation).toBe('outside');
  });

  it('violation inside a keep-out; uncertainty near a boundary is reported, not hidden', () => {
    expect(checkGeofences({ x: 50, y: 30, z: 0 }, 2, [pond], frame).status).toBe('violation');
    // 1.5 m inside the yard edge: exact position says inside, but a 5 m accuracy circle straddles the edge
    const near = { x: 1.5, y: 30, z: 0 };
    expect(checkGeofences(near, 0, [yard], frame).status).toBe('ok');
    const r = checkGeofences(near, 5, [yard], frame);
    expect(r.status).toBe('possible-violation');
    expect(r.fences[0]!.relation).toBe('uncertain');
    expect(checkGeofences({ x: -20, y: 30, z: 0 }, 5, [yard], frame).status).toBe('violation');
  });
});

describe('planRoute (2D grid A*)', () => {
  it('straight line when nothing is in the way; ETA = distance / speed', () => {
    const r = planRoute({ x: 0, y: 0, z: 0 }, { x: 30, y: 40, z: 0 }, { frame, speedMps: 2 });
    expect(r.distanceM).toBeCloseTo(50, 6);
    expect(r.waypoints).toHaveLength(2);
    expect(r.etaSeconds).toBeCloseTo(25, 6);
    expect(r.waypoints[1]!.wgs84.lat).toBeCloseTo(geo(30, 40).lat, 9);
  });

  it('routes around a wall from the map provider without crossing it', () => {
    // Wall from y=-20..20 at x=10..11, gap nowhere inside the margin except around the ends
    const map = new StubMapProvider('site-A', [{ type: 'rect', min: { x: 10, y: -20 }, max: { x: 11, y: 20 } }]);
    const r = planRoute({ x: 0, y: 0, z: 0 }, { x: 20, y: 0, z: 0 }, { frame, map, clearance: 0.4 });
    expect(r.distanceM).toBeGreaterThan(40); // must go around a 40 m wall
    expect(r.mapId).toBe('site-A');
    // no segment passes through the wall (+ clearance)
    for (let i = 1; i < r.waypoints.length; i++) {
      const a = r.waypoints[i - 1]!.enu, b = r.waypoints[i]!.enu;
      for (let t = 0; t <= 1; t += 0.01) {
        const p = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: 0 };
        expect(map.isBlocked(p, 0.2)).toBe(false);
      }
    }
  });

  it('avoids keep-out fences and refuses a goal inside one', () => {
    const fence: Geofence = { id: 'no-go', kind: 'keep-out', shape: { type: 'circle', center: geo(15, 0), radiusM: 5 } };
    const r = planRoute({ x: 0, y: 0, z: 0 }, { x: 30, y: 0, z: 0 }, { frame, fences: [fence] });
    expect(r.distanceM).toBeGreaterThan(30);
    for (const w of r.waypoints) expect(checkGeofences(w.enu, 0, [fence], frame).status).toBe('ok');
    expect(() => planRoute({ x: 0, y: 0, z: 0 }, { x: 15, y: 1, z: 0 }, { frame, fences: [fence] })).toThrow(NoRouteError);
  });

  it('stays inside a keep-in fence and reports unreachable goals', () => {
    const corridor: Geofence = {
      id: 'corridor',
      kind: 'keep-in',
      shape: { type: 'polygon', vertices: [geo(-2, -2), geo(40, -2), geo(40, 2), geo(-2, 2)] },
    };
    const r = planRoute({ x: 0, y: 0, z: 0 }, { x: 35, y: 0, z: 0 }, { frame, fences: [corridor] });
    for (const w of r.waypoints) expect(Math.abs(w.enu.y)).toBeLessThan(2);
    // Blocked corridor: no route
    const map = new StubMapProvider('m', [{ type: 'rect', min: { x: 20, y: -5 }, max: { x: 21, y: 5 } }]);
    expect(() => planRoute({ x: 0, y: 0, z: 0 }, { x: 35, y: 0, z: 0 }, { frame, fences: [corridor], map })).toThrow(/unreachable/);
  });

  it('refuses grids that are too large instead of hanging', () => {
    expect(() => planRoute({ x: 0, y: 0, z: 0 }, { x: 5000, y: 5000, z: 0 }, { frame, resolution: 0.5 })).toThrow(/coarser resolution/);
  });

  it('remainingRoute projects the robot onto the route', () => {
    const map = new StubMapProvider('m', [{ type: 'rect', min: { x: 10, y: -1 }, max: { x: 11, y: 30 } }]);
    const r = planRoute({ x: 0, y: 0, z: 0 }, { x: 20, y: 0, z: 0 }, { frame, map, speedMps: 1 });
    const start = remainingRoute(r, { x: 0, y: 0, z: 0 });
    expect(start.remainingM).toBeCloseTo(r.distanceM, 6);
    const end = remainingRoute(r, { x: 20, y: 0, z: 0 });
    expect(end.remainingM).toBeCloseTo(0, 6);
    expect(remainingRoute(r, r.waypoints[1]!.enu, 2).etaSeconds).toBeCloseTo((r.distanceM - Math.hypot(r.waypoints[1]!.enu.x, r.waypoints[1]!.enu.y)) / 2, 6);
  });
});
