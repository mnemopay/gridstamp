import { describe, it, expect } from 'vitest';
import { Positioning } from '../../src/positioning/positioning.js';
import {
  createLocationProof,
  verifyLocationProof,
  verifyLocationChain,
  hashLocationProof,
  type LocationProof,
} from '../../src/positioning/location-proof.js';
import { generateProvenanceKey, exportPublicKeyPem, verifyReceipt, verifyReceiptText } from '../../src/provenance/index.js';
import { ORIGIN, T0 } from '../helpers/trajectory.js';

const key = generateProvenanceKey();
const pub = exportPublicKeyPem(key);

function engineAt(hAcc = 3): Positioning {
  const eng = new Positioning({ origin: ORIGIN });
  eng.addGnssFix({ timestamp: T0, lat: ORIGIN.lat, lon: ORIGIN.lon, alt: ORIGIN.alt, horizontalAccuracy: hAcc });
  return eng;
}

describe('location proofs (signed location-fix receipts)', () => {
  it('signs the fused estimate; a third party verifies with only the public key', () => {
    const est = engineAt().estimate()!;
    const proof = createLocationProof(est, { robotId: 'DLV-1', key, label: 'dock B7' });
    expect(proof.type).toBe('location-fix');
    expect(proof.payload.passed).toBe(true);
    expect(proof.payload.integrity.status).toBe('nominal');
    expect(proof.payload.lat).toBeCloseTo(ORIGIN.lat, 7);
    expect(proof.payload.prevFixHash).toBeNull();
    const wire = JSON.parse(JSON.stringify(proof));
    expect(verifyReceipt(wire, pub)).toMatchObject({ valid: true, type: 'location-fix' });
    expect(verifyLocationProof(wire, pub).valid).toBe(true);
    // gridstamp-verify CLI path
    const [cli] = verifyReceiptText(JSON.stringify(wire), pub);
    expect(cli!.valid).toBe(true);
    expect(cli!.summary).toMatchObject({ robotId: 'DLV-1', integrity: 'nominal', passed: true });
  });

  it('any edit to position, accuracy or integrity breaks the signature', () => {
    const proof = createLocationProof(engineAt().estimate()!, { robotId: 'DLV-1', key });
    const edits: Array<(p: any) => void> = [
      p => { p.payload.lat += 0.0001; },
      p => { p.payload.accuracy.horizontal95 = 0.5; },
      p => { p.payload.integrity.status = 'nominal'; p.payload.integrity.flags = ['x']; },
      p => { p.payload.passed = !p.payload.passed; },
      p => { p.payload.timestamp += 1; },
    ];
    for (const edit of edits) {
      const t = JSON.parse(JSON.stringify(proof));
      edit(t);
      expect(verifyLocationProof(t, pub).valid).toBe(false);
    }
    expect(verifyLocationProof(proof, exportPublicKeyPem(generateProvenanceKey())).valid).toBe(false);
  });

  it('a suspect or inaccurate estimate is still signed, with passed: false', () => {
    const poor = createLocationProof(engineAt(30).estimate()!, { robotId: 'DLV-1', key, requiredAccuracy: 10 });
    expect(poor.payload.passed).toBe(false);
    expect(poor.payload.integrity.flags).toContain('gnss-accuracy-poor');
    expect(verifyLocationProof(poor, pub).valid).toBe(true);

    const eng = engineAt();
    eng.addGnssFix({ timestamp: T0 - 1000, lat: ORIGIN.lat, lon: ORIGIN.lon, horizontalAccuracy: 3 }); // time regression
    const suspect = createLocationProof(eng.estimate()!, { robotId: 'DLV-1', key });
    expect(suspect.payload.integrity.status).toBe('suspect');
    expect(suspect.payload.passed).toBe(false);
  });

  it('chains proofs by hash; drop, reorder, insert and edit are all detected', () => {
    const eng = engineAt();
    const chain: LocationProof[] = [];
    for (let i = 0; i < 4; i++) {
      eng.addGnssFix({ timestamp: T0 + (i + 1) * 1000, lat: ORIGIN.lat, lon: ORIGIN.lon, alt: ORIGIN.alt, horizontalAccuracy: 3 });
      chain.push(createLocationProof(eng.estimate()!, { robotId: 'DLV-1', key, prev: chain[chain.length - 1] ?? null }));
    }
    expect(chain[1]!.payload.prevFixHash).toBe(hashLocationProof(chain[0]!));
    expect(verifyLocationChain(chain, pub)).toEqual({ valid: true, length: 4 });
    expect(verifyLocationChain([chain[0]!, chain[2]!, chain[3]!], pub).valid).toBe(false); // dropped
    expect(verifyLocationChain([chain[1]!, chain[0]!, chain[2]!, chain[3]!], pub).valid).toBe(false); // reordered
    const forged = createLocationProof(eng.estimate()!, { robotId: 'DLV-1', key: generateProvenanceKey(), prev: chain[1]! });
    expect(verifyLocationChain([chain[0]!, chain[1]!, forged, chain[2]!], pub).valid).toBe(false); // inserted by another key
    const edited = JSON.parse(JSON.stringify(chain));
    edited[2].payload.lon += 1e-5;
    const r = verifyLocationChain(edited, pub);
    expect(r.valid).toBe(false);
    expect(r.brokenAt).toBe(2);
  });

  it('refuses a non-location receipt type', () => {
    const proof = createLocationProof(engineAt().estimate()!, { robotId: 'DLV-1', key });
    expect(verifyLocationProof({ ...proof, type: 'stamp' }, pub).valid).toBe(false);
  });
});
