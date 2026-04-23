#!/usr/bin/env node
/**
 * One-shot sender for the 7-target robotics outreach batch.
 * Reads Maileroo creds from mnemopay-sdk/.env (via publish-lib.js-style loader).
 * Attaches pitchdeck.pdf for OEM targets, skips for researcher targets.
 *
 * Usage:
 *   node send-robotics-outreach.js --dry-run
 *   node send-robotics-outreach.js
 */

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const DECK_PDF = path.resolve(__dirname, "pitchdeck.pdf");
const TRACKER = path.resolve(__dirname, "outreach.md");
const LOG = path.resolve(__dirname, "send-log.jsonl");

(function loadEnv() {
  const envPaths = [
    path.resolve(ROOT, "../mnemopay-sdk/.env"),
    path.resolve(ROOT, ".env"),
  ];
  for (const p of envPaths) {
    if (!fs.existsSync(p)) continue;
    for (const raw of fs.readFileSync(p, "utf8").split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith("#")) continue;
      const eq = line.indexOf("=");
      if (eq < 1) continue;
      const k = line.slice(0, eq).trim();
      if (process.env[k] !== undefined) continue;
      let v = line.slice(eq + 1).trim();
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
      process.env[k] = v;
    }
  }
})();

const DRY = process.argv.includes("--dry-run");
const FROM_ADDR = "jeremiah@getbizsuite.com";
const FROM_NAME = "Jeremiah Omiagbo";

const targets = [
  {
    id: "alias-endika",
    to: "endika@aliasrobotics.com",
    subject: "UniPwn + what an attestation primitive looks like",
    attach: false,
    body: `Hi Endika,

Read the UniPwn writeup you published with Andreas and Kevin on the G1. The auth-bypass chain is clean — the part that stuck was how quiet the telemetry was after the compromise. No fleet operator would've noticed.

I've been building GridStamp — an independent spatial proof-of-presence SDK for robot fleets. Cryptographic receipts tying bot ID + location + time, Merkle-anchored so they verify offline. 91% spoof detection, 3ms P99 under stress, 221 tests, MIT on npm.

The reason I'm writing: UniPwn is exactly the kind of attack where attestation kills half the exploit chain. A spoofed bot can't mint valid receipts. A real bot can't be silently puppeted without the chain breaking.

Interested in a joint whitepaper? You own the exploit side, I write the mitigation side. Co-sign, split the press. 20-min call to see if the shape is right?

— jeremiah
github.com/mnemopay/gridstamp
jeremiah@getbizsuite.com`,
  },
  {
    id: "matternet-raptopoulos",
    to: "info@mttr.net",
    subject: "Proof-of-presence for M2 medical deliveries",
    attach: true,
    body: `Hi Andreas,

Nas at QBVP mentioned you're running the Labor/Spiez corridor. I've been building the piece that attaches a cryptographic receipt to each delivered payload — so the receiving clinic verifies the drone was actually there, not a spoofed GPS trace.

GridStamp. Merkle-anchored receipts, 91% spoof detection in fleet-sim, 3ms P99, 14.55M ops benchmarked. MIT on npm.

For medical-grade deliveries the receipt matters more than food — chain of custody is the whole compliance story once EU AI Act lands Aug 2. The SDK runs on the drone side; the clinic verifies offline with no internet round-trip.

15 minutes next week? Deck attached. I'll show you the Swiss-corridor integration shape and you tell me if the pilot is real.

— jeremiah
gridstamp.com
jeremiah@getbizsuite.com`,
  },
  {
    id: "1x-bornich",
    to: "press@1x.tech",
    subject: "Attestation for NEO home deployments",
    attach: true,
    body: `Hi Bernt,

Saw NEO Beta start shipping to homes. The safety question that's going to hit first is the same one that hit Unitree after UniPwn — how does a homeowner (or an insurer) prove the robot was actually where it said it was, and hasn't been silently puppeted?

GridStamp is the independent attestation layer for that. Bot-side SDK signs spatial receipts, Merkle-anchored, verifiable offline. 91% spoof detection, 3ms P99, 221 tests, MIT on npm. Built for exactly this problem — consumer humanoid fleets where a compromise is a headline risk.

Not pitching a pilot today. Pitching a 15-min technical call with whoever owns security on the NEO program. Deck attached. If I'm wrong about the shape of the problem, I want to hear it.

— jeremiah
gridstamp.com
jeremiah@getbizsuite.com`,
  },
  {
    id: "aerobotics-paterson",
    to: "hello@aerobotics.com",
    subject: "Receipt layer for crop-insurance evidence",
    attach: true,
    body: `Hi James,

Aerobotics has been the most serious perennials-imagery operator since 2019 — 18 countries is a real footprint. The piece that's still missing: a cryptographic receipt binding each scan to "this drone, this field, this timestamp," so insurers accept the imagery as evidence without a site visit.

GridStamp. Independent spatial proof-of-presence for fleets. 91% spoof detection, 14.55M ops benchmarked, 3ms P99, 221 tests, MIT on npm. Built for exactly this use case — Klaimee in France is on-ramping as the first crop-insurance pilot.

If insurance-grade scans are on your 2026 roadmap (Santam + Hollard have both started writing drone-scouted policies), the receipt is the primitive. Deck attached. 15 min?

— jeremiah
gridstamp.com
jeremiah@getbizsuite.com`,
  },
  {
    id: "ncc-group",
    to: "research@nccgroup.com",
    subject: "UniPwn coverage + attestation primitive",
    attach: false,
    body: `Hi,

Saw NCC's October analysis of UniPwn. The auth-bypass chain was clean — what stuck was how little post-compromise telemetry a fleet operator would've had to work with.

I've been building GridStamp — an independent spatial proof-of-presence SDK for robot fleets. Receipts signed on-device, Merkle-anchored, verifiable offline. 91% spoof detection, 3ms P99, 221 tests, MIT on npm. Designed so a puppeted bot literally can't mint a valid receipt without tripping the chain.

Reaching out because NCC's hardware/embedded practice is who fleet operators trust for independent audits. If there's appetite for a joint research piece — exploit side from your team, attestation side from me — I'd like a 20-min call. The primitive holds up to adversarial review; that's the part worth poking at.

— jeremiah
github.com/mnemopay/gridstamp
jeremiah@getbizsuite.com`,
  },
];

