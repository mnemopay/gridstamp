# GridStamp GPS layer: design

Status: slices 1 and 2 implemented on `feat/gps-layer`. Slice 1 added positioning,
geofences, grid routing, signed location proofs and MCP tools. Slice 2 added a
real-log replay harness, calibration on real receiver data, receiver
spoofing/jamming flags, and a visual backstop that cross-links location proofs
with map-based spatial proofs. Everything under "Later slices" is design only.

## 1. Why

GridStamp today **proves where a robot was**. It signs camera frames and spatial
proofs with the robot's Ed25519 key. It checks a captured frame against a view
rendered from a stored Gaussian-splat map at the claimed pose. It also screens
pose claims for replay, adversarial patches, depth injection and kinematic GNSS
spoofing (`LocationSpoofDetector`).

It does not answer the questions an autonomous robot or an AI agent asks first:

| Question | Today | This layer |
|---|---|---|
| Where am I? | Caller supplies the pose | `Positioning` fuses GNSS + odometry + local anchors, with a 95% radius and an integrity verdict |
| How do I get to X? | `planPath` on a 3D voxel grid in an unspecified frame, no geofences, fixed 0.5 m/s ETA | `planRoute` in a WGS84-anchored ENU frame, keep-in/keep-out geofences, pluggable obstacle map, ETA at the robot's speed |
| Prove I'm where I say | Spatial proof against a splat map; MCP stamps sign whatever coordinate they are given | `location-fix` receipts sign the *fused* estimate with its uncertainty and integrity flags, hash-chained, verifiable offline |

The differentiator is not "GPS in TypeScript". It is that the position comes with an
honest uncertainty and an integrity verdict. The verdict is produced by the same
anti-spoofing logic GridStamp already uses for proof-of-presence. The result can be
signed as evidence a third party checks with only a public key.

## 2. Architecture

```
 sensors (robot side)                      GridStamp
 ─────────────────────                     ─────────────────────────────────────────────
 GNSS receiver ──fix(lat,lon,alt,σ)──► LocationSpoofDetector.checkPosition  (kinematic gate)
                                             │
                                             ▼
 wheel/visual odometry ──v_ENU──────►  Positioning  ── ConstantVelocityKalman (ENU)
 UWB / BLE / landmark ──pos,σ────────►    │   innovation gate (exclude 99.9% / alarm 99.999%)
 (cell / Wi-Fi: as coarse anchors)        │   GNSS-vs-odometry drift test (windowed)
                                          ▼
                                   PositionEstimate { enu, wgs84, σ, r95, integrity }
                                     │                 │                    │
                       geo-nav: planRoute,      createLocationProof     verifySpatial (existing)
                       checkGeofences, ETA      (Ed25519, chained)      splat-map proof at the pose
                                     │                 │
                                     └──── MCP: locate / navigate_to / geofence_* / prove_location
```

Code map (first slice):

| File | What |
|---|---|
| `src/positioning/geodesy.ts` | WGS84 ↔ ECEF ↔ ENU, `LocalFrame`, `SiteFrame` (per-site map frame, fit from control points), haversine |
| `src/positioning/kalman.ts` | Constant-velocity Kalman filter (per ENU axis), NIS for gating, chi-square constants |
| `src/positioning/positioning.ts` | `Positioning`: fusion, integrity flags and status, re-acquisition policy |
| `src/positioning/location-proof.ts` | `createLocationProof`, `verifyLocationProof`, `verifyLocationChain` |
| `src/navigation/geo-nav.ts` | Geofences, `MapProvider` + `StubMapProvider`, `planRoute` (2D A*), `remainingRoute` |
| `src/mcp/gps-tools.ts` | MCP tool definitions + `GpsToolSession`, wired into `src/mcp/server.ts` |
| `src/antispoofing/detector.ts` | `LocationSpoofDetector.checkPosition()` added; `check(frame)` now delegates to it |
| `src/positioning/gnss-logs.ts` (slice 2) | Parsers: NMEA 0183 (GGA/RMC/GSA/GST), u-blox UBX (NAV-PVT, NAV-STATUS, MON-HW, MON-RF), Android GnssLogger `Fix` rows; `epochToFix` |
| `src/positioning/replay.ts` (slice 2) | Replay runner: error vs ground truth, 95% coverage, integrity timeline, alarms, synthetic spoofing on real logs |
| `src/positioning/presets.ts` (slice 2) | `SLICE1_POSITIONING` (white-noise defaults) and `TUNED_POSITIONING` (real-data calibration, now the defaults) |
| `src/positioning/visual-backstop.ts` (slice 2) | `proveLocationWithVisual`, `verifyLocationVisualLink`, `mapPoseFromEnu` |
| `scripts/gnss-replay.ts` (slice 2) | CLI: replay one log or the whole benchmark (`--bench <data dir>`) |

