/**
 * Geodesy — WGS84 <-> ECEF <-> local ENU, plus per-site map frames.
 *
 * Frames used by the positioning layer:
 *  - WGS84 geodetic: latitude/longitude in degrees, height above the ellipsoid
 *    in metres (what a GNSS receiver reports; NOT height above mean sea level).
 *  - ECEF: Earth-centred, Earth-fixed Cartesian metres.
 *  - ENU: local tangent plane at an origin (east, north, up in metres). The
 *    Kalman filter runs here; it is accurate for areas of a few tens of km
 *    around the origin (Earth curvature makes "up" drift beyond that).
 *  - Site frame: a robot's own map frame (warehouse floor plan, splat map),
 *    related to ENU by a 2D rotation (yaw), translation and optional scale,
 *    with a vertical offset.
 *
 * Vec3 is reused for ENU: x = east, y = north, z = up.
 *
 * Pure functions, no dependencies. Formulas: WGS84 (NIMA TR8350.2) constants,
 * standard geodetic->ECEF, iterative ECEF->geodetic (converges to < 1 mm in
 * a few iterations for terrestrial heights), ECEF<->ENU rotation.
 */
import type { Vec3 } from '../types/index.js';

/** WGS84 semi-major axis (m). */
export const WGS84_A = 6_378_137.0;
/** WGS84 flattening. */
export const WGS84_F = 1 / 298.257223563;
/** WGS84 semi-minor axis (m). */
export const WGS84_B = WGS84_A * (1 - WGS84_F);
/** WGS84 first eccentricity squared. */
export const WGS84_E2 = WGS84_F * (2 - WGS84_F);

const DEG = Math.PI / 180;

/** Geodetic WGS84 coordinate. */
export interface Geodetic {
  /** Latitude, degrees, [-90, 90]. */
  readonly lat: number;
  /** Longitude, degrees, [-180, 180]. */
  readonly lon: number;
  /** Height above the WGS84 ellipsoid, metres (default 0). */
  readonly alt?: number;
}

/** Throw on a coordinate that is not a finite WGS84 lat/lon. */
export function assertGeodetic(p: Geodetic, what = 'coordinate'): void {
  if (!Number.isFinite(p.lat) || p.lat < -90 || p.lat > 90) throw new Error(`Invalid latitude in ${what}: ${p.lat}`);
  if (!Number.isFinite(p.lon) || p.lon < -180 || p.lon > 180) throw new Error(`Invalid longitude in ${what}: ${p.lon}`);
  if (p.alt !== undefined && !Number.isFinite(p.alt)) throw new Error(`Invalid altitude in ${what}: ${p.alt}`);
}

/** WGS84 geodetic -> ECEF (metres). */
export function geodeticToEcef(p: Geodetic): Vec3 {
  const lat = p.lat * DEG;
  const lon = p.lon * DEG;
  const h = p.alt ?? 0;
  const sinLat = Math.sin(lat);
  const cosLat = Math.cos(lat);
  const n = WGS84_A / Math.sqrt(1 - WGS84_E2 * sinLat * sinLat);
  return {
    x: (n + h) * cosLat * Math.cos(lon),
    y: (n + h) * cosLat * Math.sin(lon),
    z: (n * (1 - WGS84_E2) + h) * sinLat,
  };
}

/** ECEF (metres) -> WGS84 geodetic. Iterative; exact to well under 1 mm near the surface. */
export function ecefToGeodetic(e: Vec3): Required<Geodetic> {
  const lon = Math.atan2(e.y, e.x);
  const p = Math.hypot(e.x, e.y);
  if (p < 1e-9) {
    // On the polar axis.
    const lat = e.z >= 0 ? 90 : -90;
    return { lat, lon: 0, alt: Math.abs(e.z) - WGS84_B };
  }
  let lat = Math.atan2(e.z, p * (1 - WGS84_E2));
  let h = 0;
  for (let i = 0; i < 8; i++) {
    const sinLat = Math.sin(lat);
    const n = WGS84_A / Math.sqrt(1 - WGS84_E2 * sinLat * sinLat);
    h = p / Math.cos(lat) - n;
    const next = Math.atan2(e.z, p * (1 - WGS84_E2 * n / (n + h)));
    if (Math.abs(next - lat) < 1e-14) {
      lat = next;
      break;
    }
    lat = next;
  }
  return { lat: lat / DEG, lon: lon / DEG, alt: h };
}

/** Rotate an ECEF difference vector into ENU at the given origin. */
function ecefDeltaToEnu(d: Vec3, origin: Geodetic): Vec3 {
  const lat = origin.lat * DEG;
  const lon = origin.lon * DEG;
  const sl = Math.sin(lat), cl = Math.cos(lat);
  const so = Math.sin(lon), co = Math.cos(lon);
  return {
    x: -so * d.x + co * d.y,
    y: -sl * co * d.x - sl * so * d.y + cl * d.z,
    z: cl * co * d.x + cl * so * d.y + sl * d.z,
  };
}

/** Rotate an ENU vector into an ECEF difference vector at the given origin. */
function enuToEcefDelta(v: Vec3, origin: Geodetic): Vec3 {
  const lat = origin.lat * DEG;
  const lon = origin.lon * DEG;
  const sl = Math.sin(lat), cl = Math.cos(lat);
  const so = Math.sin(lon), co = Math.cos(lon);
  return {
    x: -so * v.x - sl * co * v.y + cl * co * v.z,
    y: co * v.x - sl * so * v.y + cl * so * v.z,
    z: cl * v.y + sl * v.z,
  };
}

