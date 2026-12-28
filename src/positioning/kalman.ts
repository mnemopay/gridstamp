/**
 * Constant-velocity Kalman filter in a local ENU frame.
 *
 * State per axis (east, north, up): [position, velocity]. The three axes are
 * filtered independently (block-diagonal covariance). That is exact when the
 * measurement noise is diagonal in ENU, which is how GNSS receivers report
 * accuracy (horizontal / vertical sigmas) and how odometry is fed in here
 * (velocity already rotated into ENU). Cross-axis correlation from a rotated
 * odometry covariance is dropped; this is a deliberate simplification for the
 * first slice (see docs/GPS-DESIGN.md, "Limits").
 *
 * Process model: white-noise acceleration with spectral density q (m^2/s^3):
 *   Q = q * [[dt^3/3, dt^2/2], [dt^2/2, dt]]
 *
 * Every update returns its normalised innovation squared (NIS) so callers can
 * gate outliers: under correct noise models NIS ~ chi-square(dof).
 */
import type { Vec3 } from '../types/index.js';

/** One axis: [p, v] and symmetric 2x2 covariance [[pp, pv], [pv, vv]]. */
interface AxisState {
  p: number;
  v: number;
  pp: number;
  pv: number;
  vv: number;
}

/** Chi-square 99.9% quantiles, used as default innovation gates. */
export const CHI2_999 = { 1: 10.828, 2: 13.816, 3: 16.266 } as const;
/** Chi-square 99.999% quantiles (alarm thresholds: ~1 false alarm per 100k tests). */
export const CHI2_99999 = { 1: 19.511, 2: 23.026, 3: 25.902 } as const;

export interface KalmanSnapshot {
  readonly timestamp: number;
  readonly position: Vec3;
  readonly velocity: Vec3;
  /** Position variances (m^2) per ENU axis. */
  readonly positionVariance: Vec3;
  /** Velocity variances ((m/s)^2) per ENU axis. */
  readonly velocityVariance: Vec3;
}

export interface MeasurementSigma {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export interface InnovationResult {
  /** Normalised innovation squared summed over the axes used. */
  readonly nis: number;
  /** Degrees of freedom (axes used). */
  readonly dof: number;
  /** Raw innovation (measurement - prediction). */
  readonly innovation: Vec3;
}

export class ConstantVelocityKalman {
  private axes: [AxisState, AxisState, AxisState] | null = null;
  private time = 0;

  /**
   * @param accelNoise  1-sigma unmodelled acceleration (m/s^2) per axis,
   *                    horizontal and vertical. q = accelNoise^2.
   */
  constructor(
    private readonly accelNoise: { horizontal: number; vertical: number } = { horizontal: 1.5, vertical: 0.5 },
  ) {}

  get initialized(): boolean {
    return this.axes !== null;
  }

  get timestamp(): number {
    return this.time;
  }

  /** Initialise at a position with given sigmas; velocity unknown (sigma velocitySigma). */
  initialize(timestamp: number, position: Vec3, sigma: MeasurementSigma, velocitySigma = 5): void {
    const mk = (p: number, s: number): AxisState => ({ p, v: 0, pp: s * s, pv: 0, vv: velocitySigma * velocitySigma });
    this.axes = [mk(position.x, sigma.x), mk(position.y, sigma.y), mk(position.z, sigma.z)];
    this.time = timestamp;
  }

  reset(): void {
    this.axes = null;
    this.time = 0;
  }

  /** Propagate to `timestamp` (Unix ms). Going backwards is a no-op (callers reject stale data). */
  predict(timestamp: number): void {
    if (!this.axes) return;
    const dt = (timestamp - this.time) / 1000;
    if (dt <= 0) return;
    this.axes = this.axes.map((a, i) => predictAxis(a, dt, i === 2 ? this.accelNoise.vertical : this.accelNoise.horizontal)) as [AxisState, AxisState, AxisState];
    this.time = timestamp;
  }

  /** Innovation of a position measurement against the current state (no update). */
  positionInnovation(z: Vec3, sigma: MeasurementSigma, useVertical = true): InnovationResult {
    const a = this.requireAxes();
    const zs = [z.x, z.y, z.z];
    const rs = [sigma.x, sigma.y, sigma.z];
    let nis = 0;
    const inn = [0, 0, 0];
    const dof = useVertical ? 3 : 2;
    for (let i = 0; i < dof; i++) {
      const y = zs[i]! - a[i]!.p;
      const s = a[i]!.pp + rs[i]! * rs[i]!;
      inn[i] = y;
      nis += (y * y) / s;
    }
    return { nis, dof, innovation: { x: inn[0]!, y: inn[1]!, z: inn[2]! } };
  }

