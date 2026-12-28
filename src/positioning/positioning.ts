/**
 * Positioning — "where am I", with honest uncertainty and integrity flags.
 *
 * Fuses:
 *  - GNSS fixes (WGS84 + reported accuracy), screened twice before use:
 *      1. the existing kinematic gate, LocationSpoofDetector (src/antispoofing/),
 *         on the raw fix stream: teleport, impossible acceleration, static
 *         pull-off jump, fix time running backwards;
 *      2. a Kalman innovation gate: a fix whose distance from the prediction is
 *         implausible given BOTH the filter's own uncertainty and the fix's
 *         reported accuracy (chi-square, 99.9% by default) is rejected.
 *  - Odometry / IMU-derived velocity in ENU (dead reckoning between fixes).
 *  - Local anchor fixes (UWB, visual landmark, surveyed beacon) given in ENU or
 *    WGS84 with their own sigma. They go through the innovation gate only.
 *
 * Output (`estimate()`): position in ENU and WGS84, velocity, per-axis variance,
 * 95% horizontal radius / vertical bound, and an integrity verdict
 * (`nominal` | `degraded` | `suspect` | `unavailable`) with reasons.
 *
 * What this does NOT do: make GNSS hardware more accurate, see the RF signal
 * (C/N0, AGC, multi-constellation checks need receiver data), or detect a slow
 * spoofing drift that stays inside the noise when there is no independent
 * sensor (odometry, visual proof) to contradict it. See docs/GPS-DESIGN.md.
 */
import type { Vec3, ThreatDetection } from '../types/index.js';
import { LocationSpoofDetector } from '../antispoofing/detector.js';
import { ConstantVelocityKalman, CHI2_999, CHI2_99999, type MeasurementSigma } from './kalman.js';
import { LocalFrame, assertGeodetic, type Geodetic } from './geodesy.js';

// ============================================================
// TYPES
// ============================================================

/** A GNSS receiver fix. */
export interface GnssFix {
  /** Fix time, Unix ms (receiver time of the solution). */
  readonly timestamp: number;
  readonly lat: number;
  readonly lon: number;
  /** Height above the WGS84 ellipsoid (m). Omit if unknown. */
  readonly alt?: number;
  /** 1-sigma horizontal accuracy (m) as reported by the receiver. Required: no accuracy, no fusion. */
  readonly horizontalAccuracy: number;
  /** 1-sigma vertical accuracy (m). Defaults to 1.5 x horizontal. */
  readonly verticalAccuracy?: number;
  /** Optional id, echoed into threat reports. */
  readonly id?: string;
  /** Optional receiver-side integrity indicators (u-blox / Android), passed through from the log. */
  readonly receiver?: ReceiverIntegrity;
}

/**
 * What the receiver itself says about the signal. These are RF-level checks
 * (signal power, AGC, multi-source consistency) that a solution-level filter
 * cannot do, so they are taken as given. All fields optional.
 */
export interface ReceiverIntegrity {
  /** u-blox NAV-STATUS spoofDetState: 0 unknown/off, 1 none indicated, 2 spoofing indicated, 3 multiple indications. */
  readonly spoofDetState?: number;
  /** u-blox MON-HW / MON-RF jammingState: 0 unknown/off, 1 ok, 2 warning, 3 critical. */
  readonly jammingState?: number;
  /** u-blox CW jamming indicator, 0 (none) .. 255 (strong). Informational. */
  readonly jamInd?: number;
  /** u-blox carrier solution: 0 none, 1 RTK float, 2 RTK fixed. Informational. */
  readonly carrSoln?: number;
  readonly numSv?: number;
  /** Android Location.isMock / GnssLogger MockLocation: the fix came from a mock provider. */
  readonly mockLocation?: boolean;
}

/** Velocity from wheel odometry / visual odometry / IMU integration, rotated into ENU. */
export interface OdometryReading {
  readonly timestamp: number;
  /** ENU velocity, m/s (x = east, y = north, z = up). */
  readonly velocity: Vec3;
  /** 1-sigma velocity noise per axis (m/s). Default 0.1. */
  readonly sigma?: number;
}

/** Position from a local source: UWB, surveyed beacon, visual landmark match. */
export interface AnchorFix {
  readonly timestamp: number;
  readonly source: 'uwb' | 'ble' | 'wifi' | 'visual-anchor' | 'landmark' | 'cell' | 'other';
  /** Position in the engine's ENU frame, or as WGS84. One is required. */
  readonly enu?: Vec3;
  readonly geodetic?: Geodetic;
  /** 1-sigma accuracy (m), horizontal. */
  readonly accuracy: number;
  /** 1-sigma vertical accuracy (m). If absent the anchor is horizontal-only. */
  readonly verticalAccuracy?: number;
}

