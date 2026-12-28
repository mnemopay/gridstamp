/**
 * Replay harness: feed a recorded receiver log through Positioning and measure
 * it against ground truth.
 *
 *   - error of the raw fixes and of the fused estimate vs truth (horizontal)
 *   - 95%-radius coverage: how often truth lies inside the reported radius
 *   - calibration of the receiver's own accuracy (normalised error)
 *   - integrity timeline (status transitions) and false alarms on a clean log
 *   - optional synthetic spoofing applied to the REAL fixes (jump or slow
 *     drift), with detection latency and the offset reached at detection
 *
 * Odometry: a real log has no wheel odometry, so when asked the harness makes
 * one from the ground-truth velocity plus white noise. That models an honest,
 * unbiased odometer; real odometry also has scale and heading bias, so treat
 * drift-detection numbers from it as optimistic. The receiver's own Doppler
 * velocity is never used as odometry: a spoofer controls it too.
 */
import type { Vec3 } from '../types/index.js';
import { LocalFrame, type Geodetic } from './geodesy.js';
import { Positioning, type PositioningOptions, type IntegrityStatus, type IntegrityFlag, type GnssFix } from './positioning.js';
import { epochToFix, type ReceiverEpoch, type EpochToFixOptions } from './gnss-logs.js';

export interface TruthSample {
  /** Unix ms, same time scale as the fixes (apply leap seconds before, or use truthOffsetMs). */
  readonly t: number;
  readonly lat: number;
  readonly lon: number;
  readonly alt?: number;
  /** ENU velocity (m/s), if the truth source has it. Otherwise it is differentiated. */
  readonly vel?: Vec3;
}

export type SpoofInjection =
  | { readonly kind: 'jump'; readonly startMs: number; readonly offset: Vec3 }
  | { readonly kind: 'drift'; readonly startMs: number; readonly rateMps: number; readonly direction?: { x: number; y: number } };

export interface ReplayOptions {
  readonly positioning?: PositioningOptions;
  readonly fix?: EpochToFixOptions;
  readonly truth?: readonly TruthSample[];
  /** Added to a fix timestamp before looking up truth. Default 0. */
  readonly truthOffsetMs?: number;
  /** Max gap (ms) between truth samples to interpolate across. Default 2000. */
  readonly truthMaxGapMs?: number;
  /** Synthetic odometry from truth velocity. Needs `truth`. */
  readonly odometry?: { readonly sigma: number; readonly rateHz: number; readonly seed?: number };
  /** Synthetic spoofing applied to the real fixes. `startMs` is relative to the first fix. */
  readonly spoof?: SpoofInjection;
  /** Skip the first N ms of fixes in the error / coverage statistics (filter warm-up). Default 10000. */
  readonly warmupMs?: number;
  /** Keep the per-epoch trace (memory: ~100 B per epoch). Default false. */
  readonly keepTrace?: boolean;
}

export interface ErrorStats {
  readonly n: number;
  readonly rms: number;
  readonly median: number;
  readonly p95: number;
  readonly max: number;
}

export interface TraceRow {
  readonly t: number;
  readonly rawErr: number | null;
  readonly fusedErr: number | null;
  readonly r95: number;
  readonly sigma: number;
  readonly status: IntegrityStatus;
  readonly accepted: boolean;
  readonly flags: readonly IntegrityFlag[];
}

export interface ReplayReport {
  readonly epochs: number;
  readonly fixesUsed: number;
  readonly fixesSkipped: number;
  readonly durationS: number;
  readonly truthMatched: number;
  readonly raw: ErrorStats | null;
  readonly fused: ErrorStats | null;
  /** Fraction of fixes (after warm-up, with truth) where truth is inside the fused 95% radius. */
  readonly coverage95: number | null;
  /** Fraction where truth is inside 2.4477 x the receiver's (scaled) sigma. 0.95 = well calibrated. */
  readonly rawCoverage95: number | null;
  /**
   * Scale that would make the receiver's accuracy honest: sqrt(mean(err^2 / sigma^2) / 2).
   * > 1 means the receiver is optimistic.
   */
  readonly suggestedAccuracyScale: number | null;
  readonly accepted: number;
  readonly excluded: number;
  readonly flagCounts: Readonly<Record<string, number>>;
  /** Status transitions, in order. */
  readonly timeline: readonly { t: number; status: IntegrityStatus; flags: readonly IntegrityFlag[] }[];
  /** Before the spoof starts (whole log if none): how many times status went to 'suspect', and the suspect fraction. */
  readonly falseAlarms: {
    readonly transitions: number;
    readonly suspectFraction: number;
    readonly epochs: number;
    /**
     * Of `transitions`, how many happened while the raw fix really was off by
     * more than the 99.9% bound of its own reported accuracy (sqrt(13.82) sigma)
     * vs truth: the receiver was wrong, so the alarm was warranted. Only counted
     * when truth is available at that epoch.
     */
    readonly justified: number;
  };
  readonly detection: null | {
    readonly detected: boolean;
    readonly latencyS: number | null;
    readonly offsetAtDetectionM: number | null;
    readonly firstFlags: readonly IntegrityFlag[];
    /** Worst fused error vs truth after the spoof starts (how far the estimate was dragged). */
    readonly maxFusedErrAfterM: number | null;
    /** Fraction of spoofed epochs reported 'suspect' (1 = flagged the whole time). */
    readonly suspectFractionAfter: number;
    /** Status at the last epoch. */
    readonly endStatus: IntegrityStatus | null;
  };
  readonly trace?: readonly TraceRow[];
}

