# Changelog

## [Unreleased]

### Changed (behaviour): proof-of-location now checks against a stored map
- **`agent.verifySpatial()` and `runProofAgent()` no longer self-verify.** Through 1.4.4 the
  "expected render" was the captured frame itself, so every spatial proof passed by
  construction, whatever pose was claimed. They now render the expected view from a stored
  Gaussian-splat map at the **claimed** pose and compare it with the captured frame.
- **No map, no pass.** If no map covers the claimed pose, the proof is signed with
  `passed: false`, `verification: "no_reference_map"` and composite 0, and `settle()` /
  `createSettlement` refuse it. Existing integrations that call `verifySpatial()` / `settle()`
  without configuring a map will now fail where they used to pass. Configure
  `createAgent({ referenceMap, ... })` (a `SplatScene` or `ReferenceMapStore`) with
  `cameras[0].stereo.intrinsics` set; for `runProofAgent` pass `referenceMap` + `intrinsics`.

### Added
- `gridstamp/render`: CPU 3D Gaussian-splat renderer in pure TypeScript (`renderSplatScene`:
  EWA projection, depth sort, front-to-back alpha compositing, SH degree 0 colour, RGB + depth
  output), `scaleIntrinsics`, `resampleImage`, and map loaders `loadSpzScene` (SPZ v4 ZSTD,
  legacy v2/v3 gzip; v4 needs Node with zlib ZSTD, 22.15+/23.8+), `loadPlyScene` (3DGS PLY,
  binary or ascii), `loadSplatScene` (sniffs the format).
- `verifyAgainstReferenceMap()`, `ReferenceMapStore`, `generateUnverifiedProof()`,
  `sceneContentHash()`. The proof's `memoryMerkleRoot` is the map's SHA-256 (file hash for
  loaded maps) instead of the old `'pending-merkle-root'` placeholder.
- Real LPIPS via `onnxruntime-node` (new **optional peer dependency**): `computeLpips()`,
  `onnxLpips()`. No weights are shipped or downloaded; export them with
  `scripts/export-lpips-onnx.py` and set `GRIDSTAMP_LPIPS_ONNX` or
  `verificationOptions.lpips.modelPath`. Matches PyTorch `lpips` 0.1.4 (AlexNet) on a fixed
  test pair. Without a runtime or model it falls back to `approximateLPIPS`.
- `SpatialMetrics.lpipsMethod` (`'onnx-alexnet' | 'onnx-squeezenet' | 'onnx-vgg' |
  'onnx-unknown' | 'approx' | 'none'`) records which perceptual metric ran.
  `SpatialProof.verification` (`'reference_map' | 'no_reference_map' | 'caller_supplied'`),
  `referenceMapId` and `verificationNote` record what the frame was compared against.
  These fields are not in the HMAC payload.
- `GridStampConfig.referenceMap` and `GridStampConfig.verificationOptions`
  (`renderWidth`, `lpips`).
- `computeSpatialMetrics` takes an optional precomputed LPIPS value; `generateSpatialProof`
  takes an optional `SpatialProofOptions` last argument. `DEFAULT_VERIFICATION_THRESHOLDS`
  is exported. Existing call signatures are unchanged; proofs from `generateSpatialProof`
  are labelled `verification: 'caller_supplied'`.
- Tests: renderer correctness (projected pixel, colour, depth, footprint, occlusion order,
  blending), SPZ v4/v3 and PLY decoding, and discrimination on a synthetic 928-Gaussian room
  (true pose passes; claimed pose 2 m off, 30 degrees off, or a frame from another room fails).
  ONNX LPIPS tests run when `GRIDSTAMP_LPIPS_ONNX` is set and are skipped otherwise.

### Fixed
- `verificationThresholds` given as a partial object were passed through unmerged, so any
  missing field made every comparison false. They are now merged with the defaults.

### Docs
- README: replaced "100% verification pass" and the "91% spoof detection" / "proven at scale"
  framing. The 100% figure came from self-verification (render = copy of the frame), and the
  91% figure is an assumed detection probability inside the fleet simulation, not a
  measurement. Added measured discrimination scores and latencies, and their limits.
- `package.json` description no longer claims 91% spoof detection.
- THIRD_PARTY_LICENSES: renderer provenance (clean-room), SPZ (MIT) attribution, LPIPS weight
  licences (BSD-2-Clause linear layers; torchvision ImageNet backbone with dataset-derived terms,
  which is why weights are not bundled).

## [1.4.4] - 2026-11-18

