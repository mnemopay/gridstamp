# GridStamp for Logistics Visibility Platforms

**Upgrade your ETAs from claims to receipts. Give your shippers proof-of-delivery nobody can dispute.**

---

## The problem your customers won't stop asking about

Shippers don't trust your visibility data. Not really.

The ETA is a claim. The "delivered" ping is a claim. The GPS trail is a claim. When a shipment goes sideways — missing freight, delayed PoD, wrong drop site — every single one of those claims is contestable, and your CS team eats the dispute cost every time.

The root cause: your telemetry is self-reported by the carrier. The carrier has an obvious interest in what it says. And commodity GPS spoofers are cheap enough that the bad actors already have them.

---

## What GridStamp adds to your stack

A cryptographic proof-of-delivery receipt that the shipper can verify themselves, offline, without trusting you or the carrier:

1. **HMAC-signed capture** at the moment of delivery — photo, location, timestamp, all tamper-evident
2. **Merkle-rooted trip memory** — the whole trip is one cryptographic chain; edit any point, the root changes
3. **Proof-of-location** via visual match against trusted landmarks — not just GPS
4. **Anti-spoof detection** — replay, adversarial patches, GPS injection, all caught at the SDK level
5. **Offline verifier** — ships as a tiny JS library; your shippers (or their auditors) run it themselves

The SDK is designed to slot into an existing driver app or in-cab telematics unit in under a day.

---

## What it's worth to your platform

This is a product upgrade, not a feature flag. "Cryptographically provable PoD" is a line item your sales team can sell.

| Lever | Impact |
|---|---|
| **Dispute cost reduction** | Your CS team closes contested PoDs in minutes with a receipt in hand, not days of he-said-she-said |
| **Shipper churn** | A shipper with a contested $50K load has a concrete reason to stay — your receipts held up |
| **Premium tier** | "Verified Visibility" as a paid upgrade — enterprise shippers will pay for it |
| **Carrier accountability** | Carriers who spoof get caught on the first attempt; your network quality goes up automatically |

---

## Proven at fleet scale

92-day simulation with real fleet parameters across 5,500 agents / 20 fleets / 8 cities:

| Metric | Result |
|---|---|
| Operations processed | **14,554,382** |
| Verification success rate | **96.56%** |
| Spoof-attempt detection rate | **91.03%** |
| Median receipt generation | **<5 ms** on commodity hardware |
| Receipt size | **~8 KB** (under 1MB for a 100-stop trip) |

Code + test harness public at github.com/mnemopay/gridstamp.

---

## Pricing

| Tier | Price | What's included |
|---|---|---|
| **Pilot** | $2,500/mo · 3 months | Up to 10K receipts/mo, founder-led integration, success criteria in contract |
| **Production** | $0.10/receipt, $5K/mo minimum | Full SDK, offline verifier, partner-tier support |
| **Platform** | Custom at 500K+/mo | White-label verifier, revenue share on "Verified Visibility" tier |

Sold to the platform, not per-shipper. You resell verified receipts as a premium tier to your enterprise accounts.

---

## What a pilot looks like

1. **Week 1-2:** Integrate the SDK into one driver-app build, gated behind a feature flag
2. **Week 3-6:** Run against 1 pilot lane (or 1 enterprise shipper that wants the receipts)
3. **Week 7-10:** Measure: disputes closed faster, spoof attempts caught, shipper satisfaction delta
4. **Week 11-12:** Pricing + scope for full-fleet rollout

Success criteria ("N% of contested PoDs resolved with receipt in <4 hours") are written into the pilot contract before we start.

---

## Contact

**Jerry Omiagbo** · Founder, GridStamp
omiagbogold@icloud.com · npm: gridstamp · github: mnemopay/gridstamp
