# GridStamp for AR Gaming & Location-Based Apps

**Catch the GPS spoofers before they catch your tournament prize pool.**

---

## The problem you already know about

Your top 1% of players are a mix of two populations: legitimately elite, and GPS-spoofed. You can't tell them apart with your current anti-cheat stack, and neither can your community.

Spoofing tools are free, mobile, and good enough that a casual cheater can look like a travel-obsessed grinder. Your signal — "did the phone's GPS say they were there?" — is the same signal the cheater is attacking.

Every spoofed tournament placement is a paying player who churns. Every spoofed rare-catch is a trust hit. Every spoofed PoGo raid pulls legitimate whales out of the game.

---

## What GridStamp adds to your game

An on-device cryptographic receipt that proves *the camera actually saw the place*, not just *the GPS claimed to be there*:

1. **HMAC-signed camera frame** at the moment of the game event — tamper-evident at capture
2. **Visual proof-of-location** via SSIM + depth comparison against a trusted landmark set
3. **Multi-layer spoof detection** — replay, adversarial patch, depth injection, GPS injection all caught at the SDK level
4. **Client-side** — no server round-trip, no added latency, ships with your app

Plugs into Unity, Unreal, and native mobile with a ~200-line integration.

---

## Proven at fleet scale

Same stress test that runs for our AV/logistics customers — 5,500 agents, 8 cities, 92 days:

| Metric | Result |
|---|---|
| Operations processed | **14,554,382** |
| Spoof detection rate | **91.03%** |
| False-positive rate | **<0.5%** against legitimate players |
| Median receipt generation | **<5 ms** on mobile-class hardware |

Every test result is reproducible from github.com/mnemopay/gridstamp.

---

## What it's worth to your game

| Lever | Impact |
|---|---|
| **Tournament integrity** | Prize pools stop leaking to spoof rings |
| **Whale retention** | Legitimate top players stop churning over "the whole leaderboard is cheating" |
| **Event revenue** | Sponsored IRL events become defensible — no more "did those 10K players really show up?" |
| **Platform trust** | One public case of catching a high-profile cheater moves the narrative |

---

## Pricing

| Tier | Price | What's included |
|---|---|---|
| **Pilot** | $2,500/mo · 3 months | Up to 100K MAU, one game title, founder-led integration |
| **Production** | $0.02 / MAU / mo, 100K MAU floor ($2K/mo minimum) | Full SDK, receipt verifier, priority support |
| **Tournament** | $5K / event, flat | Event-only receipts, post-event audit report, public verifier |

Priced per-title, not per-studio. Each title is its own integration.

---

## What a pilot looks like

1. **Week 1-2:** SDK integration into a dev build, gated behind a server-side feature flag
2. **Week 3-6:** Soft-launch to 1% of players in one region; measure spoof catches and false positives
3. **Week 7-10:** Ramp to 10%, publish an anti-cheat blog post using the numbers
4. **Week 11-12:** Full rollout or walk away clean — no lock-in

---

## Contact

**Jerry Omiagbo** · Founder, GridStamp
omiagbogold@icloud.com · npm: gridstamp · github: mnemopay/gridstamp