export type IntegrityStatus = 'nominal' | 'degraded' | 'suspect' | 'unavailable';

export type IntegrityFlag =
  | 'not-initialized'
  | 'gnss-fix-excluded'         // one fix outside the exclusion gate; dropped, no alarm (normal at ~0.1%)
  | 'gnss-innovation-outlier'   // alarm: fix far outside the prediction, or repeated exclusions (jump)
  | 'gnss-kinematic-spoof'      // LocationSpoofDetector raised a threat on the raw fix stream
  | 'gnss-odometry-drift'       // GNSS innovations biased vs odometry over a window (slow pull-off)
  | 'gnss-time-regression'      // fix older than the filter state
  | 'gnss-accuracy-poor'        // receiver-reported accuracy worse than threshold
  | 'gnss-stale'                // no accepted GNSS fix within gnssStaleMs
  | 'dead-reckoning'            // propagating on odometry only
  | 'anchor-outlier'            // a local anchor fix failed the gate
  | 'reacquired'                // filter was re-initialised on a consistent new fix cluster
  | 'receiver-spoofing'         // the receiver reported spoofing (spoofDetState >= 2) or a mock location
  | 'receiver-jamming';         // the receiver reported jamming (jammingState warning/critical)

export interface MeasurementAssessment {
  /** True if the measurement updated the filter. */
  readonly accepted: boolean;
  readonly flags: readonly IntegrityFlag[];
  /** Kinematic threats from LocationSpoofDetector (GNSS only). */
  readonly threats: readonly ThreatDetection[];
  /** Normalised innovation squared vs the prediction (undefined on initialisation). */
  readonly nis?: number;
  /** Gate the NIS was compared to. */
  readonly gate?: number;
  /** Distance (m) from the predicted position, horizontal. */
  readonly horizontalInnovation?: number;
}

export interface PositionEstimate {
  readonly timestamp: number;
  readonly enu: Vec3;
  readonly wgs84: Required<Geodetic>;
  readonly velocityEnu: Vec3;
  readonly speed: number;
  /** Per-axis 1-sigma position (m). */
  readonly sigma: Vec3;
  readonly accuracy: {
    /** Radius (m) containing the true horizontal position with ~95% probability (conservative: uses the larger axis). */
    readonly horizontal95: number;
    /** 50% circular error probable (m), approximate. */
    readonly cep50: number;
    /** +/- bound (m) on height with ~95% probability. */
    readonly vertical95: number;
  };
  readonly integrity: {
    readonly status: IntegrityStatus;
    readonly flags: readonly IntegrityFlag[];
    /** Recent kinematic threats (most recent last, capped). */
    readonly threats: readonly ThreatDetection[];
  };
  readonly sources: {
    readonly lastGnssAcceptedAt: number | null;
    readonly lastOdometryAt: number | null;
    readonly lastAnchorAt: number | null;
    readonly gnssAccepted: number;
    readonly gnssRejected: number;
  };
}

