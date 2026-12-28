#!/usr/bin/env node
/**
 * gridstamp-verify — standalone receipt verifier for third parties.
 *
 *   gridstamp-verify <receipt.json> --key <public-key file> [--image <file>]
 *
 * <receipt.json>  one SignedReceipt, or a JSON array of them
 * --key           SPKI PEM, a JWK, a JWKS ({"keys":[...]}, e.g. current + retired
 *                 keys after rotation), or the 64-char raw hex public key
 * --image         for an 'image-evidence' receipt: the image file it describes
 *
 * Prints one JSON result per receipt. Exit code 0 = all valid, 1 = any invalid,
 * 2 = usage / input error. Needs only Node and the public key: no shared
 * secret, no network, no GridStamp server.
 */
import * as fs from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { verifyReceipt, type ReceiptVerification, type SignedReceipt } from './signature.js';
import type { PublicKeyInput } from './keys.js';

export interface VerifyFilesResult extends ReceiptVerification {
  readonly index: number;
  readonly summary?: Record<string, unknown>;
}

/** Parse a public-key file into a single key or a keyring. */
export function readPublicKeyFile(text: string): PublicKeyInput | PublicKeyInput[] {
  const t = text.trim();
  if (t.startsWith('{')) {
    const obj = JSON.parse(t) as { keys?: PublicKeyInput[] };
    if (Array.isArray(obj.keys)) return obj.keys;
    return obj as PublicKeyInput;
  }
  return t;
}

function summarise(receipt: SignedReceipt): Record<string, unknown> {
  const p = receipt.payload as Record<string, any>;
  switch (receipt.type) {
    case 'spatial-proof':
      return { robotId: p.robotId, proofId: p.id, timestamp: p.timestamp, passed: p.passed, claimedPose: p.claimedPose, prevProofHash: p.prevProofHash };
    case 'frame':
      return { frameId: p.id, timestamp: p.timestamp, sequenceNumber: p.sequenceNumber, rgbSha256: p.rgbSha256 };
    case 'chain-head':
      return { robotId: p.robotId, length: p.length, tipHash: p.tipHash, merkleRoot: p.merkleRoot };
    case 'stamp':
      return { stampId: p.id, robotId: p.robotId, lat: p.lat, lng: p.lng, alt: p.alt, timestamp: p.timestamp };
    case 'stamp-chain':
      return { chainId: p.id, robotId: p.robotId, stamps: p.stamps, merkleRoot: p.merkleRoot };
    case 'image-evidence':
      return { robotId: p.robotId, captureTime: p.captureTime, imageSha256: p.imageSha256, note: 'not C2PA' };
    case 'location-fix':
      return {
        robotId: p.robotId, fixId: p.id, timestamp: p.timestamp, lat: p.lat, lon: p.lon,
        horizontal95: p.accuracy?.horizontal95, integrity: p.integrity?.status, passed: p.passed, prevFixHash: p.prevFixHash,
        ...(p.visual ? { visualVerdict: p.visual.verdict, spatialProofHash: p.spatialProofHash } : {}),
      };
    default:
      return {};
  }
}

/** Verify receipt JSON text against public-key file text (and optional image bytes). */
export function verifyReceiptText(
  receiptJson: string,
  publicKeyText: string,
  image?: Buffer,
): VerifyFilesResult[] {
  const parsed = JSON.parse(receiptJson) as unknown;
  const list = Array.isArray(parsed) ? parsed : [parsed];
  const keys = readPublicKeyFile(publicKeyText);
  return list.map((r, index) => {
    const res = verifyReceipt(r, keys);
    if (!res.valid) return { ...res, index };
    const receipt = r as SignedReceipt;
    if (receipt.type === 'image-evidence') {
      if (!image) return { valid: false, reason: 'image-evidence receipt: pass --image to check the file bytes', type: res.type, keyId: res.keyId, index };
      const digest = createHash('sha256').update(image).digest('hex');
      if (digest !== (receipt.payload as { imageSha256?: string }).imageSha256) {
        return { valid: false, reason: 'Image bytes do not match the signed SHA-256', type: res.type, keyId: res.keyId, index };
      }
    }
    return { ...res, index, summary: summarise(receipt) };
  });
}

export function main(argv: string[]): number {
  const args = argv.slice(2);
  const keyIdx = args.indexOf('--key');
  const imgIdx = args.indexOf('--image');
  const valueIdx = new Set([keyIdx, imgIdx].filter(i => i >= 0).map(i => i + 1));
  const receiptPath = args.find((a, i) => !a.startsWith('--') && !valueIdx.has(i));
  const keyPath = keyIdx >= 0 ? args[keyIdx + 1] : undefined;
  const imagePath = imgIdx >= 0 ? args[imgIdx + 1] : undefined;
  if (!receiptPath || !keyPath) {
    process.stderr.write('usage: gridstamp-verify <receipt.json> --key <public-key.pem|.jwk|.json> [--image <file>]\n');
    return 2;
  }
  let results: VerifyFilesResult[];
  try {
    results = verifyReceiptText(
      fs.readFileSync(receiptPath, 'utf8'),
      fs.readFileSync(keyPath, 'utf8'),
      imagePath ? fs.readFileSync(imagePath) : undefined,
    );
  } catch (e) {
    process.stderr.write(`gridstamp-verify: ${(e as Error).message}\n`);
    return 2;
  }
  process.stdout.write(JSON.stringify(results.length === 1 ? results[0] : results, null, 2) + '\n');
  return results.every(r => r.valid) ? 0 : 1;
}

const isEntry = (() => {
  try {
    return process.argv[1] !== undefined && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();
if (isEntry) process.exitCode = main(process.argv);
