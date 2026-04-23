#!/usr/bin/env node
/**
 * Batch 2 — 16 targeted sends. 2 resends with deck + 14 new named sends.
 * Run: node send-batch-2.mjs --dry-run | node send-batch-2.mjs
 */
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const DECK_PDF = path.resolve(__dirname, "pitchdeck.pdf");
const LOG = path.resolve(__dirname, "send-log.jsonl");
const DRY = process.argv.includes("--dry-run");
const FROM_ADDR = "jeremiah@getbizsuite.com";
const FROM_NAME = "Jeremiah Omiagbo";

(function loadEnv() {
  for (const p of [path.resolve(ROOT, "../mnemopay-sdk/.env")]) {
    if (!fs.existsSync(p)) continue;
    for (const raw of fs.readFileSync(p, "utf8").split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith("#")) continue;
      const eq = line.indexOf("=");
      if (eq < 1) continue;
      const k = line.slice(0, eq).trim();
      if (process.env[k] !== undefined) continue;
      let v = line.slice(eq + 1).trim();
      if (v.startsWith('"') && v.endsWith('"')) v = v.slice(1, -1);
      process.env[k] = v;
    }
  }
})();

const sig = `\n— jeremiah\ngridstamp.com · jeremiah@getbizsuite.com`;
const sigGh = `\n— jeremiah\ngithub.com/mnemopay/gridstamp · jeremiah@getbizsuite.com`;

