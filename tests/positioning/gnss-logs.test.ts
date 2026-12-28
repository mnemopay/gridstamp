import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  parseNmea,
  parseNmeaSentence,
  nmeaChecksum,
  nmeaCoord,
  nmeaDate,
  nmeaTimeOfDay,
  parseUbx,
  splitUbx,
  ubxChecksum,
  decodeMonRf,
  parseGnssLoggerFixes,
  parseGnssLog,
  epochToFix,
  ANDROID_68_TO_SIGMA,
  type ReceiverEpoch,
} from '../../src/positioning/gnss-logs.js';

const FX = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'gnss');
const fx = (name: string) => readFileSync(path.join(FX, name));

/** Build an NMEA sentence with a correct checksum. */
function nmea(body: string): string {
  return `$${body}*${nmeaChecksum(body).toString(16).toUpperCase().padStart(2, '0')}`;
}

// ---------------------------------------------------------------- UBX builders
function frame(cls: number, id: number, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(8 + payload.length);
  out[0] = 0xb5; out[1] = 0x62; out[2] = cls; out[3] = id;
  out[4] = payload.length & 0xff; out[5] = payload.length >> 8;
  out.set(payload, 6);
  const [a, b] = ubxChecksum(out, 2, 6 + payload.length);
  out[6 + payload.length] = a; out[7 + payload.length] = b;
  return out;
}
interface Pvt { iTOW: number; date?: [number, number, number, number, number, number]; valid?: number; fixType?: number; flags?: number; numSV?: number; lat: number; lon: number; height?: number; hAcc?: number; vAcc?: number; velN?: number; velE?: number }
function navPvt(p: Pvt): Uint8Array {
  const b = new Uint8Array(92);
  const dv = new DataView(b.buffer);
  dv.setUint32(0, p.iTOW, true);
  const [y, mo, d, h, mi, s] = p.date ?? [2026, 12, 28, 12, 0, 0];
  dv.setUint16(4, y, true); b[6] = mo; b[7] = d; b[8] = h; b[9] = mi; b[10] = s;
  b[11] = p.valid ?? 0x07;
  b[20] = p.fixType ?? 3;
  b[21] = p.flags ?? 0x01;
  b[23] = p.numSV ?? 12;
  dv.setInt32(24, Math.round(p.lon * 1e7), true);
  dv.setInt32(28, Math.round(p.lat * 1e7), true);
  dv.setInt32(32, Math.round((p.height ?? 50) * 1000), true);
  dv.setInt32(36, Math.round((p.height ?? 50) * 1000) - 20000, true);
  dv.setUint32(40, Math.round((p.hAcc ?? 1.5) * 1000), true);
  dv.setUint32(44, Math.round((p.vAcc ?? 2.5) * 1000), true);
  dv.setInt32(48, Math.round((p.velN ?? 0) * 1000), true);
  dv.setInt32(52, Math.round((p.velE ?? 0) * 1000), true);
  dv.setUint16(76, 150, true);
  return frame(0x01, 0x07, b);
}
function navStatus(iTOW: number, spoofDetState: number): Uint8Array {
  const b = new Uint8Array(16);
  new DataView(b.buffer).setUint32(0, iTOW, true);
  b[4] = 3; b[5] = 1; b[7] = (spoofDetState & 3) << 3;
  return frame(0x01, 0x03, b);
}
function monHw(jammingState: number, jamInd: number): Uint8Array {
  const b = new Uint8Array(60);
  b[22] = (jammingState & 3) << 2;
  b[45] = jamInd;
  return frame(0x0a, 0x09, b);
}
const cat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};

