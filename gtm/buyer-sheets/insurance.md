# GridStamp for AV & Robotics Insurance

**Cryptographic spatial receipts that resolve location-of-incident disputes in minutes instead of months.**

---

## The problem you're pricing today

Every autonomous-mobility claim hinges on the same question: *where, exactly, was the vehicle when the incident occurred?*

Your current evidence stack:

- **GPS** — spoofable with $40 of commodity hardware. Organized-fraud exposure is growing, not shrinking.
- **Operator telemetry** — self-reported by a party with a material interest in the answer. Inadmissible in most disputes.
- **Dashcam video** — doesn't establish position to a defensible tolerance, and is post-hoc editable.

The result: you over-reserve against uncertainty. Loss ratios carry a dispute-cost tax that has nothing to do with actual risk.

---

## What GridStamp gives you

A cryptographic receipt for every autonomous operation:

1. **HMAC-SHA256 signed camera frames** at capture time — any post-hoc edit invalidates the signature
2. **Merkle-rooted spatial memory** — tamper anywhere in the history, the root changes, detection is instant
3. **Proof-of-location** via SSIM + LPIPS + depth comparison against trusted landmarks
4. **Layered anti-spoof:** replay detection, adversarial-patch detection, depth-injection detection, canary honeypots
5. **Offline verifier** — your claims team runs it on-premise; no GridStamp dependency, no data leaves your control

Receipts are ~8KB each and verify in under 5ms on commodity hardware.

---

## Proven at fleet scale

92-day simulation with real fleet parameters from Waymo, Tesla, Starship, Coco Robotics, Serve Robotics, and commercial drone operators:

| Metric | Result |
|---|---|
| Agents simulated | **5,500** |
| Fleets | **20** (AV / AMR / drone / delivery robot) |
| Cities | **8** |
| Operations processed | **14,554,382** |
| Verification success rate | **96.56%** |
| Spoof-attempt detection rate | **91.03%** |
| Median verification latency | **<5 ms** |
| Unit + integration tests | **221 passing** |

All test code and the stress bench are public at github.com/mnemopay/gridstamp. Reproduce the numbers yourself.

---

## The loss-ratio math

Conservative model for a $100M AV insurance book:

| Input | Assumption |
|---|---|
| Claims/year | 2,500 |
| Disputed on location | ~20% (500/year) |
| Current dispute cost (legal + investigation) | ~$8K each |
| Dispute cost with receipt in hand | ~$500 each |
| **Annual savings from faster resolution** | **$3.75M** |
| **GridStamp annual cost (250K receipts @ $0.25)** | **$62.5K** |
| **Net annual impact** | **~$3.7M** |

Even at a 10× haircut on the assumptions the ROI is positive.

---

## Pricing

| Tier | Price | What's included |
|---|---|---|
| **Pilot** | $5,000/mo · 3 months | Unlimited receipts up to 20K/mo, founder-led onboarding, success criteria in contract |
| **Production** | $0.25/receipt, $10K/mo minimum | Full SDK, offline verifier, SLA, priority support |
| **Volume** | Custom at 100K+ receipts/mo | Annual commit, dedicated engineering support |

All pricing is per-underwriter, not per-operator. Insurers buy once; operators integrate.

---

## What we need from you

To run a pilot that actually proves the thesis:

1. One live operator in your book willing to integrate the SDK (we'll do the integration work)
2. 90 days of real operations
3. Pre-agreed success criteria — typically *"N% of disputed claims resolved with receipt evidence within 48 hours"*
4. One underwriter and one claims lead on the review team

We do not ask for data access, equity, or exclusivity.

---

## Risks we're honest about

- **Jurisdictional admissibility varies.** We claim "audit-grade" and "dispute-resolution-grade," not "court-admissible in all US states." Counsel review is part of every pilot.
- **First-mover reference risk.** Until a receipt is challenged in a real dispute, we can't point to precedent.
- **Receipt storage is non-trivial.** ~8KB each; rollup proofs bring long-term storage down substantially, but this is a design conversation we have early.

---

## Contact

**Jerry Omiagbo** · Founder, GridStamp
omiagbogold@icloud.com · npm: gridstamp · github: mnemopay/gridstamp

Reply with a date and I'll send a 30-min walkthrough.
