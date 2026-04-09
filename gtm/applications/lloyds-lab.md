# Lloyd's Lab — Application Draft

**Program:** Lloyd's Lab InsurTech accelerator (London)
**Format:** 10-week cohort, ~5 cohorts/year
**Cost:** Free (no equity)
**Why:** Direct access to Lloyd's underwriters across the AV/robotics risk syndicates. Even a rejection is a warm intro.

**Apply at:** https://lloydslab.com/ — cohorts announced on program page
**Status:** SUBMIT-READY (post-legal-sweep 2026-04-09) — verify current cohort window before submission
**Owner:** Jerry Omiagbo (jeremiah@getbizsuite.com)
**Entity:** J&B Enterprise LLC, a Texas LLC, d/b/a GridStamp

---

## Company

**Name:** GridStamp
**Stage:** Pre-seed (bootstrapped, shipping)
**Location:** Dallas, TX, USA
**Website:** https://gridstamp.io *(pending)* · npm: `gridstamp` · github: mnemopay/gridstamp
**One-liner:** Cryptographic dispute evidence for autonomous fleets. Tamper-evident spatial receipts designed to hold up under GPS spoofing, adversarial attacks, and replay.

---

## Problem

When an autonomous vehicle or delivery robot is involved in an incident — collision, missing delivery, damaged goods — the central question for the underwriter is always the same: *where, exactly, was the vehicle, and can it be proven?*

Today's evidence is unreliable:

1. **GPS is spoofable.** Commodity SDRs and $40 devices can inject false positions. Gaming communities already do this at scale; organized fraud rings are starting to.
2. **Onboard telemetry is self-reported.** The operator's own logs are inadmissible in disputes — the operator has an obvious interest in what they say.
3. **Dashcam footage is thin.** Video alone doesn't establish position to a defensible tolerance, and can be post-hoc edited.

The result: loss ratios are inflated by disputes that could be resolved in minutes with tamper-evident evidence. Underwriters are over-reserving against uncertainty, not against actual risk.

---

## Solution

GridStamp is an SDK (embedded client + verifier) that produces cryptographic spatial receipts for every autonomous operation:

- **HMAC-signed camera frames** at capture time — cannot be altered post-hoc without detection
- **Merkle-rooted spatial memory** — any tamper invalidates the root, provable in ~5ms
- **SSIM + LPIPS + depth comparison** proof-of-location — matches current view against trusted landmarks
- **Multi-layer anti-spoof:** replay detection (monotonic sequence), adversarial patch detection, depth injection detection, canary honeypots
- **Tiered trust model:** robots with clean histories earn lower verification overhead, similar to a credit score

Every receipt is verifiable offline by the underwriter with no dependency on GridStamp's servers. The receipts are designed to be admissible as evidence.

---

## Proof it works

92-day simulation with **5,500 agents across 20 fleets and 8 cities**, parameterised from publicly reported operational ranges for Waymo, Tesla, Starship, Coco Robotics, Serve Robotics, and commercial drone fleets (no proprietary data):

- **14,554,382** operations processed
- **96.56%** verification success rate
- **91.03%** spoof-attempt detection rate (synthetic replay + adversarial + depth-injection attacks)
- **4 ms** median receipt verification latency
- **221 unit + integration tests** passing; large-scale stress suite runs in CI

Source data, test harness, and stress-bench results are published at github.com/mnemopay/gridstamp.

---

## Market

- **$10B+** in commercial AV insurance premiums globally by 2030 (Allianz, Munich Re, Swiss Re public forecasts)
- **$2B+** in robotics liability insurance by 2028
- **$14B+** in logistics visibility market — buyers of proof-of-delivery are adjacent
- Loss-ratio improvement of just 1% on a $100M book is $1M/year — well within GridStamp's pricing envelope

---

## What we want from Lloyd's Lab

1. **Problem validation** with 3–5 Lloyd's syndicates actively writing AV/robotics risk — confirm the claim-dispute pain is as large as we model
2. **Design-partner pilot** with 1 syndicate: we embed GridStamp in one live operator, deliver 90 days of receipts, measure loss-ratio / dispute-resolution impact
3. **Introduction to Lloyd's counsel** to confirm receipt format meets evidentiary requirements in the jurisdictions the syndicate writes in
4. **Feedback on pricing** — we're currently modelling $0.25/receipt with $5K/mo commit; need syndicate input on whether that's priced correctly for the savings

---

## What we bring

- **Shipping SDK** — gridstamp is live on npm at v1.0.0, Apache 2.0, no vendor lock
- **Founder is the lead engineer** — same person who will implement any integration
- **Zero outside capital** — we can move at pilot speed, not board-meeting speed
- **Fleet-scale stress evidence already public** — no "trust our benchmarks" ask

---

## Team

**Jerry Omiagbo** — Founder, Lead Engineer
- Full-stack (Python, TS, React Native) · 10+ years
- Previously built MnemoPay (trust & reputation layer for AI agents, also on npm), BizSuite (SMB tool bundle), LastingSurvival (commerce)
- All products bootstrapped, shipping, in production

---

## Risks we're honest about

1. **Legal admissibility varies by jurisdiction.** We need counsel review before we can promise "court-admissible" — currently claim only "audit-grade" and "dispute-resolution-grade".
2. **Receipt size is non-trivial.** ~8KB per receipt. For 1M ops/month/fleet that's ~8GB storage; we offer on-device rollup proofs but this is still a discussion with ops teams.
3. **First-mover customer risk.** Until a receipt is challenged in an actual dispute we can't point to precedent. Lloyd's Lab's reputation is the bridge from our tech to a syndicate's comfort.

---

## Ask

One slot in the next InsurTech cohort and an intro to the 2–3 syndicates most actively writing autonomous-mobility risk.