// =============================================================== NMEA
describe('NMEA 0183', () => {
  const GGA = '$GPGGA,123519,4807.038,N,01131.000,E,1,08,0.9,545.4,M,46.9,M,,*47'; // textbook example

  it('validates the XOR checksum and splits fields', () => {
    const s = parseNmeaSentence(GGA);
    expect(s).not.toBe('checksum');
    expect(s).not.toBe('malformed');
    if (typeof s === 'object') {
      expect(s.talker).toBe('GP');
      expect(s.type).toBe('GGA');
      expect(s.fields[1]).toBe('4807.038');
    }
    expect(parseNmeaSentence(GGA.replace('4807.038', '4807.039'))).toBe('checksum');
    expect(parseNmeaSentence('$GPGGA,123519,4807.038,N')).toBe('malformed'); // no checksum
    expect(parseNmeaSentence('$GPGGA,123519,4807.038,N', false)).not.toBe('malformed');
    expect(parseNmeaSentence('$GPGGA,1*ZZ')).toBe('malformed');
    expect(parseNmeaSentence('random text')).toBe('malformed');
    expect(parseNmeaSentence('$' + 'A'.repeat(300))).toBe('malformed');
  });

  it('converts ddmm.mmmm, times and two-digit years', () => {
    expect(nmeaCoord('4807.038', 'N', 2)).toBeCloseTo(48.1173, 6);
    expect(nmeaCoord('01131.000', 'E', 3)).toBeCloseTo(11.516667, 6);
    expect(nmeaCoord('01131.000', 'W', 3)).toBeCloseTo(-11.516667, 6);
    expect(nmeaCoord('4860.000', 'N', 2)).toBeNaN(); // minutes >= 60
    expect(nmeaCoord('48x7.038', 'N', 2)).toBeNaN();
    expect(nmeaCoord('4807.038', 'Q', 2)).toBeNaN();
    expect(nmeaTimeOfDay('235959.50')).toBe(86_399_500);
    expect(nmeaTimeOfDay('245959')).toBeNaN();
    expect(nmeaTimeOfDay('12:00:00')).toBeNaN();
    expect(new Date(nmeaDate('070220')).toISOString()).toBe('2020-02-07T00:00:00.000Z');
    expect(new Date(nmeaDate('010199')).toISOString()).toBe('1999-01-01T00:00:00.000Z');
    expect(nmeaDate('320120')).toBeNaN();
  });

  it('merges GGA + RMC + GSA + GST of one epoch; height = MSL + geoid separation; sigma from GST', () => {
    const text = [
      nmea('GNRMC,023255.00,A,2218.07395,N,11410.74198,E,0.064,90.0,170521,,,D,V'),
      nmea('GNGGA,023255.00,2218.07395,N,11410.74198,E,2,12,0.62,9.0,M,-1.6,M,,0000'),
      nmea('GNGSA,A,3,16,09,01,07,21,27,04,08,30,,,,1.23,0.62,1.06,1'),
      nmea('GNGST,023255.00,20,,,,3.6,3.7,6.5'),
    ].join('\r\n');
    const { epochs, stats } = parseNmea(text);
    expect(stats.checksumErrors).toBe(0);
    expect(epochs).toHaveLength(1);
    const e = epochs[0]!;
    expect(new Date(e.timestamp).toISOString()).toBe('2021-05-17T02:32:55.000Z');
    expect(e.lat).toBeCloseTo(22 + 18.07395 / 60, 8);
    expect(e.alt).toBeCloseTo(7.4, 6);
    expect(e.horizontalAccuracy).toBe(3.7);
    expect(e.verticalAccuracy).toBe(6.5);
    expect(e.accuracySource).toBe('gst');
    expect(e.fixType).toBe(3);
    expect(e.pdop).toBe(1.23);
    expect(e.velocityEnu!.x).toBeCloseTo(0.064 * 0.514444, 6); // course 90 = east
    expect(epochToFix(e)!.horizontalAccuracy).toBe(3.7);
  });

  it('counts bad checksums and malformed lines without throwing, and keeps good epochs', () => {
    const good = nmea('GPGGA,000001,4807.038,N,01131.000,E,1,08,0.9,545.4,M,46.9,M,,');
    const text = [
      'garbage \u0000\u0001 line',
      GGA.replace('*47', '*00'),
      '$GPGGA,999999,4807.038,N,01131.000,E,1,08,0.9,545.4,M,46.9,M,,*' + nmeaChecksum('GPGGA,999999,4807.038,N,01131.000,E,1,08,0.9,545.4,M,46.9,M,,').toString(16).toUpperCase(),
      nmea('GPGSA,A,3'),
      nmea('GPXXX,1,2,3'),
      good,
    ].join('\n');
    const { epochs, stats } = parseNmea(text, { startDate: Date.UTC(2026, 0, 1) });
    expect(stats.checksumErrors).toBe(1);
    expect(stats.malformed).toBeGreaterThanOrEqual(3);
    expect(stats.ignored).toBe(1);
    expect(epochs).toHaveLength(1);
    expect(epochs[0]!.timestamp).toBe(Date.UTC(2026, 0, 1, 0, 0, 1));
  });

  it('handles the midnight rollover from GGA alone (startDate, no RMC)', () => {
    const lines = ['235958', '235959', '000000', '000001'].map(t => nmea(`GPGGA,${t},4807.038,N,01131.000,E,1,08,0.9,545.4,M,46.9,M,,`));
    const { epochs, stats } = parseNmea(lines.join('\n'), { startDate: Date.UTC(2026, 11, 31) });
    expect(stats.rollovers).toBe(1);
    expect(epochs.map(e => new Date(e.timestamp).toISOString())).toEqual([
      '2026-12-31T23:59:58.000Z', '2026-12-31T23:59:59.000Z', '2027-01-01T00:00:00.000Z', '2027-01-01T00:00:01.000Z',
    ]);
  });

  it('takes the date from RMC across midnight without double-counting the rollover', () => {
    const text = [
      nmea('GPRMC,235959,A,4807.038,N,01131.000,E,0.0,0.0,311226,,,A'),
      nmea('GPGGA,235959,4807.038,N,01131.000,E,1,08,0.9,545.4,M,46.9,M,,'),
      nmea('GPGGA,000000,4807.038,N,01131.000,E,1,08,0.9,545.4,M,46.9,M,,'), // GGA before the new day's RMC
      nmea('GPRMC,000000,A,4807.038,N,01131.000,E,0.0,0.0,010127,,,A'),
      nmea('GPRMC,000001,A,4807.038,N,01131.000,E,0.0,0.0,010127,,,A'),
    ].join('\n');
    const { epochs } = parseNmea(text);
    expect(epochs.map(e => new Date(e.timestamp).toISOString())).toEqual([
      '2026-12-31T23:59:59.000Z', '2027-01-01T00:00:00.000Z', '2027-01-01T00:00:01.000Z',
    ]);
  });

  it('drops undated epochs, marks RMC status V and GGA quality 0 invalid', () => {
    const undated = parseNmea(nmea('GPGGA,120000,4807.038,N,01131.000,E,1,08,0.9,545.4,M,46.9,M,,'));
    expect(undated.epochs).toHaveLength(0);
    const v = parseNmea(nmea('GPRMC,120000,V,4807.038,N,01131.000,E,0.0,0.0,281226,,,N'));
    expect(v.epochs.length === 0 || !v.epochs[0]!.valid).toBe(true);
    const q0 = parseNmea(nmea('GPGGA,120000,,,,,0,00,99.9,,M,,M,,'), { startDate: Date.UTC(2026, 11, 28) });
    expect(q0.epochs).toHaveLength(0);
  });

  it('parses a real u-blox F9P log excerpt (UrbanNav Medium-Urban-1, MIT)', () => {
    const { epochs, stats } = parseNmea(fx('urbannav-mu1-f9p-excerpt.nmea').toString('latin1'));
    expect(stats.checksumErrors).toBe(0);
    expect(epochs.length).toBeGreaterThan(150);
    expect(new Date(epochs[0]!.timestamp).toISOString()).toBe('2021-05-17T02:32:55.000Z');
    expect(epochs.every(e => e.accuracySource === 'gst' && e.valid)).toBe(true);
    for (let i = 1; i < epochs.length; i++) expect(epochs[i]!.timestamp).toBeGreaterThan(epochs[i - 1]!.timestamp);
    // Hong Kong, Tsim Sha Tsui
    expect(epochs[0]!.lat).toBeCloseTo(22.3012, 3);
    expect(epochs[0]!.lon).toBeCloseTo(114.179, 3);
  });
});

