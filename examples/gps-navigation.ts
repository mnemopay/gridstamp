/**
 * GridStamp GPS layer: a runnable end-to-end example. No API keys, no network.
 *
 *   npm run example:gps
 *
 * A delivery robot in a simulated yard:
 *   1. fuses noisy GNSS (3 m) with wheel odometry -> position + 95% radius + integrity
 *   2. plans a route around a keep-out geofence and a wall to the drop-off (A*)
 *   3. drives it; halfway, a spoofer pulls GNSS 120 m away -> flagged, rejected,
 *      the robot keeps going on odometry and the position stays honest
 *   4. signs location proofs along the way and verifies the chain with only
 *      the public key (what an insurer or auditor would do)
 *
 * Sensors are simulated here. On a robot, feed your receiver's fixes
 * (lat/lon/alt + reported accuracy) and odometry velocity rotated into ENU.
 */
import {
  Positioning,
  LocalFrame,
  createLocationProof,
  verifyLocationChain,
  type LocationProof,
} from '../src/positioning/index.js';
import { planRoute, remainingRoute, checkGeofences, StubMapProvider, type Geofence } from '../src/navigation/index.js';
import { generateProvenanceKey, exportPublicKeyPem } from '../src/provenance/index.js';

// Deterministic noise so the output is reproducible
let seed = 42;
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
const gauss = () => Math.sqrt(-2 * Math.log(rand() || 1e-12)) * Math.cos(2 * Math.PI * rand());

const ORIGIN = { lat: 6.4281, lon: 3.4219, alt: 12 }; // a yard in Lagos
const frame = new LocalFrame(ORIGIN);
const geo = (x: number, y: number) => frame.toGeodetic({ x, y, z: 0 });

// Site data (would come from your own map / config)
const map = new StubMapProvider('yard-v1', [{ type: 'rect', min: { x: 20, y: -15 }, max: { x: 21, y: 10 } }]); // a wall
const fences: Geofence[] = [
  { id: 'loading-bay', kind: 'keep-out', shape: { type: 'circle', center: geo(35, -5), radiusM: 6 } },
  { id: 'yard', kind: 'keep-in', shape: { type: 'polygon', vertices: [geo(-10, -30), geo(70, -30), geo(70, 30), geo(-10, 30)] } },
];
const dropOff = { x: 55, y: 0, z: 0 };

const key = generateProvenanceKey(); // in production: loadOrCreateProvenanceKey()
const robotId = 'DLV-DEMO-GPS';
const gps = new Positioning({ origin: ORIGIN });
const proofs: LocationProof[] = [];
const prove = (label: string) => {
  const est = gps.estimate()!;
  // 8 m: with a 3 m receiver the honest 95% radius is ~5.5 m, because part of
  // real GNSS error is time-correlated and does not average away (GPS-DESIGN 5.1).
  proofs.push(createLocationProof(est, { robotId, key, label, requiredAccuracy: 8, prev: proofs[proofs.length - 1] ?? null }));
  const p = proofs[proofs.length - 1]!.payload;
  console.log(`  proof #${proofs.length} "${label}": passed=${p.passed} integrity=${p.integrity.status} r95=${p.accuracy.horizontal95.toFixed(2)} m`);
};
const fmt = (v: { x: number; y: number }) => `(${v.x.toFixed(1)}, ${v.y.toFixed(1)})`;

let t = 1_766_000_000_000;
let truth = { x: 0, y: 0, z: 0 };

// 1. Warm up at the depot: 10 s of GNSS while stationary
console.log('1. Where am I?');
for (let i = 0; i < 100; i++) {
  t += 100;
  if (gps.initialized) gps.addOdometry({ timestamp: t, velocity: { x: 0.1 * gauss(), y: 0.1 * gauss(), z: 0 }, sigma: 0.1 });
  if (i % 10 === 0) {
    const g = frame.toGeodetic({ x: truth.x + 3 * gauss(), y: truth.y + 3 * gauss(), z: 4 * gauss() });
    gps.addGnssFix({ timestamp: t, lat: g.lat, lon: g.lon, alt: g.alt, horizontalAccuracy: 3, verticalAccuracy: 4 });
  }
}
let est = gps.estimate()!;
console.log(`  at ${est.wgs84.lat.toFixed(6)}, ${est.wgs84.lon.toFixed(6)}  ENU ${fmt(est.enu)}  95% radius ${est.accuracy.horizontal95.toFixed(2)} m  integrity ${est.integrity.status}`);
console.log(`  geofences: ${checkGeofences(est.enu, est.accuracy.horizontal95, fences, frame).status}`);
prove('depot');

