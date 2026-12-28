/**
 * GNSS log parsers for replaying real receiver recordings through Positioning.
 *
 *   NMEA 0183   GGA, RMC, GSA, GST (any talker: GP, GN, GL, GA, GB, BD, GQ)
 *   u-blox UBX  NAV-PVT, NAV-STATUS (spoofDetState), MON-HW and MON-RF (jamming
 *               state, jamInd)
 *   Android     GnssLogger "Fix" rows (header-driven column mapping)
 *
 * Every parser treats its input as untrusted bytes: bad checksums, truncated
 * frames and malformed fields are counted and skipped, never thrown. Nothing
 * here executes or evaluates anything from a log.
 *
 * Output is a list of `ReceiverEpoch`s (one per solution time), each convertible
 * to a `GnssFix` with `epochToFix`. Accuracy is only ever taken from what the
 * receiver reported, and the source of that number is recorded, because the
 * three formats mean different things by "accuracy":
 *   - NMEA GST:        1-sigma latitude / longitude error (m). Used as-is.
 *   - NMEA HDOP only:  no accuracy at all. sigma = HDOP x UERE (default 4 m),
 *                      an assumption, flagged accuracySource 'hdop'.
 *   - UBX hAcc:        "horizontal accuracy estimate" (u-blox does not state a
 *                      confidence level). Used as a 1-sigma per-axis value;
 *                      calibrate with the replay harness.
 *   - Android Fix:     AccuracyMeters is the 68% horizontal radius. Converted to a
 *                      per-axis sigma by / 1.51 (circular Gaussian).
 */
import type { GnssFix, ReceiverIntegrity } from './positioning.js';

// ============================================================
// TYPES
// ============================================================

export type AccuracySource = 'gst' | 'hdop' | 'ubx-hacc' | 'android-68' | 'none';

/** One receiver solution, merged from every message that shares its time. */
export interface ReceiverEpoch {
  /** Solution time, Unix ms (UTC). */
  timestamp: number;
  lat: number;
  lon: number;
  /** Height above the WGS84 ellipsoid (m), when the log gives enough to compute it. */
  alt?: number;
  /** 1-sigma horizontal accuracy (m) used for fusion, after the conversion noted in accuracySource. */
  horizontalAccuracy?: number;
  verticalAccuracy?: number;
  accuracySource: AccuracySource;
  /** 0 none, 1 dead reckoning, 2 2D, 3 3D, 4 GNSS+DR, 5 time only (UBX numbering; NMEA mapped onto it). */
  fixType?: number;
  /** NMEA GGA quality (0..8), when from NMEA. */
  ggaQuality?: number;
  /** RMC status A/V or UBX gnssFixOK. */
  valid: boolean;
  numSv?: number;
  hdop?: number;
  pdop?: number;
  /** Receiver-computed velocity (m/s), ENU. NOT independent of GNSS: never use it as odometry. */
  velocityEnu?: { x: number; y: number; z: number };
  /** Receiver integrity indicators (UBX). */
  receiver?: ReceiverIntegrity;
  /** Which message types contributed. */
  sources: string[];
}

export interface ParseStats {
  /** Lines / frames seen. */
  total: number;
  /** Messages decoded and used. */
  used: number;
  checksumErrors: number;
  malformed: number;
  /** Recognised framing but a message type this parser ignores. */
  ignored: number;
  /** Midnight (NMEA) or week (UBX iTOW) rollovers handled. */
  rollovers: number;
}

export interface ParseResult {
  epochs: ReceiverEpoch[];
  stats: ParseStats;
}

const newStats = (): ParseStats => ({ total: 0, used: 0, checksumErrors: 0, malformed: 0, ignored: 0, rollovers: 0 });

// ============================================================
// SHARED
// ============================================================

/** Android 68% radius -> per-axis 1-sigma: sqrt(-2 ln 0.32) = 1.5096. */
export const ANDROID_68_TO_SIGMA = 1 / 1.5096;
const DAY_MS = 86_400_000;
const WEEK_MS = 604_800_000;