export interface PositioningOptions {
  /** ENU origin. Default: the first GNSS fix (or first geodetic anchor). */
  readonly origin?: Geodetic;
  /** Platform max speed (m/s) for the kinematic gate. Default 50. */
  readonly maxSpeedMps?: number;
  /** Max acceleration (m/s^2) for the kinematic gate. Default 30. */
  readonly maxAccelMps2?: number;
  /** Unmodelled acceleration 1-sigma (m/s^2). Default horizontal 1.5, vertical 0.5. */
  readonly accelNoise?: { horizontal: number; vertical: number };
  /**
   * Exclusion gate for GNSS fixes (chi-square, 3 dof): a fix above it is not
   * fused. Default 16.27 (99.9%), i.e. ~1 in 1000 honest fixes is dropped.
   */
  readonly gnssGate?: number;
  /**
   * Alarm gate (3 dof): a fix above it latches 'suspect'. Default 25.90
   * (99.999%). Exclusion and alarm are split as in RAIM fault detection and
   * exclusion: dropping an odd fix is cheap, calling "spoofed" must be rare.
   */
  readonly gnssAlarmGate?: number;
  /** Two or more exclusions within this window (ms) also raise the alarm. Default 10000. */
  readonly alarmWindowMs?: number;
  /** Chi-square gate for anchors. Default 99.9% for the dof used. */
  readonly anchorGate?: number;
  /** A fix with horizontalAccuracy above this is flagged 'gnss-accuracy-poor' (still fused). Default 20 m. */
  readonly poorAccuracyMeters?: number;
  /** No accepted GNSS fix for this long -> 'gnss-stale'. Default 5000 ms. */
  readonly gnssStaleMs?: number;
  /** Odometry counts as fresh for this long. Default 2000 ms. */
  readonly odometryFreshMs?: number;
  /**
   * After this many consecutive rejected fixes that agree with each other, and
   * with no fresh odometry to contradict them, re-initialise on them (flag
   * 'reacquired'). With fresh odometry the engine never re-initialises on its
   * own: a persistent GNSS/odometry disagreement stays 'suspect'. Default 5.
   */
  readonly reacquireAfter?: number;
  /** How many consecutive accepted fixes clear a 'suspect' latch. Default 3. */
  readonly clearSuspectAfter?: number;
  /**
   * Window (accepted fixes, odometry fresh) for the GNSS-vs-odometry drift test:
   * mean horizontal innovation over the window vs its expected spread. Catches
   * slow pull-off spoofing the single-fix gate lets through. 0 disables. Default 20.
   */
  readonly driftWindow?: number;
  /**
   * Chi-square (2 dof) threshold for the drift test. Default 13.82 (99.9%):
   * with the correlated-error term in the denominator this gave 0 unjustified
   * alarms on the F9P / Pixel 4 / F9K real-log replays (slice 1 used 23.03 with a
   * white-noise model).
   */
  readonly driftGate?: number;
  /**
   * What to do with a fix the receiver itself marks as spoofed (or mock):
   * 'reject' (default) does not fuse it; 'flag' fuses it. Both latch 'suspect'
   * while the receiver keeps reporting it.
   */
  readonly receiverSpoofPolicy?: 'reject' | 'flag';
  /**
   * Time-correlated share of GNSS error (multipath, atmosphere), as a fraction
   * of the reported 1-sigma: sigma_c = factor x horizontalAccuracy. Averaging
   * fixes cannot remove it, so it is added to the reported uncertainty, the
   * innovation gates and the variance of the drift-test mean. 0 = white-noise
   * model (slice 1). Default 0.7, calibrated on real logs (UrbanNav, Google
   * MTV): see docs/GPS-DESIGN.md 5.1.
   */
  readonly gnssCorrelatedFactor?: number;
  /**
   * After an alarm while odometry is fresh (jump, critical kinematic threat or
   * drift), stop fusing GNSS and dead-reckon until a fix agrees with the
   * estimate again under the gate as it was when the alarm fired (the growth of
   * the dead-reckoning variance does not count). Without this, a persistent
   * spoof is let back in once the variance has grown enough. Default true.
   */
  readonly holdOnConflict?: boolean;
}

// ============================================================
// ENGINE
// ============================================================

const SQRT_CHI2_2DOF_95 = Math.sqrt(5.991); // 2.4477
const CEP50_FACTOR = 1.1774;

/** Integrity flags that latch the 'suspect' status until GNSS agrees again. */
const SUSPECT_FLAGS: readonly IntegrityFlag[] = [
  'gnss-innovation-outlier',
  'gnss-kinematic-spoof',
  'gnss-odometry-drift',
  'gnss-time-regression',
  'reacquired',
  'receiver-spoofing',
];

export class Positioning {
  private readonly kf: ConstantVelocityKalman;
  private readonly spoof: LocationSpoofDetector;
  private frame: LocalFrame | null;
  private readonly opts: Required<Omit<PositioningOptions, 'origin' | 'accelNoise'>>;

  private lastGnssAcceptedAt: number | null = null;
  private lastOdometryAt: number | null = null;
  private lastAnchorAt: number | null = null;
  private gnssAccepted = 0;
  private gnssRejected = 0;
  private consecutiveRejected: { enu: Vec3; sigma: number; timestamp: number }[] = [];
  private consecutiveAccepted = 0;
  /** Non-empty = status 'suspect'. Cleared after `clearSuspectAfter` consecutive accepted fixes. */
  private suspectReasons = new Set<IntegrityFlag>();
  private lastGnssPoor = false;
  /** Latest receiver-reported spoofing / jamming (cleared when the receiver stops reporting it). */
  private receiverSpoof = false;
  private receiverJam = false;
  private lastAnchorOutlier = false;
  private recentThreats: ThreatDetection[] = [];
  /** Horizontal innovations + their variances, accepted fixes with fresh odometry. */
  private innovWindow: { x: number; y: number; sx: number; sy: number }[] = [];
  private driftActive = false;
  /** Timestamps of recent excluded fixes (for the repeated-exclusion alarm). */
  private recentExclusions: number[] = [];
  /** Correlated GNSS error variance (m^2) from the latest fix, horizontal. */
  private gnssCorrVar = 0;
  /** Set while GNSS conflicts with odometry: horizontal position variance at the alarm. */
  private hold: { px: number; py: number; since: number; agree: number } | null = null;

