import { describe, it, expect } from 'vitest';
import { createHmac } from 'node:crypto';
import {
  signStamp,
  verifyStamp,
  stampReceipt,
  signStampChain,
  verifyStampChain,
  stampChainReceipt,
  type Stamp,
  type StampFields,
} from '../../src/mcp/stamps.js';
import { generateProvenanceKey, exportPublicKeyPem, verifyReceipt } from '../../src/provenance/index.js';

const SECRET = 's'.repeat(64);
const key = generateProvenanceKey();
const pub = exportPublicKeyPem(key);

function fields(i: number, lat = 37.77 + i * 0.001): StampFields {
  return {
    id: `gs_${i.toString().padStart(16, '0')}`,
    robotId: 'mcp-robot',
    lat,
    lng: -122.41,
    alt: 10,
    label: `dock ${i}`,
    timestamp: new Date(1_765_000_000_000 + i * 60_000).toISOString(),
    nonce: 'n'.repeat(32),
  };
}

describe('MCP stamps', () => {
  it('Ed25519 stamps verify with the public key; any field change fails', () => {
    const s = signStamp(fields(1), { key, hmacSecret: SECRET });
    expect(s.alg).toBe('Ed25519');
    expect(s.keyId).toBe(key.keyId);
    expect(verifyStamp(s, { publicKey: pub }).valid).toBe(true);
    expect(verifyStamp({ ...s, lat: s.lat + 0.0001 }, { publicKey: pub }).valid).toBe(false);
    expect(verifyStamp({ ...s, label: 'elsewhere' }, { publicKey: pub }).valid).toBe(false);
    expect(verifyStamp(s, { publicKey: exportPublicKeyPem(generateProvenanceKey()) }).valid).toBe(false);
    // The HMAC secret alone cannot validate (or forge) an Ed25519 stamp
    expect(verifyStamp(s, { hmacSecret: SECRET }).valid).toBe(false);
  });

  it('exports a receipt a third party verifies with only the public key', () => {
    const s = signStamp(fields(2), { key });
    const receipt = JSON.parse(JSON.stringify(stampReceipt(s)));
    expect(verifyReceipt(receipt, pub)).toMatchObject({ valid: true, type: 'stamp' });
    receipt.payload.lng = -122.4;
    expect(verifyReceipt(receipt, pub).valid).toBe(false);
  });

  it('legacy HMAC stamps still verify with the secret and cannot be exported as receipts', () => {
    const legacy = signStamp(fields(3), { hmacSecret: SECRET });
    expect(legacy.alg).toBeUndefined();
    expect(verifyStamp(legacy, { hmacSecret: SECRET })).toMatchObject({ valid: true, alg: 'HMAC-SHA256' });
    expect(verifyStamp({ ...legacy, lat: 0 }, { hmacSecret: SECRET }).valid).toBe(false);
    expect(() => stampReceipt(legacy)).toThrow(/Ed25519/);
    // A pre-upgrade stamp, written exactly as the old server did, still verifies.
    const old = { ...fields(4), signature: '' } as Stamp;
    old.signature = createHmac('sha256', SECRET).update(`${old.id}|${old.robotId}|${old.lat}|${old.lng}|${old.alt}|${old.timestamp}|${old.nonce}`).digest('hex');
    expect(verifyStamp(old, { publicKey: pub, hmacSecret: SECRET }).valid).toBe(true);
  });

  it('signed chains commit to each stamp; changing a stamp after chaining is detected', () => {
    const stamps = [1, 2, 3].map(i => signStamp(fields(i), { key }));
    const db = new Map(stamps.map(s => [s.id, s] as const));
    const base = { id: 'chain_1', robotId: 'mcp-robot', stamps: stamps.map(s => s.id), totalDistanceKm: 0.222, segments: [], timestamp: new Date().toISOString() };
    const chain = signStampChain(base, stamps, { key });
    expect(chain.alg).toBe('Ed25519');
    expect(chain.auditPaths).toHaveLength(3);
    expect(verifyStampChain(chain, id => db.get(id), { publicKey: pub }).chainValid).toBe(true);
    expect(verifyReceipt(JSON.parse(JSON.stringify(stampChainReceipt(chain))), pub).valid).toBe(true);

    // Replace stamp 2 with a different, validly-signed stamp under the same id
    db.set(stamps[1]!.id, signStamp({ ...fields(2), lat: 1 }, { key }));
    const r = verifyStampChain(chain, id => db.get(id), { publicKey: pub });
    expect(r.chainValid).toBe(false);
    expect(r.reason).toMatch(/differs/);

    // Reordering the chain's stamp list breaks the chain signature
    const reordered = { ...chain, stamps: [...chain.stamps].reverse() };
    expect(verifyStampChain(reordered, id => db.get(id), { publicKey: pub }).chainValid).toBe(false);
  });

  it('legacy HMAC chains still verify with the secret', () => {
    const stamps = [5, 6].map(i => signStamp(fields(i), { hmacSecret: SECRET }));
    const db = new Map(stamps.map(s => [s.id, s] as const));
    const chain = signStampChain({ id: 'chain_old', robotId: 'mcp-robot', stamps: stamps.map(s => s.id), totalDistanceKm: 0.111, segments: [], timestamp: new Date().toISOString() }, stamps, { hmacSecret: SECRET });
    expect(verifyStampChain(chain, id => db.get(id), { hmacSecret: SECRET })).toMatchObject({ chainValid: true, alg: 'HMAC-SHA256' });
    expect(verifyStampChain({ ...chain, totalDistanceKm: 9 }, id => db.get(id), { hmacSecret: SECRET }).chainValid).toBe(false);
  });
});