export interface EpochToFixOptions {
  /** Multiply the reported accuracy (calibration, e.g. from a replay against ground truth). Default 1. */
  accuracyScale?: number;
  /** Floor on the per-axis sigma (m). Receivers sometimes report unrealistically small values. Default 0.5. */
  minAccuracy?: number;
  /** UERE (m) used when only HDOP is available. Default 4. */
  uere?: number;
  /**
   * UERE (m) when only HDOP is available and GGA quality says RTK (4 fixed, 5
   * float). Default 0.5: measured on the Google MTV u-blox F9K RTK-float drive
   * (raw 0.53 m RMS at HDOP ~0.75). Conservative for RTK fixed.
   */
  uereRtk?: number;
  /** Skip epochs whose accuracy had to be guessed from HDOP. Default false. */
  requireReportedAccuracy?: boolean;
}

/**
 * Convert an epoch into a fix for Positioning. Returns null for epochs without
 * a valid position or without any accuracy (no accuracy, no fusion).
 */
export function epochToFix(e: ReceiverEpoch, opts: EpochToFixOptions = {}): GnssFix | null {
  if (!e.valid || !Number.isFinite(e.lat) || !Number.isFinite(e.lon)) return null;
  if (e.fixType !== undefined && (e.fixType === 0 || e.fixType === 5)) return null;
  const scale = opts.accuracyScale ?? 1;
  const floor = opts.minAccuracy ?? 0.5;
  let h = e.horizontalAccuracy;
  let v = e.verticalAccuracy;
  if (h === undefined && e.hdop !== undefined && e.hdop > 0 && !opts.requireReportedAccuracy) {
    const rtk = e.ggaQuality === 4 || e.ggaQuality === 5;
    h = e.hdop * (rtk ? opts.uereRtk ?? 0.5 : opts.uere ?? 4);
  }
  if (h === undefined || !(h > 0) || !Number.isFinite(h)) return null;
  h = Math.max(floor, h * scale);
  if (v !== undefined) v = Math.max(floor, v * scale);
  return {
    timestamp: e.timestamp,
    lat: e.lat,
    lon: e.lon,
    alt: e.alt,
    horizontalAccuracy: h,
    verticalAccuracy: v,
    receiver: e.receiver,
  };
}

// ============================================================
// NMEA 0183
// ============================================================

/** XOR of every character between '$' and '*'. */
export function nmeaChecksum(body: string): number {
  let c = 0;
  for (let i = 0; i < body.length; i++) c ^= body.charCodeAt(i) & 0xff;
  return c;
}

export interface NmeaSentence {
  talker: string;
  type: string;
  fields: string[];
}

/**
 * Split and checksum one NMEA line. Returns null (and why) for anything that is
 * not a well-formed sentence. A sentence without '*HH' is accepted only when
 * `requireChecksum` is false.
 */
export function parseNmeaSentence(line: string, requireChecksum = true): NmeaSentence | 'checksum' | 'malformed' {
  const s = line.trim();
  const start = s.indexOf('$');
  if (start < 0 || s.length > 200) return 'malformed';
  const raw = s.slice(start + 1);
  const star = raw.lastIndexOf('*');
  let body = raw;
  if (star >= 0) {
    body = raw.slice(0, star);
    const hex = raw.slice(star + 1, star + 3);
    if (!/^[0-9A-Fa-f]{2}$/.test(hex)) return 'malformed';
    if (parseInt(hex, 16) !== nmeaChecksum(body)) return 'checksum';
  } else if (requireChecksum) {
    return 'malformed';
  }
  if (!/^[\x20-\x7e]+$/.test(body)) return 'malformed';
  const fields = body.split(',');
  const addr = fields.shift()!;
  if (!/^[A-Z][A-Z0-9]{4,5}$/.test(addr)) return 'malformed';
  // Proprietary sentences ($PUBX etc.) have a 1-letter 'P' talker.
  const talker = addr.startsWith('P') ? 'P' : addr.slice(0, 2);
  const type = addr.startsWith('P') ? addr.slice(1) : addr.slice(2);
  return { talker, type, fields };
}

/** ddmm.mmmm + hemisphere -> signed degrees. NaN if malformed. */
export function nmeaCoord(v: string | undefined, hemi: string | undefined, degDigits: 2 | 3): number {
  if (!v || !hemi || !/^\d+(\.\d+)?$/.test(v) || v.indexOf('.') !== -1 && v.indexOf('.') < degDigits + 2) return NaN;
  const deg = Number(v.slice(0, degDigits));
  const min = Number(v.slice(degDigits));
  if (!Number.isFinite(deg) || !Number.isFinite(min) || min >= 60) return NaN;
  const d = deg + min / 60;
  if (hemi === 'S' || hemi === 'W') return -d;
  if (hemi === 'N' || hemi === 'E') return d;
  return NaN;
}