function stats(xs: number[]): ErrorStats | null {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const q = (p: number) => s[Math.min(s.length - 1, Math.floor(p * (s.length - 1) + 0.5))]!;
  return {
    n: s.length,
    rms: Math.sqrt(s.reduce((a, b) => a + b * b, 0) / s.length),
    median: q(0.5),
    p95: q(0.95),
    max: s[s.length - 1]!,
  };
}

/** mulberry32 + Box-Muller, seeded so replays are repeatable. */
function gaussian(seed: number): () => number {
  let a = seed >>> 0;
  const r = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return () => {
    let u = 0;
    while (u === 0) u = r();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * r());
  };
}

/** Ground truth in ENU with time interpolation. */
export class TruthTrack {
  private readonly t: Float64Array;
  private readonly p: Float64Array; // x,y,z interleaved
  private readonly v: Float64Array;

  constructor(samples: readonly TruthSample[], readonly frame: LocalFrame, private readonly maxGapMs = 2000) {
    const s = [...samples].sort((a, b) => a.t - b.t);
    const n = s.length;
    this.t = new Float64Array(n);
    this.p = new Float64Array(n * 3);
    this.v = new Float64Array(n * 3);
    for (let i = 0; i < n; i++) {
      const e = frame.toEnu({ lat: s[i]!.lat, lon: s[i]!.lon, alt: s[i]!.alt ?? frame.origin.alt });
      this.t[i] = s[i]!.t;
      this.p[i * 3] = e.x; this.p[i * 3 + 1] = e.y; this.p[i * 3 + 2] = e.z;
    }
    for (let i = 0; i < n; i++) {
      const given = s[i]!.vel;
      if (given) { this.v[i * 3] = given.x; this.v[i * 3 + 1] = given.y; this.v[i * 3 + 2] = given.z; continue; }
      const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1);
      const dt = (this.t[b]! - this.t[a]!) / 1000;
      if (dt > 0) for (let k = 0; k < 3; k++) this.v[i * 3 + k] = (this.p[b * 3 + k]! - this.p[a * 3 + k]!) / dt;
    }
  }

  get length(): number { return this.t.length; }
  get start(): number { return this.t[0] ?? NaN; }
  get end(): number { return this.t[this.t.length - 1] ?? NaN; }

  /** Interpolated {pos, vel} at time t, or null outside the track or across a gap. */
  at(t: number): { pos: Vec3; vel: Vec3 } | null {
    const n = this.t.length;
    if (n === 0 || t < this.t[0]! || t > this.t[n - 1]!) return null;
    let lo = 0, hi = n - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (this.t[m]! <= t) lo = m; else hi = m; }
    const t0 = this.t[lo]!, t1 = this.t[hi]!;
    if (t1 - t0 > this.maxGapMs) return null;
    const w = t1 > t0 ? (t - t0) / (t1 - t0) : 0;
    const L = (arr: Float64Array, k: number) => arr[lo * 3 + k]! + w * (arr[hi * 3 + k]! - arr[lo * 3 + k]!);
    return { pos: { x: L(this.p, 0), y: L(this.p, 1), z: L(this.p, 2) }, vel: { x: L(this.v, 0), y: L(this.v, 1), z: L(this.v, 2) } };
  }
}

/**
 * UrbanNav ground truth (NovAtel SPAN-CPT, Inertial Explorer post-processed):
 * whitespace columns UTCTime(Unix s) Week GPSTime Lat(D M S) Lon(D M S) H-Ell ...
 * Header and malformed lines are skipped. Velocity is in the body frame there,
 * so it is not used (TruthTrack differentiates positions instead).
 */