  /** Kalman update with a position measurement. */
  updatePosition(z: Vec3, sigma: MeasurementSigma, useVertical = true): InnovationResult {
    const res = this.positionInnovation(z, sigma, useVertical);
    const a = this.requireAxes();
    const zs = [z.x, z.y, z.z];
    const rs = [sigma.x, sigma.y, sigma.z];
    for (let i = 0; i < (useVertical ? 3 : 2); i++) {
      a[i] = updateAxisPosition(a[i]!, zs[i]!, rs[i]! * rs[i]!);
    }
    return res;
  }

  /** Innovation of a velocity measurement (ENU, m/s). */
  velocityInnovation(v: Vec3, sigma: MeasurementSigma): InnovationResult {
    const a = this.requireAxes();
    const vs = [v.x, v.y, v.z];
    const rs = [sigma.x, sigma.y, sigma.z];
    let nis = 0;
    const inn = [0, 0, 0];
    for (let i = 0; i < 3; i++) {
      const y = vs[i]! - a[i]!.v;
      inn[i] = y;
      nis += (y * y) / (a[i]!.vv + rs[i]! * rs[i]!);
    }
    return { nis, dof: 3, innovation: { x: inn[0]!, y: inn[1]!, z: inn[2]! } };
  }

  /** Kalman update with a velocity measurement (ENU, m/s), e.g. wheel odometry. */
  updateVelocity(v: Vec3, sigma: MeasurementSigma): InnovationResult {
    const res = this.velocityInnovation(v, sigma);
    const a = this.requireAxes();
    const vs = [v.x, v.y, v.z];
    const rs = [sigma.x, sigma.y, sigma.z];
    for (let i = 0; i < 3; i++) a[i] = updateAxisVelocity(a[i]!, vs[i]!, rs[i]! * rs[i]!);
    return res;
  }

  /** Current state, optionally propagated to a later time without mutating the filter. */
  snapshot(at?: number): KalmanSnapshot {
    const a0 = this.requireAxes();
    let a = a0;
    let t = this.time;
    if (at !== undefined && at > this.time) {
      const dt = (at - this.time) / 1000;
      a = a0.map((s, i) => predictAxis(s, dt, i === 2 ? this.accelNoise.vertical : this.accelNoise.horizontal)) as [AxisState, AxisState, AxisState];
      t = at;
    }
    return {
      timestamp: t,
      position: { x: a[0].p, y: a[1].p, z: a[2].p },
      velocity: { x: a[0].v, y: a[1].v, z: a[2].v },
      positionVariance: { x: a[0].pp, y: a[1].pp, z: a[2].pp },
      velocityVariance: { x: a[0].vv, y: a[1].vv, z: a[2].vv },
    };
  }

  private requireAxes(): [AxisState, AxisState, AxisState] {
    if (!this.axes) throw new Error('Kalman filter not initialised');
    return this.axes;
  }
}

function predictAxis(a: AxisState, dt: number, accelSigma: number): AxisState {
  const q = accelSigma * accelSigma;
  // F = [[1, dt], [0, 1]];  P' = F P F^T + Q
  const pp = a.pp + 2 * dt * a.pv + dt * dt * a.vv + q * dt * dt * dt / 3;
  const pv = a.pv + dt * a.vv + q * dt * dt / 2;
  const vv = a.vv + q * dt;
  return { p: a.p + a.v * dt, v: a.v, pp, pv, vv };
}

function updateAxisPosition(a: AxisState, z: number, r: number): AxisState {
  // H = [1, 0]
  const s = a.pp + r;
  const kp = a.pp / s;
  const kv = a.pv / s;
  const y = z - a.p;
  // Joseph-equivalent simple form for scalar H; P = (I - K H) P
  return {
    p: a.p + kp * y,
    v: a.v + kv * y,
    pp: (1 - kp) * a.pp,
    pv: (1 - kp) * a.pv,
    vv: a.vv - kv * a.pv,
  };
}

function updateAxisVelocity(a: AxisState, z: number, r: number): AxisState {
  // H = [0, 1]
  const s = a.vv + r;
  const kp = a.pv / s;
  const kv = a.vv / s;
  const y = z - a.v;
  return {
    p: a.p + kp * y,
    v: a.v + kv * y,
    pp: a.pp - kp * a.pv,
    pv: (1 - kv) * a.pv,
    vv: (1 - kv) * a.vv,
  };
}
