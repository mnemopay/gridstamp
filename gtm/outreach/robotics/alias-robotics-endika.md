---
company: Alias Robotics
contact: Endika Gil-Uriarte, CEO
email: endika@aliasrobotics.com
phone: +34 695 72 05 99
country: Spain
segment: security-researcher-partner
stage: draft
priority: P1
warm_intro: none
---

# Endika Gil-Uriarte — Alias Robotics (Spain)

**Why:** Published the UniPwn exploit against Unitree G1 with Andreas Makris + Kevin Finisterre. Highest-credibility joint-whitepaper partner in the EU robotics-security space.

**Angle:** They own the exploit side. I own the mitigation side (attestation primitive). Co-sign, split press.

---

## Cold email

**To:** endika@aliasrobotics.com
**Subject:** UniPwn + what an attestation primitive looks like

Hi Endika,

Read the UniPwn writeup you published with Andreas and Kevin on the G1. The auth-bypass chain is clean — the part that stuck was how quiet the telemetry was after the compromise. No fleet operator would've noticed.

I've been building GridStamp — an independent spatial proof-of-presence SDK for robot fleets. Cryptographic receipts tying bot ID + location + time, Merkle-anchored so they verify offline. 91% spoof detection, 3ms P99 under stress, 221 tests, MIT on npm.

The reason I'm writing: UniPwn is exactly the kind of attack where attestation kills half the exploit chain. A spoofed bot can't mint valid receipts. A real bot can't be silently puppeted without the chain breaking.

Interested in a joint whitepaper? You own the exploit side, I write the mitigation side. Co-sign, split the press. 20-min call to see if the shape is right?

— jeremiah
github.com/gridstamp · jeremiah@getbizsuite.com
