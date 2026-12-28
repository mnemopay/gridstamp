import { describe, it, expect } from 'vitest';
import { GpsToolSession, GPS_TOOLS } from '../../src/mcp/gps-tools.js';
import { generateProvenanceKey, exportPublicKeyPem } from '../../src/provenance/index.js';
import { verifyLocationChain, type LocationProof } from '../../src/positioning/location-proof.js';
import { LocalFrame } from '../../src/positioning/geodesy.js';

const key = generateProvenanceKey();
const ORIGIN = { lat: 40.7128, lon: -74.006, alt: 10 };
const frame = new LocalFrame(ORIGIN);
const T0 = 1_766_000_000_000;

function session(store?: LocationProof[]) {
  let t = T0;
  const s = new GpsToolSession({
    robotId: 'mcp-robot',
    signingKey: key,
    now: () => t,
    persist: store ? { load: () => [...store], save: p => { store.length = 0; store.push(...p); } } : undefined,
  });
  return { s, advance: (ms: number) => { t += ms; return t; } };
}
const json = (r: any) => JSON.parse(r.content[0].text);

describe('MCP GPS tools', () => {
  it('declares locate / navigate_to / geofence_check / prove_location with JSON schemas', () => {
    const names = GPS_TOOLS.map(t => t.name);
    for (const n of ['locate', 'navigate_to', 'geofence_set', 'geofence_check', 'prove_location', 'report_gnss_fix', 'report_odometry']) {
      expect(names).toContain(n);
    }
    for (const t of GPS_TOOLS) expect(t.inputSchema.type).toBe('object');
  });

  it('ignores non-GPS tool names (server falls through to its own tools)', () => {
    expect(session().s.handle('stamp_location', {})).toBeUndefined();
  });

  it('locate before any fix says unavailable; after fixes returns position + accuracy + integrity', () => {
    const { s, advance } = session();
    expect(json(s.handle('locate')!).status).toBe('unavailable');
    for (let i = 0; i < 5; i++) {
      const r = json(s.handle('report_gnss_fix', { lat: ORIGIN.lat, lon: ORIGIN.lon, alt: ORIGIN.alt, horizontalAccuracy: 3 })!);
      expect(r.accepted).toBe(true);
      advance(1000);
    }
    const loc = json(s.handle('locate')!);
    expect(loc.wgs84.lat).toBeCloseTo(ORIGIN.lat, 5);
    expect(loc.accuracy.horizontal95).toBeLessThan(8);
    expect(loc.integrity.status).toBe('nominal');
  });

  it('a spoofed jump is flagged and navigate_to then refuses to plan', () => {
    const { s, advance } = session();
    for (let i = 0; i < 10; i++) {
      s.handle('report_gnss_fix', { lat: ORIGIN.lat, lon: ORIGIN.lon, alt: ORIGIN.alt, horizontalAccuracy: 3 });
      s.handle('report_odometry', { east: 0, north: 0 });
      advance(1000);
    }
    const far = frame.toGeodetic({ x: 500, y: 0, z: 0 });
    const r = json(s.handle('report_gnss_fix', { lat: far.lat, lon: far.lon, alt: far.alt, horizontalAccuracy: 3 })!);
    expect(r.accepted).toBe(false);
    expect(r.flags).toContain('gnss-innovation-outlier');
    expect(r.integrity).toBe('suspect');
    const target = frame.toGeodetic({ x: 20, y: 10, z: 0 });
    const nav = s.handle('navigate_to', { lat: target.lat, lon: target.lon })!;
    expect(nav.isError).toBe(true);
    expect(nav.content[0]!.text).toMatch(/integrity is suspect/);
    const forced = s.handle('navigate_to', { lat: target.lat, lon: target.lon, allowUntrustedPosition: true })!;
    expect(forced.isError).toBeFalsy();
  });

  it('navigate_to routes around a keep-out fence; geofence_check uses the accuracy radius', () => {
    const { s, advance } = session();
    for (let i = 0; i < 5; i++) {
      s.handle('report_gnss_fix', { lat: ORIGIN.lat, lon: ORIGIN.lon, alt: ORIGIN.alt, horizontalAccuracy: 2 });
      advance(1000);
    }
    const c = frame.toGeodetic({ x: 15, y: 0, z: 0 });
    expect(json(s.handle('geofence_set', { id: 'pit', kind: 'keep-out', circle: { lat: c.lat, lon: c.lon, radiusM: 5 } })!).total).toBe(1);
    const goal = frame.toGeodetic({ x: 30, y: 0, z: 0 });
    const nav = json(s.handle('navigate_to', { lat: goal.lat, lon: goal.lon, speedMps: 1.5 })!);
    expect(nav.distanceM).toBeGreaterThan(30);
    expect(nav.etaSeconds).toBeCloseTo(nav.distanceM / 1.5, 6);
    expect(nav.fencesApplied).toEqual(['pit']);

    expect(json(s.handle('geofence_check')!).status).toBe('ok');
    expect(json(s.handle('geofence_check', { lat: c.lat, lon: c.lon })!).status).toBe('violation');
    const edge = frame.toGeodetic({ x: 15, y: 6, z: 0 }); // 1 m outside the circle
    expect(json(s.handle('geofence_check', { lat: edge.lat, lon: edge.lon, radiusM: 3 })!).status).toBe('possible-violation');
    expect(json(s.handle('geofence_set', { id: 'pit', remove: true })!).removed).toBe(true);
  });

  it('prove_location signs a chained, verifiable location proof and persists the chain', () => {
    const store: LocationProof[] = [];
    const { s, advance } = session(store);
    s.handle('report_gnss_fix', { lat: ORIGIN.lat, lon: ORIGIN.lon, alt: ORIGIN.alt, horizontalAccuracy: 3 });
    const p1 = json(s.handle('prove_location', { label: 'pickup' })!);
    advance(1000);
    s.handle('report_gnss_fix', { lat: ORIGIN.lat, lon: ORIGIN.lon, alt: ORIGIN.alt, horizontalAccuracy: 3 });
    const p2 = json(s.handle('prove_location', { requiredAccuracyM: 1 })!);
    expect(p1.payload.passed).toBe(true);
    expect(p2.payload.passed).toBe(false); // 95% radius not within 1 m
    expect(store).toHaveLength(2);
    expect(verifyLocationChain(store, exportPublicKeyPem(key)).valid).toBe(true);
    // a new session over the same store continues the chain
    const again = new GpsToolSession({ robotId: 'mcp-robot', signingKey: key, persist: { load: () => [...store], save: p => { store.length = 0; store.push(...p); } } });
    again.handle('report_gnss_fix', { lat: ORIGIN.lat, lon: ORIGIN.lon, horizontalAccuracy: 3, timestamp: T0 + 5000 });
    again.handle('prove_location', {});
    expect(verifyLocationChain(store, exportPublicKeyPem(key))).toMatchObject({ valid: true, length: 3 });
  });

  it('input errors come back as tool errors, not exceptions', () => {
    const { s } = session();
    expect(s.handle('report_gnss_fix', { lat: 'x', lon: 0, horizontalAccuracy: 3 })!.isError).toBe(true);
    expect(s.handle('report_gnss_fix', { lat: 0, lon: 0 })!.isError).toBe(true);
    expect(s.handle('geofence_set', { id: 'a', kind: 'keep-out' })!.isError).toBe(true);
    expect(s.handle('prove_location', {})!.isError).toBe(true); // no position yet
    const noKey = new GpsToolSession({ robotId: 'r' });
    noKey.handle('report_gnss_fix', { lat: 0, lon: 0, horizontalAccuracy: 3 });
    expect(noKey.handle('prove_location', {})!.content[0]!.text).toMatch(/Ed25519/);
  });
});
