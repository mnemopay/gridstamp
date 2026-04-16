# Changelog

## 1.1.2 — Internal hardening

- `ProofChain` now validates-on-load. Constructing a chain from persisted proofs walks every link (hash continuity, temporal ordering, robotId consistency) and throws if any check fails. A `{ skipValidate: true }` option is exposed on the constructor for test fixtures that build deliberately-invalid chains to exercise `verify()`; the standalone `verifyProofChain()` helper uses it to preserve its documented "return a verification result" contract for broken inputs.
- RRT* pathfinding now draws random samples from `node:crypto.randomBytes` instead of `Math.random()`. Pathfinding output feeds `ProofChain` as evidence in proof-of-presence; predictable samples would let an adversary precompute a trajectory that the chain then blesses.
- Splat serialization used by the Merkle integrity layer pins its JSON key order explicitly. Previously the tree was byte-stable by accident (object-literal key insertion order); now the key list is declared in the `JSON.stringify` replacer so refactors can't silently break hash continuity. `shCoeffs` order is preserved verbatim — it is part of the spec.
- MCP telemetry wrapper is wired up. Per-tool latency + outcome now POST to `/portal/log-usage` with a 2s `AbortSignal` so a portal outage can't block tool responses. The dead `wrappedHandleTool` function has been removed.

### Known issues

- The 200K "full security guarantees" heap-growth stress test (`tests/stress/stress-200k.test.ts`) is flaky on Windows + Node 22; observed growth 4.5x–5.5x vs a 4.0x threshold. Heap leak is separately covered by a tighter controlled test in the same file that still passes. Threshold re-tune tracked separately.