## 3. Positioning sources and fusion

### 3.1 Sources

| Source | Input to `Positioning` | Typical 1σ | In slice 1 |
|---|---|---|---|
| GNSS (single-frequency, open sky) | `addGnssFix({lat, lon, alt?, horizontalAccuracy, verticalAccuracy?})` | 2–5 m | yes |
| GNSS RTK / PPP | same, with the receiver's (smaller) accuracy | 0.02–0.5 m | yes (no special handling) |
| Wheel / visual odometry, IMU integration | `addOdometry({velocity ENU, sigma})` | 0.05–0.2 m/s | yes |
| UWB ranging (solved position) | `addAnchorFix({source:'uwb', enu, accuracy})` | 0.1–0.3 m | yes |
| Visual landmark / fiducial / splat-map relocalisation | `addAnchorFix({source:'visual-anchor', ...})` | 0.05–1 m | yes (as a solved position) |
| BLE / Wi-Fi fingerprint | `addAnchorFix({source:'ble'|'wifi', ...})` | 2–10 m | yes (as a solved position) |
| Cell (cell-ID / OTDOA) | `addAnchorFix({source:'cell', ...})` | 50–1000 m | yes (as a solved position) |
| Raw IMU (accel/gyro) | — | — | later: needs orientation state |
| Raw UWB ranges / GNSS pseudoranges | — | — | later: tightly coupled updates |

Odometry is taken as a velocity already rotated into ENU. On a ground robot this means
the caller combines wheel speed with a heading from a compass, IMU or visual odometry.
Heading error turns directly into cross-track drift during dead reckoning. That is one
reason heading is part of the state in slice 3.

### 3.2 Filter

State per ENU axis: `[position, velocity]`. Process model: white-noise acceleration
(`accelNoise`, default 1.5 m/s² horizontal and 0.5 m/s² vertical). The three axes are
filtered independently. This is exact for GNSS (receivers report diagonal horizontal
and vertical sigmas) and for ENU velocity with diagonal noise. It drops the cross-axis
correlation of a rotated odometry covariance. That is a deliberate first-slice
simplification; slice 3 replaces it with a joint EKF.

A plain Kalman filter is the right first tool. All measurements are linear in ENU,
because GNSS is converted to ENU before the update. An EKF is only needed once heading,
raw ranges or pseudoranges enter the state.

### 3.3 Honest uncertainty

Every estimate reports:

- `sigma` per axis: the square roots of the filter's position variance plus the
  correlated share of GNSS error (`gnssCorrelatedFactor` x reported sigma, squared; slice 2).
  The filter averages white noise away, but it cannot average away multipath, so
  without this term the radius was badly overconfident on real logs (section 5.1).
- `accuracy.horizontal95` = 2.4477 × the larger horizontal σ (the 95% radius of a 2D
  Gaussian, made conservative by using the larger axis); `cep50`; `vertical95` = 1.96 σ_up.
- `estimate(at)` propagates without mutating the filter, so uncertainty visibly grows
  while no measurements arrive.

Measured on the simulator (seeded, white noise; see the tests):

| Scenario | Raw GNSS RMS | Fused RMS | Truth inside reported 95% radius |
|---|---|---|---|
| Moving L-route, 1.5 m/s, GNSS 3 m at 1 Hz + odometry 0.1 m/s at 10 Hz | 4.33 m | 0.66 m | 100% of epochs |
| Same route, GNSS only | 4.13 m | 2.98 m | 96.9% |
| Stationary, GNSS only | 4.54 m | 3.46 m | 93.4% |
| 60 s GNSS outage, odometry only | n/a | radius grows monotonically | > 90% during the outage (test-asserted) |

Without odometry, a constant-velocity model cannot know the robot is standing still, so
the smoothing is modest. Odometry is what buys the accuracy.

