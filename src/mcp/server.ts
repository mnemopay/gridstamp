#!/usr/bin/env node
/**
 * GridStamp MCP Server
 *
 * Exposes GridStamp spatial proof-of-presence capabilities as MCP tools.
 * Works with Claude Desktop, Cursor, Windsurf, Smithery, and any MCP client.
 *
 * Usage:
 *   npx gridstamp                     # stdio mode (default)
 *   npx gridstamp --http --port 3201  # HTTP mode
 *
 * Environment:
 *   GRIDSTAMP_ROBOT_ID     — Robot identifier (default: "mcp-robot")
 *   GRIDSTAMP_SIGNING      — "ed25519" (default) or "hmac" (legacy). Ed25519 stamps
 *                            verify with the public key alone (tool: export_public_key).
 *   GRIDSTAMP_HMAC_SECRET  — HMAC secret, used for legacy stamps (auto-generated per
 *                            process if not set, so set it to keep old HMAC stamps verifiable)
 *   GRIDSTAMP_PERSIST_DIR  — Persistence directory (default: ~/.gridstamp); the Ed25519
 *                            key lives at provenance-ed25519.key in this directory
 *   PORT                   — HTTP port (default: 3201)
 */

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import crypto from "crypto";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { AsyncLocalStorage } from "node:async_hooks";
import {
  signStamp,
  verifyStamp,
  signStampChain,
  verifyStampChain,
  stampReceipt,
  stampChainReceipt,
  type Stamp,
  type StampChain,
} from "./stamps.js";
import {
  loadOrCreateProvenanceKey,
  loadProvenanceKeyring,
  exportPublicKeyJwk,
  exportPublicKeyPem,
  publicKeyFingerprint,
} from "../provenance/keys.js";
import { GPS_TOOLS, GpsToolSession } from "./gps-tools.js";
import type { LocationProof } from "../positioning/location-proof.js";

// Propagates the verified portal API key from the Express auth layer down into
// the MCP request handler so we can log per-tool usage without threading extra
// params through handleTool. Returns undefined in stdio mode.
const portalStore = new AsyncLocalStorage<{ apiKey: string } | undefined>();
const PORTAL_URL = process.env.PORTAL_URL || "https://getbizsuite.com";

// ─── Persistence ────────────────────────────────────────────────────────────

const PERSIST_DIR = process.env.GRIDSTAMP_PERSIST_DIR
  || path.join(process.env.HOME || process.env.USERPROFILE || "/tmp", ".gridstamp");
if (!fs.existsSync(PERSIST_DIR)) fs.mkdirSync(PERSIST_DIR, { recursive: true });

const ROBOT_ID = process.env.GRIDSTAMP_ROBOT_ID || "mcp-robot";
const HMAC_SECRET = process.env.GRIDSTAMP_HMAC_SECRET || crypto.randomBytes(32).toString("hex");

// Ed25519 is the default: receipts a third party can verify with the public key
// alone. GRIDSTAMP_SIGNING=hmac keeps the legacy shared-secret behaviour.
const SIGNING_MODE = (process.env.GRIDSTAMP_SIGNING || "ed25519").toLowerCase() === "hmac" ? "hmac" : "ed25519";
const SIGNING_KEY = SIGNING_MODE === "ed25519" ? loadOrCreateProvenanceKey(PERSIST_DIR) : undefined;
const SIGNER = { key: SIGNING_KEY, hmacSecret: HMAC_SECRET };
// Verify with current + rotated-out public keys, plus the HMAC secret for legacy records.
const VERIFIER = {
  publicKey: loadProvenanceKeyring(PERSIST_DIR).map(k => k.publicKey),
  hmacSecret: HMAC_SECRET,
};

// Simple file-based store
function dbPath(name: string) { return path.join(PERSIST_DIR, `${ROBOT_ID}-${name}.json`); }
function loadDb(name: string): any[] {
  try { return JSON.parse(fs.readFileSync(dbPath(name), "utf8")); } catch { return []; }
}
function saveDb(name: string, data: any[]) { fs.writeFileSync(dbPath(name), JSON.stringify(data, null, 2)); }