/** WGS84 point -> ENU metres relative to `origin`. */
export function geodeticToEnu(p: Geodetic, origin: Geodetic): Vec3 {
  const a = geodeticToEcef(p);
  const o = geodeticToEcef(origin);
  return ecefDeltaToEnu({ x: a.x - o.x, y: a.y - o.y, z: a.z - o.z }, origin);
}

/** ENU metres relative to `origin` -> WGS84 point. */
export function enuToGeodetic(v: Vec3, origin: Geodetic): Required<Geodetic> {
  const o = geodeticToEcef(origin);
  const d = enuToEcefDelta(v, origin);
  return ecefToGeodetic({ x: o.x + d.x, y: o.y + d.y, z: o.z + d.z });
}

/**
 * Great-circle distance between two WGS84 points (metres), haversine on a
 * sphere of the WGS84 mean radius. Error vs the ellipsoid is up to ~0.5%;
 * use geodeticToEnu for metre-level local work.
 */
export function haversineMeters(a: Geodetic, b: Geodetic): number {
  const R = 6_371_008.8;
  const dLat = (b.lat - a.lat) * DEG;
  const dLon = (b.lon - a.lon) * DEG;
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * DEG) * Math.cos(b.lat * DEG) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(s), Math.sqrt(1 - s));
}

/** A local ENU frame anchored at a WGS84 origin. */
export class LocalFrame {
  readonly origin: Required<Geodetic>;

  constructor(origin: Geodetic) {
    assertGeodetic(origin, 'frame origin');
    this.origin = { lat: origin.lat, lon: origin.lon, alt: origin.alt ?? 0 };
  }

  toEnu(p: Geodetic): Vec3 {
    return geodeticToEnu(p, this.origin);
  }

  toGeodetic(v: Vec3): Required<Geodetic> {
    return enuToGeodetic(v, this.origin);
  }
}

/**
 * A site / indoor map frame. Site coordinates (x, y, z) relate to ENU by
 *
 *   enu.xy = translation + scale * R(yaw) * site.xy
 *   enu.z  = translation.z + site.z
 *
 * where yaw is the counter-clockwise angle (radians) from ENU east to the
 * site +x axis. Survey two or more control points to find yaw and translation
 * (see SiteFrame.fromControlPoints).
 */
export class SiteFrame {
  constructor(
    readonly id: string,
    readonly frame: LocalFrame,
    readonly yawRad: number = 0,
    readonly translation: Vec3 = { x: 0, y: 0, z: 0 },
    readonly scale: number = 1,
  ) {
    if (!(scale > 0) || !Number.isFinite(scale)) throw new Error(`SiteFrame scale must be > 0, got ${scale}`);
  }

  siteToEnu(s: Vec3): Vec3 {
    const c = Math.cos(this.yawRad), sn = Math.sin(this.yawRad);
    return {
      x: this.translation.x + this.scale * (c * s.x - sn * s.y),
      y: this.translation.y + this.scale * (sn * s.x + c * s.y),
      z: this.translation.z + s.z,
    };
  }

  enuToSite(e: Vec3): Vec3 {
    const c = Math.cos(this.yawRad), sn = Math.sin(this.yawRad);
    const dx = (e.x - this.translation.x) / this.scale;
    const dy = (e.y - this.translation.y) / this.scale;
    return { x: c * dx + sn * dy, y: -sn * dx + c * dy, z: e.z - this.translation.z };
  }

  siteToGeodetic(s: Vec3): Required<Geodetic> {
    return this.frame.toGeodetic(this.siteToEnu(s));
  }

  geodeticToSite(p: Geodetic): Vec3 {
    return this.enuToSite(this.frame.toEnu(p));
  }

  /**
   * Fit yaw, translation and scale from >= 2 surveyed control points
   * (least-squares 2D similarity, Umeyama). Vertical offset = mean dz.
   */
  static fromControlPoints(
    id: string,
    frame: LocalFrame,
    points: ReadonlyArray<{ site: Vec3; geodetic: Geodetic }>,
    opts: { fixScale?: boolean } = {},
  ): SiteFrame {
    if (points.length < 2) throw new Error('SiteFrame.fromControlPoints needs at least 2 control points');
    const enu = points.map(p => frame.toEnu(p.geodetic));
    const n = points.length;
    let msx = 0, msy = 0, mex = 0, mey = 0, mdz = 0;
    for (let i = 0; i < n; i++) {
      msx += points[i]!.site.x; msy += points[i]!.site.y;
      mex += enu[i]!.x; mey += enu[i]!.y;
      mdz += enu[i]!.z - points[i]!.site.z;
    }
    msx /= n; msy /= n; mex /= n; mey /= n; mdz /= n;
    let sxx = 0, sxy = 0, varS = 0;
    for (let i = 0; i < n; i++) {
      const ax = points[i]!.site.x - msx, ay = points[i]!.site.y - msy;
      const bx = enu[i]!.x - mex, by = enu[i]!.y - mey;
      sxx += ax * bx + ay * by;   // cos component
      sxy += ax * by - ay * bx;   // sin component
      varS += ax * ax + ay * ay;
    }
    if (varS < 1e-12) throw new Error('Control points are coincident in the site frame');
    const yaw = Math.atan2(sxy, sxx);
    const scale = opts.fixScale ? 1 : Math.hypot(sxx, sxy) / varS;
    const c = Math.cos(yaw), s = Math.sin(yaw);
    const tx = mex - scale * (c * msx - s * msy);
    const ty = mey - scale * (s * msx + c * msy);
    return new SiteFrame(id, frame, yaw, { x: tx, y: ty, z: mdz }, scale);
  }
}