These are slice-1 simulator numbers. On real logs (section 5.1) fusion barely beats
the raw receiver when GNSS is the only absolute source: the error that matters is
time-correlated multipath, which no filter removes. Real-data fused RMS with
odometry was 2.6 m vs 2.8 m raw (u-blox F9P, urban Hong Kong), 3.5 vs 3.9 m (Pixel 4)
and 0.53 vs 0.53 m (F9K RTK float). The exception is a tunnel, where dead reckoning
through the 150 s outage gave 2.2 m vs 11.3 m raw. The odometry in all of these is
synthetic: ground-truth velocity plus 0.1 m/s white noise, with no scale or heading
bias, so these figures are optimistic. What fusion adds is continuity and
integrity, not accuracy.

## 4. Coordinate frames

- **WGS84 geodetic** (lat, lon, height above the ellipsoid). This is what a receiver
  reports. It is *not* height above mean sea level; a geoid model (EGM2008) is a
  later, optional addition.
- **ECEF.** Exact conversions: the closed form in one direction and an iterative
  inverse in the other. The round trip is tested to under 1 mm for latitudes from −89.9° to
  89.99°, all longitudes, and heights from −100 m to geostationary altitude.
- **Local ENU** (`LocalFrame`), anchored at an origin. By default that is the first
  fix, or it can be configured. The filter, routing and geofences all run here. It is
  accurate for areas of a few tens of kilometres; for longer missions, re-anchor
  (slice 4: automatic origin hand-over).
- **Site frame** (`SiteFrame`) for a warehouse floor plan or splat map: 2D rotation
  (yaw), translation, optional scale and vertical offset relative to ENU. It can be fit
  from at least 2 surveyed control points (least-squares similarity); the test recovers
  yaw, scale and translation to 1e-6 rad, 1e-6 and 1 mm. Splat maps in
  `ReferenceMapStore` use their own frame, and a `SiteFrame` per map is the bridge
  between a GNSS position and `verifySpatial` at that pose.

## 5. Integrity and anti-spoofing (the differentiator)

GridStamp already screens pose claims with `LocationSpoofDetector`, a kinematic
plausibility gate covering teleport, impossible acceleration, static pull-off jumps and
time regression. This layer adds `checkPosition()` to it, so raw GNSS fixes go through
**the same gate** as frame poses. Kinematic history is shared, so a spoofed position
claim is judged by the same rules whichever path it arrives on.

Layered checks on every GNSS fix:

1. **Kinematic gate** (existing detector). A threat only counts when the fix is also more
   than 4σ of its *own* reported accuracy away from the prediction. Raw fix-to-fix noise
   otherwise looks like "acceleration". Critical threats (teleport, same-time
   different-place) reject the fix even when the filter is uncertain enough to accept it.
2. **Innovation gate, exclusion.** NIS (normalised innovation squared) above the 99.9%
   chi-square quantile means the fix is not fused. The estimate stays protected.
3. **Innovation gate, alarm.** NIS above 99.999%, *or* two exclusions within 10 s, *or* a
   critical kinematic threat latches integrity `suspect`. This split follows RAIM's fault
   detection and exclusion (FDE): dropping an odd fix is cheap, calling "spoofed" must be
   rare. Measured on clean simulated runs, 0 of 500 runs ever went `suspect` and 51 of
   65,500 fixes were quietly excluded (0.08%). An earlier single-gate version raised a
   false "suspect" in 12–14% of 130 s runs. With the slice-2 defaults, on the same
   white-noise route: 0 of 500 runs went suspect, 16 of 65,500 fixes were excluded
   (0.02%), and the 95% radius covered the truth at 100% of epochs.
4. **GNSS-vs-odometry drift test.** While odometry is fresh, the mean horizontal
   innovation over the last 20 accepted fixes is tested against its expected spread
   (chi-square, 2 dof). This catches the slow "pull-off" that never trips a
   single-fix gate. Since slice 2:
   - the spread includes the correlated GNSS share, which does not average down;
   - the gate is 99.9% (13.82) instead of 99.999%;
   - the window restarts after a GNSS gap (tunnel, outage), because fixes on either
     side of a gap are not one sequence. On the Tunnel-1 replay, the receiver's
     re-convergence transients right after the exit were raising a false alarm.

   Simulated detection, 50 of 50 seeds at each rate (white noise, GNSS 3 m at 1 Hz,
   odometry 0.1 m/s):

   | Drift rate | Slice 1: median time to flag (offset) | Slice 2 defaults: median time to flag (offset) |
   |---|---|---|
   | 0.2 m/s | 31 s (6.2 m) | 87 s (17.4 m) |
   | 0.5 m/s | 17 s (8.5 m) | 31 s (15.5 m) |
   | 1.0 m/s | 12 s (12 m) | 16 s (16 m) |

   Slice 2 is slower on purpose. On clean real logs, the slice-1 settings raised 3, 9,
   15 and 5 unjustified alarms per 5 runs on the four F9P / Pixel 4 logs. Slice 2
   raised none (section 5.1).