### Fixed
- Proof chains no longer fail verification after an ordinary OS clock correction. Proof timestamps came from the wall clock, which time sync steps backwards by a few ms; chains require non-decreasing timestamps. Timestamps now never go backwards within a process (`nextProofTimestamp`), and `verifySpatialProofIntegrity` accepts proofs up to `clockSkewToleranceMs` (default 1000) ahead of its clock. stress-3m: 100/100 chains valid (was 97-99). (#5, #6)

## [1.4.3] - 2026-11-18

Dependency security update. No API or behaviour change.

- Lockfile refresh clears the 2 moderate advisories in production dependencies, both in `hono` /
  `@hono/node-server` (pulled in by `@modelcontextprotocol/sdk`): now `hono` 4.13.19 and
  `@hono/node-server` 2.1.9. `npm audit --omit=dev` reports 0 vulnerabilities.
- `@mnemopay/sdk` ^1.15.0 -> ^1.17.0. Its local-embedding stack (`@huggingface/transformers` +
  onnxruntime, ~470 MB) is now optional; GridStamp never loads it, so `npm install --omit=optional`
  gives a much smaller install.
- MCP server reports version 1.4.3.

## [1.4.2] - 2026-11-01

**Fixes a packaging bug that made 1.4.0 and 1.4.1 unusable.** Those releases were published
with only 2 of the 128 compiled files in `dist/` (the repo has no `files` list and
`.gitignore` excludes `dist/`, `*.d.ts` and `*.map`, so npm only packed the entry points
it could infer). `import 'gridstamp'` failed with `Cannot find module .../dist/types/index.js`,
every subpath export (`gridstamp/perception`, `/memory`, ...) pointed at missing files, and
no TypeScript types shipped. The same releases also published internal files (`src/`,
`tests/`, `benchmark/`, `Dockerfile`, `fly.toml`, `CLAUDE.md`, `.cursorrules`, `RAILWAY.md`).

- Add a `files` whitelist to `package.json`: `dist`, `README.md`, `LICENSE`,
  `THIRD_PARTY_LICENSES.md`, `CHANGELOG.md`. All 128 build files now ship (including
  `dist/types/` and the `.d.ts` files); nothing internal does.
- Verified by packing, installing the tarball into an empty folder and importing the
  main entry and every subpath export.
- No API or behaviour change. MCP server reports version 1.4.2.
- If you are on 1.4.0 or 1.4.1, upgrade to 1.4.2.

## [1.4.1] - 2026-10-31

Dependency security update. No API change.

- Upgrade `sharp` ^0.33.0 -> ^0.35.5 to clear the high-severity advisories
  GHSA-f88m-g3jw-g9cj (libvips) and GHSA-rgj7-g3m4-5g8c (libheif); `npm audit
  --omit=dev` now reports 0 vulnerabilities. GridStamp source does not import
  `sharp` directly, so no code changes were needed.
- Raise `@mnemopay/sdk` ^1.12.0 -> ^1.15.0.
- Minimum Node is now >=20.9.0 (required by sharp 0.35; was >=20.0.0).
- MCP server reports version 1.4.1.
- `@anthropic-ai/sdk` intentionally left at ^0.54.0.

## [1.4.0] - 2026-06-13

- Add `LocationSpoofDetector` (antispoofing): a kinematic-plausibility gate that
  detects GNSS/GPS spoofing and teleport attacks against a frame's pose claim —
  impossible implied velocity, impossible acceleration, the stationary-then-jump
  GNSS pull-off signature, and pose-timestamp regression. Standalone and
  non-breaking; exported from `gridstamp/antispoofing`. Configurable thresholds
  (`maxSpeedMps`, `maxAccelMps2`, `staticJumpMeters`, `staticSpeedMps`). Frames
  with no pose pass through unchanged. 9 new tests. This is a kinematic gate, not
  a signal-level receiver check — pair with hardware-attested capture for a full
  proof-of-presence story.

## [1.3.1] - 2026-06-10

Stable release of the 1.3.1-beta.1 content, promoted to `latest` the same day
(beta soak was green; the only test failures are the long-documented
pre-existing stress-suite issues, identical in 1.3.0).

## [1.3.1-beta.1] - 2026-06-10

Published to npm under the `beta` dist-tag.

- Fix concurrent MCP HTTP sessions (`64e4f26`).
- Resolve Dependabot audit findings; vitest at 4.1.8 (patched line).
- Test status at publish: 318/320 passing. The 2 failures are the documented
  pre-existing stress-suite issues (ProofChain chain-validation bug tracked in
  the security backlog + Windows/Node heap-growth flakiness) — see the
  1.3.0-beta.1 known-issues notes below; no regressions from this release.

## [1.3.0-beta.1] - 2026-04-23

### IETF COSE Merkle Tree Proofs terminology + RFC 9052 envelope

- **`draft-ietf-cose-merkle-tree-proofs-18` terminology aliases** on the
  Remote ID Merkle layer (`src/remoteid/merkle-cose.ts`). Every
  `InclusionProof` now exposes IETF-aligned fields alongside the legacy
  ones: `leaf_index` (was `index`), `tree_size` (was `leafCount`),
  `audit_path` (was `siblings`), `root_hash` (was `root`). The legacy
  names are unchanged and continue to be populated on the same object,
  so no existing caller breaks. New `TreeHead` type captures the IETF
  `{ tree_size, root_hash, timestamp }` summary. `COSE_MerkleInclusionProof`
  is exported as a type alias for `InclusionProof` for spec-literal
  readability. `SpatialProof` (image-similarity, not a Merkle tree) is
  intentionally left alone — forcing IETF tree terminology there would
  hurt clarity.
- **RFC 9052 COSE_Sign1 envelope helper** (`wrapInCOSESign1`,
  `verifyCOSESign1`, `encodeCoseMerklePayload`, `buildSig_structure`,
  `buildTreeHead`). Takes a `TreeHead` + `InclusionProof` and produces a
  canonical CBOR 4-tuple `[protected, unprotected, payload, signature]`
  signed with the same Ed25519 keypair that signs the underlying Remote
  ID logs. Protected header declares `alg = -8` (EdDSA, RFC 9053 §2.2).
  The existing per-log signing path is unchanged — COSE_Sign1 is
  additive, for regulator-facing receipts.
- **MCP `proof_chain` / `verify_proof_chain` tool descriptions** now
  use IETF language ("inclusion proof", "tree head", "leaf hash",
  "audit path", "root hash"). Tool names and input schemas are
  unchanged. The other 10 MCP tools are not modified in this release.
- **Dependency**: adds `cbor-x` (no transitive deps) for COSE_Sign1
  CBOR encoding per RFC 9052.
- **Tests**: `tests/remoteid/ietf-alias.test.ts` verifies legacy +
  IETF fields are byte-equal on every proof, and that
  `COSE_MerkleInclusionProof` is structurally identical to
  `InclusionProof`. `tests/remoteid/cose-sign1.test.ts` verifies the
  envelope is valid CBOR, decodes to the expected 4-element array,
  declares `alg: -8`, and round-trips signature verification with
  tamper rejection.

### Known issues (inherited)

- `tests/stress/stress-200k.test.ts` chain-validation failure on the
  50,000-sequential-spatial-proofs test carries over from v1.2.0. This
  is a pre-existing `ProofChain` validation bug tracked in the security
  backlog, out of scope for this release.
- 200K heap-growth stress test Windows + Node 22 flakiness from v1.1.2
  is still present; see that release's notes.

## 1.1.2 — Internal hardening

- `ProofChain` now validates-on-load. Constructing a chain from persisted proofs walks every link (hash continuity, temporal ordering, robotId consistency) and throws if any check fails. A `{ skipValidate: true }` option is exposed on the constructor for test fixtures that build deliberately-invalid chains to exercise `verify()`; the standalone `verifyProofChain()` helper uses it to preserve its documented "return a verification result" contract for broken inputs.
- RRT* pathfinding now draws random samples from `node:crypto.randomBytes` instead of `Math.random()`. Pathfinding output feeds `ProofChain` as evidence in proof-of-presence; predictable samples would let an adversary precompute a trajectory that the chain then blesses.
- Splat serialization used by the Merkle integrity layer pins its JSON key order explicitly. Previously the tree was byte-stable by accident (object-literal key insertion order); now the key list is declared in the `JSON.stringify` replacer so refactors can't silently break hash continuity. `shCoeffs` order is preserved verbatim — it is part of the spec.
- MCP telemetry wrapper is wired up. Per-tool latency + outcome now POST to `/portal/log-usage` with a 2s `AbortSignal` so a portal outage can't block tool responses. The dead `wrappedHandleTool` function has been removed.

### Known issues

- The 200K "full security guarantees" heap-growth stress test (`tests/stress/stress-200k.test.ts`) is flaky on Windows + Node 22; observed growth 4.5x–5.5x vs a 4.0x threshold. Heap leak is separately covered by a tighter controlled test in the same file that still passes. Threshold re-tune tracked separately.