function appendLog(obj) {
  fs.appendFileSync(LOG, JSON.stringify(obj) + "\n");
}

async function sendOne(t, attachment) {
  const key = process.env.MAILEROO_API_KEY;
  if (!key) throw new Error("MAILEROO_API_KEY missing from env");
  const payload = {
    from: { address: FROM_ADDR, display_name: FROM_NAME },
    to: [{ address: t.to }],
    subject: t.subject,
    plain: t.body,
  };
  if (t.attach && attachment) {
    payload.attachments = [{
      file_name: "gridstamp-pitchdeck.pdf",
      content_type: "application/pdf",
      content: attachment,
    }];
  }
  if (DRY) {
    return { ok: true, dryRun: true, bytes: JSON.stringify(payload).length };
  }
  const res = await fetch("https://smtp.maileroo.com/api/v2/emails", {
    method: "POST",
    headers: { "X-API-Key": key, "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

(async () => {
  let deckB64 = null;
  if (fs.existsSync(DECK_PDF)) {
    deckB64 = fs.readFileSync(DECK_PDF).toString("base64");
    console.log(`deck loaded: ${(deckB64.length * 0.75 / 1024).toFixed(0)}KB`);
  } else {
    console.log("WARN: pitchdeck.pdf not found — OEM sends will go deck-less");
  }

  for (const t of targets) {
    const needsDeck = t.attach && deckB64;
    process.stdout.write(`[${t.id}] → ${t.to} ${t.attach ? "(+deck)" : ""} ... `);
    try {
      const r = await sendOne(t, needsDeck ? deckB64 : null);
      console.log(r.ok ? (r.dryRun ? "DRY OK" : `sent id=${r.data?.reference_id ?? r.data?.id ?? "?"}`) : `FAIL ${r.status} ${JSON.stringify(r.data).slice(0, 160)}`);
      appendLog({ ts: new Date().toISOString(), id: t.id, to: t.to, attach: !!needsDeck, ok: r.ok, status: r.status ?? "dry", data: r.data, dryRun: !!r.dryRun });
    } catch (err) {
      console.log(`THROW ${err.message}`);
      appendLog({ ts: new Date().toISOString(), id: t.id, to: t.to, ok: false, error: err.message });
    }
    if (!DRY) await new Promise(r => setTimeout(r, 8000));
  }
})();