  constructor(options: PositioningOptions = {}) {
    if (options.origin) assertGeodetic(options.origin, 'origin');
    this.frame = options.origin ? new LocalFrame(options.origin) : null;
    this.kf = new ConstantVelocityKalman(options.accelNoise);
    this.opts = {
      maxSpeedMps: options.maxSpeedMps ?? 50,
      maxAccelMps2: options.maxAccelMps2 ?? 30,
      gnssGate: options.gnssGate ?? CHI2_999[3],
      gnssAlarmGate: options.gnssAlarmGate ?? CHI2_99999[3],
      alarmWindowMs: options.alarmWindowMs ?? 10_000,
      anchorGate: options.anchorGate ?? 0,
      poorAccuracyMeters: options.poorAccuracyMeters ?? 20,
      gnssStaleMs: options.gnssStaleMs ?? 5000,
      odometryFreshMs: options.odometryFreshMs ?? 2000,
      reacquireAfter: options.reacquireAfter ?? 5,
      clearSuspectAfter: options.clearSuspectAfter ?? 3,
      driftWindow: options.driftWindow ?? 20,
      driftGate: options.driftGate ?? CHI2_999[2],
      receiverSpoofPolicy: options.receiverSpoofPolicy ?? 'reject',
      gnssCorrelatedFactor: options.gnssCorrelatedFactor ?? 0.7,
      holdOnConflict: options.holdOnConflict ?? true,
    };
    if (!(this.opts.gnssCorrelatedFactor >= 0)) throw new Error('gnssCorrelatedFactor must be >= 0');
    this.spoof = new LocationSpoofDetector(this.opts.maxSpeedMps, this.opts.maxAccelMps2);
  }

  /** The ENU frame (null until an origin is known). */
  get localFrame(): LocalFrame | null {
    return this.frame;
  }

  get initialized(): boolean {
    return this.kf.initialized;
  }

