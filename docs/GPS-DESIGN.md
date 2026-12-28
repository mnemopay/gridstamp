# GridStamp GPS layer: design

Status: first slice implemented on `feat/gps-layer` (positioning, geofences, grid routing,
signed location proofs, MCP tools). Everything under "Later slices" is design only.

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

- `sigma` per axis: the square roots of the filter's position variance.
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
   false "suspect" in 12–14% of 130 s runs.
4. **GNSS-vs-odometry drift test.** While odometry is fresh, the mean horizontal
   innovation over the last 20 accepted fixes is tested against its expected spread
   (chi-square, 2 dof, 99.999%). This catches the slow "pull-off" that never trips a
   single-fix gate. Simulated detection, 50 of 50 seeds at each rate:

   | Drift rate | Median time to flag | Offset at that time |
   |---|---|---|
   | 0.2 m/s | 31 s | 6.2 m |
   | 0.5 m/s | 17 s | 8.5 m |
   | 1.0 m/s | 12 s | 12 m |

5. **Re-acquisition policy.** After 5 consecutive rejected fixes that agree with each other,
   the engine re-initialises on them *only if no fresh odometry contradicts them*, and
   reports `reacquired` + `suspect`. With fresh odometry it never re-initialises on its own:
   a persistent GNSS/odometry disagreement stays `suspect` until GNSS agrees again or an
   operator calls `reset()`.

Integrity status: `nominal` | `degraded` (dead reckoning, poor receiver accuracy,
anchor outlier) | `suspect` (any alarm above) | `unavailable` (no fresh source).

**What it cannot see.** It has no RF-level information: C/N0, AGC, clock jumps,
multi-constellation consistency and navigation-message authentication (Galileo OSNMA)
all live in the receiver. The design accepts these as optional receiver flags (slice 2).
A slow drift with **no** independent sensor to contradict it is undetectable here. The
test suite asserts that limit explicitly (`KNOWN LIMIT` test): the estimate follows a
0.5 m/s drift about 50 m off and still reports `nominal`. The answer is a second
independent source: odometry, UWB, or GridStamp's own map-based visual proof.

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
| `prove_location` | Sign the fused estimate as a chained `location-fix` receipt (Ed25519) |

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
pose, linked by `spatialProofHash`. Wiring that automatically is slice 2.

## 9. Limits, stated plainly

- Software cannot make a GNSS receiver more accurate. Fusion reduces noise and bridges
  gaps; it does not remove multipath bias, urban-canyon errors or ionospheric error. RTK
  or PPP corrections are a hardware/service choice; this layer consumes them, it does
  not produce them.
- The quality of indoor positioning is set by the indoor sensors (UWB anchors, fiducials,
  a good map). With odometry alone, error grows without bound; the reported radius
  grows with it, but slowly drifting heading is not modelled in slice 1.
- All numbers above come from a **simulator with white Gaussian noise**. Real GNSS error
  is time-correlated (multipath, atmosphere), so the drift test and gates need
  calibration on real logs. Correlated error both raises false alarms and hides slow
  spoofing.
- The integrity checks are consistency checks between sources plus kinematic
  plausibility. They are not RF-level spoofing detection and not a certified integrity
  monitor. There is no protection level in the aviation sense and nothing here is
  certified for safety-of-life use.
- A spoofer who controls *every* position source, or one who drifts slower than the
  noise with no independent sensor, is not detected. Pair it with visual proof.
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

1. **Slice 2: receiver integrity + visual cross-check.** Accept optional receiver flags
   (u-blox-style spoofing/jamming indicators, C/N0, satellite count, OSNMA status) as
   inputs. Have `prove_location` optionally run `verifySpatial` at the fused pose and
   link the two proofs. Calibrate the gates on real recorded logs (NMEA/UBX replay
   harness).
2. **Slice 3: EKF with heading.** Joint state `[e, n, u, ve, vn, vu, yaw, yaw-rate, gyro bias]`;
   body-frame odometry plus IMU; magnetometer optional. Occupancy derived from splat maps.
3. **Slice 4: tightly coupled updates.** Raw UWB ranges and GNSS pseudoranges; multi-floor
   site graphs; automatic ENU origin hand-over for long routes; fleet-level checks
   (two robots claiming the same space).