export function parseUrbanNavTruth(text: string): TruthSample[] {
  const out: TruthSample[] = [];
  for (const line of text.split(/\r?\n/)) {
    const c = line.trim().split(/\s+/);
    if (c.length < 10) continue;
    const t = Number(c[0]);
    const dms = (d: string, m: string, s: string) => {
      const dd = Number(d), mm = Number(m), ss = Number(s);
      if (![dd, mm, ss].every(Number.isFinite)) return NaN;
      const sign = d.startsWith('-') ? -1 : 1;
      return sign * (Math.abs(dd) + mm / 60 + ss / 3600);
    };
    const lat = dms(c[3]!, c[4]!, c[5]!);
    const lon = dms(c[6]!, c[7]!, c[8]!);
    const h = Number(c[9]);
    if (!Number.isFinite(t) || !Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) continue;
    out.push({ t: Math.round(t * 1000), lat, lon, alt: Number.isFinite(h) ? h : undefined });
  }
  return out;
}

/** Use already-parsed reference-receiver epochs (e.g. a SPAN GGA log) as truth. */
export function truthFromEpochs(epochs: readonly ReceiverEpoch[]): TruthSample[] {
  return epochs.filter(e => e.valid).map(e => ({ t: e.timestamp, lat: e.lat, lon: e.lon, alt: e.alt }));
}

function spoofOffset(s: SpoofInjection, rel: number): Vec3 {
  if (rel < s.startMs) return { x: 0, y: 0, z: 0 };
  if (s.kind === 'jump') return s.offset;
  const d = s.direction ?? { x: 0, y: 1 };
  const norm = Math.hypot(d.x, d.y) || 1;
  const m = s.rateMps * (rel - s.startMs) / 1000;
  return { x: (m * d.x) / norm, y: (m * d.y) / norm, z: 0 };
}

/**
 * Replay epochs through a fresh Positioning engine. Epochs must be in time
 * order (the parsers return them that way).
 */