// ─── In-memory state ────────────────────────────────────────────────────────

let spatialMemories = loadDb("memories");
let proofs = loadDb("proofs");
let settlements = loadDb("settlements");
let verifications = loadDb("verifications");

// GPS layer: fused positioning, geofences, routing, signed location proofs.
// One positioning state per server process (= per robot id).
const gps = new GpsToolSession({
  robotId: ROBOT_ID,
  signingKey: SIGNING_KEY,
  persist: {
    load: () => loadDb("location-proofs") as LocationProof[],
    save: (p: LocationProof[]) => saveDb("location-proofs", p),
  },
});

// ─── Tool definitions ───────────────────────────────────────────────────────

const TOOLS = [
  {
    name: "stamp_location",
    description: "Create a spatial stamp at a GPS coordinate. Returns a proof-of-presence record signed with the server's Ed25519 key (verifiable by anyone with the public key from export_public_key). The stamp records the coordinate it was given; it does not independently prove the robot was there.",
    inputSchema: {
      type: "object" as const,
      properties: {
        lat: { type: "number", description: "Latitude" },
        lng: { type: "number", description: "Longitude" },
        alt: { type: "number", description: "Altitude in meters (optional)", default: 0 },
        label: { type: "string", description: "Human-readable location label (optional)" },
      },
      required: ["lat", "lng"],
    },
  },
  {
    name: "verify_stamp",
    description: "Verify a spatial stamp's signature (Ed25519 for new stamps, HMAC-SHA256 for legacy stamps) to detect tampering.",
    inputSchema: {
      type: "object" as const,
      properties: {
        stampId: { type: "string", description: "Stamp ID to verify" },
      },
      required: ["stampId"],
    },
  },
  {
    name: "spatial_memory_store",
    description: "Store spatial context to persistent memory. Tags a location with metadata for later recall.",
    inputSchema: {
      type: "object" as const,
      properties: {
        lat: { type: "number", description: "Latitude" },
        lng: { type: "number", description: "Longitude" },
        content: { type: "string", description: "What to remember about this location" },
        tags: { type: "array", items: { type: "string" }, description: "Tags for categorization" },
      },
      required: ["lat", "lng", "content"],
    },
  },
  {
    name: "spatial_memory_recall",
    description: "Recall spatial memories near a location or matching tags.",
    inputSchema: {
      type: "object" as const,
      properties: {
        lat: { type: "number", description: "Latitude to search near" },
        lng: { type: "number", description: "Longitude to search near" },
        radiusKm: { type: "number", description: "Search radius in km (default: 1)", default: 1 },
        tags: { type: "array", items: { type: "string" }, description: "Filter by tags" },
        limit: { type: "number", description: "Max results (default: 10)", default: 10 },
      },
    },
  },
  {
    name: "proof_chain",
    description: "Build a signed chain over an ordered sequence of spatial stamps. Each stamp's signed content and signature become a SHA-256 Merkle leaf (same tree construction as the Remote ID batches, tracking draft-ietf-cose-merkle-tree-proofs); the chain (stamp ids, leaf hashes, root, segments) is signed with the server's Ed25519 key and carries each stamp's audit path. Use for delivery audit trails.",
    inputSchema: {
      type: "object" as const,
      properties: {
        stampIds: { type: "array", items: { type: "string" }, description: "Ordered list of stamp IDs whose leaf hashes form the tree leaves." },
      },
      required: ["stampIds"],
    },
  },
  {
    name: "verify_proof_chain",
    description: "Verify a chain produced by proof_chain: checks the chain signature, recomputes every stamp's leaf hash and the Merkle root, and verifies each stamp's own signature. Reports per-stamp validity plus overall chain status.",
    inputSchema: {
      type: "object" as const,
      properties: {
        chainId: { type: "string", description: "Tree-head / chain ID returned by proof_chain." },
      },
      required: ["chainId"],
    },
  },
  {
    name: "spatial_settle",
    description: "Create a spatial settlement — payment that requires proof-of-presence at a location. Used for delivery confirmation, service completion, and location-based contracts.",
    inputSchema: {
      type: "object" as const,
      properties: {
        stampId: { type: "string", description: "Stamp ID proving presence at settlement location" },
        amount: { type: "number", description: "Amount in USD" },
        payeeId: { type: "string", description: "Payee identifier" },
        reason: { type: "string", description: "Reason for settlement" },
      },
      required: ["stampId", "amount", "payeeId", "reason"],
    },
  },
  {
    name: "spoof_check",
    description: "Run anti-spoofing analysis on a stamp. Checks for GPS spoofing signals: impossible speed, duplicate timestamps, coordinate anomalies.",
    inputSchema: {
      type: "object" as const,
      properties: {
        stampId: { type: "string", description: "Stamp ID to check" },
      },
      required: ["stampId"],
    },
  },
  {
    name: "list_stamps",
    description: "List all spatial stamps for this robot, most recent first.",
    inputSchema: {
      type: "object" as const,
      properties: {
        limit: { type: "number", description: "Max results (default: 20)", default: 20 },
      },
    },
  },
  {
    name: "list_settlements",
    description: "List all spatial settlements for this robot.",
    inputSchema: {
      type: "object" as const,
      properties: {
        limit: { type: "number", description: "Max results (default: 20)", default: 20 },
      },
    },
  },
  {
    name: "robot_status",
    description: "Get robot status: ID, total stamps, memories, settlements, last known location.",
    inputSchema: {
      type: "object" as const,
      properties: {},
    },
  },
  {
    name: "export_public_key",
    description: "Export this server's Ed25519 public key(s) as JWK and PEM, with key ids and SHA-256 fingerprint. Give these to an insurer or auditor so they can verify receipts offline. Never returns private key material.",
    inputSchema: {
      type: "object" as const,
      properties: {},
    },
  },
  {
    name: "export_receipt",
    description: "Export a stamp or chain as a self-contained signed receipt (gridstamp-receipt/v1). A third party verifies it with only the public key, e.g. `gridstamp-verify receipt.json --key key.pem` or verifyReceipt() from gridstamp/provenance.",
    inputSchema: {
      type: "object" as const,
      properties: {
        stampId: { type: "string", description: "Stamp ID to export" },
        chainId: { type: "string", description: "Chain ID to export (instead of stampId)" },
      },
    },
  },
  {
    name: "distance_between",
    description: "Calculate distance in km between two GPS coordinates using the Haversine formula.",
    inputSchema: {
      type: "object" as const,
      properties: {
        lat1: { type: "number", description: "Latitude of point 1" },
        lng1: { type: "number", description: "Longitude of point 1" },
        lat2: { type: "number", description: "Latitude of point 2" },
        lng2: { type: "number", description: "Longitude of point 2" },
      },
      required: ["lat1", "lng1", "lat2", "lng2"],
    },
  },
  ...GPS_TOOLS,
];

