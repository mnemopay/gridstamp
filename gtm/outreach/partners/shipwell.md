# Shipwell — Technology Partner Submission

**Status:** draft · ready to send
**Target program:** Shipwell Integrations / Technology Partner Program
**Submission channel:** partners@shipwell.com + LinkedIn DM to Head of Partnerships
**Related public entry point:** https://www.shipwell.com/partners (integration partner inquiry)

---

## Submission copy — partner inquiry form

**Company name:** GridStamp (operating entity: MnemoPay Labs)
**Website:** github.com/mnemopay/gridstamp
**Headquarters:** Dallas, TX, USA
**Primary contact:** Jerry Omiagbo, Founder
**Email:** omiagbogold@icloud.com
**Partner type:** Technology / Telemetry Integrity

**Category fit:** Carrier telematics integrity · digital PoD verification · spot-market accountability

---

## Subject line (email version)

`Partner inquiry: cryptographic PoD receipts for Shipwell TMS — spot-market first`

---

## Body

Hi Shipwell Partnerships team,

I'm Jerry, founder of GridStamp. We ship a small SDK that converts carrier telemetry into tamper-evident, cryptographically signed receipts — proof-of-pickup, proof-of-location, and proof-of-delivery — that a shipper can verify offline without trusting the carrier or the TMS.

**Why Shipwell specifically**

Your spot-market volume is the use case where this matters most. One-shot carriers on one-shot lanes have the thinnest reputation signal, the highest dispute rate per load, and the most pressure on your CS team when a delivery goes sideways. GridStamp gives the shipper a receipt they can verify themselves, and it gives your carrier-accountability dashboard a signal that's not self-reported: GPS-spoof attempts, replay attacks, and tamper events are caught at the SDK level before they ever touch your database.

This is additive to your existing PoD workflow, not a replacement. Drivers who already photo-capture a PoD at delivery get their capture signed; nothing changes in the driver UX.

**What we'd like to explore**

A certified Integrations-tier listing where Shipwell-connected carriers can opt into GridStamp for flagged high-risk lanes (first-time carrier, high-value load, known-disputed corridor). Sell it to the shipper as a paid "Verified Delivery" upgrade; Shipwell takes a margin, GridStamp handles integration.

**Proof points (public)**

- 92-day simulation: **14,554,382 operations**, **96.56% verification**, **91.03% spoof detection**, **<5ms median receipt generation** on commodity hardware
- 221 tests, MIT-licensed core
- github.com/mnemopay/gridstamp · npm: `gridstamp` v1.0.0

**Pricing**

- **Pilot:** $2,500/mo, 3 months, one shipper or one lane segment, success criteria in contract
- **Production:** $0.10/receipt, $5,000/mo minimum
- **Platform resale:** custom on 500K+ receipts/mo, revenue share on "Verified Delivery" upsell

**Ask**

20 minutes with whoever owns Integrations or the Carrier Network product. We'd love to ship a low-cost pilot on one shipper-carrier pair where disputes are a known pain. I can bring:
- Logistics one-pager
- 90-second Loom walking through a signed receipt and the offline verifier
- A dispute-cost calculator run on an archetype Shipwell mid-market shipper ($20M-50M freight spend)

Happy to sign an MNDA before we go deeper.

— Jerry Omiagbo
Founder, GridStamp
omiagbogold@icloud.com
github.com/mnemopay/gridstamp

---

## Attachments to include

1. `robomnemo/gtm/buyer-sheets/logistics.md` rendered to PDF
2. 90-second Loom (logistics script)
3. Public links

---

## 4-touch follow-up sequence

| Day | Action |
|---|---|
| 0 | Partner form + email + LinkedIn DM to Head of Partnerships |
| 4 | One-line bump on the email thread: "Is there a better path than partners@ for technology vendors?" |
| 10 | Reframe around spot-market specifically. New subject: `Spot-market PoD disputes: one shipper, one pilot, $2.5K` |
| 20 | Final touch with the dispute-cost number tied to a mid-market Shipwell archetype. Subject: `Closing out` |
| 45 | Dormant. |

---

## Research notes

- Shipwell is mid-market TMS — DO NOT compare them to Project44 or FourKites in the pitch (they're positioned differently and don't want to be grouped)
- Their spot-market / digital-freight lane is the wedge, not contract freight
- Their API and developer story is stronger than their enterprise playbook — emphasize SDK integration ease (<1 day)
- Do NOT mention crypto/blockchain; HMAC + Merkle language only
- Austin, TX based — Jerry being Dallas, TX is a minor advantage worth mentioning in a live call, not in writing

---

## Kill criteria

No response after 4-touch by **2026-05-25**: mark DEAD. At that point we've burned all three Tier-2 logistics targets; pivot the logistics wedge to direct enterprise-shipper outreach (CPG/pharma) rather than platform partners.