export function replay(epochs: readonly ReceiverEpoch[], opts: ReplayOptions = {}): ReplayReport {
  const fixes: GnssFix[] = [];
  let skipped = 0;
  for (const e of epochs) {
    const f = epochToFix(e, opts.fix);
    if (f) fixes.push(f); else skipped++;
  }
  const first = fixes[0];
  const origin: Geodetic | undefined = opts.positioning?.origin ?? (first ? { lat: first.lat, lon: first.lon, alt: first.alt ?? 0 } : undefined);
  const frame = origin ? new LocalFrame(origin) : null;
  const eng = new Positioning({ ...opts.positioning, origin });
  const truth = opts.truth && frame ? new TruthTrack(opts.truth, frame, opts.truthMaxGapMs) : null;
  const toff = opts.truthOffsetMs ?? 0;
  const warm = opts.warmupMs ?? 10_000;
  const noise = gaussian(opts.odometry?.seed ?? 1);
  const odoStep = opts.odometry ? 1000 / opts.odometry.rateHz : 0;

  const rawErr: number[] = [];
  const fusedErr: number[] = [];
  const norm2: number[] = [];
  let inside = 0, rawInside = 0, covN = 0;
  let accepted = 0, excluded = 0, truthMatched = 0;
  const flagCounts: Record<string, number> = {};
  const timeline: { t: number; status: IntegrityStatus; flags: readonly IntegrityFlag[] }[] = [];
  const trace: TraceRow[] = [];
  let prevStatus: IntegrityStatus | null = null;
  let preTransitions = 0, preSuspect = 0, preEpochs = 0, postEpochs = 0, postSuspect = 0, justified = 0;
  let detectT: number | null = null;
  let detectFlags: readonly IntegrityFlag[] = [];
  let maxAfter: number | null = null;
  let lastOdoT = -Infinity;
  const t0 = first?.timestamp ?? 0;

  for (const fix0 of fixes) {
    const rel = fix0.timestamp - t0;
    const truthNow = truth?.at(fix0.timestamp + toff) ?? null;

    // Synthetic odometry from truth, continuously from the previous one to this
    // fix (a real odometer keeps running through GNSS gaps).
    if (truth && opts.odometry && eng.initialized) {
      let t = Number.isFinite(lastOdoT) ? lastOdoT + odoStep : fix0.timestamp - 1000;
      for (; t <= fix0.timestamp; t += odoStep) {
        const tr = truth.at(t + toff);
        if (!tr) continue;
        const s = opts.odometry.sigma;
        eng.addOdometry({ timestamp: t, velocity: { x: tr.vel.x + s * noise(), y: tr.vel.y + s * noise(), z: tr.vel.z + s * noise() }, sigma: s });
        lastOdoT = t;
      }
    }

    // Synthetic spoofing applied to the real fix.
    let fix = fix0;
    let spoofMag = 0;
    if (opts.spoof && frame) {
      const off = spoofOffset(opts.spoof, rel);
      spoofMag = Math.hypot(off.x, off.y);
      if (spoofMag > 0 || off.z !== 0) {
        const e = frame.toEnu({ lat: fix0.lat, lon: fix0.lon, alt: fix0.alt ?? frame.origin.alt });
        const g = frame.toGeodetic({ x: e.x + off.x, y: e.y + off.y, z: e.z + off.z });
        fix = { ...fix0, lat: g.lat, lon: g.lon, alt: fix0.alt === undefined ? undefined : g.alt };
      }
    }

    const a = eng.addGnssFix(fix);
    if (a.accepted) accepted++;
    for (const f of a.flags) flagCounts[f] = (flagCounts[f] ?? 0) + 1;
    if (a.flags.includes('gnss-fix-excluded')) excluded++;
    const est = eng.estimate(fix.timestamp)!;
    const status = est.integrity.status;
    if (status !== prevStatus) timeline.push({ t: fix.timestamp, status, flags: est.integrity.flags });

    const spoofing = opts.spoof !== undefined && rel >= opts.spoof.startMs;
    if (!spoofing) {
      preEpochs++;
      if (status === 'suspect') preSuspect++;
      if (status === 'suspect' && prevStatus !== 'suspect') {
        preTransitions++;
        if (truthNow && frame) {
          const fe0 = frame.toEnu({ lat: fix0.lat, lon: fix0.lon, alt: fix0.alt ?? frame.origin.alt });
          if (Math.hypot(fe0.x - truthNow.pos.x, fe0.y - truthNow.pos.y) > Math.sqrt(13.816) * fix0.horizontalAccuracy) justified++;
        }
      }
    } else {
      postEpochs++;
      if (status === 'suspect') postSuspect++;
      if (detectT === null && status === 'suspect') {
        detectT = rel - opts.spoof!.startMs;
        detectFlags = est.integrity.flags;
      }
    }
    prevStatus = status;

    let re: number | null = null, fe: number | null = null;
    if (truthNow && frame) {
      truthMatched++;
      const fe0 = frame.toEnu({ lat: fix0.lat, lon: fix0.lon, alt: fix0.alt ?? frame.origin.alt });
      re = Math.hypot(fe0.x - truthNow.pos.x, fe0.y - truthNow.pos.y);
      fe = Math.hypot(est.enu.x - truthNow.pos.x, est.enu.y - truthNow.pos.y);
      if (spoofing) maxAfter = Math.max(maxAfter ?? 0, fe);
      if (rel >= warm && !spoofing) {
        rawErr.push(re);
        fusedErr.push(fe);
        covN++;
        if (fe <= est.accuracy.horizontal95) inside++;
        if (re <= 2.4477 * fix0.horizontalAccuracy) rawInside++;
        norm2.push((re * re) / (fix0.horizontalAccuracy * fix0.horizontalAccuracy));
      }
    }
    if (opts.keepTrace) {
      trace.push({ t: fix.timestamp, rawErr: re, fusedErr: fe, r95: est.accuracy.horizontal95, sigma: fix.horizontalAccuracy, status, accepted: a.accepted, flags: a.flags });
    }
    void spoofMag;
  }

  const last = fixes[fixes.length - 1];
  const meanNorm2 = norm2.length ? norm2.reduce((x, y) => x + y, 0) / norm2.length : NaN;
  let detection: ReplayReport['detection'] = null;
  if (opts.spoof) {
    const off = detectT !== null ? spoofOffset(opts.spoof, opts.spoof.startMs + detectT) : null;
    detection = {
      detected: detectT !== null,
      latencyS: detectT !== null ? detectT / 1000 : null,
      offsetAtDetectionM: off ? Math.hypot(off.x, off.y) : null,
      firstFlags: detectFlags,
      maxFusedErrAfterM: maxAfter,
      suspectFractionAfter: postEpochs ? postSuspect / postEpochs : 0,
      endStatus: prevStatus,
    };
  }
  return {
    epochs: epochs.length,
    fixesUsed: fixes.length,
    fixesSkipped: skipped,
    durationS: first && last ? (last.timestamp - first.timestamp) / 1000 : 0,
    truthMatched,
    raw: stats(rawErr),
    fused: stats(fusedErr),
    coverage95: covN ? inside / covN : null,
    rawCoverage95: covN ? rawInside / covN : null,
    suggestedAccuracyScale: Number.isFinite(meanNorm2) ? Math.sqrt(meanNorm2 / 2) : null,
    accepted,
    excluded,
    flagCounts,
    timeline,
    falseAlarms: { transitions: preTransitions, suspectFraction: preEpochs ? preSuspect / preEpochs : 0, epochs: preEpochs, justified },
    detection,
    ...(opts.keepTrace ? { trace } : {}),
  };
}