/** hhmmss(.sss) -> ms since midnight, NaN if malformed. */
export function nmeaTimeOfDay(v: string | undefined): number {
  if (!v || !/^\d{6}(\.\d+)?$/.test(v)) return NaN;
  const h = Number(v.slice(0, 2));
  const m = Number(v.slice(2, 4));
  const sec = Number(v.slice(4));
  if (h > 23 || m > 59 || sec >= 61) return NaN; // 60.x allowed for a leap second
  return Math.round(((h * 60 + m) * 60 + sec) * 1000);
}

/** ddmmyy -> Unix ms of that UTC midnight. Two-digit years: 80-99 -> 19xx, else 20xx. */
export function nmeaDate(v: string | undefined): number {
  if (!v || !/^\d{6}$/.test(v)) return NaN;
  const d = Number(v.slice(0, 2));
  const mo = Number(v.slice(2, 4));
  const yy = Number(v.slice(4, 6));
  if (d < 1 || d > 31 || mo < 1 || mo > 12) return NaN;
  const y = yy >= 80 ? 1900 + yy : 2000 + yy;
  return Date.UTC(y, mo - 1, d);
}

const num = (v: string | undefined): number | undefined => {
  if (v === undefined || v === '') return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
};

export interface NmeaParseOptions {
  /** UTC date (Unix ms of midnight) to use until the first RMC supplies one. */
  startDate?: number;
  /** Accept sentences without a checksum. Default false. */
  allowMissingChecksum?: boolean;
}

/**
 * Parse an NMEA log. Sentences sharing a time of day are merged into one epoch.
 * The date comes from RMC; when the time of day jumps backwards by more than 12
 * hours with no newer RMC date, a midnight rollover is assumed and the day
 * advanced (counted in stats.rollovers). Epochs before any date is known are
 * dropped unless `startDate` is given.
 */