  /** Feed a GNSS fix. Returns whether it was fused and why not. */
  addGnssFix(fix: GnssFix): MeasurementAssessment {
    assertGeodetic({ lat: fix.lat, lon: fix.lon, alt: fix.alt }, 'GNSS fix');
    if (!(fix.horizontalAccuracy > 0) || !Number.isFinite(fix.horizontalAccuracy)) {
      throw new Error(`GNSS fix needs a positive horizontalAccuracy (got ${fix.horizontalAccuracy})`);
    }
    if (!Number.isFinite(fix.timestamp)) throw new Error('GNSS fix needs a finite timestamp');
    if (!this.frame) this.frame = new LocalFrame({ lat: fix.lat, lon: fix.lon, alt: fix.alt ?? 0 });

    const hasAlt = fix.alt !== undefined;
    const enu = this.frame.toEnu({ lat: fix.lat, lon: fix.lon, alt: fix.alt ?? this.frame.origin.alt });
    const hSig = fix.horizontalAccuracy;
    const vSig = fix.verticalAccuracy ?? hSig * 1.5;
    const sigma: MeasurementSigma = { x: hSig, y: hSig, z: vSig };
    const flags: IntegrityFlag[] = [];
    this.lastGnssPoor = hSig > this.opts.poorAccuracyMeters;
    if (this.lastGnssPoor) flags.push('gnss-accuracy-poor');

    // Receiver-reported RF integrity. Only fields that are present change state:
    // a log without NAV-STATUS says nothing about spoofing either way.
    const rx = fix.receiver;
    if (rx) {
      if (rx.spoofDetState !== undefined || rx.mockLocation !== undefined) {
        this.receiverSpoof = (rx.spoofDetState ?? 0) >= 2 || rx.mockLocation === true;
      }
      if (rx.jammingState !== undefined) this.receiverJam = rx.jammingState >= 2;
    }
    if (this.receiverJam) flags.push('receiver-jamming');
    if (this.receiverSpoof) {
      flags.push('receiver-spoofing');
      this.suspectReasons.add('receiver-spoofing');
      this.consecutiveAccepted = 0;
      if (this.opts.receiverSpoofPolicy === 'reject' && this.kf.initialized) {
        this.reject(flags);
        return { accepted: false, flags, threats: [] };
      }
    }

    // Time regression is checked before anything else touches state.
    if (this.kf.initialized && fix.timestamp < this.kf.timestamp) {
      flags.push('gnss-time-regression');
      this.reject(flags);
      return { accepted: false, flags, threats: [] };
    }

    // 1. Kinematic gate on the raw fix stream, shared with frame-pose spoof
    //    detection (LocationSpoofDetector). Without a fix height it runs in 2D
    //    so a missing altitude is not read as a jump. Raw GNSS noise alone can
    //    look like a "jump" or "acceleration" between two fixes, so a threat only
    //    counts when the fix is also > 4 sigma (its own reported accuracy) away
    //    from where the filter expects it.
    const kinematicPos = hasAlt ? enu : { x: enu.x, y: enu.y, z: 0 };
    const rawThreats = this.spoof.checkPosition(kinematicPos, fix.timestamp, fix.id);
    let predictedDist = Infinity;
    if (this.kf.initialized) {
      const pred = this.kf.snapshot(fix.timestamp).position;
      predictedDist = Math.hypot(enu.x - pred.x, enu.y - pred.y);
    }
    const threats = rawThreats.filter(() => predictedDist > 4 * hSig);
    if (threats.length > 0) {
      flags.push('gnss-kinematic-spoof');
      this.pushThreats(threats);
    }

    // First fix: initialise.
    if (!this.kf.initialized) {
      this.kf.initialize(fix.timestamp, enu, sigma);
      this.gnssCorrVar = (this.opts.gnssCorrelatedFactor * hSig) ** 2;
      this.onGnssAccepted(fix.timestamp);
      return { accepted: true, flags, threats };
    }

    this.kf.predict(fix.timestamp);
    const prior = this.kf.snapshot();
    // Gate with the correlated share of GNSS error added: the filter's own
    // variance does not know about it (it assumes white measurement noise).
    const cVar = (this.opts.gnssCorrelatedFactor * hSig) ** 2;
    this.gnssCorrVar = cVar;
    const gateSigma: MeasurementSigma = { x: Math.sqrt(hSig * hSig + cVar), y: Math.sqrt(hSig * hSig + cVar), z: vSig };
    const inn = this.kf.positionInnovation(enu, gateSigma, hasAlt);
    const gate = hasAlt ? this.opts.gnssGate : CHI2_999[2];
    const alarmGate = hasAlt ? this.opts.gnssAlarmGate : CHI2_99999[2];
    const horizontalInnovation = Math.hypot(inn.innovation.x, inn.innovation.y);
    const critical = threats.some(t => t.severity === 'critical');
    const odoFresh = this.odometryFresh(fix.timestamp);

    // 2a. Conflict hold: GNSS already disagreed with odometry. Fixes are not
    //     fused until `clearSuspectAfter` CONSECUTIVE fixes agree with the
    //     dead-reckoned estimate under the variance frozen at the alarm. The
    //     growth of dead-reckoning variance does not let a persistent spoof back
    //     in, and neither does a lone fix whose large reported sigma happens to
    //     cover the offset (measured on the F9K replay: single high-sigma fixes
    //     otherwise walked the estimate 23 m onto a 25 m spoof).
    if (this.hold && !odoFresh) this.hold = null; // no independent sensor left: normal rules apply
    if (this.hold) {
      const r2 = hSig * hSig + cVar;
      const frozen = inn.innovation.x ** 2 / (this.hold.px + r2) + inn.innovation.y ** 2 / (this.hold.py + r2);
      if (frozen > CHI2_999[2]) {
        this.hold.agree = 0;
        flags.push('gnss-innovation-outlier');
        this.consecutiveRejected.push({ enu, sigma: hSig, timestamp: fix.timestamp });
        this.reject(flags);
        return { accepted: false, flags, threats, nis: inn.nis, gate, horizontalInnovation };
      }
      if (++this.hold.agree < this.opts.clearSuspectAfter) {
        flags.push('gnss-fix-excluded'); // agrees, but not yet for long enough: still dead-reckoning
        this.gnssRejected++;
        return { accepted: false, flags, threats, nis: inn.nis, gate, horizontalInnovation };
      }
      this.hold = null; // GNSS has agreed with dead reckoning long enough
    }

    // 2b. Innovation gate (or a critical kinematic threat, which wins even when the
    //     filter is uncertain enough to "accept" a physically impossible fix).
    if (inn.nis > gate || critical) {
      this.recentExclusions = this.recentExclusions.filter(t => fix.timestamp - t <= this.opts.alarmWindowMs);
      this.recentExclusions.push(fix.timestamp);
      const alarm = critical || inn.nis > alarmGate || this.recentExclusions.length >= 2;
      if (inn.nis > gate) flags.push(alarm ? 'gnss-innovation-outlier' : 'gnss-fix-excluded');
      this.consecutiveRejected.push({ enu, sigma: hSig, timestamp: fix.timestamp });
      if (this.tryReacquire(fix.timestamp, enu, sigma)) {
        flags.push('reacquired');
        return { accepted: true, flags, threats, nis: inn.nis, gate, horizontalInnovation };
      }
      if (alarm && odoFresh) this.startHold(prior.positionVariance, fix.timestamp);
      // Below the alarm threshold the fix is only excluded: a non-critical
      // kinematic threat on it counts toward the repeat alarm, not on its own.
      this.reject(alarm ? flags : flags.filter(f => f !== 'gnss-kinematic-spoof'));
      return { accepted: false, flags, threats, nis: inn.nis, gate, horizontalInnovation };
    }

    this.kf.updatePosition(enu, sigma, hasAlt);
    if (this.updateDriftTest(fix.timestamp, inn.innovation, prior.positionVariance.x + hSig * hSig, prior.positionVariance.y + hSig * hSig, cVar)) {
      flags.push('gnss-odometry-drift');
      this.suspectReasons.add('gnss-odometry-drift');
      this.consecutiveAccepted = 0;
      // Stop following GNSS: hold on dead reckoning from the estimate before this fix.
      if (this.opts.holdOnConflict) {
        this.startHold(prior.positionVariance, fix.timestamp);
        this.innovWindow = [];
        this.driftActive = false;
      }
    }
    if (threats.length > 0) {
      // Fused (within the filter's noise) but kinematically odd: report it.
      this.suspectReasons.add('gnss-kinematic-spoof');
      this.consecutiveAccepted = 0;
    }
    this.onGnssAccepted(fix.timestamp);
    return { accepted: true, flags, threats, nis: inn.nis, gate, horizontalInnovation };
  }

