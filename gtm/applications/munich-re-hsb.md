# Munich Re HSB Ventures — Application Draft

**Program:** Hartford Steam Boiler (HSB), a Munich Re company — IoT / sensor-risk insurtech partnerships
**Format:** Partnership / design-partner track (not a fixed cohort)
**Cost:** Free
**Why:** HSB is Munich Re's sensor/IoT specialist. They already underwrite equipment-breakdown policies; robotics is a natural extension. Closer to an operating partnership than an accelerator.

**Contact vector:** John B. Riggs — CTO & SVP, Applied Technology Solutions, HSB (LinkedIn: linkedin.com/in/jbriii). No public email for an SVP; LinkedIn InMail or a warm intro through Munich Re HSB's ATS team is the right channel.
**Status:** SEND-READY via LinkedIn (post-legal-sweep 2026-04-09). Backup channel: `info@hsb-ats.com` generic inbox at hsb-ats.com if LinkedIn InMail doesn't land within 7 days.
**Owner:** Jerry Omiagbo (jeremiah@getbizsuite.com)
**Entity:** J&B Enterprise LLC, a Texas LLC, d/b/a GridStamp

---

## Subject line (cold email)

> GridStamp — cryptographic spatial receipts for robotics risk (14M ops / 91% spoof detection)

---

## Email body (v1)

Hi John,

I'm reaching out because HSB is one of the few carriers with the sensor-underwriting DNA to actually appreciate what GridStamp does — and because robotics liability is a risk class that's going to need the evidence infrastructure we've built.

**The problem:** When an AMR damages inventory, an AV grazes a cyclist, or a delivery robot "arrives" at a door that nobody was actually at — the incident investigation lives and dies on location evidence. GPS is spoofable with $40 of hardware. Onboard logs are self-reported. Dashcam alone doesn't establish position to a defensible tolerance. Loss ratios inflate against uncertainty, not against actual risk.

**What GridStamp does:** We produce a cryptographic spatial receipt for every operation — HMAC-signed camera frames, Merkle-rooted memory, SSIM/LPIPS/depth-based proof-of-location, with layered detection for replay, adversarial patches, depth injection, and GPS spoofing. Receipts are verifiable offline by the underwriter with no GridStamp-side dependency.

**What we've proven:** 92-day simulation with 5,500 agents across 20 fleets and 8 cities, parameterised from publicly reported operational ranges for Waymo, Tesla, Starship, Coco, Serve, and commercial drone fleets (no proprietary data) —
- 14.55M operations processed
- 96.56% verification success rate
- 91.03% spoof-attempt detection rate

SDK is shipping on npm (v1.0.0, Apache 2.0). All test code and the stress bench are public on GitHub.

**What I'm asking:** A 30-minute call to show you the receipts, explain the verifier, and see whether there's a design-partner fit with one of HSB's robotics or commercial-AV lines. Not pitching investment — pitching a paid pilot. If the evidence holds up in one of your actual claim workflows, the loss-ratio math justifies a much bigger conversation.

Happy to send a 1-page summary in advance, or just jump on a call and let the live demo do the work.

— Jerry

Jerry Omiagbo
Founder, GridStamp (a d/b/a of J&B Enterprise LLC, Texas)
jeremiah@getbizsuite.com
npm: gridstamp · github: mnemopay/gridstamp

---

## Attachments to send with first email

1. `gridstamp/gtm/buyer-sheets/insurance.md` (rendered to PDF)
2. Link to stress bench results in the repo

---

## Follow-up sequence (Nick Saraev 4-step)

- **Day 0:** Initial email (above)
- **Day 4:** Short follow-up — "In case this got buried, here's the 60-second version…" + loom link
- **Day 10:** Reference to a concrete incident ("saw the [recent AV incident]; this is exactly the class of dispute our receipts close out")
- **Day 20:** Breakup email — "I'll stop here. If robotics risk becomes a priority and you want to revisit, the 1-pager lives at [link]. Good luck."
- **Day 45:** Re-engage only if something changes (new GridStamp customer, new HSB announcement, etc.)