export function parseNmea(text: string, opts: NmeaParseOptions = {}): ParseResult {
  const stats = newStats();
  const epochs: ReceiverEpoch[] = [];
  let date = opts.startDate ?? NaN;
  let lastTod = NaN;
  type Cur = Partial<ReceiverEpoch> & { tod: number; sources: string[]; dateAtTod: number };
  // Cast so TS does not narrow `cur` to null: it is reassigned inside the closures below.
  let cur = null as Cur | null;
  let pendingGsa: { fixType?: number; pdop?: number; hdop?: number; vdop?: number } | null = null;

  const flush = () => {
    if (!cur) return;
    const c = cur;
    cur = null;
    if (!Number.isFinite(c.dateAtTod) || c.lat === undefined || c.lon === undefined) return;
    epochs.push({
      timestamp: c.dateAtTod + c.tod,
      lat: c.lat,
      lon: c.lon,
      alt: c.alt,
      horizontalAccuracy: c.horizontalAccuracy,
      verticalAccuracy: c.verticalAccuracy,
      accuracySource: c.horizontalAccuracy !== undefined ? 'gst' : c.hdop !== undefined ? 'hdop' : 'none',
      fixType: c.fixType,
      ggaQuality: c.ggaQuality,
      valid: c.valid ?? false,
      numSv: c.numSv,
      hdop: c.hdop,
      pdop: c.pdop,
      velocityEnu: c.velocityEnu,
      sources: c.sources,
    });
  };

  /** Start or continue the epoch at time-of-day `tod`; handles midnight rollover. */
  const epochAt = (tod: number): typeof cur => {
    if (cur && cur.tod === tod) return cur;
    flush();
    if (Number.isFinite(lastTod) && tod < lastTod - DAY_MS / 2 && Number.isFinite(date)) {
      date += DAY_MS;
      stats.rollovers++;
    }
    lastTod = tod;
    cur = { tod, sources: [], dateAtTod: date };
    if (pendingGsa) {
      // GSA has no time field; most receivers emit it inside the epoch it describes.
      if (pendingGsa.fixType !== undefined) cur.fixType = pendingGsa.fixType;
      if (pendingGsa.pdop !== undefined) cur.pdop = pendingGsa.pdop;
      pendingGsa = null;
    }
    return cur;
  };

  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    stats.total++;
    const p = parseNmeaSentence(line, !opts.allowMissingChecksum);
    if (p === 'checksum') { stats.checksumErrors++; continue; }
    if (p === 'malformed') { stats.malformed++; continue; }
    const f = p.fields;
    switch (p.type) {
      case 'GGA': {
        const tod = nmeaTimeOfDay(f[0]);
        const lat = nmeaCoord(f[1], f[2], 2);
        const lon = nmeaCoord(f[3], f[4], 3);
        const q = num(f[5]);
        if (!Number.isFinite(tod) || q === undefined) { stats.malformed++; break; }
        const e = epochAt(tod)!;
        e.sources.push('GGA');
        e.ggaQuality = q;
        if (q > 0 && Number.isFinite(lat) && Number.isFinite(lon)) {
          e.lat = lat; e.lon = lon;
          const msl = num(f[8]);
          const sep = num(f[10]);
          if (msl !== undefined) e.alt = msl + (sep ?? 0); // height above ellipsoid = MSL + geoid separation
          e.valid = e.valid ?? true;
          if (e.fixType === undefined) e.fixType = q === 6 ? 1 : 3;
        } else {
          e.valid = false;
        }
        const sv = num(f[6]); if (sv !== undefined) e.numSv = sv;
        const hd = num(f[7]); if (hd !== undefined) e.hdop = hd;
        stats.used++;
        break;
      }
      case 'RMC': {
        const tod = nmeaTimeOfDay(f[0]);
        const d = nmeaDate(f[8]);
        if (!Number.isFinite(tod)) { stats.malformed++; break; }
        if (Number.isFinite(d)) {
          // A dated RMC is authoritative for this epoch's day (no rollover guess needed).
          if (!cur || cur.tod !== tod) { flush(); lastTod = tod; }
          date = d;
        }
        const e = epochAt(tod)!;
        if (Number.isFinite(d)) e.dateAtTod = d;
        e.sources.push('RMC');
        const status = f[1];
        const mode = f[11];
        const ok = status === 'A' && mode !== 'N' && mode !== 'E' && mode !== 'S';
        const lat = nmeaCoord(f[2], f[3], 2);
        const lon = nmeaCoord(f[4], f[5], 3);
        if (ok && Number.isFinite(lat) && Number.isFinite(lon)) {
          if (e.lat === undefined) { e.lat = lat; e.lon = lon; }
          if (e.valid === undefined) e.valid = true;
          const kn = num(f[6]);
          const cog = num(f[7]);
          if (kn !== undefined && cog !== undefined) {
            const v = kn * 0.514444;
            const r = (cog * Math.PI) / 180;
            e.velocityEnu = { x: v * Math.sin(r), y: v * Math.cos(r), z: 0 };
          }
        } else {
          e.valid = false;
        }
        stats.used++;
        break;
      }
      case 'GSA': {
        // NMEA 2.x: 17 fields after the address; 4.1 adds a system id (18).
        if (f.length < 17) { stats.malformed++; break; }
        const mode2 = num(f[1]);
        const g = { fixType: mode2 === 1 ? 0 : mode2 === 2 ? 2 : mode2 === 3 ? 3 : undefined, pdop: num(f[14]), hdop: num(f[15]), vdop: num(f[16]) };
        if (cur) {
          if (g.fixType !== undefined && (cur.fixType === undefined || cur.fixType === 3)) cur.fixType = g.fixType === 3 && cur.ggaQuality === 6 ? 1 : g.fixType;
          if (g.pdop !== undefined) cur.pdop = g.pdop;
          if (cur.hdop === undefined && g.hdop !== undefined) cur.hdop = g.hdop;
          cur.sources.push('GSA');
        } else {
          pendingGsa = g;
        }
        stats.used++;
        break;
      }
      case 'GST': {
        const tod = nmeaTimeOfDay(f[0]);
        const sLat = num(f[5]);
        const sLon = num(f[6]);
        const sAlt = num(f[7]);
        if (!Number.isFinite(tod)) { stats.malformed++; break; }
        const e = epochAt(tod)!;
        e.sources.push('GST');
        // Conservative: the larger of the two horizontal axis sigmas.
        if (sLat !== undefined && sLon !== undefined && sLat > 0 && sLon > 0) e.horizontalAccuracy = Math.max(sLat, sLon);
        if (sAlt !== undefined && sAlt > 0) e.verticalAccuracy = sAlt;
        stats.used++;
        break;
      }
      default:
        stats.ignored++;
    }
  }
  flush();
  return { epochs, stats };
}