  /** Feed an odometry velocity (ENU). Needs an initialised filter (a first position). */
  addOdometry(odo: OdometryReading): MeasurementAssessment {
    const s = odo.sigma ?? 0.1;
    if (!(s > 0)) throw new Error('odometry sigma must be > 0');
    if (!this.kf.initialized) return { accepted: false, flags: ['not-initialized'], threats: [] };
    if (odo.timestamp < this.kf.timestamp) return { accepted: false, flags: [], threats: [] };
    this.kf.predict(odo.timestamp);
    const r = this.kf.updateVelocity(odo.velocity, { x: s, y: s, z: s });
    this.lastOdometryAt = odo.timestamp;
    return { accepted: true, flags: [], threats: [], nis: r.nis };
  }

  /** Feed a local anchor fix (UWB / landmark / beacon). Gated, not kinematically screened. */
  addAnchorFix(a: AnchorFix): MeasurementAssessment {
    if (!(a.accuracy > 0)) throw new Error('anchor accuracy must be > 0');
    let enu: Vec3;
    if (a.enu) {
      if (!this.frame) throw new Error('ENU anchor given before the engine has an origin; pass options.origin or a geodetic anchor');
      enu = a.enu;
    } else if (a.geodetic) {
      assertGeodetic(a.geodetic, 'anchor');
      if (!this.frame) this.frame = new LocalFrame(a.geodetic);
      enu = this.frame.toEnu({ ...a.geodetic, alt: a.geodetic.alt ?? this.frame.origin.alt });
    } else {
      throw new Error('AnchorFix needs enu or geodetic');
    }
    const useVertical = a.verticalAccuracy !== undefined;
    const sigma: MeasurementSigma = { x: a.accuracy, y: a.accuracy, z: a.verticalAccuracy ?? a.accuracy };
    if (!this.kf.initialized) {
      this.kf.initialize(a.timestamp, enu, { ...sigma, z: useVertical ? sigma.z : 50 });
      this.lastAnchorAt = a.timestamp;
      this.lastAnchorOutlier = false;
      return { accepted: true, flags: [], threats: [] };
    }
    if (a.timestamp < this.kf.timestamp) return { accepted: false, flags: [], threats: [] };
    this.kf.predict(a.timestamp);
    const inn = this.kf.positionInnovation(enu, sigma, useVertical);
    const gate = this.opts.anchorGate || (useVertical ? CHI2_999[3] : CHI2_999[2]);
    if (inn.nis > gate) {
      this.lastAnchorOutlier = true;
      return { accepted: false, flags: ['anchor-outlier'], threats: [], nis: inn.nis, gate };
    }
    this.kf.updatePosition(enu, sigma, useVertical);
    this.lastAnchorAt = a.timestamp;
    this.lastAnchorOutlier = false;
    return { accepted: true, flags: [], threats: [], nis: inn.nis, gate };
  }