// =============================================================== epochToFix
describe('epochToFix', () => {
  const base: ReceiverEpoch = { timestamp: 1, lat: 1, lon: 1, accuracySource: 'none', valid: true, sources: [] };
  it('uses HDOP x UERE only when no accuracy was reported, smaller UERE for RTK quality', () => {
    expect(epochToFix({ ...base, hdop: 1.5 })!.horizontalAccuracy).toBe(6);
    expect(epochToFix({ ...base, hdop: 1.5, ggaQuality: 5 })!.horizontalAccuracy).toBe(0.75);
    expect(epochToFix({ ...base, hdop: 1.5 }, { requireReportedAccuracy: true })).toBeNull();
    expect(epochToFix({ ...base })).toBeNull(); // no accuracy, no fusion
  });
  it('applies the floor and scale, and rejects invalid / no-fix epochs', () => {
    expect(epochToFix({ ...base, horizontalAccuracy: 0.01 })!.horizontalAccuracy).toBe(0.5);
    expect(epochToFix({ ...base, horizontalAccuracy: 2 }, { accuracyScale: 1.5 })!.horizontalAccuracy).toBe(3);
    expect(epochToFix({ ...base, horizontalAccuracy: 2, valid: false })).toBeNull();
    expect(epochToFix({ ...base, horizontalAccuracy: 2, fixType: 0 })).toBeNull();
    expect(epochToFix({ ...base, horizontalAccuracy: 2, fixType: 5 })).toBeNull();
  });
});