// ============================================================
// u-blox UBX
// ============================================================

/** 8-bit Fletcher checksum over class, id, length and payload. */
export function ubxChecksum(buf: Uint8Array, start: number, end: number): [number, number] {
  let a = 0, b = 0;
  for (let i = start; i < end; i++) {
    a = (a + buf[i]!) & 0xff;
    b = (b + a) & 0xff;
  }
  return [a, b];
}

export interface UbxFrame {
  cls: number;
  id: number;
  payload: Uint8Array;
}

/** Message ids handled here. */
export const UBX = {
  NAV_PVT: [0x01, 0x07],
  NAV_STATUS: [0x01, 0x03],
  MON_HW: [0x0a, 0x09],
  MON_RF: [0x0a, 0x38],
} as const;

/**
 * Split a byte stream into checksummed UBX frames. NMEA text interleaved in
 * the same stream is skipped. A bad checksum or an implausible length resyncs
 * on the next 0xB5 0x62 instead of trusting the length field.
 */
export function splitUbx(buf: Uint8Array, stats: ParseStats = newStats(), maxPayload = 8192): UbxFrame[] {
  const out: UbxFrame[] = [];
  let i = 0;
  while (i + 8 <= buf.length) {
    if (buf[i] !== 0xb5 || buf[i + 1] !== 0x62) { i++; continue; }
    const len = buf[i + 4]! | (buf[i + 5]! << 8);
    if (len > maxPayload) { stats.malformed++; i += 2; continue; }
    const end = i + 6 + len;
    if (end + 2 > buf.length) { stats.malformed++; break; } // truncated tail
    stats.total++;
    const [a, b] = ubxChecksum(buf, i + 2, end);
    if (a !== buf[end] || b !== buf[end + 1]) { stats.checksumErrors++; i += 2; continue; }
    out.push({ cls: buf[i + 2]!, id: buf[i + 3]!, payload: buf.subarray(i + 6, end) });
    i = end + 2;
  }
  return out;
}

export interface NavPvt {
  iTOW: number;
  /** UTC Unix ms, or NaN when the receiver did not mark date+time valid. */
  utcMs: number;
  validDate: boolean;
  validTime: boolean;
  fullyResolved: boolean;
  fixType: number;
  gnssFixOK: boolean;
  diffSoln: boolean;
  carrSoln: number;
  numSV: number;
  lat: number;
  lon: number;
  /** Height above ellipsoid, m. */
  height: number;
  hMSL: number;
  hAcc: number;
  vAcc: number;
  velN: number;
  velE: number;
  velD: number;
  pDOP: number;
}

export function decodeNavPvt(p: Uint8Array): NavPvt | null {
  if (p.length < 84) return null; // 84 on protocol < 14, 92 later; fields used here are in the first 84
  const dv = new DataView(p.buffer, p.byteOffset, p.byteLength);
  const valid = p[11]!;
  const flags = p[21]!;
  const year = dv.getUint16(4, true);
  const month = p[6]!, day = p[7]!, hour = p[8]!, min = p[9]!, sec = p[10]!;
  const nano = dv.getInt32(16, true);
  const validDate = (valid & 1) !== 0;
  const validTime = (valid & 2) !== 0;
  let utcMs = NaN;
  if (validDate && validTime && month >= 1 && month <= 12 && day >= 1 && day <= 31 && hour < 24 && min < 60 && sec <= 60) {
    utcMs = Date.UTC(year, month - 1, day, hour, min, sec) + Math.round(nano / 1e6);
  }
  return {
    iTOW: dv.getUint32(0, true),
    utcMs,
    validDate,
    validTime,
    fullyResolved: (valid & 4) !== 0,
    fixType: p[20]!,
    gnssFixOK: (flags & 1) !== 0,
    diffSoln: (flags & 2) !== 0,
    carrSoln: (flags >> 6) & 3,
    numSV: p[23]!,
    lon: dv.getInt32(24, true) * 1e-7,
    lat: dv.getInt32(28, true) * 1e-7,
    height: dv.getInt32(32, true) / 1000,
    hMSL: dv.getInt32(36, true) / 1000,
    hAcc: dv.getUint32(40, true) / 1000,
    vAcc: dv.getUint32(44, true) / 1000,
    velN: dv.getInt32(48, true) / 1000,
    velE: dv.getInt32(52, true) / 1000,
    velD: dv.getInt32(56, true) / 1000,
    pDOP: dv.getUint16(76, true) / 100,
  };
}