5. **Conflict hold (slice 2).** After an alarm while odometry is fresh (a jump, a
   critical kinematic threat, or the drift test), GNSS is no longer fused. The
   engine dead-reckons until `clearSuspectAfter` (3) *consecutive* fixes agree
   with the estimate under the variance frozen at the alarm.
   - Without the freeze, the growth of the dead-reckoning variance eventually
     reopens the gate to a persistent spoof.
   - Without the consecutive rule, single fixes with a large reported sigma leaked
     through one at a time. On the F9K replay they walked the estimate 23 m onto a
     25 m spoof.
   - Measured effect (ablation, section 5.1): it decides the Pixel 4 25 m jump case
     (held 0/10 without it, 10/10 with it) and trims the worst drift drag (87 m to
     75 m). Elsewhere it changes little.

6. **Receiver integrity flags (slice 2).** `GnssFix.receiver` carries u-blox
   `spoofDetState` (NAV-STATUS), `jammingState` / `jamInd` (MON-HW, MON-RF),
   `carrSoln`, and Android `mockLocation`. The parsers fill these in from logs.
   - spoofDetState >= 2 or a mock location gives `receiver-spoofing`, which latches
     `suspect`. By default the fix is not fused (`receiverSpoofPolicy: 'reject'`).
     The latch clears only after the receiver reports clean for 3 accepted fixes.
   - jammingState 2 (warning) or 3 (critical) gives `receiver-jamming`, status
     `degraded`.
   - Fields that are absent change nothing: a log without NAV-STATUS says nothing
     about spoofing either way.

7. **Re-acquisition policy.** After 5 consecutive rejected fixes that agree with each other,
   the engine re-initialises on them *only if no fresh odometry contradicts them*, and
   reports `reacquired` + `suspect`. With fresh odometry it never re-initialises on its own:
   a persistent GNSS/odometry disagreement stays `suspect` until GNSS agrees again or an
   operator calls `reset()`.

Integrity status: `nominal` | `degraded` (dead reckoning, poor receiver accuracy,
anchor outlier) | `suspect` (any alarm above) | `unavailable` (no fresh source).

**What it cannot see.** It has no RF-level information: C/N0, AGC, clock jumps,
multi-constellation consistency and navigation-message authentication (Galileo OSNMA)
all live in the receiver. Slice 2 accepts the receiver's own spoofing and jamming
flags (item 6), but C/N0, AGC and OSNMA are not used yet.

A slow drift with **no** independent sensor to contradict it is undetectable here.
Two tests assert that limit: a simulated `KNOWN LIMIT` test, and its real-log
counterpart in `tests/positioning/replay.test.ts`. On the real log, the estimate
follows a 1 m/s drift more than 100 m off and never alarms. The answer is a second
independent source: odometry, UWB, or GridStamp's own map-based visual proof
(section 8.1).

### 5.1 Calibration on real receiver logs (slice 2)

Sources, licences and checksums are in [GPS-DATA.md](GPS-DATA.md).

- **Logs.** UrbanNav Hong Kong Medium-Urban-1 and Tunnel-1 (MIT): u-blox F9P and
  M8T NMEA with GST, and Pixel 4 NMEA with HDOP only, against NovAtel SPAN-CPT
  ground truth. Google MTV (Apache-2.0): u-blox F9K RTK-float NMEA against a
  NovAtel SPAN reference.
- **Tuning and validation split.** Parameters were tuned on Medium-Urban-1 F9P and
  Pixel 4. Tunnel-1, the F9K drive and the M8T were held out.
- **Odometry.** Synthetic: ground-truth velocity plus 0.1 m/s white noise at 10 Hz,
  over 5 seeds. That is optimistic, because real odometry has scale and heading bias.
- **Spoofing.** Synthetic, applied to the real fixes from t = 60 s (and from 300 s
  where the log is long enough).