// =============================================================== UBX
describe('u-blox UBX', () => {
  it('decodes NAV-PVT and matches NAV-STATUS spoofDetState (either order); MON-HW jamming carries forward', () => {
    const buf = cat(
      monHw(2, 120),
      navStatus(1000, 2), // status BEFORE its PVT
      navPvt({ iTOW: 1000, lat: 6.5244, lon: 3.3792, height: 40, hAcc: 1.2, vAcc: 2.0, velN: 1, velE: 2 }),
      navPvt({ iTOW: 2000, date: [2026, 12, 28, 12, 0, 1], lat: 6.52441, lon: 3.37921 }),
      navStatus(2000, 1), // status AFTER its PVT
    );
    const { epochs, stats } = parseUbx(buf);
    expect(stats.checksumErrors).toBe(0);
    expect(epochs).toHaveLength(2);
    const [a, b] = epochs as [ReceiverEpoch, ReceiverEpoch];
    expect(new Date(a.timestamp).toISOString()).toBe('2026-12-28T12:00:00.000Z');
    expect(a.lat).toBeCloseTo(6.5244, 7);
    expect(a.alt).toBeCloseTo(40, 3);
    expect(a.horizontalAccuracy).toBeCloseTo(1.2, 6);
    expect(a.accuracySource).toBe('ubx-hacc');
    expect(a.velocityEnu).toEqual({ x: 2, y: 1, z: -0 });
    expect(a.receiver).toMatchObject({ spoofDetState: 2, jammingState: 2, jamInd: 120 });
    expect(b.receiver).toMatchObject({ spoofDetState: 1, jammingState: 2 });
    expect(epochToFix(a)!.receiver!.spoofDetState).toBe(2);
  });

  it('resyncs after a bad checksum, skips garbage and interleaved NMEA, survives a truncated tail', () => {
    const p1 = navPvt({ iTOW: 1000, lat: 10, lon: 10 });
    const bad = navPvt({ iTOW: 2000, date: [2026, 12, 28, 12, 0, 1], lat: 10, lon: 10 });
    bad[30] ^= 0xff; // corrupt payload, checksum no longer matches
    const p3 = navPvt({ iTOW: 3000, date: [2026, 12, 28, 12, 0, 2], lat: 10, lon: 10 });
    const text = new TextEncoder().encode('$GPGGA,120000,4807.038,N,01131.000,E,1,08,0.9,545.4,M,46.9,M,,*47\r\n');
    const truncated = navPvt({ iTOW: 4000, lat: 10, lon: 10 }).subarray(0, 40);
    const buf = cat(new Uint8Array([0x00, 0xb5, 0x00, 0x62, 0xff]), p1, text, bad, p3, truncated);
    const { epochs, stats } = parseUbx(buf);
    expect(epochs.map(e => e.timestamp - epochs[0]!.timestamp)).toEqual([0, 2000]);
    expect(stats.checksumErrors).toBe(1);
    expect(stats.malformed).toBeGreaterThanOrEqual(1); // truncated tail
  });

  it('refuses absurd length fields instead of trusting them', () => {
    const hdr = new Uint8Array([0xb5, 0x62, 0x01, 0x07, 0xff, 0xff, 0, 0, 0, 0]);
    const ok = navPvt({ iTOW: 1000, lat: 1, lon: 1 });
    const stats = { total: 0, used: 0, checksumErrors: 0, malformed: 0, ignored: 0, rollovers: 0 };
    const frames = splitUbx(cat(hdr, ok), stats);
    expect(frames).toHaveLength(1);
    expect(stats.malformed).toBe(1);
  });

  it('extrapolates time across the weekly iTOW rollover when the date is not valid', () => {
    const buf = cat(
      navPvt({ iTOW: 604_799_000, date: [2026, 12, 26, 23, 59, 41], lat: 1, lon: 1 }),
      navPvt({ iTOW: 0, valid: 0, date: [0, 0, 0, 0, 0, 0], lat: 1, lon: 1 }),
      navPvt({ iTOW: 1000, valid: 0, date: [0, 0, 0, 0, 0, 0], lat: 1, lon: 1 }),
    );
    const { epochs, stats } = parseUbx(buf);
    expect(stats.rollovers).toBe(1);
    expect(epochs.map(e => e.timestamp - epochs[0]!.timestamp)).toEqual([0, 1000, 2000]);
  });

  it('drops epochs before any valid time and marks fixes without gnssFixOK invalid', () => {
    const buf = cat(
      navPvt({ iTOW: 1000, valid: 0, lat: 1, lon: 1 }),
      navPvt({ iTOW: 2000, lat: 1, lon: 1, flags: 0x00 }),
      navPvt({ iTOW: 3000, lat: 1, lon: 1, fixType: 1 }),
    );
    const { epochs } = parseUbx(buf);
    expect(epochs).toHaveLength(2);
    expect(epochs[0]!.valid).toBe(false); // gnssFixOK clear
    expect(epochs[1]!.valid).toBe(false); // dead-reckoning only
    expect(epochToFix(epochs[0]!)).toBeNull();
  });

  it('real u-blox captures (pyubx2 BSD-3, gpsd BSD-2): NAV-PVT, NAV-STATUS, MON-HW, MON-RF', () => {
    const mixed = parseUbx(fx('pyubx2-pygpsdata-MIXED.log'));
    expect(mixed.epochs).toHaveLength(39);
    expect(mixed.stats.checksumErrors).toBe(0);
    expect(mixed.epochs[0]!.lat).toBeCloseTo(53.4507, 3);
    expect(mixed.epochs.filter(e => e.receiver?.spoofDetState === 1).length).toBeGreaterThan(25);

    // MON-RF with one block reporting critical jamming (jamInd 255)
    const mon = splitUbx(fx('pyubx2-pygpsdata-MON.log')).filter(f => f.cls === 0x0a && f.id === 0x38).map(f => decodeMonRf(f.payload));
    expect(mon.some(m => m!.jammingState === 3 && m!.jamInd === 255)).toBe(true);

    const bad = parseUbx(fx('pyubx2-pygpsdata-BADCK2.log'));
    expect(bad.stats.checksumErrors).toBeGreaterThan(0);
    expect(() => parseUbx(fx('pyubx2-pygpsdata-BADEOF1.log'))).not.toThrow();

    // gpsd log: '#' comment header + UBX + NMEA in one stream
    const f9t = parseGnssLog(fx('gpsd-ublox-zed-f9t-ubx_nmea_l5.log'));
    expect(f9t.format).toBe('ubx');
    expect(f9t.epochs).toHaveLength(9);
    expect(f9t.epochs.at(-1)!.receiver!.jamInd).toBeGreaterThan(0);
  });
});

