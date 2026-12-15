# GridStamp

[![npm version](https://img.shields.io/npm/v/gridstamp.svg)](https://www.npmjs.com/package/gridstamp) [![smithery badge](https://smithery.ai/badge/gridstamp)](https://smithery.ai/server/gridstamp) [![License](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](./LICENSE)

**Cryptographic dispute evidence for autonomous fleets.**

When a robot causes an incident — a delivery goes missing, an AMR damages inventory, an AV is involved in a collision — the question that decides who pays is always the same: *where was it, exactly, and can you prove it?*

GridStamp is the evidence layer. Every operation produces a tamper-evident spatial receipt: HMAC-signed camera frames, Merkle-rooted memory, and proof-of-location that checks the camera frame against the view rendered from a stored 3D map at the claimed pose. The receipts are built to resist replay, adversarial patches, depth injection, and GPS spoofing; see below for what is measured and what is not.

### What is measured

**Proof-of-location (after 1.4.4, currently unreleased).** The expected view is rendered from a stored Gaussian-splat map at the *claimed* pose and compared with the captured frame. Measured on a synthetic 928-Gaussian room (`tests/verification/reference-verify.test.ts`, `tests/verification/lpips.test.ts`), frame captured with 1 cm / 0.3° pose error and sensor noise, 160x120:

| Claim checked against the map | SSIM | LPIPS (AlexNet, ONNX) | Depth MAE | Composite | Result |
|---|---|---|---|---|---|
| True pose | 0.879 | 0.107 | 0.08 m | 0.872 | **pass** |
| Claimed pose 2 m to the side | 0.331 | 0.540 | 0.84 m | 0.270 | **fail** |
| Claimed heading rotated 30° | 0.256 | 0.578 | 1.00 m | 0.229 | **fail** |
| Frame from a different room | 0.408 | 0.622 | 0.63 m | 0.277 | **fail** |

With default thresholds the synthetic test already fails claims more than about 0.25 m or 5° off. These are synthetic numbers: thresholds have **not** been calibrated on real captures and real maps, where render quality, lighting and moving objects will lower true-pose scores. Without a map covering the claimed pose, the proof fails with `verification: "no_reference_map"`.

Latency on a laptop CPU (Node 25, no GPU): render plus compare at 160x120 for the 928-Gaussian room has a median of 45 ms (p99 73 ms) with the built-in LPIPS approximation, and 75 ms (p99 127 ms) with ONNX AlexNet LPIPS. Rendering a 100,000-Gaussian map at 160x120 takes about 0.4 s.

**Earlier stress numbers, and what they do and don't cover:**

- **99,911 operations in 43 seconds, 2,323 ops/sec, p99 0.86 ms per proof** (`tests/stress/production-100k.test.ts`): proof signing, chaining, settlement and replay/tamper checks on 32x32 frames. The expected render was **a copy of the captured frame**, so no image comparison could fail. These numbers measure the crypto and bookkeeping path, not location verification. They were not re-run for this change.
- **100%** replay detection and **100%** HMAC tamper detection in that test; **200 concurrent robots**, 80,000 proof chain links, all chains valid.
- The **92-day, 5,500-agent fleet simulation** (14.55M operations; `tests/stress/summer-2026-simulation.bench.ts`) exercises the trust-tier, badge, streak and leaderboard ledger. Spoof detection and verification outcomes in it are random draws at **assumed** rates (97% for attackers, 88% opportunistic). The ~91% spoof detection it prints is therefore an input, not a measurement of GridStamp. The fleet parameters come from public filings and press releases of Waymo, Tesla, Starship Technologies, Coco Robotics, Serve Robotics and drone operators; GridStamp is not affiliated with or endorsed by any of them.

Receipts are designed to be **admissible-grade** evidence for insurance disputes, SLA audits, and regulatory investigations. Final admissibility is jurisdiction-dependent and should be confirmed with counsel for your underwriting market.

### Who this is for

| Buyer | Problem GridStamp solves |
|---|---|
| **AV / robotics insurance underwriters** | Reduce loss ratio by resolving location-of-incident disputes with cryptographic evidence instead of he-said/she-said. |
| **Logistics visibility platforms** (freight, last-mile) | Give shippers verifiable proof-of-delivery their customers can't dispute — upgrade ETAs from claims to receipts. |
| **AR gaming & location-based apps** | Catch GPS-spoofed check-ins: the claimed location is checked against what the camera actually sees, rendered from your map. |

If you're evaluating GridStamp for a pilot, contact: **omiagbogold@icloud.com**.

## Architecture

Six layers, each cryptographically isolated:

| Layer | What it does |
|-------|-------------|
| **Perception** | HMAC-signed camera frames, stereo depth fusion, dual-camera support |
| **Memory** | 3-tier spatial memory (short/mid/long-term) with Merkle tree integrity |
| **Navigation** | A* and RRT* pathfinding on 3D occupancy grids, place cells + grid cells |
| **Verification** | Renders the expected view from a stored Gaussian-splat map at the claimed pose; compares with SSIM + LPIPS + depth |
| **Anti-Spoofing** | Replay detection, adversarial patch detection, depth injection, canary honeypots |
| **Gamification** | Trust tiers, capability badges, streak multipliers, zone mastery, fleet leaderboard |

## Install

```bash
npm install gridstamp
```

## Quick Start

```typescript
import { readFileSync } from 'node:fs';
import { createAgent, loadSplatScene, ReferenceMapStore } from 'gridstamp';

// The stored map of the operating area (.spz or 3DGS .ply)
const maps = new ReferenceMapStore();
maps.add(loadSplatScene(readFileSync('dock-b7.ply')));

const agent = createAgent({
  robotId: 'DLV-001',
  cameras: [{ type: 'oak-d-pro', role: 'foveal', /* stereo.intrinsics is used for rendering */ }],
  hmacSecret: process.env.GRIDSTAMP_SECRET, // min 32 chars
  referenceMap: maps,
}, cameraDriver);

// Capture, then verify against the view rendered from the map at the claimed pose
const frame = await agent.see();
const proof = await agent.verifySpatial();
// proof.verification: 'reference_map' | 'no_reference_map' (always fails)
// proof.metrics.lpipsMethod: 'onnx-alexnet' | 'approx' | ...

// Settle payment only if spatial proof passes
const settlement = await agent.settle({
  amount: 15.00,
  currency: 'USD',
  payeeId: 'merchant-001',
  spatialProof: true,
});
```

## Proof-of-location

`verifySpatial(claimedPose)` and `verifyAgainstReferenceMap()`:

1. find the stored splat map covering the **claimed** pose (`ReferenceMapStore`, or your own `findScene(pose)` provider);
2. render the expected RGB + depth view there with a CPU Gaussian-splat renderer (pure TypeScript, no GPU; degree-0 spherical-harmonics colour; default 160 px wide);
3. downsample the captured frame to the same size and compare: SSIM, LPIPS, depth MAE, composite.

Maps load from SPZ (v4 ZSTD and legacy v2/v3 gzip) and standard 3DGS `.ply`. SPZ v4 needs Node.js with zlib ZSTD (22.15+ / 23.8+). Camera convention: OpenCV (+x right, +y down, +z forward), pose = camera-to-world. SPZ files default to RUB axes, so load them with `{ convert: 'rub-to-rdf' }`.

**No map, no pass.** If no map covers the claimed pose, the proof is signed with `passed: false` and `verification: "no_reference_map"`, and `settle()` refuses it. In 1.4.4 and earlier the captured frame was compared with itself, so every proof passed.

**LPIPS.** Real LPIPS (Zhang et al. 2018, AlexNet trunk) runs through `onnxruntime-node`, an optional peer dependency. GridStamp ships no weights: export them once with `python scripts/export-lpips-onnx.py --net alex` and set `GRIDSTAMP_LPIPS_ONNX=/path/lpips-alex.onnx` (or pass `verificationOptions.lpips.modelPath`). The ONNX path matches the PyTorch `lpips` 0.1.4 output to 6 decimal places in our test. Without a runtime or model, GridStamp falls back to a hand-written edge/texture/histogram approximation and records `lpipsMethod: "approx"`. That approximation is not LPIPS and separates wrong poses much less (0.07 for the true pose vs 0.12–0.15 for wrong ones in the test above, all under the 0.25 threshold; SSIM and depth do the rejecting). The LPIPS linear layers are BSD-2-Clause; the ImageNet backbone weights come from torchvision with dataset-derived terms. See [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md).

**Not covered yet:** view-dependent colour (SH degree 1 and up), lens distortion, threshold calibration on real captures, and frames without depth (depth MAE then counts as 0). The verification mode and LPIPS method are not part of the HMAC payload; `passed` and the composite score are.

## Trust Tiers

Robots earn trust through verified operations, similar to a credit score:

| Tier | Points | Fee | Max Tx | Verification |
|------|--------|-----|--------|-------------|
| Untrusted | 0 | 2.5x | $10 | Every operation |
| Probation | 100 | 2.0x | $50 | Every operation |
| Verified | 500 | 1.5x | $200 | Every 3rd |
| Trusted | 2,000 | 1.2x | $1,000 | Every 5th |
| Elite | 5,000 | 1.0x | $5,000 | Every 10th |
| Autonomous | 10,000 | 0.8x | $25,000 | Spot checks |

All tier changes are HMAC-signed. Spoofing attempts result in immediate two-tier demotion.

## Proof Chains

Every spatial proof links to the previous via SHA-256 hash chain. A robot's entire operational history becomes a tamper-evident linked list — if any proof is modified, the chain breaks.

```typescript
import { ProofChain } from 'gridstamp';

const chain = new ProofChain();
chain.append(proof1);  // genesis
chain.append(proof2);  // links to proof1
chain.append(proof3);  // links to proof2

const result = chain.verify();
// → { valid: true, chainIntegrity: 1.0, length: 3 }
```

This means a fleet operator or insurance underwriter can verify the complete history of a robot's spatial claims — not just individual proofs, but the unbroken chain between them.

## Security Model

- Every camera frame is HMAC-SHA256 signed at capture time
- Cryptographic key derivation isolates subsystems (`deriveKey(master, 'frame-signing')`)
- Monotonic sequence numbers prevent replay attacks
- Canary landmarks detect memory poisoning
- Constant-time HMAC comparison prevents timing attacks
- Kinematic plausibility gate (`LocationSpoofDetector`) catches GNSS/GPS spoofing and teleport attacks on the pose claim
- Fail-closed: any integrity violation blocks payment

## Modules

```
gridstamp                    # Full SDK
gridstamp/perception         # Camera + depth
gridstamp/memory             # Spatial memory + place/grid cells
gridstamp/navigation         # Pathfinding
gridstamp/verification       # Spatial proofs, reference-map verification, LPIPS, settlements
gridstamp/render             # CPU splat renderer + SPZ / PLY loaders
gridstamp/antispoofing       # Threat detection
gridstamp/gamification       # Trust tiers + badges + leaderboard
```

## Use Cases

- **Last-mile delivery** — Robot proves it reached the doorstep before payment settles
- **Warehouse operations** — AMRs earn trust tiers based on verified pick accuracy
- **Drone inspection** — Tamper-proof spatial evidence of site surveys
- **Autonomous trucking** — Spatial proof-of-delivery for freight settlements
- **Roofing/HVAC/Plumbing** — AI agents verify on-site work completion

## Requirements

- Node.js 20+
- TypeScript 5.6+

## License

Apache 2.0 — see [LICENSE](LICENSE).

Copyright 2026 J&B Enterprise LLC.

## Trademark notice

FICO is a registered trademark of Fair Isaac Corporation. GridStamp's trust tier system and MnemoPay's Agent Credit Score (300–850, FICO-style behavioral scoring) are not affiliated with or endorsed by Fair Isaac Corporation.

## Claude Agent SDK

GridStamp ships a first-class Claude-driven agent wrapper that orchestrates the full verification pipeline without any manual glue code.

**Quick start (5 lines):**

```typescript
import { runProofAgent } from 'gridstamp/agent';

const result = await runProofAgent({
  robotId: 'DLV-001',
  hmacSecret: process.env.GRIDSTAMP_SECRET,
  sensorReader: async (sensorId) => myCameraDriver.read(sensorId),
});
// result.status → 'pass' | 'fail' | 'spoofing_detected'
```

Pass `referenceMap` and `intrinsics` so `verify_spatial_proof` can render the expected view at `expectedPose`; without them every attestation is `fail` (`verification: "no_reference_map"`).

The agent (`claude-sonnet-4-6`) runs four tools in sequence — `read_sensor` → `verify_spatial_proof` → `check_antispoofing` → `write_attestation` — and returns a typed `AttestationResult` with confidence score, spoofing signals, and chain length.

**Audit log:** every `write_attestation` call appends an NDJSON record to `./proof-audit.ndjson` (path configurable). This is the file your claims team reads — immutable, timestamped, one record per robot attestation.

See the full runnable example: [`examples/agent-proof-of-presence.ts`](examples/agent-proof-of-presence.ts)

```bash
ANTHROPIC_API_KEY=sk-... npm run example:agent
```

### Remote ID / ASTM F3411 evidence

FAA Part 108 (BVLOS) requires every operator to keep tamper-evident position logs alongside their existing Remote ID broadcast. GridStamp signs each of the five F3411-22a message types (BasicID, Location/Vector, SelfID, System, OperatorID) with an Ed25519 identity key persisted at `${GRIDSTAMP_PERSIST_DIR}/remoteid-ed25519.key`, then batches them into a COSE Merkle Tree Proofs-style receipt (tracking `draft-ietf-cose-merkle-tree-proofs-18`).

```typescript
import { remoteid } from 'gridstamp';

const key = remoteid.loadKey();
const log = remoteid.sign(
  { kind: 'operator_id', operatorIdType: 0, operatorId: 'FA1234567890' },
  key,
);
const ok = remoteid.verify(log, key.publicKey);
const batch = remoteid.batchRoot([log]);
```