export interface NavStatus {
  iTOW: number;
  gpsFix: number;
  gpsFixOk: boolean;
  /** 0 unknown/deactivated, 1 no spoofing indicated, 2 spoofing indicated, 3 multiple indications. */
  spoofDetState: number;
}

export function decodeNavStatus(p: Uint8Array): NavStatus | null {
  if (p.length < 16) return null;
  const dv = new DataView(p.buffer, p.byteOffset, p.byteLength);
  const flags2 = p[7]!;
  return { iTOW: dv.getUint32(0, true), gpsFix: p[4]!, gpsFixOk: (p[5]! & 1) !== 0, spoofDetState: (flags2 >> 3) & 3 };
}

export interface MonJamming {
  /** 0 unknown/disabled, 1 ok, 2 warning, 3 critical. Worst over RF blocks. */
  jammingState: number;
  /** CW jamming indicator 0 (none) .. 255 (strong). Max over RF blocks. */
  jamInd: number;
  agcCnt: number;
}

export function decodeMonHw(p: Uint8Array): MonJamming | null {
  if (p.length < 60) return null;
  const dv = new DataView(p.buffer, p.byteOffset, p.byteLength);
  return { jammingState: (p[22]! >> 2) & 3, jamInd: p[45]!, agcCnt: dv.getUint16(18, true) };
}

/**
 * MON-RF: 4-byte header, then nBlocks blocks of 24 bytes. Some captures (gpsd's
 * "compact" test logs) drop each block's trailing 4 reserved bytes (20-byte
 * blocks); the fields read here are in the first 17 bytes either way.
 */
export function decodeMonRf(p: Uint8Array): MonJamming | null {
  if (p.length < 4) return null;
  const n = p[1]!;
  if (n === 0) return null;
  const size = (p.length - 4) / n;
  if (size !== 24 && size !== 20) return null;
  const dv = new DataView(p.buffer, p.byteOffset, p.byteLength);
  let jammingState = 0, jamInd = 0, agcCnt = 0;
  for (let b = 0; b < n; b++) {
    const o = 4 + size * b;
    jammingState = Math.max(jammingState, p[o + 1]! & 3);
    jamInd = Math.max(jamInd, p[o + 16]!);
    agcCnt = Math.max(agcCnt, dv.getUint16(o + 14, true));
  }
  return { jammingState, jamInd, agcCnt };
}

export interface UbxParseOptions {
  /** Max payload accepted (bytes). Default 8192. */
  maxPayload?: number;
}

/**
 * Parse a UBX byte stream into epochs, one per NAV-PVT. NAV-STATUS is matched
 * to the NAV-PVT with the same iTOW; the latest MON-HW / MON-RF jamming state is
 * carried forward onto each epoch (they are typically 1 Hz or slower).
 *
 * Time: NAV-PVT carries a full UTC date. When the receiver has not marked it
 * valid, the time is extrapolated from the last valid epoch by the iTOW
 * difference, wrapped across the weekly iTOW rollover (counted in
 * stats.rollovers). Epochs before any valid time are dropped.
 */