  /**
   * Current best estimate. With `at` later than the last measurement the state
   * is propagated (uncertainty grows) without changing the filter.
   * Returns null before the first position measurement.
   */
  estimate(at?: number): PositionEstimate | null {
    if (!this.kf.initialized || !this.frame) return null;
    const snap = this.kf.snapshot(at);
    // The correlated share of GNSS error is not averaged away by the filter.
    const sx = Math.sqrt(snap.positionVariance.x + this.gnssCorrVar);
    const sy = Math.sqrt(snap.positionVariance.y + this.gnssCorrVar);
    const sz = Math.sqrt(snap.positionVariance.z);
    const now = snap.timestamp;

    const flags = new Set<IntegrityFlag>(this.suspectReasons);
    if (this.lastGnssPoor) flags.add('gnss-accuracy-poor');
    if (this.receiverJam) flags.add('receiver-jamming');
    if (this.lastAnchorOutlier) flags.add('anchor-outlier');
    const gnssStale = this.lastGnssAcceptedAt === null || now - this.lastGnssAcceptedAt > this.opts.gnssStaleMs;
    const anchorStale = this.lastAnchorAt === null || now - this.lastAnchorAt > this.opts.gnssStaleMs;
    const odoFresh = this.lastOdometryAt !== null && now - this.lastOdometryAt <= this.opts.odometryFreshMs;
    if (gnssStale) flags.add('gnss-stale');
    if (gnssStale && anchorStale && odoFresh) flags.add('dead-reckoning');

    let status: IntegrityStatus;
    if (this.suspectReasons.size > 0) status = 'suspect';
    else if (gnssStale && anchorStale && !odoFresh) status = 'unavailable';
    else if (gnssStale && anchorStale) status = 'degraded'; // dead reckoning only
    else if (flags.has('gnss-accuracy-poor') || flags.has('anchor-outlier') || flags.has('receiver-jamming')) status = 'degraded';
    else status = 'nominal';

    return {
      timestamp: now,
      enu: snap.position,
      wgs84: this.frame.toGeodetic(snap.position),
      velocityEnu: snap.velocity,
      speed: Math.hypot(snap.velocity.x, snap.velocity.y, snap.velocity.z),
      sigma: { x: sx, y: sy, z: sz },
      accuracy: {
        horizontal95: SQRT_CHI2_2DOF_95 * Math.max(sx, sy),
        cep50: CEP50_FACTOR * Math.sqrt((sx * sx + sy * sy) / 2),
        vertical95: 1.96 * sz,
      },
      integrity: { status, flags: [...flags], threats: [...this.recentThreats] },
      sources: {
        lastGnssAcceptedAt: this.lastGnssAcceptedAt,
        lastOdometryAt: this.lastOdometryAt,
        lastAnchorAt: this.lastAnchorAt,
        gnssAccepted: this.gnssAccepted,
        gnssRejected: this.gnssRejected,
      },
    };
  }

  /** Operator reset: clears the filter, spoof history and latches. Keeps the ENU origin. */
  reset(): void {
    this.kf.reset();
    this.spoof.reset();
    this.lastGnssAcceptedAt = null;
    this.lastOdometryAt = null;
    this.lastAnchorAt = null;
    this.gnssAccepted = 0;
    this.gnssRejected = 0;
    this.consecutiveRejected = [];
    this.consecutiveAccepted = 0;
    this.suspectReasons.clear();
    this.lastGnssPoor = false;
    this.receiverSpoof = false;
    this.receiverJam = false;
    this.lastAnchorOutlier = false;
    this.recentThreats = [];
    this.innovWindow = [];
    this.driftActive = false;
    this.recentExclusions = [];
    this.gnssCorrVar = 0;
    this.hold = null;
  }

  // ----------------------------------------------------------