- **Reproduce:** `npx tsx scripts/gnss-replay.ts --bench <data dir> [--preset slice1|tuned]`.

Clean logs (no spoofing):

| Log (role) | Raw RMS | Fused RMS + odo | 95% coverage, GNSS only: slice 1 / slice 2 | 95% coverage, + odometry: slice 1 / slice 2 | Alarms in 5 runs (justified): slice 1 / slice 2 |
|---|---|---|---|---|---|
| MU-1 F9P (tune) | 2.84 m | 2.59 m | 97% / 100% | **9% / 100%** | 3 (0) / **0** |
| MU-1 Pixel 4 (tune) | 3.89 m | 3.48 m | 93% / 99% | **0% / 96%** | 9 (0) / **0** |
| Tunnel-1 F9P (held out) | 11.33 m | 2.23 m | 74% / 97% | 12% / 69% | 15 (0) / **0** |
| Tunnel-1 Pixel 4 (held out) | 4.34 m | 3.13 m | 92% / 93% | 2% / 97% | 10 (5) / 5 (5) |
| MTV F9K RTK float (held out) | 0.53 m | 0.53 m | 100% / 100% | 27% / 99% | 0 / 0 |
| MU-1 M8T (held out) | 127.9 m | 4.9 m | 19% / 23% | 2% / 95% | 65 (48) / 60 (51) |

How to read the table:

- **Justified alarm.** At the moment of the alarm, the raw fix really was further
  from truth than the 99.9% bound of its own reported accuracy. The receiver was
  wrong, so the alarm was correct.
- **M8T.** It reports about 4 m accuracy while its fixes are 128 m RMS off (16x
  optimistic), so most of its alarms are correct. With odometry, the integrity
  layer kept the fused estimate at 4.9 m RMS through it.
- **Tunnel-1 F9P, 69%.** This is the remaining calibration gap on held-out data:
  re-convergence after the tunnel is more biased than c = 0.7 covers.
  `gnssCorrelatedFactor: 1` gives 100% there, but slows drift detection on the
  tuning logs (0.2 m/s: 76 s to 243 s).

Synthetic spoofing on the real logs, with odometry. The tuned preset is the
library default:

| Log | Jump 25 m: flagged / kept within 15 m to the end | Jump 150 m: flagged / kept | Drift 0.2 / 0.5 / 1.0 m/s: median latency (offset), slice 1 | Same, slice 2 |
|---|---|---|---|---|
| MU-1 F9P | 10/10 / 10/10 | 10/10 / 10/10 | 26 s (5 m) / 16 s (8 m) / 12 s (12 m) | 76 s (15 m) / 27 s (14 m) / 17 s (17 m) |
| MU-1 Pixel 4 | 10/10 / 10/10 | 10/10 / 10/10 | 34 s (7 m) / 20 s (10 m) / 14 s (14 m) | 62 s (12 m) / 33 s (17 m) / 22 s (22 m) |
| Tunnel-1 F9P | 5/5 / 5/5 | 5/5 / 5/5 | 14 s / 10 s / 6 s | 27 s (5 m) / 13 s (7 m) / 7 s (7 m) |
| Tunnel-1 Pixel 4 | 5/5 / 5/5 | 5/5 / 5/5 | 32 s / 18 s / 12 s | 231 s (46 m) / 29 s (15 m) / 17 s (17 m) |
| MTV F9K | 10/10 / **0/10** | 10/10 / 10/10 | 12 s / 7 s / 3 s | 22 s (4 m) / 8 s (4 m) / 4 s (4 m) |

Notes on the spoofing results:

- Every jump and every drift was detected: 0 misses with odometry, under both
  presets.
- With GNSS only, every drift was missed, as expected.
- **F9K 25 m jump.** It is flagged at once and held off for about 1,250 s. It
  leaks in when the receiver's own reported sigma rises to 6-13 m (HDOP spikes):
  then 25 m is only about 2-4 sigma and cannot be told apart from noise. This
  holds in general: **an offset smaller than about 3-4x the receiver's current
  reported sigma is not separable from noise by these checks.**
- **Drag after a drift alarm.** The worst fused error after a drift started was
  41-75 m on the tuning logs and 7-18 m elsewhere. These come from 0.2 m/s drifts,
  whose fixes later re-enter under high reported sigma.
- **Hold ablation** (`holdOnConflict: false`): identical, except that the Pixel 4
  25 m jump is kept 0/10 instead of 10/10, and the worst drift drag is 87 m
  instead of 75 m.