const targets = [
  // 1-2: resends with deck
  {
    id: "alias-endika-resend",
    to: "endika@aliasrobotics.com",
    subject: "Re: UniPwn + attestation primitive — deck attached",
    attach: true,
    body: `Hi Endika — realised I sent the first note without the pitch deck. Here it is.\n\nSame ask: joint whitepaper on the UniPwn exploit side + the GridStamp attestation mitigation side. 20-min call if the shape's right.${sigGh}`,
  },
  {
    id: "ncc-group-resend",
    to: "research@nccgroup.com",
    subject: "Re: UniPwn coverage + attestation primitive — deck attached",
    attach: true,
    body: `Hi — follow-up on this morning's note. Attaching the GridStamp deck I forgot to send the first time.\n\nSame ask: joint research piece pairing NCC's UniPwn coverage with the attestation primitive that kills that exploit chain.${sigGh}`,
  },

  // 3: Manna Aero — Bobby Healy (high confidence direct email)
  {
    id: "manna-bobby",
    to: "bobby@manna.aero",
    subject: "Proof-of-presence receipts for Manna deliveries",
    attach: true,
    body: `Hi Bobby,

Saw you scaled to Finland and Texas on top of the Irish Times Business Person of the Month writeup. Manna's suburban delivery volume is real in a way most delivery drone pitches aren't.

I've been building GridStamp — cryptographic receipts tying each drop to "this drone, this address, this timestamp." Merkle-anchored, verifiable offline by the receiving customer. 91% spoof detection, 3ms P99, 14.55M ops benchmarked, MIT on npm.

The reason I'm reaching out: EU AI Act enforcement lands Aug 2. Every drone delivery into the EU will be asked for chain-of-custody proof. The SDK drops into firmware in a couple hundred lines.

Deck attached. 15 min next week?${sig}`,
  },

  // 4: GXO — Adrian Stoch (ZoomInfo-confirmed pattern)
  {
    id: "gxo-stoch",
    to: "adrian.stoch@gxo.com",
    subject: "Attestation layer for the largest humanoid fleet in logistics",
    attach: true,
    body: `Hi Adrian,

Saw the Agility + Apptronik + Reflex deals — 100K+ totes moved is the benchmark most humanoid folks are quoting without having actually shipped. GXO did.

The question that's going to hit your customers next (retailers + 3PL clients) is audit: did the bot actually do what its logs say it did, and can you prove it? GridStamp is the independent attestation layer for that. Receipts signed on the bot, Merkle-anchored, verifiable offline by the customer. 91% spoof detection, 3ms P99 stress, 221 tests, MIT on npm.

Not pitching a new vendor relationship — pitching a customer-facing trust feature your competitors don't have yet. Deck attached. 15 min?${sig}`,
  },

  // 5: Koop / Autonomy Insurance — Sergey Litvinenko
  {
    id: "koop-sergey",
    to: "sergey@koop.ai",
    subject: "Dispute evidence primitive for Autonomy Insurance claims",
    attach: true,
    body: `Hi Sergey,

Autonomy Insurance is one of the only carriers actually writing robotaxi + off-road robot coverage. Every claim on your book turns on the same question: where was the vehicle, exactly, and can anyone prove it?

GPS is spoofable with $40 of hardware. Operator telemetry is self-reported. Dashcam doesn't establish position.

GridStamp is the primitive underneath the evidence stack — HMAC-signed frames, Merkle-rooted spatial memory, cryptographic proof-of-location. Offline-verifiable on the claims team's laptop, no GridStamp dependency at verify time. 14.55M ops benchmarked, 91% spoof detection, 3ms P99, 221 tests, MIT on npm.

Pitch: lower your loss ratio by resolving location-of-incident disputes in minutes instead of months. Per-receipt pricing at $0.25 with a $5K/mo commit.

Deck attached. 15 min next week?${sig}`,
  },

  // 6: Axis Insurance — Kevin McLean (pattern guess)
  {
    id: "axis-mclean",
    to: "kevin.mclean@axisinsurance.ca",
    subject: "Dispute-evidence primitive for Axis's robotics practice",
    attach: true,
    body: `Hi Kevin,

You're running the robotics/tech specialty practice at Axis Canada — AV and cyber-physical risk is where the loss ratios get interesting, and where evidence quality decides claim outcomes.

Every robotics claim turns on the same question: where was it, exactly, when the incident happened? GPS spoofable with $40 of hardware. Operator telemetry self-reported. Dashcam doesn't establish position.

GridStamp is the primitive under the evidence stack — HMAC-signed frames, Merkle-rooted spatial memory, cryptographic proof-of-location. Claims team verifies offline on-premise, no vendor dependency at verify time. 14.55M ops benchmarked, 91% spoof detection, 3ms P99, 221 tests, MIT on npm.

Pitch: lower loss ratio by resolving dispute-of-location in minutes instead of months. Per-receipt pricing at $0.25 with $5K/mo commit.

Deck attached. 15 min next week?${sig}`,
  },

  // 7: Boston Dynamics — Jason Fiorillo (CLO, owns safety/risk/insurance per his Vanguard profile)
  {
    id: "bd-fiorillo",
    to: "jason.fiorillo@bostondynamics.com",
    subject: "Attestation layer for Spot + Atlas customer deployments",
    attach: true,
    body: `Hi Jason,

Your Vanguard + Modern Counsel profiles flag safety + insurance under your legal portfolio — which makes sense for a CLO at a company shipping humanoids into customer sites.

The underwriting friction I keep hearing about from BD customers: they can't independently prove where the bot was or what it did, so their site insurers treat the whole deployment as greenfield risk. GridStamp is the independent attestation layer for that. Receipts signed on-device, Merkle-anchored, verifiable offline by the customer or the customer's insurer. 91% spoof detection, 14.55M ops benchmarked, 3ms P99, 221 tests, MIT on npm.

Not pitching a BD-internal integration. Pitching customer-side trust — the thing that unblocks your enterprise deployments' insurance review. Deck attached. 15 min?${sig}`,
  },

  // 8: Neura Robotics — David Reger
  {
    id: "neura-reger",
    to: "david.reger@neura-robotics.com",
    subject: "Attestation for 4NE-1 customer deployments",
    attach: true,
    body: `Hi David,

Saw the BMW + Kawasaki partnerships plus the €120M Series B. 4NE-1 is one of the only cognitive humanoid platforms with real enterprise pipeline.

The question that'll hit you at deployment time — same one that hit Unitree after UniPwn — is how the customer proves the robot was actually doing what its logs say, and hasn't been compromised. GridStamp is the independent attestation layer. Bot-side SDK signs spatial receipts, Merkle-anchored, verifiable offline by the customer. 91% spoof detection, 3ms P99, 221 tests, MIT on npm.

Not pitching an integration today — pitching a 15-min call with whoever owns security/safety on 4NE-1. If the shape's wrong I want to hear it. Deck attached.${sig}`,
  },

  // 9: Wingcopter — Tom Plümmer
  {
    id: "wingcopter-pluemmer",
    to: "tom.pluemmer@wingcopter.com",
    subject: "Chain-of-custody receipts for W198 cargo routes",
    attach: true,
    body: `Hi Tom,

Saw the SAF trials plus the Malawi + Ireland live ops. W198 long-range eVTOL is in the narrow set of commercial-grade cargo drones that actually fly routes, not demos.

The piece that's about to matter for your EU customers: EU AI Act enforcement Aug 2 puts chain-of-custody proof on every high-risk AI system, including most cargo drone ops. GridStamp is the receipt primitive — each delivery signed on-device, Merkle-anchored, verifiable offline by the receiver. 91% spoof detection, 3ms P99, 14.55M ops benchmarked, MIT on npm.

Deck attached. 15 min next week?${sig}`,
  },

  // 10: Nexar — Jon Miller
  {
    id: "nexar-miller",
    to: "jon.miller@getnexar.com",
    subject: "Primitive layer under Nexar's evidence product",
    attach: true,
    body: `Hi Jon,

Nexar already sells dashcam evidence to insurers — the mental model customers and carriers are converging on. The missing piece: a cryptographic receipt that makes a frame tamper-evident and location-admissible instead of "trust the vendor's timestamp."

GridStamp is that primitive. HMAC-signed frames at capture, Merkle-rooted spatial memory, offline-verifiable proof-of-location. 91% spoof detection, 14.55M ops benchmarked, 3ms P99, 221 tests, MIT on npm.

Pitch: a partnership where Nexar emits GridStamp receipts alongside footage, and the carrier side pays per-verified-receipt. $0.25/receipt on our pricing, $5K/mo floor. Deck attached. 15 min?${sig}`,
  },

  // 11: LifeBank — Temie Giwa-Tubosun
  {
    id: "lifebank-temie",
    to: "temie@lifebank.com.ng",
    subject: "Chain-of-custody receipts for LifeBank medical-drone drops",
    attach: true,
    body: `Hi Temie,

LifeBank moving blood and oxygen by drone is one of the few African logistics stories where the tech is actually a matter of life and death — and where the audit trail under it has to hold up to WHO/Gavi-grade review.

I've been building GridStamp — cryptographic receipts tying each drop to "this drone, this clinic, this timestamp," Merkle-anchored, verifiable offline on the clinic side. 91% spoof detection, 14.55M ops benchmarked, 3ms P99, 221 tests, MIT on npm.

The receipt layer makes cross-border compliance + insurance claims work without a separate audit infrastructure. Deck attached. 15 min next week?${sig}`,
  },

  // 12: RoboStore — Teddy Haggerty (memory has this email)
  {
    id: "robostore-teddy",
    to: "teddy@robostore.com",
    subject: "Bundled SDK offer for RoboStore's university buyers",
    attach: true,
    body: `Hi Teddy,

Saw you on CNBC and the KOID ETF coverage — RoboStore is the default US channel for university + research buyers looking at G1 + Digit + ANYmal right now.

The question I keep hearing from those buyers: how do they prove to their IRB, insurers, or research sponsors that the fleet did what the logs say? GridStamp is the independent attestation layer. Bot-side SDK, Merkle-anchored receipts, verifiable offline. 91% spoof detection, 14.55M ops benchmarked, MIT on npm.

Pitch: bundle GridStamp into your fleet sale as the compliance SDK. You take a margin, your customer gets the audit story their sponsor is already asking about, I get distribution. Deck attached. 15 min?${sig}`,
  },

  // 13: Terra Industries — Nathan Nwachuku (+cc Maxwell)
  {
    id: "terra-nathan",
    to: "nathan@terrahaptix.com",
    cc: "maxwell@terrahaptix.com",
    subject: "Export-compliance receipt layer for Terra's Ghana fleet",
    attach: true,
    body: `Hi Nathan (+ Maxwell on cc),

Saw the $11.75M 8VC seed and the Pax-2 Ghana facility opening this year. Terra is the only serious defense/security drone manufacturer scaling out of West Africa — and the compliance layer that's about to hit your non-African export pipeline (EU AI Act, DoD end-user certs) is going to ask for chain-of-custody proof that each bird flew where its logs say.

GridStamp is that primitive. Receipts signed on-device, Merkle-anchored, verifiable offline by the end customer or the regulator. 91% spoof detection, 3ms P99 under stress, 221 tests, MIT on npm. SDK drops into your firmware in a couple hundred lines.

Deck attached. 15 min this week?${sig}`,
  },

  // 14: Naïo Technologies — Aymeric Barthes (generic but named)
  {
    id: "naio-barthes",
    to: "contact@naio-technologies.com",
    cc: null,
    subject: "FAO Aymeric Barthes — receipt layer for Oz/Dino/Orio deployments",
    attach: true,
    body: `Hi Aymeric,

Saw the US expansion announcement. Naïo's been running real field hours in European vineyards and vegetable rows for years — one of the few ag-robotics platforms with actual commercial data.

The piece I think is about to matter: crop insurance and carbon-MRV claims are increasingly asking for receipt-grade evidence that a scout/weeder robot was in the field and did the work. GridStamp is the primitive for that. Each operation signed on-device, Merkle-anchored, verifiable offline by the insurer or auditor. 91% spoof detection, 14.55M ops benchmarked, 3ms P99, 221 tests, MIT on npm.

Klaimee in France is the first crop-insurance conversation. Deck attached. 15 min?${sig}`,
  },

  // 15: AgXeed — Serge Saaltink
  {
    id: "agxeed-saaltink",
    to: "info@agxeed.com",
    subject: "FAO Serge Saaltink — receipt layer for AgBot deployments",
    attach: true,
    body: `Hi Serge,

AgBot's €40M Series B plus the 2025 delivery ramp put AgXeed in a narrow group of autonomous-tractor platforms that actually ship hours in the field.

The thing that's about to matter: EU crop insurance and carbon-credit auditors are asking for receipt-grade proof that the autonomous platform did the work it claims. GridStamp is the primitive for that. Each operation signed on-device, Merkle-anchored, verifiable offline. 91% spoof detection, 14.55M ops benchmarked, 3ms P99, 221 tests, MIT on npm.

SDK drops into firmware in a couple hundred lines. Deck attached. 15 min next week?${sig}`,
  },

  // 16: Astral Aerial — Kush Gadhia (generic but named)
  {
    id: "astral-kush",
    to: "info@astral-aerial.com",
    subject: "FAO Kush Gadhia — chain-of-custody for Astral cargo/medical drops",
    attach: true,
    body: `Hi Kush,

Astral Aerial has been running live cargo + medical drone routes in East Africa longer than most of the West African entrants. The WHO/Gavi audit angle is where the market's heading.

I've been building GridStamp — cryptographic receipts tying each drop to "this drone, this clinic, this timestamp," Merkle-anchored, verifiable offline on the receiver's laptop. 91% spoof detection, 14.55M ops benchmarked, 3ms P99, 221 tests, MIT on npm.

The receipt layer is the primitive for cross-border compliance and insurance claims — the thing that lets you tell an auditor "here, verify it yourself" instead of shipping telemetry screenshots. Deck attached. 15 min?${sig}`,
  },
];