  /**
   * GNSS-vs-odometry drift test. While odometry is fresh, the filter's velocity
   * is pinned by an independent sensor, so a GNSS position that walks away
   * slowly shows up as innovations with a persistent bias. Test: the mean
   * horizontal innovation over the last N accepted fixes, normalised by the
   * variance of that mean (mean S / N), is chi-square(2) under no bias.
   * Assumes white GNSS error; real receivers have time-correlated error
   * (multipath, ionosphere), so N and the gate need calibration on real data.
   * Returns true while the test is failing.
   */
  private updateDriftTest(timestamp: number, innovation: Vec3, sx: number, sy: number, corrVar: number): boolean {
    const n = this.opts.driftWindow;
    if (n <= 0) return false;
    // Restart the window when odometry is stale, or after a GNSS gap (tunnel,
    // outage): innovations from either side of a gap are not one sequence, and
    // the receiver's first fixes after re-acquiring are correlated transients.
    const gnssGap = this.lastGnssAcceptedAt !== null && timestamp - this.lastGnssAcceptedAt > this.opts.gnssStaleMs;
    if (!this.odometryFresh(timestamp) || gnssGap) {
      this.innovWindow = [];
      this.driftActive = false;
      if (!this.odometryFresh(timestamp)) return false;
    }
    this.innovWindow.push({ x: innovation.x, y: innovation.y, sx, sy });
    if (this.innovWindow.length > n) this.innovWindow.shift();
    if (this.innovWindow.length < n) {
      this.driftActive = false;
      return false;
    }
    let mx = 0, my = 0, vx = 0, vy = 0;
    for (const w of this.innovWindow) { mx += w.x; my += w.y; vx += w.sx; vy += w.sy; }
    mx /= n; my /= n;
    // var(mean) = mean(S) / n for white error, plus the correlated share,
    // which does not average down over the window.
    const stat = (mx * mx) / (vx / (n * n) + corrVar) + (my * my) / (vy / (n * n) + corrVar);
    this.driftActive = stat > this.opts.driftGate;
    return this.driftActive;
  }

  private odometryFresh(t: number): boolean {
    return this.lastOdometryAt !== null && t - this.lastOdometryAt <= this.opts.odometryFreshMs;
  }

  private startHold(variance: Vec3, timestamp: number): void {
    if (!this.opts.holdOnConflict || this.hold) return;
    this.hold = { px: variance.x, py: variance.y, since: timestamp, agree: 0 };
  }

  private reject(flags: readonly IntegrityFlag[]): void {
    this.gnssRejected++;
    this.consecutiveAccepted = 0;
    for (const f of flags) if (SUSPECT_FLAGS.includes(f)) this.suspectReasons.add(f);
  }

  private onGnssAccepted(timestamp: number): void {
    this.gnssAccepted++;
    this.lastGnssAcceptedAt = timestamp;
    this.consecutiveRejected = [];
    this.consecutiveAccepted++;
    if (this.suspectReasons.size > 0 && !this.driftActive && !this.receiverSpoof && this.consecutiveAccepted >= this.opts.clearSuspectAfter) {
      this.suspectReasons.clear();
    }
  }

  /**
   * Re-initialise on a run of rejected fixes that agree with each other, but
   * only when no fresh odometry contradicts them. Reported as 'reacquired' and
   * kept 'suspect' until enough further fixes agree.
   */
  private tryReacquire(timestamp: number, enu: Vec3, sigma: MeasurementSigma): boolean {
    const rej = this.consecutiveRejected;
    if (rej.length < this.opts.reacquireAfter) return false;
    const odoFresh = this.lastOdometryAt !== null && timestamp - this.lastOdometryAt <= this.opts.odometryFreshMs;
    if (odoFresh) return false; // an independent motion sensor disagrees with GNSS: stay suspect
    const first = rej[0]!;
    const last = rej[rej.length - 1]!;
    const span = (last.timestamp - first.timestamp) / 1000;
    const d = Math.hypot(last.enu.x - first.enu.x, last.enu.y - first.enu.y);
    if (d > this.opts.maxSpeedMps * span + 3 * (first.sigma + last.sigma)) return false;
    this.kf.initialize(timestamp, enu, sigma);
    this.spoof.reset();
    this.spoof.checkPosition(enu, timestamp);
    this.consecutiveRejected = [];
    this.gnssAccepted++;
    this.lastGnssAcceptedAt = timestamp;
    this.consecutiveAccepted = 0;
    this.suspectReasons.add('reacquired');
    return true;
  }

  private pushThreats(t: readonly ThreatDetection[]): void {
    this.recentThreats.push(...t);
    if (this.recentThreats.length > 20) this.recentThreats = this.recentThreats.slice(-20);
  }
}