**Calibration finding.** Real GNSS error is time-correlated, so a filter that
treats it as white becomes overconfident as soon as odometry is fused. The slice-1
95% radius covered the truth only 0-27% of the time. The drift test also fired on
multipath. Adding the correlated share (`gnssCorrelatedFactor`, 0.7 of the
reported sigma) to the radius, the gates and the drift-test spread fixed both on
the tuning logs, and on all held-out logs except the Tunnel-1 F9P coverage.

**Receiver accuracy calibration.** `suggestedAccuracyScale` is the factor that
would make the reported sigma honest.
- F9P GST: 0.74 (urban) and 1.20 (tunnel).
- Pixel 4, HDOP x 4 m: 0.84 and 1.13.
- F9K, HDOP x 0.5 m in RTK mode: 0.70. This UERE was set from this same log, so
  that figure is in-sample.
- M8T: 16.4.

The defaults leave `accuracyScale` at 1: the spread across receivers is wider
than any single correction.

## 6. Navigation

- `planRoute(from, to, {frame, map, fences, resolution, clearance, speedMps})`: 2D
  occupancy grid (the existing `OccupancyGrid`, one z layer), 8-connected A* with a
  binary heap and no corner cutting, then line-of-sight smoothing
  (`OccupancyGrid.isLineFree`). Grids above `maxCells` (400k by default) are refused
  rather than allowed to hang; the caller plans in legs or at a coarser resolution.
- `MapProvider` is the only obstacle interface: `isBlocked(p, clearance)` in ENU. A
  `StubMapProvider` (rectangles and circles) ships with it. **No external map,
  routing or geocoding API is called.** A deployment plugs in its own floor plan or
  occupancy map, or (slice 3) one derived from the splat map.
- Geofences: circle or polygon in WGS84, keep-in or keep-out. `checkGeofences` uses the
  **95% radius**. A robot whose accuracy circle straddles a boundary gets `uncertain` /
  `possible-violation`, never a false `inside`. Route planning inflates fences by the
  clearance.
- ETA = route length / speed. `remainingRoute` projects the current position onto the
  route for live ETA.
- Not in slice 1: road and sidewalk graphs, multi-floor routing, dynamic obstacles, and
  turning-radius constraints. The existing 3D `aStarPath`/`rrtStarPath` stay as they are.

## 7. AI-agent interface

### MCP tools (added to the existing `gridstamp-mcp` server)

| Tool | Purpose |
|---|---|
| `report_gnss_fix` | Feed a receiver fix (the agent or a robot bridge relays it); returns accepted / flags / threats |
| `report_odometry` | Feed an ENU velocity |
| `locate` | Position (WGS84 + ENU), velocity, 95% radius, integrity status + flags |
| `navigate_to` | Route to a lat/lon around fences and the map; **refuses on `suspect`/`unavailable` integrity** unless `allowUntrustedPosition: true` |
| `geofence_set` | Create, replace or remove a circle or polygon fence |
| `geofence_check` | Current position (or a given point and radius) against all fences |
| `prove_location` | Sign the fused estimate as a chained `location-fix` receipt (Ed25519). With `visual: true` (slice 2), also run the camera-vs-map check at the fused pose and return the combined verdict, the location proof and the cross-linked spatial receipt. This needs a camera and map configured on the robot-side process (`GpsToolSessionOptions.visual`); the stock stdio server has no camera and says so |

An agent should treat `integrity.status === 'suspect'` as "do not trust this position".
The tool descriptions say so, because the description is what the model reads.

### TypeScript API (`gridstamp/positioning`, `gridstamp/navigation`)

```ts
import { Positioning, createLocationProof, verifyLocationChain } from 'gridstamp/positioning';
import { planRoute, checkGeofences } from 'gridstamp/navigation';

const gps = new Positioning({ origin: { lat, lon, alt } });
gps.addGnssFix({ timestamp, lat, lon, alt, horizontalAccuracy: 2.5 });
gps.addOdometry({ timestamp, velocity: { x: ve, y: vn, z: 0 }, sigma: 0.1 });
const est = gps.estimate();            // { wgs84, enu, accuracy.horizontal95, integrity.status, ... }
const route = planRoute(est.enu, gps.localFrame.toEnu(target), { frame: gps.localFrame, fences, map });
const proof = createLocationProof(est, { robotId, key, prev: lastProof });
```