// =============================================================== GnssLogger
describe('Android GnssLogger Fix rows', () => {
  it('parses an old v1.4 log (Apache-2.0 sample) via header column aliases', () => {
    const { epochs, stats } = parseGnssLoggerFixes(fx('gnsslogger-v1.4-fix-excerpt.txt').toString('latin1'));
    expect(stats.malformed).toBe(0);
    expect(epochs).toHaveLength(30);
    expect(epochs[0]!.timestamp).toBe(1_467_321_969_000);
    expect(epochs[0]!.lat).toBeCloseTo(37.422541, 6);
    expect(epochs[0]!.horizontalAccuracy).toBeCloseTo(3 * ANDROID_68_TO_SIGMA, 9);
    expect(epochs[0]!.accuracySource).toBe('android-68');
    expect(parseGnssLog(fx('gnsslogger-v1.4-fix-excerpt.txt')).format).toBe('gnsslogger');
  });

  it('v3 header: maps columns by name, flags mock locations, ignores FLP/NLP rows and bad rows', () => {
    const text = [
      '# Fix,Provider,LatitudeDegrees,LongitudeDegrees,AltitudeMeters,SpeedMps,AccuracyMeters,BearingDegrees,UnixTimeMillis,SpeedAccuracyMps,BearingAccuracyDegrees,elapsedRealtimeNanos,VerticalAccuracyMeters,MockLocation',
      'Fix,GPS,6.5244,3.3792,40,1.0,4.5,90,1766000000000,0.1,5,123,6,0',
      'Fix,FLP,6.5244,3.3792,40,1.0,4.5,90,1766000001000,0.1,5,123,6,0',
      'Fix,GPS,abc,3.3792,40,1.0,4.5,90,1766000002000,0.1,5,123,6,0',
      'Fix,GPS,6.5245,3.3793,40,1.0,4.5,90,1766000003000,0.1,5,123,6,1',
    ].join('\n');
    const { epochs, stats } = parseGnssLoggerFixes(text);
    expect(epochs).toHaveLength(2);
    expect(stats.ignored).toBe(1);
    expect(stats.malformed).toBe(1);
    expect(epochs[0]!.verticalAccuracy).toBe(6);
    expect(epochs[0]!.velocityEnu!.x).toBeCloseTo(1, 9);
    expect(epochs[0]!.receiver).toBeUndefined();
    expect(epochs[1]!.receiver).toEqual({ mockLocation: true });
  });
});