// ─── Helpers ────────────────────────────────────────────────────────────────

function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLng = (lng2 - lng1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

// ─── Tool handlers ──────────────────────────────────────────────────────────

function validateCoord(lat: unknown, lng: unknown): { lat: number; lng: number } {
  const la = Number(lat); const ln = Number(lng);
  if (!Number.isFinite(la) || la < -90 || la > 90) throw new Error(`Invalid latitude: ${lat}`);
  if (!Number.isFinite(ln) || ln < -180 || ln > 180) throw new Error(`Invalid longitude: ${lng}`);
  return { lat: la, lng: ln };
}

function validateAmount(amount: unknown): number {
  const n = Number(amount);
  if (!Number.isFinite(n) || n <= 0 || n > 1_000_000) throw new Error(`Invalid amount: ${amount}`);
  return n;
}

function handleTool(name: string, args: any): any {
  switch (name) {
    case "stamp_location": {
      const { lat, lng } = validateCoord(args.lat, args.lng);
      const stamp = signStamp({
        id: `gs_${crypto.randomBytes(8).toString("hex")}`,
        robotId: ROBOT_ID,
        lat,
        lng,
        alt: Number(args.alt) || 0,
        label: args.label ? String(args.label).slice(0, 200) : null,
        timestamp: new Date().toISOString(),
        nonce: crypto.randomBytes(16).toString("hex"),
      }, SIGNER);
      if (proofs.length >= 100000) proofs.shift();
      proofs.push(stamp);
      saveDb("proofs", proofs);
      return { content: [{ type: "text", text: JSON.stringify(stamp, null, 2) }] };
    }

    case "verify_stamp": {
      const stamp = proofs.find((p: any) => p.id === args.stampId);
      if (!stamp) return { content: [{ type: "text", text: `Stamp ${args.stampId} not found` }], isError: true };
      const check = verifyStamp(stamp as Stamp, VERIFIER);
      const valid = check.valid;
      const age = Date.now() - new Date(stamp.timestamp).getTime();
      return {
        content: [{
          type: "text",
          text: JSON.stringify({
            stampId: stamp.id,
            valid,
            alg: check.alg,
            keyId: stamp.keyId ?? null,
            reason: check.reason ?? null,
            robotId: stamp.robotId,
            location: { lat: stamp.lat, lng: stamp.lng, alt: stamp.alt },
            timestamp: stamp.timestamp,
            ageMs: age,
            tampered: !valid,
          }, null, 2),
        }],
      };
    }

    case "spatial_memory_store": {
      const { lat, lng } = validateCoord(args.lat, args.lng);
      const mem = {
        id: `mem_${crypto.randomBytes(8).toString("hex")}`,
        lat,
        lng,
        content: String(args.content || "").slice(0, 10000),
        tags: Array.isArray(args.tags) ? args.tags.slice(0, 20).map(String) : [],
        timestamp: new Date().toISOString(),
      };
      if (spatialMemories.length >= 100000) spatialMemories.shift();
      spatialMemories.push(mem);
      saveDb("memories", spatialMemories);
      return { content: [{ type: "text", text: `Stored spatial memory ${mem.id} at (${mem.lat}, ${mem.lng})` }] };
    }

    case "spatial_memory_recall": {
      let results = [...spatialMemories];
      if (args.lat !== undefined && args.lng !== undefined) {
        const radius = args.radiusKm || 1;
        results = results.filter((m: any) => haversineKm(args.lat, args.lng, m.lat, m.lng) <= radius);
        results.sort((a: any, b: any) => haversineKm(args.lat, args.lng, a.lat, a.lng) - haversineKm(args.lat, args.lng, b.lat, b.lng));
      }
      if (args.tags?.length) {
        results = results.filter((m: any) => args.tags.some((t: string) => m.tags.includes(t)));
      }
      return { content: [{ type: "text", text: JSON.stringify(results.slice(0, args.limit || 10), null, 2) }] };
    }

    case "proof_chain": {
      const stamps = args.stampIds.map((id: string) => proofs.find((p: any) => p.id === id)).filter(Boolean);
      if (stamps.length < 2) return { content: [{ type: "text", text: "Need at least 2 valid stamps for a chain" }], isError: true };
      const base = {
        id: `chain_${crypto.randomBytes(8).toString("hex")}`,
        robotId: ROBOT_ID,
        stamps: stamps.map((s: any) => s.id),
        totalDistanceKm: 0,
        segments: [] as any[],
        timestamp: new Date().toISOString(),
      };
      for (let i = 1; i < stamps.length; i++) {
        const dist = haversineKm(stamps[i - 1].lat, stamps[i - 1].lng, stamps[i].lat, stamps[i].lng);
        const timeDelta = new Date(stamps[i].timestamp).getTime() - new Date(stamps[i - 1].timestamp).getTime();
        base.segments.push({ from: stamps[i - 1].id, to: stamps[i].id, distanceKm: Math.round(dist * 1000) / 1000, timeMs: timeDelta });
        base.totalDistanceKm += dist;
      }
      base.totalDistanceKm = Math.round(base.totalDistanceKm * 1000) / 1000;
      const chain = signStampChain(base, stamps as Stamp[], SIGNER);
      verifications.push(chain);
      saveDb("verifications", verifications);
      return { content: [{ type: "text", text: JSON.stringify(chain, null, 2) }] };
    }

    case "verify_proof_chain": {
      const chain = verifications.find((v: any) => v.id === args.chainId);
      if (!chain) return { content: [{ type: "text", text: `Chain ${args.chainId} not found` }], isError: true };
      const result = verifyStampChain(
        chain as StampChain,
        (id: string) => proofs.find((p: any) => p.id === id) as Stamp | undefined,
        VERIFIER,
      );
      return {
        content: [{
          type: "text",
          text: JSON.stringify({
            chainId: chain.id,
            chainValid: result.chainValid,
            alg: result.alg,
            reason: result.reason ?? null,
            merkleRoot: chain.merkleRoot ?? null,
            stamps: result.stamps,
            totalDistanceKm: chain.totalDistanceKm,
          }, null, 2),
        }],
      };
    }

    case "spatial_settle": {
      const stamp = proofs.find((p: any) => p.id === args.stampId);
      if (!stamp) return { content: [{ type: "text", text: `Stamp ${args.stampId} not found` }], isError: true };
      if (!verifyStamp(stamp as Stamp, VERIFIER).valid) {
        return { content: [{ type: "text", text: "Settlement rejected: stamp signature invalid (possible tampering)" }], isError: true };
      }
      const amount = validateAmount(args.amount);
      const settlement = {
        id: `stl_${crypto.randomBytes(8).toString("hex")}`,
        stampId: stamp.id,
        robotId: ROBOT_ID,
        amount,
        currency: "USD",
        payeeId: args.payeeId,
        reason: args.reason,
        location: { lat: stamp.lat, lng: stamp.lng },
        status: "settled",
        timestamp: new Date().toISOString(),
      };
      if (settlements.length >= 50000) settlements.shift();
      settlements.push(settlement);
      saveDb("settlements", settlements);
      return { content: [{ type: "text", text: JSON.stringify(settlement, null, 2) }] };
    }

    case "spoof_check": {
      const stamp = proofs.find((p: any) => p.id === args.stampId);
      if (!stamp) return { content: [{ type: "text", text: `Stamp ${args.stampId} not found` }], isError: true };
      const idx = proofs.indexOf(stamp);
      const threats: string[] = [];
      if (idx > 0) {
        const prev = proofs[idx - 1];
        const dist = haversineKm(prev.lat, prev.lng, stamp.lat, stamp.lng);
        const timeS = (new Date(stamp.timestamp).getTime() - new Date(prev.timestamp).getTime()) / 1000;
        if (timeS > 0) {
          const speedKmH = (dist / timeS) * 3600;
          if (speedKmH > 1000) threats.push(`Impossible speed: ${Math.round(speedKmH)} km/h between stamps`);
        }
        if (timeS === 0 && dist > 0) threats.push("Duplicate timestamp with different location");
      }
      if (Math.abs(stamp.lat) > 90) threats.push("Invalid latitude (>90)");
      if (Math.abs(stamp.lng) > 180) threats.push("Invalid longitude (>180)");
      return {
        content: [{
          type: "text",
          text: JSON.stringify({
            stampId: stamp.id,
            spoofDetected: threats.length > 0,
            threats,
            confidence: threats.length === 0 ? "HIGH" : "LOW",
          }, null, 2),
        }],
      };
    }

    case "list_stamps": {
      const limit = args.limit || 20;
      const recent = [...proofs].reverse().slice(0, limit).map((s: any) => ({
        id: s.id, lat: s.lat, lng: s.lng, label: s.label, timestamp: s.timestamp,
      }));
      return { content: [{ type: "text", text: JSON.stringify({ total: proofs.length, stamps: recent }, null, 2) }] };
    }

    case "list_settlements": {
      const limit = args.limit || 20;
      const recent = [...settlements].reverse().slice(0, limit);
      return { content: [{ type: "text", text: JSON.stringify({ total: settlements.length, settlements: recent }, null, 2) }] };
    }

    case "robot_status": {
      const lastStamp = proofs.length > 0 ? proofs[proofs.length - 1] : null;
      return {
        content: [{
          type: "text",
          text: JSON.stringify({
            robotId: ROBOT_ID,
            totalStamps: proofs.length,
            totalMemories: spatialMemories.length,
            totalSettlements: settlements.length,
            totalChains: verifications.length,
            signing: SIGNING_KEY ? { alg: "Ed25519", keyId: SIGNING_KEY.keyId } : { alg: "HMAC-SHA256" },
            lastLocation: lastStamp ? { lat: lastStamp.lat, lng: lastStamp.lng, timestamp: lastStamp.timestamp } : null,
          }, null, 2),
        }],
      };
    }

    case "export_public_key": {
      const keyring = loadProvenanceKeyring(PERSIST_DIR);
      const keys = keyring.map(k => ({
        status: k.status,
        keyId: k.keyId,
        sha256Fingerprint: publicKeyFingerprint(k.publicKey),
        jwk: exportPublicKeyJwk(k.publicKey),
        pem: exportPublicKeyPem(k.publicKey),
      }));
      return {
        content: [{
          type: "text",
          text: JSON.stringify({
            robotId: ROBOT_ID,
            signing: SIGNING_MODE,
            currentKeyId: SIGNING_KEY?.keyId ?? null,
            jwks: { keys: keys.map(k => ({ ...k.jwk, status: k.status })) },
            keys,
            note: keys.length === 0 ? "No Ed25519 key yet (server is in legacy HMAC mode)." : undefined,
          }, null, 2),
        }],
      };
    }

    case "export_receipt": {
      if (args.chainId) {
        const chain = verifications.find((v: any) => v.id === args.chainId);
        if (!chain) return { content: [{ type: "text", text: `Chain ${args.chainId} not found` }], isError: true };
        return { content: [{ type: "text", text: JSON.stringify(stampChainReceipt(chain as StampChain), null, 2) }] };
      }
      const stamp = proofs.find((p: any) => p.id === args.stampId);
      if (!stamp) return { content: [{ type: "text", text: `Stamp ${args.stampId} not found` }], isError: true };
      return { content: [{ type: "text", text: JSON.stringify(stampReceipt(stamp as Stamp), null, 2) }] };
    }

    case "distance_between": {
      const km = haversineKm(args.lat1, args.lng1, args.lat2, args.lng2);
      return { content: [{ type: "text", text: JSON.stringify({ distanceKm: Math.round(km * 1000) / 1000, distanceM: Math.round(km * 1000) }, null, 2) }] };
    }

    default: {
      // GPS tools; prove_location with visual: true is asynchronous.
      return gps.handleAsync(name, args).then(r =>
        r ?? { content: [{ type: "text", text: `Unknown tool: ${name}` }], isError: true });
    }
  }
}

// ─── MCP Server ─────────────────────────────────────────────────────────────

function createServer() {
  const server = new Server(
    { name: "GridStamp", version: "2.0.0" },
    { capabilities: { tools: {} } },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;
    const portalKey = portalStore.getStore();
    const start = Date.now();
    let result: any;
    try {
      result = await handleTool(name, args || {});
    } catch (e: any) {
      result = { content: [{ type: "text", text: `Error: ${e.message}` }], isError: true };
    }
    if (portalKey?.apiKey) {
      const ms = Date.now() - start;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 2000);
      fetch(`${PORTAL_URL}/portal/log-usage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          api_key: portalKey.apiKey,
          product: "gridstamp",
          tool: name,
          response_ms: ms,
        }),
        signal: controller.signal,
      }).catch(() => {}).finally(() => clearTimeout(timer));
    }
    return result;
  });

  return server;
}

// ─── Start ──────────────────────────────────────────────────────────────────

const useHttp = process.argv.includes("--http") || !!process.env.PORT;

if (useHttp) {
  const express = (await import("express")).default;
  const { SSEServerTransport } = await import("@modelcontextprotocol/sdk/server/sse.js");
  const { StreamableHTTPServerTransport } = await import("@modelcontextprotocol/sdk/server/streamableHttp.js");

  const app = express();
  app.use(express.json());

  const sseTransports: Record<string, InstanceType<typeof SSEServerTransport>> = {};
  const streamTransports: Record<string, InstanceType<typeof StreamableHTTPServerTransport>> = {};

  // ─── API Key Verification Middleware ─────────────────────────────────────
  const REQUIRE_AUTH = process.env.REQUIRE_AUTH !== "false"; // default: required

  async function verifyApiKey(req: any, res: any, next: () => void) {
    if (!REQUIRE_AUTH) return portalStore.run(undefined, next);
    // Skip auth for health, server-card, and non-tool endpoints
    if (req.path === "/health" || req.path.startsWith("/.well-known")) {
      return portalStore.run(undefined, next);
    }

    const apiKey = req.headers["x-api-key"] || req.query.key;
    if (!apiKey) return res.status(401).json({ error: "API key required. Pass via x-api-key header." });

    try {
      const resp = await fetch(`${PORTAL_URL}/portal/verify-key`, {
        headers: { "x-api-key": apiKey }
      });
      const data = await resp.json() as { valid: boolean; within_limits?: boolean; error?: string; [k: string]: unknown };
      if (!data.valid) return res.status(403).json({ error: data.error || "Invalid API key" });
      if (!data.within_limits) return res.status(429).json({ error: "Usage limit exceeded. Upgrade at getbizsuite.com/developers/" });
      // Propagate the verified key into AsyncLocalStorage so the MCP handler
      // can log per-tool usage without extra plumbing.
      portalStore.run({ apiKey: String(apiKey) }, next);
    } catch {
      return res.status(503).json({ error: "Auth service unavailable" });
    }
  }

  app.use(verifyApiKey);

  app.get("/health", (_req, res) => {
    res.json({ status: "ok", robotId: ROBOT_ID, stamps: proofs.length });
  });

  // Smithery server card
  app.get("/.well-known/mcp/server-card.json", (_req, res) => {
    res.json({
      serverInfo: { name: "GridStamp", version: "2.0.0" },
      authentication: { required: REQUIRE_AUTH },
      tools: TOOLS,
      resources: [],
      prompts: [],
    });
  });

  // Streamable HTTP (modern)
  app.post("/mcp", async (req: any, res: any) => {
    const sessionId = req.headers["mcp-session-id"] as string | undefined;
    if (sessionId && streamTransports[sessionId]) {
      await streamTransports[sessionId].handleRequest(req, res, req.body);
      return;
    }
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: () => crypto.randomUUID() });
    const server = createServer();
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
    const sid = transport.sessionId;
    if (sid) {
      streamTransports[sid] = transport;
      transport.onclose = async () => { delete streamTransports[sid]; };
    }
  });

  // SSE fallback
  app.get("/mcp", async (req: any, res: any) => {
    const sessionId = req.headers["mcp-session-id"] as string | undefined;
    if (sessionId && streamTransports[sessionId]) {
      await streamTransports[sessionId].handleRequest(req, res);
      return;
    }
    const transport = new SSEServerTransport("/messages", res);
    sseTransports[transport.sessionId] = transport;
    transport.onclose = async () => { delete sseTransports[transport.sessionId]; };
    const server = createServer();
    await server.connect(transport);
  });

  app.delete("/mcp", async (req: any, res: any) => {
    const sessionId = req.headers["mcp-session-id"] as string | undefined;
    if (sessionId && streamTransports[sessionId]) {
      await streamTransports[sessionId].handleRequest(req, res);
      delete streamTransports[sessionId];
      return;
    }
    res.status(404).json({ error: "Session not found" });
  });

  app.post("/messages", async (req: any, res: any) => {
    const sessionId = req.query.sessionId as string;
    if (!sessionId) { res.status(400).json({ error: "Missing sessionId" }); return; }
    const transport = sseTransports[sessionId];
    if (!transport) { res.status(404).json({ error: "Session not found" }); return; }
    await transport.handlePostMessage(req, res, req.body);
  });

  // Usage telemetry is now emitted from the top-level CallToolRequestSchema
  // handler via portalStore (AsyncLocalStorage). No wrapper needed here.

  const port = parseInt(process.env.PORT || "3201", 10);
  app.listen(port, () => {
    console.error(`[gridstamp-mcp] HTTP server on port ${port} | Robot: ${ROBOT_ID}`);
  });
} else {
  const transport = new StdioServerTransport();
  const server = createServer();
  await server.connect(transport);
  console.error(`[gridstamp-mcp] stdio mode | Robot: ${ROBOT_ID}`);
}