Runnable: `npm run example:gps` (no keys, no network).

## 8. Signed location proofs

`createLocationProof` produces a `gridstamp-receipt/v1` of the new type `location-fix`. It
has its own signing domain (`gridstamp:location-fix:v1\n` + canonical JSON) and is signed
with the same Ed25519 provenance key as frames, spatial proofs and stamps. The payload
holds position, 95% radius, integrity status and flags, source timestamps, `passed`, a
nonce, `prevFixHash`, an optional `spatialProofHash` and a label. Verification uses the
existing `verifyReceipt` and `gridstamp-verify` CLI (which now summarises location
fixes) and `verifyLocationChain` (signatures, hash links and timestamp order).

`passed` = integrity not `suspect`/`unavailable` **and** 95% radius ≤ `requiredAccuracy`.
Suspect estimates are still signed with `passed: false`, because the record of the
anomaly is itself evidence.

A valid signature proves the key holder asserted this estimate with this uncertainty and
these flags, and that nothing changed afterwards. **It does not prove the sensors told the
truth.** The strong form is a location proof plus a map-based spatial proof at the same
pose, linked by `spatialProofHash` (section 8.1).

### 8.1 Visual backstop (slice 2)

`proveLocationWithVisual(estimate, { frame, referenceMap, intrinsics, toMapPose, key, ... })`
runs GridStamp's existing map-based check (`verifyAgainstReferenceMap`: render the
stored splat map at a pose, compare with the captured frame) at the **fused pose**.
`mapPoseFromEnu` maps ENU to the splat camera convention, using an optional
`SiteFrame`, a camera heading from a compass or IMU, and the mount height.

1. If the frame matches the map at the fused pose, the verdict is `confirmed`.
2. Otherwise it searches for a matching view **inside the 95% radius**: a coarse
   grid, then hill-climbing on the composite score down to a 5 cm step. A match
   anywhere in the radius is agreement (`confirmed`, with its offset). The search
   is not optional, because the map check only passes within about 0.2-0.3 m
   sideways and under 0.2 m forward on the test room. A sparse grid would miss a
   true match and raise a false `suspect`.
3. If nothing in the radius matches, the camera and GNSS/odometry disagree beyond
   the stated uncertainty, and the verdict is **`suspect`**. Optionally,
   `locateBeyondM` keeps searching to report where the camera actually matches.
   That costs one CPU render (about 50 ms) per candidate, capped at 160.
4. If no map covers the pose, the verdict is `unverified` and the GNSS verdict
   stands, labelled as such. If GNSS integrity is already `suspect`, the verdict
   stays `suspect`.
5. The receipts are cross-linked. The spatial proof is Ed25519-signed with
   `location-fix:<id>` in its signed `verificationNote`. The location proof carries
   `spatialProofHash` (SHA-256 of the spatial payload and signature) and a signed
   `visual` block (verdict, offset, composite, searched radius, reasons). `passed`
   is false on `suspect`. `verifyLocationVisualLink(location, spatialProofOrReceipt,
   publicKey)` checks both signatures, the hash, both ids, the robot id and the
   time skew. It accepts the portable spatial receipt (digests, no pixels), which is
   what the MCP tool returns.

Measured in `tests/positioning/visual-backstop.test.ts` on the synthetic room:

- RTK-class GNSS (0.3 m) plus honest odometry, with a 0.02 m/s spoofed drift.
- GNSS and odometry stay `nominal` and raise no flag. The fused pose ends 1.97 m
  from the truth while reporting a 0.58 m radius (confidently wrong).
- The camera check returns `suspect`. Its own best match lies 1.79 m from the fused
  pose, about where the robot really is. That took 50 renders, about 2.3 s.
- Honest runs return `confirmed`.

The visual check is only as good as the map (coverage, staleness, lighting) and
the camera heading. Heading is supplied, not searched. The check proves the camera
saw what the map shows at that pose, not that the camera feed itself is authentic;
that is the job of the frame HMAC and hardware attestation.

## 9. Limits, stated plainly

- Software cannot make a GNSS receiver more accurate. Fusion reduces noise and bridges
  gaps; it does not remove multipath bias, urban-canyon errors or ionospheric error. RTK
  or PPP corrections are a hardware/service choice; this layer consumes them, it does
  not produce them.
