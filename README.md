# GridStamp

[![npm version](https://img.shields.io/npm/v/gridstamp.svg)](https://www.npmjs.com/package/gridstamp) [![smithery badge](https://smithery.ai/badge/gridstamp)](https://smithery.ai/server/gridstamp) [![License](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](./LICENSE)

**Cryptographic dispute evidence for autonomous fleets.**

When a robot causes an incident — a delivery goes missing, an AMR damages inventory, an AV is involved in a collision — the question that decides who pays is always the same: *where was it, exactly, and can you prove it?*

GridStamp is the evidence layer. Every operation produces a tamper-evident spatial receipt: camera frames and spatial proofs signed with the robot's Ed25519 key (anyone with the robot's public key can check them; nobody without the private key can forge them), Merkle-rooted memory, cryptographic proof-of-location. The receipts hold up under replay, adversarial patches, depth-injection, and GPS spoofing — tested at fleet scale.

### Proven at scale

In a 92-day simulation with 5,500 agents across 20 fleets and 8 cities, parameterised with publicly disclosed fleet data from Waymo, Tesla, Starship Technologies, Coco Robotics, Serve Robotics, and commercial drone operators (GridStamp is not affiliated with or endorsed by any of them; parameters come from public filings and press releases):

- **14.55M operations** processed (fleet simulation)
- **99,911 operations** in 43 seconds — **2,323 ops/sec** (100K stress test)
- **100%** replay detection, **100%** HMAC tamper detection, **100%** verification pass
- **200 concurrent robots**, 80,000 proof chain links, all chains valid
- **p99 latency: 0.86ms** per spatial proof generation
- Rigorous test suite with 100K production stress bench

Receipts are built to be checked by the other side of a dispute: an insurer, auditor or regulator can verify a signed receipt with only the robot's public key, offline. A valid signature shows the receipt came from the holder of that robot's key and has not been changed since; it does not by itself prove the robot's sensors told the truth. GridStamp receipts have not been tested in court; admissibility is decided by courts, varies by jurisdiction, and should be confirmed with counsel for your market.

### Who this is for

| Buyer | Problem GridStamp solves |
|---|---|
| **AV / robotics insurance underwriters** | Reduce loss ratio by resolving location-of-incident disputes with cryptographic evidence instead of he-said/she-said. |
| **Logistics visibility platforms** (freight, last-mile) | Give shippers verifiable proof-of-delivery their customers can't dispute — upgrade ETAs from claims to receipts. |
| **AR gaming & location-based apps** | Stop the ~9% of top players who GPS-spoof. Our stress test catches 91% of spoof attempts. |

If you're evaluating GridStamp for a pilot, contact: **omiagbogold@icloud.com**.

## Architecture

Six layers, each cryptographically isolated:

| Layer | What it does |
|-------|-------------|
| **Perception** | Ed25519-signed camera frames (plus HMAC for internal integrity), stereo depth fusion, dual-camera support |
| **Memory** | 3-tier spatial memory (short/mid/long-term) with Merkle tree integrity |
| **Navigation** | A* and RRT* pathfinding on 3D occupancy grids, place cells + grid cells |
| **Verification** | SSIM + LPIPS + depth comparison for spatial proof-of-location |
| **Anti-Spoofing** | Replay detection, adversarial patch detection, depth injection, canary honeypots |
| **Gamification** | Trust tiers, capability badges, streak multipliers, zone mastery, fleet leaderboard |

## Install

```bash
npm install gridstamp
```

## Quick Start

```typescript
import { createAgent } from 'gridstamp';

const agent = createAgent({
  robotId: 'DLV-001',
  cameras: [{ type: 'oak-d-pro', role: 'foveal', /* ... */ }],
  hmacSecret: process.env.GRIDSTAMP_SECRET, // min 32 chars
}, cameraDriver);

// Capture and verify
const frame = await agent.see();
const proof = await agent.verifySpatial();

// Settle payment only if spatial proof passes
const settlement = await agent.settle({
  amount: 15.00,
  currency: 'USD',
  payeeId: 'merchant-001',
  spatialProof: true,
});
```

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

All tier changes are HMAC-signed (internal scoring state, not third-party evidence). Spoofing attempts result in immediate two-tier demotion.

## Proof Chains

Every spatial proof links to the previous via SHA-256 hash chain, and each proof's Ed25519 signature covers its link, so a robot's operational history becomes a tamper-evident linked list: removing, reordering or editing a signed proof fails `verifySignedProofChain`. (The unsigned `chain.verify()` checks links only; it does not detect an edit to fields outside the link hash, such as the claimed pose.)

```typescript
import { ProofChain } from 'gridstamp';

const chain = new ProofChain();
chain.append(proof1);  // genesis
chain.append(proof2);  // links to proof1
chain.append(proof3);  // links to proof2

const result = chain.verify();
// → { valid: true, chainIntegrity: 1.0, length: 3 }
```

With the robot's public key, a fleet operator or insurance underwriter can verify the complete history of a robot's spatial claims, not just individual proofs but the unbroken chain between them:

```typescript
import { signProofChainHead, verifySignedProofChain } from 'gridstamp';

const head = signProofChainHead(chain.getProofs(), robotKey);       // robot side
const r = verifySignedProofChain(proofs, robotPublicKeyPem, head);   // insurer side
// r.valid === false if any proof was edited, dropped, reordered, or the chain was truncated
```

## Third-party verification

New receipts are signed with Ed25519 by default. `createAgent` loads (or creates on first use) the key at `${GRIDSTAMP_PERSIST_DIR}/provenance-ed25519.key` (default `~/.gridstamp`), or you can pass `signing: { key }`.

```typescript
import { exportPublicKeyPem, toSpatialProofReceipt, verifyReceipt } from 'gridstamp';

// Robot / fleet side: publish the public key, hand over receipts
const publicKeyPem = agent.getSigningPublicKey()!.pem;   // or exportPublicKeyPem(key), exportPublicKeyring(dir) for JWKS
const receipt = toSpatialProofReceipt(proof);            // JSON, no pixels (SHA-256 digests instead)

// Insurer side: needs only the receipt and the public key
verifyReceipt(receipt, publicKeyPem);                    // { valid: true, type: 'spatial-proof', keyId }
```

Or from a shell: `npx gridstamp-verify receipt.json --key robot.pem` (exit code 0 = valid, 1 = invalid). Changing any coordinate, metric, pixel digest or chain link, or using a different key, makes verification fail. Verification checks who signed and that nothing changed; it does not check freshness or re-run the spatial comparison.

Keys can be rotated with `rotateProvenanceKey()`: the old private key is deleted, the old public key is kept so earlier receipts still verify against the keyring. The MCP server signs stamps and chains the same way and exposes `export_public_key` and `export_receipt`.

HMAC signatures are still produced and still verify, for compatibility with existing receipts, but an HMAC receipt can only be checked by someone holding the shared secret, who could also forge it. Use the Ed25519 receipts for anything a third party relies on.

### C2PA Content Credentials (optional)

Exported evidence frames (JPEG/PNG) can carry a signed C2PA manifest with the robot id, capture time, claimed pose and GridStamp proof hash, readable by any C2PA tool. This uses the official [`@contentauth/c2pa-node`](https://www.npmjs.com/package/@contentauth/c2pa-node) library, an optional peer dependency with a native binary (Node 22+): `npm install @contentauth/c2pa-node`. GridStamp works without it.

```typescript
import { exportFrameWithC2pa, readC2paManifest } from 'gridstamp';

const { image } = await exportFrameWithC2pa(frame, {
  robotId: 'DLV-001',
  proofHash: hashProof(proof),
  signing: { certificateChainPem, privateKeyPem, alg: 'ed25519' },
});
```

C2PA signs with an X.509 certificate chain. `scripts/gen-c2pa-test-cert.sh` creates a test chain for development; readers report manifests signed with it as untrusted. Production use needs a signing certificate from a CA on the C2PA trust list. A C2PA manifest shows who signed the file and that it has not changed since; it does not prove the content is true. Without the C2PA library, `createImageEvidenceSidecar` produces a detached Ed25519-signed sidecar for the image instead (not C2PA, not readable by C2PA tools).

## Security Model

- Every camera frame and spatial proof is Ed25519-signed (default) with the robot's key; anyone with the public key can verify, nobody without the private key can forge
- Frames are also HMAC-SHA256 signed at capture time (shared secret: internal integrity checks and backward compatibility, not third-party evidence)
- Cryptographic key derivation isolates HMAC subsystems (`deriveKey(master, 'frame-signing')`)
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
gridstamp/verification       # Spatial proofs + settlements
gridstamp/antispoofing       # Threat detection
gridstamp/gamification       # Trust tiers + badges + leaderboard
```

## Use Cases

- **Last-mile delivery** — Robot proves it reached the doorstep before payment settles
- **Warehouse operations** — AMRs earn trust tiers based on verified pick accuracy
- **Drone inspection** — Tamper-evident spatial evidence of site surveys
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

The agent (`claude-sonnet-4-6`) runs four tools in sequence — `read_sensor` → `verify_spatial_proof` → `check_antispoofing` → `write_attestation` — and returns a typed `AttestationResult` with confidence score, spoofing signals, and chain length.

**Audit log:** every `write_attestation` call appends an NDJSON record to `./proof-audit.ndjson` (path configurable): timestamped, one record per robot attestation. It is an ordinary append-only file, not tamper-proof on its own; the Ed25519-signed proofs (see Third-party verification) are what a claims team should rely on.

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
