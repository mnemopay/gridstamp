# Changelog

## 1.3.0 — 2026-05-16 — Trademark scrub: FICO → Agent Credit Score

Public API rename to remove "Agent FICO" branding and eliminate any implied association with Fair Isaac Corporation. FICO is a registered trademark of Fair Isaac Corporation; GridStamp and MnemoPay are not affiliated with or endorsed by them. The 300–850 range and behavioral methodology are unchanged.

Added (new public surface):
- `ElephantMemory.getAgentCreditScore()` — preferred accessor. Returns the wrapped MnemoPay SDK's score, preferring its new `getAgentCreditScore()` and falling back to the legacy `getAgentFICO()` for older SDKs.
- `GridStampConfig.elephantMemory.getAgentCreditScore?()` — new optional injection point on the elephant-memory SDK shape. Older SDKs that only expose `getAgentFICO?()` still work via the read fallback.

Deprecated (kept; removed in v2.0.0):
- `ElephantMemory.getFICOScore()` — now logs a one-time `console.warn` (gated by a module-level boolean to avoid log spam) and delegates to `getAgentCreditScore()`. JSDoc `@deprecated` annotation added.
- `GridStampConfig.elephantMemory.getAgentFICO?()` — still accepted on the SDK shape; read fallback kicks in when the new method is absent.

Other changes:
- `src/types/index.ts` and `src/memory/elephant-memory.ts` comments rewritten ("Layer 3 (Executive): Agent Credit Score + RL feedback loop").
- `README.md` — added a short Trademark notice section under License.

Migration: replace `elephant.getFICOScore()` call sites with `elephant.getAgentCreditScore()`. No behavior change.

## 1.1.2 — Internal hardening

- `ProofChain` now validates-on-load. Constructing a chain from persisted proofs walks every link (hash continuity, temporal ordering, robotId consistency) and throws if any check fails. A `{ skipValidate: true }` option is exposed on the constructor for test fixtures that build deliberately-invalid chains to exercise `verify()`; the standalone `verifyProofChain()` helper uses it to preserve its documented "return a verification result" contract for broken inputs.
- RRT* pathfinding now draws random samples from `node:crypto.randomBytes` instead of `Math.random()`. Pathfinding output feeds `ProofChain` as evidence in proof-of-presence; predictable samples would let an adversary precompute a trajectory that the chain then blesses.
- Splat serialization used by the Merkle integrity layer pins its JSON key order explicitly. Previously the tree was byte-stable by accident (object-literal key insertion order); now the key list is declared in the `JSON.stringify` replacer so refactors can't silently break hash continuity. `shCoeffs` order is preserved verbatim — it is part of the spec.
- MCP telemetry wrapper is wired up. Per-tool latency + outcome now POST to `/portal/log-usage` with a 2s `AbortSignal` so a portal outage can't block tool responses. The dead `wrappedHandleTool` function has been removed.

### Known issues

- The 200K "full security guarantees" heap-growth stress test (`tests/stress/stress-200k.test.ts`) is flaky on Windows + Node 22; observed growth 4.5x–5.5x vs a 4.0x threshold. Heap leak is separately covered by a tighter controlled test in the same file that still passes. Threshold re-tune tracked separately.
