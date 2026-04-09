# Project44 — Technology Partner Submission

**Status:** draft · ready to send
**Target program:** Project44 Movement Marketplace / Technology Partner Network
**Submission channel:** partners@project44.com + LinkedIn DM to VP of Partnerships
**Related public entry point:** https://www.project44.com/partners (partner inquiry form)

---

## Submission copy — partner inquiry form

**Company name:** GridStamp (operating entity: MnemoPay Labs)
**Website:** github.com/mnemopay/gridstamp
**Headquarters:** Dallas, TX, USA
**Primary contact:** Jerry Omiagbo, Founder
**Email:** omiagbogold@icloud.com
**Partner type:** Technology / Data Integrity

**Category fit:** Carrier telemetry verification · proof-of-delivery integrity · dispute evidence

---

## Subject line (email version)

`Partner inquiry: cryptographic proof-of-delivery layer for Movement / p44 visibility`

---

## Body

Hi Project44 Partnerships team,

I'm Jerry, founder of GridStamp. We ship a small embeddable SDK that turns carrier telemetry into tamper-evident, cryptographically signed receipts — proof-of-pickup, proof-of-location, and proof-of-delivery that a shipper can verify offline without trusting the carrier or the visibility platform.

The reason I'm reaching out specifically to Project44: your enterprise shippers already pay for visibility, but the *dispute surface* on that visibility — contested PoDs, missing-freight claims, GPS-spoof incidents on high-value lanes — still lands on your CS and theirs. GridStamp slots in at the telemetry layer, and the output is a receipt your shippers can hand to their auditors or insurers as primary evidence.

**What we'd like to explore**

A Movement-partner integration where GridStamp receipts ride alongside the p44 telemetry stream for a subset of enterprise-shipper lanes, sold as a premium "Verified Visibility" tier. We're not competing with p44's visibility product — we're upgrading its dispute-resistance.

**Proof points (public)**

- 92-day simulation across 5,500 agents / 20 fleets / 8 cities: **14,554,382 operations processed**, **96.56% verification success**, **91.03% spoof-attempt detection**, **<5ms median receipt generation** on commodity hardware, ~8KB receipts
- Test harness + SDK code public at github.com/mnemopay/gridstamp
- npm: `gridstamp` v1.0.0, 221 tests, MIT-licensed core

**Who we'd sell this to inside p44's book**

Enterprise shippers on high-value lanes where a single disputed load exceeds the annual cost of the SDK — CPG/pharma/electronics/retail are the obvious fits. We're not asking you to resell to SMB.

**Commercial posture**

We're deliberately pilot-first. $2,500/mo for a 3-month pilot on one lane or one enterprise-shipper slice, success criteria in contract ("N% of contested PoDs resolved with receipt in <4 hours" is the one I'd default to), no automatic renewal. Revenue share on a joint "Verified Visibility" tier is on the table and preferable to us — we'd rather you own the customer relationship.

**Ask**

30 minutes with whoever owns Movement partners or the dispute-operations side of your CS org. I can bring a one-pager and a 90-second Loom walking through a receipt + offline-verifier flow. If a full partner program application is required, point me to the form and I'll complete it today.

Happy to sign an MNDA before any deeper conversation.

— Jerry Omiagbo
Founder, GridStamp
omiagbogold@icloud.com
github.com/mnemopay/gridstamp

---

## Attachments to include

1. `robomnemo/gtm/buyer-sheets/logistics.md` — rendered to PDF as `gridstamp-logistics-one-pager.pdf`
2. 90-second Loom (logistics script from `robomnemo/gtm/loom-scripts.md`) — host on Loom, link only
3. Links: github.com/mnemopay/gridstamp, npm page, public stress-test report

---

## 4-touch follow-up sequence (Nick Saraev)

| Day | Action |
|---|---|
| 0 | Send email + form submission + LinkedIn connect request to VP of Partnerships with one-line "followed up via email" note |
| 4 | Short bump: "Checking — did the note from Friday reach the right person?" No new pitch. |
| 10 | Forward the Loom link in a fresh thread. Subject: `One visual: what a tamper-evident PoD looks like` |
| 20 | Final touch. Include the specific dispute-cost number a single large CPG shipper would save in a quarter, from the calculator. Subject: `Closing the loop` |
| 45 | Move to dormant. Revisit only if a pilot elsewhere lands. |

---

## Research notes (for the live conversation, not the email)

- **p44 Movement** is their marketplace/partner layer — check current named categories before sending
- p44 competes with FourKites & Shipwell — DO NOT mention either in the pitch
- Enterprise disputes are a known-but-unspoken cost center for p44's largest shippers; frame GridStamp as *absorbing* that cost, not adding to it
- Do not mention Waymo / Tesla / AV insurance — wrong buyer lens for this conversation
- Avoid "blockchain" framing — it's a Merkle tree + HMAC, call it that. Logistics buyers are allergic to crypto-native marketing

---

## Kill criteria (specific to this partner)

If no response after the full 4-touch sequence by **2026-05-25**, mark DEAD in `gtm/outreach.md` and pivot the logistics wedge to FourKites first rather than continuing to chase.
