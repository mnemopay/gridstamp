# FourKites — Technology Partner Submission

**Status:** draft · ready to send
**Target program:** FourKites App Marketplace / Technology Partner Network
**Submission channel:** partners@fourkites.com + LinkedIn DM to VP of Alliances
**Related public entry point:** https://www.fourkites.com/partners/ (partner inquiry)

---

## Submission copy — partner inquiry form

**Company name:** GridStamp (operating entity: MnemoPay Labs)
**Website:** github.com/mnemopay/gridstamp
**Headquarters:** Dallas, TX, USA
**Primary contact:** Jerry Omiagbo, Founder
**Email:** omiagbogold@icloud.com
**Partner type:** Technology / Data Integrity / ELD & Telematics adjunct

**Category fit:** Visibility data integrity · proof-of-delivery · carrier accountability

---

## Subject line (email version)

`Partner inquiry: dispute-proof receipts for FourKites visibility data`

---

## Body

Hi FourKites Alliances team,

I'm Jerry, founder of GridStamp. Short version: we built a small SDK that signs carrier telemetry into tamper-evident receipts — proof-of-pickup, proof-of-location, proof-of-delivery — that a shipper's auditor or insurer can verify offline, without trusting the carrier or the visibility platform.

**Why FourKites specifically**

Your CPG and retail shippers treat "Delivered" as a contract event. When a delivery is contested — wrong dock, empty trailer, spoofed geofence — every party in the chain goes to the logs, and every log is self-reported. The dispute cost sits on the shipper and rolls back into your CS load. GridStamp turns those events into cryptographic receipts: one Merkle root per trip, every checkpoint individually verifiable, GPS-spoof attempts caught at the SDK layer before they hit your data pipeline.

This is a *complement* to FourKites visibility, not a replacement. Your data gets an integrity layer; your enterprise shippers get evidence they can use outside your platform.

**What we'd like to explore**

An App Marketplace listing where a FourKites-integrated carrier can opt into GridStamp receipts for a subset of lanes, with the receipts surfaced inside the FourKites UI as a "Verified Visibility" badge. Start with one enterprise shipper that has a known dispute-pain lane; prove the economics; scale.

**Proof points (public)**

- 92-day fleet simulation: **14.55M operations**, **96.56% verification success**, **91.03% spoof detection**, **<5ms median receipt generation**, ~8KB receipts
- 221 tests, MIT-licensed core, code public at github.com/mnemopay/gridstamp
- npm: `gridstamp` v1.0.0

**How we'd price it for FourKites customers**

- **Pilot:** $2,500/mo, 3 months, one lane or one shipper, written success criteria
- **Production:** $0.10/receipt, $5,000/mo minimum, full SDK + offline verifier
- **Platform resale:** custom on 500K+ receipts/mo with revenue share on joint "Verified Visibility" tier

We'd rather you own the customer relationship and take a margin on the resale than try to sell to your customers over your head.

**Ask**

20 minutes with whoever runs Alliances or the App Marketplace. I can bring:
- One-page logistics brief
- 90-second Loom showing a real receipt + offline verifier
- Dispute-cost calculator run against a representative $100M CPG shipper book (it pays back inside one contested load)

Happy to sign an MNDA before we go deeper.

— Jerry Omiagbo
Founder, GridStamp
omiagbogold@icloud.com
github.com/mnemopay/gridstamp

---

## Attachments to include

1. `robomnemo/gtm/buyer-sheets/logistics.md` — rendered to PDF as `gridstamp-logistics-one-pager.pdf`
2. 90-second Loom (logistics script from `robomnemo/gtm/loom-scripts.md`)
3. Public links: github.com/mnemopay/gridstamp, npm, stress-test transcript

---

## 4-touch follow-up sequence

| Day | Action |
|---|---|
| 0 | Partner form + email + LinkedIn connect to VP of Alliances (note they submitted a form) |
| 4 | One-line bump: "Did this reach the Alliances team, or is there a better path in?" |
| 10 | New subject, attach the Loom. `Visual: what a tamper-evident PoD looks like in FourKites UI` (mock the badge concept in the email) |
| 20 | Final touch with the dispute-cost number from the calculator tied to a specific lane archetype. Subject: `Closing out` |
| 45 | Mark dormant. |

---

## Research notes (internal, for the conversation)

- FourKites is competing hard with Project44 for enterprise CPG — lead with CPG use cases, not freight brokers
- Their App Marketplace is the more concrete entry point than "Alliances" — check which opens first
- FourKites acquired Haven & BoxLock; they're pro-integration-marketplace as a moat against p44
- Do NOT mention Project44 or Shipwell in the pitch
- Do NOT mention crypto/blockchain — call it "HMAC + Merkle tree" when pressed
- Their European team is independent; if US Alliances is slow, EMEA is a second front

---

## Kill criteria

No response after the 4-touch sequence by **2026-05-25**: mark DEAD, move to the next logistics target (Shipwell or directly to a Flock Freight / Convoy-successor outreach).
