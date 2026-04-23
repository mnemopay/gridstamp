---
company: NCC Group
contact: Hardware/embedded practice
email: research@nccgroup.com
country: UK (Manchester)
segment: security-researcher-partner
stage: draft
priority: P2
warm_intro: none
---

# NCC Group — UniPwn coverage partner

**Why:** NCC published blog analysis of UniPwn (Oct 2025). Enterprise reach into fleet operators is order-of-magnitude larger than Alias alone. Complementary — they audit, we attest.

---

## Cold email

**To:** research@nccgroup.com
**Subject:** UniPwn coverage + attestation primitive

Hi,

Saw NCC's October analysis of UniPwn. The auth-bypass chain was clean — what stuck was how little post-compromise telemetry a fleet operator would've had to work with.

I've been building GridStamp — an independent spatial proof-of-presence SDK for robot fleets. Receipts signed on-device, Merkle-anchored, verifiable offline. 91% spoof detection, 3ms P99, 221 tests, MIT on npm. Designed so a puppeted bot literally can't mint a valid receipt without tripping the chain.

Reaching out because NCC's hardware/embedded practice is who fleet operators trust for independent audits. If there's appetite for a joint research piece — exploit side from your team, attestation side from me — I'd like a 20-min call. The primitive holds up to adversarial review; that's the part worth poking at.

— jeremiah
github.com/gridstamp · jeremiah@getbizsuite.com