function appendLog(obj) { fs.appendFileSync(LOG, JSON.stringify(obj) + "\n"); }

async function sendOne(t, attachment) {
  const key = process.env.MAILEROO_API_KEY;
  if (!key) throw new Error("MAILEROO_API_KEY missing");
  const payload = {
    from: { address: FROM_ADDR, display_name: FROM_NAME },
    to: [{ address: t.to }],
    subject: t.subject,
    plain: t.body,
  };
  if (t.cc) payload.cc = [{ address: t.cc }];
  if (t.attach && attachment) {
    payload.attachments = [{
      file_name: "gridstamp-pitchdeck.pdf",
      content_type: "application/pdf",
      content: attachment,
    }];
  }
  if (DRY) return { ok: true, dryRun: true, bytes: JSON.stringify(payload).length };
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
  if (fs.existsSync(DECK_PDF)) deckB64 = fs.readFileSync(DECK_PDF).toString("base64");
  console.log(`deck: ${deckB64 ? (deckB64.length * 0.75 / 1024).toFixed(0) + "KB" : "MISSING"}\n`);

  let ok = 0, fail = 0;
  for (const t of targets) {
    const needsDeck = t.attach && deckB64;
    process.stdout.write(`[${t.id.padEnd(28)}] → ${t.to.padEnd(34)} ${t.attach ? "+deck" : "     "} ... `);
    try {
      const r = await sendOne(t, needsDeck ? deckB64 : null);
      if (r.ok) {
        ok++;
        console.log(r.dryRun ? "DRY OK" : `sent ${r.data?.data?.reference_id ?? "?"}`);
      } else {
        fail++;
        console.log(`FAIL ${r.status} ${JSON.stringify(r.data).slice(0, 140)}`);
      }
      appendLog({ ts: new Date().toISOString(), id: t.id, to: t.to, cc: t.cc ?? null, attach: !!needsDeck, ok: r.ok, status: r.status ?? "dry", data: r.data, dryRun: !!r.dryRun });
    } catch (err) {
      fail++;
      console.log(`THROW ${err.message}`);
      appendLog({ ts: new Date().toISOString(), id: t.id, to: t.to, ok: false, error: err.message });
    }
    if (!DRY) await new Promise(r => setTimeout(r, 10000));
  }
  console.log(`\ndone: ${ok} ok, ${fail} fail`);
})();