export function parseUbx(buf: Uint8Array, opts: UbxParseOptions = {}): ParseResult {
  const stats = newStats();
  const frames = splitUbx(buf, stats, opts.maxPayload);
  const epochs: ReceiverEpoch[] = [];
  const statusByTow = new Map<number, NavStatus>();
  let jam: MonJamming | null = null;
  let lastValid: { iTOW: number; utc: number } | null = null;
  let lastTow = NaN;
  const pending: { pvt: NavPvt; epoch: ReceiverEpoch }[] = [];

  for (const fr of frames) {
    const key = (fr.cls << 8) | fr.id;
    if (key === ((UBX.NAV_PVT[0] << 8) | UBX.NAV_PVT[1])) {
      const pvt = decodeNavPvt(fr.payload);
      if (!pvt) { stats.malformed++; continue; }
      stats.used++;
      if (Number.isFinite(lastTow) && pvt.iTOW < lastTow - WEEK_MS / 2) stats.rollovers++;
      lastTow = pvt.iTOW;
      let t = pvt.utcMs;
      if (Number.isFinite(t)) {
        lastValid = { iTOW: pvt.iTOW, utc: t };
      } else if (lastValid) {
        let d = pvt.iTOW - lastValid.iTOW;
        if (d < -WEEK_MS / 2) d += WEEK_MS;
        t = lastValid.utc + d;
      } else {
        continue;
      }
      const epoch: ReceiverEpoch = {
        timestamp: t,
        lat: pvt.lat,
        lon: pvt.lon,
        alt: pvt.height,
        horizontalAccuracy: pvt.hAcc > 0 ? pvt.hAcc : undefined,
        verticalAccuracy: pvt.vAcc > 0 ? pvt.vAcc : undefined,
        accuracySource: pvt.hAcc > 0 ? 'ubx-hacc' : 'none',
        fixType: pvt.fixType,
        valid: pvt.gnssFixOK && pvt.fixType >= 2 && pvt.fixType <= 4,
        numSv: pvt.numSV,
        pdop: pvt.pDOP,
        velocityEnu: { x: pvt.velE, y: pvt.velN, z: -pvt.velD },
        receiver: {
          ...(jam ? { jammingState: jam.jammingState, jamInd: jam.jamInd } : {}),
          carrSoln: pvt.carrSoln,
          numSv: pvt.numSV,
        },
        sources: ['NAV-PVT'],
      };
      const st = statusByTow.get(pvt.iTOW);
      if (st) { epoch.receiver = { ...epoch.receiver, spoofDetState: st.spoofDetState }; epoch.sources.push('NAV-STATUS'); statusByTow.delete(pvt.iTOW); }
      else pending.push({ pvt, epoch });
      if (pending.length > 4) pending.shift();
      epochs.push(epoch);
    } else if (key === ((UBX.NAV_STATUS[0] << 8) | UBX.NAV_STATUS[1])) {
      const st = decodeNavStatus(fr.payload);
      if (!st) { stats.malformed++; continue; }
      stats.used++;
      const i = pending.findIndex(x => x.pvt.iTOW === st.iTOW);
      if (i >= 0) {
        const e = pending[i]!.epoch;
        e.receiver = { ...e.receiver, spoofDetState: st.spoofDetState };
        e.sources.push('NAV-STATUS');
        pending.splice(i, 1);
      } else {
        statusByTow.set(st.iTOW, st);
        if (statusByTow.size > 8) statusByTow.delete(statusByTow.keys().next().value!);
      }
    } else if (key === ((UBX.MON_HW[0] << 8) | UBX.MON_HW[1]) || key === ((UBX.MON_RF[0] << 8) | UBX.MON_RF[1])) {
      const j = fr.id === UBX.MON_HW[1] ? decodeMonHw(fr.payload) : decodeMonRf(fr.payload);
      if (!j) { stats.malformed++; continue; }
      stats.used++;
      jam = j;
    } else {
      stats.ignored++;
    }
  }
  return { epochs, stats };
}

// ============================================================
// Android GnssLogger "Fix" rows
// ============================================================

/** Column names used by older GnssLogger versions (v1.4: "Latitude", "(UTC)TimeInMs", ...). */
const GNSSLOGGER_ALIASES: Readonly<Record<string, readonly string[]>> = {
  LatitudeDegrees: ['Latitude'],
  LongitudeDegrees: ['Longitude'],
  AltitudeMeters: ['Altitude'],
  SpeedMps: ['Speed'],
  AccuracyMeters: ['Accuracy'],
  BearingDegrees: ['Bearing'],
  UnixTimeMillis: ['(UTC)TimeInMs', 'TimeInMs'],
};

/**
 * Parse GnssLogger text: lines starting with "Fix,". Column positions come
 * from the "# Fix,..." header when present (they changed between app
 * versions); otherwise the v2/v3 order is assumed. Only provider "GPS" (or
 * "gps") rows are used unless `providers` says otherwise: FLP / NLP fixes are
 * already fused with Wi-Fi / cell and are not raw GNSS.
 */
