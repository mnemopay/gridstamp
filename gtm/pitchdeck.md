---
theme: default
background: '#0f172a'
class: text-zinc-100
highlighter: shiki
lineNumbers: false
transition: fade
title: GridStamp
mdc: true
fonts:
  sans: Inter
  mono: JetBrains Mono
---

<style>
:root {
  --accent: #06b6d4;
}
.slidev-layout {
  background: #0f172a;
  color: #e4e4e7;
}
.slidev-layout h1,
.slidev-layout h2,
.slidev-layout h3 {
  color: #06b6d4;
  letter-spacing: -0.01em;
}
.slidev-layout strong {
  color: #67e8f9;
}
.slidev-layout blockquote {
  border-left: 3px solid #06b6d4;
  color: #a1a1aa;
  padding-left: 1rem;
  font-style: normal;
}
.slidev-layout table {
  color: #e4e4e7;
  width: 100%;
  border-collapse: collapse;
}
.slidev-layout table th {
  color: #06b6d4;
  text-align: left;
  border-bottom: 1px solid #334155;
  padding: 0.5rem 0.75rem;
}
.slidev-layout table td {
  border-bottom: 1px solid #1e293b;
  padding: 0.5rem 0.75rem;
}
.slidev-layout code {
  background: #1e293b;
  color: #67e8f9;
  padding: 0 0.25rem;
  border-radius: 3px;
}
.accent { color: #06b6d4; }
.dim { color: #71717a; }
</style>

# GridStamp

<div class="text-2xl mt-4 text-zinc-300">
Cryptographic dispute evidence for autonomous fleets
</div>

<div class="absolute bottom-12 text-zinc-500 text-sm">
jeremiah@getbizsuite.com &middot; gridstamp.com
</div>

---

# The question every robotics dispute turns on

<blockquote class="my-6 text-xl">
"Where was it, exactly, and can you prove it?"
</blockquote>

- GPS is spoofable with $40 of hardware
- Operator telemetry is self-reported
- Dashcam footage doesn't establish position

---

# 2026's problem, not 2023's

- **UniPwn** (Sep 2025, Alias Robotics): humanoid fleets silently compromisable
- **EU AI Act** enforcement lands Aug 2, 2026
- **Beijing humanoid marathon 2026**: 47 finishers across 26 brands

<div class="mt-6 text-cyan-400">
Fleet scale is here. The audit layer isn't.
</div>

---

# What GridStamp is

- Spatial proof-of-presence SDK
- Signs receipts on-device, bot-side
- Merkle-anchored through ProofChain
- Verifiable offline, with no GridStamp dependency at verify time

---

# Architecture

```mermaid
graph TD
  P["Perception &bull; HMAC-signed frames"]
  M["Memory &bull; Merkle-tree spatial"]
  N["Navigation &bull; A* + RRT*"]
  V["Verification &bull; SSIM + LPIPS + depth"]
  S["Anti-Spoofing &bull; replay + patch + canary"]
  G["Gamification &bull; trust tiers"]
  P --> M --> N --> V --> S --> G
```

<div class="mt-4 text-zinc-400 text-center">
Each layer is cryptographically isolated.
</div>

---

# Proven at scale

| Metric | Value |
| --- | --- |
| Agents simulated | 5,500 across 20 fleets, 8 cities |
| Operations processed | 14,554,382 over 92 days |
| Verification success | 96.56% |
| Spoof detection | 91.03% |
| Median verify latency | < 5 ms |
| Tests passing | 221 |

<div class="mt-6 text-zinc-500 text-xs">
Fleet parameters from public filings. Not affiliated with Waymo, Tesla, Starship, Coco, Serve, or commercial drone operators.
</div>

---

# Who buys this

<div class="grid grid-cols-3 gap-6 mt-8">

<div>

### Insurance underwriters

Reduce loss ratio with cryptographic location-of-incident evidence.

<div class="dim text-sm mt-3">
Lloyd's Lab, Munich Re, Swiss Re, Tokio Marine, Arity.
</div>

</div>

<div>

### Logistics visibility

Verifiable proof-of-delivery shippers can't dispute.

<div class="dim text-sm mt-3">
Project44, FourKites, Shipwell, Flock Freight.
</div>

</div>

<div>

### Humanoid and drone OEMs

Export compliance and post-UniPwn trust story.

<div class="dim text-sm mt-3">
1X, Matternet, Wingcopter, Aerobotics, Terra, Songyan.
</div>

</div>

</div>

---

# Why now, why me

Solo founder, shipping every week. In 2026 I've shipped GridStamp v1.0.1, MnemoPay v1.0.0-beta.1, and BizSuite AI Audit. MIT-licensed on npm. Public repo. This pitch is billed through MnemoPay: dogfood all the way down.

---

# Traction

- `gridstamp` package: MIT, live on npm
- MnemoPay listed on mcpservers.org
- MnemoPay: 1.4K weekly npm downloads
- J&B Enterprise LLC (Texas)
- Klaimee (France) insurance-pilot conversation in motion

---

# Pricing and unit economics

| Segment | Per-unit | Floor |
| --- | --- | --- |
| Insurance | $0.25 / verified receipt | $5K/mo commit |
| Logistics | $0.10 / receipt | $2.5K/mo commit |
| Gaming | $0.02 / MAU / month | 100K MAU floor |

<div class="mt-6 text-cyan-400">
No free tier. Pilot standard: $5K/mo, 3 months, success criteria in the contract.
</div>

---

# The ask

<div class="grid grid-cols-2 gap-8 mt-8">

<div>

### Pilots

$5K/mo. Three months. Success criteria written into the contract. Insurance and logistics operators first.

</div>

<div>

### Investors

Pre-seed conversation. This deck is the warm-up. Data room available on request.

</div>

</div>

---
layout: center
class: text-center
---

# Let's talk

<div class="mt-8 text-xl text-zinc-300 space-y-2">

jeremiah@getbizsuite.com

gridstamp.com

github.com/mnemopay/gridstamp

cal.com/jeremiah-omiagbo

</div>