- The quality of indoor positioning is set by the indoor sensors (UWB anchors, fiducials,
  a good map). With odometry alone, error grows without bound; the reported radius
  grows with it, but slowly drifting heading is not modelled in slice 1.
- Slice 2 calibrated the gates on **6 real logs** (section 5.1). That is a small
  sample: 3 drives in 2 cities (about 48 minutes in total), no robot-speed sidewalk
  data, no real spoofing or jamming events, and synthetic odometry. Correlated error
  still hides slow spoofing. A 0.2 m/s drift took a median 18-231 s to flag on real logs, and
  offsets under about 3-4x the receiver's reported sigma are not separable from
  noise.
- The reported 95% radius is honest on 5 of the 6 replays. It is not on the
  held-out Tunnel-1 F9P (69% coverage with odometry), whose post-tunnel
  re-convergence is more biased than the default correlated factor (0.7) covers.
- The receiver's spoofDetState / jammingState are taken as given. They were tested
  only on real captures that report clean or jamming states, never a real spoofing
  event.
- The integrity checks are consistency checks between sources plus kinematic
  plausibility. They are not RF-level spoofing detection and not a certified integrity
  monitor. There is no protection level in the aviation sense and nothing here is
  certified for safety-of-life use.
- A spoofer who controls *every* position source, or one who drifts slower than the
  noise with no independent sensor, is not detected by GNSS and odometry. The visual
  backstop catches it where a reference map covers the pose and the camera heading
  is known (section 8.1). Elsewhere it is not caught.
- The visual backstop runs on demand at proof time, not continuously. It costs
  about 50 ms of CPU per render, and up to 160 renders on disagreement. Its verdict
  is recorded in the proof, but it does not yet feed back into `Positioning` as an
  anchor or alarm.
- Per-axis filtering ignores cross-axis correlation; heading is not estimated.
- ENU is a flat-earth approximation beyond a few tens of km from the origin.
- MCP: one positioning state per server process (one robot). Proof chain persistence
  keeps the last 100k proofs; trimming the head means a verifier must start mid-chain.

## 10. How this compares

| | What it is | Overlap | Difference |
|---|---|---|---|
| ROS `robot_localization` | EKF/UKF state estimation nodes for ROS (15-state 3D pose + velocity + acceleration, many sensor inputs) | Same fusion job, and far more mature: full 3D orientation, IMU, arbitrary sensor configs | ROS/C++, no integrity verdict or spoofing alarm, no signed evidence. GridStamp is TypeScript/Node with MCP tools for AI agents, and outputs signed, chained receipts. For a ROS robot, run `robot_localization` and feed its output to GridStamp as a high-accuracy anchor plus odometry; GridStamp adds the integrity and evidence layer |
| `navsat_transform_node` (in `robot_localization`) and `sensor_msgs/NavSatFix` | Converts GNSS fixes into the robot's odometry/map frame using heading and a datum | `LocalFrame` / `SiteFrame` do the same frame work | GridStamp keeps WGS84 ↔ ENU ↔ site explicit and testable without ROS; no automatic heading-based datum alignment yet |
| GNSS integrity monitoring (RAIM / ARAIM, SBAS, receiver spoofing flags, Galileo OSNMA) | Receiver- and system-level integrity from pseudorange residuals, augmentation and authenticated navigation data | Same FDE idea: exclude faulty measurements, alarm on inconsistency | Those operate on raw measurements and are the real defence against signal spoofing. GridStamp works at the solution level, across sensors (GNSS vs odometry vs map), and records the verdict as evidence. It should consume receiver integrity flags (slice 2), not replace them |

## 11. Later slices

1. **Slice 2 (done): receiver integrity + visual cross-check + real-log calibration.**
   Still open from it:
   - C/N0, AGC and OSNMA inputs;
   - feeding a visual match back into `Positioning` as an anchor fix, and a visual
     disagreement as an alarm;
   - real robot logs with real wheel odometry;
   - a real spoofing dataset at receiver-output level, which none open was found.
2. **Slice 3: EKF with heading.** Joint state `[e, n, u, ve, vn, vu, yaw, yaw-rate, gyro bias]`;
   body-frame odometry plus IMU; magnetometer optional. Occupancy derived from splat maps.
3. **Slice 4: tightly coupled updates.** Raw UWB ranges and GNSS pseudoranges; multi-floor
   site graphs; automatic ENU origin hand-over for long routes; fleet-level checks
   (two robots claiming the same space).