export function parseGnssLoggerFixes(text: string, opts: { providers?: readonly string[] } = {}): ParseResult {
  const stats = newStats();
  const epochs: ReceiverEpoch[] = [];
  const providers = new Set((opts.providers ?? ['GPS']).map(p => p.toUpperCase()));
  let cols: string[] = ['Fix', 'Provider', 'LatitudeDegrees', 'LongitudeDegrees', 'AltitudeMeters', 'SpeedMps', 'AccuracyMeters', 'BearingDegrees', 'UnixTimeMillis', 'SpeedAccuracyMps', 'BearingAccuracyDegrees', 'elapsedRealtimeNanos', 'VerticalAccuracyMeters'];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('#')) {
      const h = line.replace(/^#\s*/, '');
      if (h.startsWith('Fix,')) cols = h.split(',').map(c => c.trim());
      continue;
    }
    if (!line.startsWith('Fix,')) continue;
    stats.total++;
    const f = line.split(',');
    const get = (name: string) => {
      for (const alias of [name, ...(GNSSLOGGER_ALIASES[name] ?? [])]) {
        const i = cols.findIndex(c => c.toLowerCase() === alias.toLowerCase());
        if (i >= 0) return f[i];
      }
      return undefined;
    };
    const provider = (get('Provider') ?? '').toUpperCase();
    if (!providers.has(provider)) { stats.ignored++; continue; }
    const lat = num(get('LatitudeDegrees'));
    const lon = num(get('LongitudeDegrees'));
    const t = num(get('UnixTimeMillis'));
    const acc = num(get('AccuracyMeters'));
    if (lat === undefined || lon === undefined || t === undefined || Math.abs(lat) > 90 || Math.abs(lon) > 180 || t <= 0) {
      stats.malformed++;
      continue;
    }
    const vacc = num(get('VerticalAccuracyMeters'));
    const speed = num(get('SpeedMps'));
    const bearing = num(get('BearingDegrees'));
    const mock = get('MockLocation');
    epochs.push({
      timestamp: t,
      lat,
      lon,
      alt: num(get('AltitudeMeters')),
      horizontalAccuracy: acc !== undefined && acc > 0 ? acc * ANDROID_68_TO_SIGMA : undefined,
      // Android vertical accuracy is also a 68% value; 1-D 68% ~ 1 sigma.
      verticalAccuracy: vacc !== undefined && vacc > 0 ? vacc : undefined,
      accuracySource: acc !== undefined && acc > 0 ? 'android-68' : 'none',
      valid: true,
      velocityEnu: speed !== undefined && bearing !== undefined
        ? { x: speed * Math.sin((bearing * Math.PI) / 180), y: speed * Math.cos((bearing * Math.PI) / 180), z: 0 }
        : undefined,
      receiver: mock !== undefined && /^(1|true)$/i.test(mock) ? { mockLocation: true } : undefined,
      sources: ['Fix'],
    });
    stats.used++;
  }
  epochs.sort((a, b) => a.timestamp - b.timestamp);
  return { epochs, stats };
}

/** Sniff a log's format from its first bytes. */
export function detectLogFormat(buf: Uint8Array): 'ubx' | 'nmea' | 'gnsslogger' | 'unknown' {
  const head = buf.subarray(0, Math.min(buf.length, 65536));
  for (let i = 0; i + 1 < head.length; i++) if (head[i] === 0xb5 && head[i + 1] === 0x62) return 'ubx';
  const s = Buffer.from(head).toString('latin1');
  if (/^#?\s*Fix,/m.test(s)) return 'gnsslogger';
  if (/\$[A-Z]{2}(GGA|RMC),/.test(s)) return 'nmea';
  return 'unknown';
}

/**
 * Parse any supported log. Receivers often interleave UBX and NMEA in one
 * stream, so when UBX sync bytes are present both parsers run and the one
 * that yields more epochs wins.
 */
export function parseGnssLog(buf: Uint8Array, nmea: NmeaParseOptions = {}): ParseResult & { format: string } {
  const format = detectLogFormat(buf);
  const text = Buffer.from(buf).toString('latin1');
  if (format === 'gnsslogger') return { ...parseGnssLoggerFixes(text), format };
  const n = parseNmea(text, nmea);
  if (format !== 'ubx') return { ...n, format: 'nmea' };
  const u = parseUbx(buf);
  return u.epochs.length >= n.epochs.length ? { ...u, format: 'ubx' } : { ...n, format: 'nmea' };
}