// 2. How do I get to the drop-off?
console.log('\n2. How do I get there?');
const route = planRoute(est.enu, dropOff, { frame, map, fences, speedMps: 1.5, clearance: 0.5 });
console.log(`  ${route.waypoints.length} waypoints, ${route.distanceM.toFixed(1)} m, ETA ${route.etaSeconds.toFixed(0)} s (straight line would be ${Math.hypot(dropOff.x - est.enu.x, dropOff.y - est.enu.y).toFixed(1)} m)`);
console.log('  ' + route.waypoints.map(w => fmt(w.enu)).join(' -> '));

// 3. Drive it, with a spoofer switching on halfway
console.log('\n3. Driving (spoofer turns on at 50% of the route)');
const speed = 1.5;
let spoofOn = false;
let reported = false;
for (let leg = 1; leg < route.waypoints.length; leg++) {
  const target = route.waypoints[leg]!.enu;
  while (Math.hypot(target.x - truth.x, target.y - truth.y) > 0.15) {
    t += 100;
    const dx = target.x - truth.x, dy = target.y - truth.y, d = Math.hypot(dx, dy);
    const step = Math.min(d, speed * 0.1);
    const v = { x: (dx / d) * speed, y: (dy / d) * speed, z: 0 };
    truth = { x: truth.x + (dx / d) * step, y: truth.y + (dy / d) * step, z: 0 };
    gps.addOdometry({ timestamp: t, velocity: { x: v.x + 0.1 * gauss(), y: v.y + 0.1 * gauss(), z: 0 }, sigma: 0.1 });
    const rem = remainingRoute(route, truth);
    if (!spoofOn && rem.remainingM < route.distanceM / 2) {
      spoofOn = true;
      console.log(`  [t+${((t - 1_766_000_000_000) / 1000).toFixed(0)} s] spoofer ON: GNSS now reports a point 120 m north`);
    }
    if ((t / 100) % 10 === 0) {
      const off = spoofOn ? 120 : 0;
      const g = frame.toGeodetic({ x: truth.x + 3 * gauss(), y: truth.y + off + 3 * gauss(), z: 4 * gauss() });
      const a = gps.addGnssFix({ timestamp: t, lat: g.lat, lon: g.lon, alt: g.alt, horizontalAccuracy: 3, verticalAccuracy: 4 });
      if (spoofOn && !reported) {
        reported = true;
        console.log(`  fix accepted=${a.accepted} flags=[${a.flags.join(', ')}]`);
        for (const th of a.threats) console.log(`    threat (${th.severity}): ${th.details}`);
        prove('spoof detected');
      }
    }
  }
}
est = gps.estimate()!;
console.log(`  arrived. true ${fmt(truth)}  estimated ${fmt(est.enu)}  error ${Math.hypot(est.enu.x - truth.x, est.enu.y - truth.y).toFixed(2)} m  r95 ${est.accuracy.horizontal95.toFixed(2)} m`);
console.log(`  integrity ${est.integrity.status} [${est.integrity.flags.join(', ')}]  GNSS accepted ${est.sources.gnssAccepted}, rejected ${est.sources.gnssRejected}`);
prove('drop-off');

// 4. An insurer verifies the chain with the public key only
console.log('\n4. Prove it (third-party check, public key only)');
const publicKeyPem = exportPublicKeyPem(key);
const wire = JSON.parse(JSON.stringify(proofs)) as LocationProof[];
console.log(`  chain: ${JSON.stringify(verifyLocationChain(wire, publicKeyPem))}`);
wire[2]!.payload.passed = true; // tamper: pretend the drop-off proof passed
console.log(`  after editing proof #3: ${JSON.stringify(verifyLocationChain(wire, publicKeyPem))}`);
console.log('\nNote: the drop-off proof is passed=false because GNSS was spoofed. The signature proves what the robot');
console.log('asserted and when; proveLocationWithVisual adds a cross-linked map-based spatial proof to show the camera agrees.');
