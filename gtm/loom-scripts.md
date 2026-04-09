# GridStamp Loom Scripts — 3 Segments

**Goal:** Each video is ≤2 minutes, single take if possible, screen-share only (no face cam required), and shows one thing clearly. The viewer should understand the value prop in the first 20 seconds or you've lost them.

**Filename convention:**
- `gridstamp-insurance-demo.mp4`
- `gridstamp-logistics-pod-demo.mp4`
- `gridstamp-gaming-anticheat-demo.mp4`

**Tooling:** Loom free tier is fine. VS Code + terminal + the stress bench output. No slides, no stock music, no cuts.

---

## Video 1 — AV Insurance (target: insurance VP)

**Length:** 90 seconds
**What's on screen:** Terminal running stress bench, then the receipt verifier

### Script

**[0:00 - 0:10] Hook**
> Hi — I'm Jerry, founder of GridStamp. I'm going to show you, in 90 seconds, how we close out an AV location-of-incident dispute with cryptographic evidence instead of he-said / she-said.

**[0:10 - 0:25] The problem**
> This is a 2026 autonomous fleet. 5,500 agents, 20 fleets, 8 cities. During the sim, we injected a real GPS spoofing attack — the kind a $40 SDR can do in the wild.
>
> *[terminal shows: `stress/summer-2026-simulation.bench.ts` running]*

**[0:25 - 0:55] The catch**
> The receipt layer catches the spoof in under 5 milliseconds. Here's why: every camera frame is HMAC-signed at capture. The spatial memory is Merkle-rooted. The proof-of-location uses visual + depth comparison, not just GPS.
>
> *[screen shows: receipt JSON with HMAC + merkle root + spoof flags]*
>
> When the attacker sends a fake GPS, the visual proof doesn't match — spoof flagged, receipt still signed as evidence of the attempt, loss is zero.

**[0:55 - 1:20] The numbers**
> Over 14.55 million operations in the sim, we caught 91% of spoof attempts with a 96.56% overall verification success rate. These numbers are reproducible — the bench is open source, link in the description.
>
> *[shows stress bench output summary]*

**[1:20 - 1:30] The ask**
> If you're writing AV or robotics risk, I'd love 30 minutes to show you the receipts against your actual loss-ratio assumptions. omiagbogold at icloud dot com. Thanks.

---

## Video 2 — Logistics Proof-of-Delivery (target: platform BD)

**Length:** 90 seconds
**What's on screen:** Split — simulated driver app on left, verifier on right

### Script

**[0:00 - 0:10] Hook**
> Hi — I'm Jerry, founder of GridStamp. I'm going to show you, in 90 seconds, why your enterprise shippers will pay you extra for cryptographic proof-of-delivery.

**[0:10 - 0:25] The problem**
> Today's PoD is a GPS ping and a photo. Both are self-reported by the carrier. A shipper who wants to contest a delivery has no way to check. Your CS team eats the dispute cost.

**[0:25 - 0:55] The fix**
> GridStamp wraps the delivery event in a cryptographic receipt. HMAC-signed photo, Merkle-rooted trip history, visual proof-of-location.
>
> *[driver app shows "Delivered" → receipt generated]*
>
> The shipper runs the verifier themselves, offline. It either matches or it doesn't.
>
> *[verifier shows: receipt VALID]*

**[0:55 - 1:15] The upsell**
> This isn't a feature flag. This is a "Verified Visibility" tier your sales team can charge extra for. Enterprise shippers have been asking for this for years. Your network gets cleaner automatically because carriers who spoof get caught on the first attempt.

**[1:15 - 1:30] The ask**
> 14.55 million ops in stress test, 91% spoof detection, offline verifier. If you want to pilot this on one lane or one enterprise account, I'm at omiagbogold at icloud dot com. 90-day pilot, $2,500 a month, we walk clean if it doesn't work.

---

## Video 3 — AR Gaming Anti-Cheat (target: game dev / ops)

**Length:** 90 seconds
**What's on screen:** Mobile emulator + terminal showing spoof attempts being caught

### Script

**[0:00 - 0:10] Hook**
> Hey — I'm Jerry, founder of GridStamp. I'm going to show you a GPS spoofer getting caught in 90 seconds.

**[0:10 - 0:25] The problem**
> Your top 1% of players are a mix of legitimately elite and GPS-spoofed. You can't tell them apart because your signal — "did the phone say they were there?" — is the same signal the cheater is attacking. And your tournament prize pools are leaking.

**[0:25 - 0:55] The catch**
> GridStamp adds a visual + depth proof-of-location layer on top of GPS. The camera actually has to see the place, not just the phone claiming the GPS coordinate.
>
> *[emulator: spoofed GPS → checkin rejected → receipt shows spoof flagged]*
>
> Replay attack? Caught — monotonic sequence. Adversarial patch over the camera? Caught — LPIPS + depth. GPS injection? Caught — visual mismatch. All in under 5ms on mobile hardware.

**[0:55 - 1:15] The numbers**
> In our stress test, 91% spoof detection, under 0.5% false positive rate against legitimate players, mobile-class hardware. The SDK is Apache 2.0 on npm.

**[1:15 - 1:30] The ask**
> If you're running a tournament, live event, or AR game where spoofing is costing you players or prize money — email omiagbogold at icloud dot com. $2,500 a month gets you the full anti-cheat integration with founder-led onboarding.

---

## Production notes

- **No fake data.** Every number on screen comes from the actual stress bench output in `tests/stress/`.
- **No generic B-roll.** Only real terminal, real code, real receipts.
- **One take per video.** If you flub a line, start over. Cuts break the "this is the real thing" frame.
- **Captions matter** — most people watch muted on LinkedIn. Loom auto-generates; edit them for accuracy before sending.
- **First sentence is everything.** If it doesn't say "cryptographic spatial receipts for autonomous fleets" or the segment-specific equivalent, rewrite.
- **End with the email, not the URL.** People copy emails. They don't retype URLs from video.
