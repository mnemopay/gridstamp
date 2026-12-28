/**
 * GPS tools for the MCP server: locate, navigate_to, geofence_set,
 * geofence_check, prove_location, plus report_gnss_fix / report_odometry to
 * feed sensor data (an MCP client has no sensors of its own; a robot bridge or
 * the agent itself reports what the hardware says).
 *
 * Kept separate from server.ts (which starts a server on import) so it can be
 * unit-tested. One GpsToolSession = one robot's positioning state.
 */
import type { ProvenanceKey } from '../provenance/keys.js';
import type { CameraFrame, CameraIntrinsics, Pose, SplatScene, Vec3 } from '../types/index.js';
import type { ReferenceMapProvider } from '../verification/reference-verify.js';
import type { LpipsOptions } from '../verification/lpips.js';
import { Positioning, type PositioningOptions } from '../positioning/positioning.js';
import { createLocationProof, type LocationProof } from '../positioning/location-proof.js';
import { proveLocationWithVisual } from '../positioning/visual-backstop.js';
import { toSpatialProofReceipt } from '../provenance/spatial-proof.js';
import { LocalFrame } from '../positioning/geodesy.js';
import {
  checkGeofences,
  validateGeofence,
  planRoute,
  StubMapProvider,
  NoRouteError,
  type Geofence,
  type MapProvider,
} from '../navigation/geo-nav.js';

const num = { type: 'number' } as const;

export const GPS_TOOLS = [
  {
    name: 'report_gnss_fix',
    description: 'Feed one GNSS (GPS) fix from the robot\'s receiver into the positioning engine. The fix is screened for spoofing (kinematic gate: teleport, impossible acceleration, pull-off jump, time regression) and checked against the fused estimate before use. Returns whether it was accepted and any integrity flags.',
    inputSchema: {
      type: 'object' as const,
      properties: {
        lat: { ...num, description: 'Latitude (WGS84 degrees)' },
        lon: { ...num, description: 'Longitude (WGS84 degrees)' },
        alt: { ...num, description: 'Height above the WGS84 ellipsoid, metres (optional)' },
        horizontalAccuracy: { ...num, description: '1-sigma horizontal accuracy reported by the receiver, metres (required)' },
        verticalAccuracy: { ...num, description: '1-sigma vertical accuracy, metres (optional)' },
        timestamp: { ...num, description: 'Fix time, Unix ms (default: now)' },
      },
      required: ['lat', 'lon', 'horizontalAccuracy'],
    },
  },
  {
    name: 'report_odometry',
    description: 'Feed a velocity from wheel/visual odometry or IMU integration, already rotated into local east/north/up (m/s). Used for dead reckoning between fixes and to cross-check GNSS.',
    inputSchema: {
      type: 'object' as const,
      properties: {
        east: { ...num, description: 'East velocity, m/s' },
        north: { ...num, description: 'North velocity, m/s' },
        up: { ...num, description: 'Up velocity, m/s (default 0)' },
        sigma: { ...num, description: '1-sigma velocity noise, m/s (default 0.1)' },
        timestamp: { ...num, description: 'Unix ms (default: now)' },
      },
      required: ['east', 'north'],
    },
  },
  {
    name: 'locate',
    description: 'Where am I? Returns the fused position (WGS84 and local ENU), velocity, a 95% accuracy radius, and an integrity verdict: nominal, degraded (dead reckoning / poor accuracy), suspect (spoofing or jump detected), or unavailable. Treat "suspect" as "do not trust this position".',
    inputSchema: { type: 'object' as const, properties: { at: { ...num, description: 'Predict to this Unix ms time (optional)' } } },
  },
  {
    name: 'navigate_to',
    description: 'Plan a route from the current fused position to a WGS84 target on a local occupancy grid (A*), avoiding keep-out geofences and staying inside keep-in geofences. Returns waypoints, distance and ETA. Refuses when the position is suspect or unavailable unless allowUntrustedPosition is true.',
    inputSchema: {
      type: 'object' as const,
      properties: {
        lat: { ...num, description: 'Target latitude' },
        lon: { ...num, description: 'Target longitude' },
        speedMps: { ...num, description: 'Cruise speed for ETA, m/s (default 1)' },
        resolution: { ...num, description: 'Grid cell size, m (default 0.5)' },
        clearance: { ...num, description: 'Robot radius / safety clearance, m (default 0.3)' },
        allowUntrustedPosition: { type: 'boolean', description: 'Plan even if integrity is suspect/unavailable (default false)' },
      },
      required: ['lat', 'lon'],
    },
  },
  {
    name: 'geofence_set',
    description: 'Create or replace a geofence: a circle (center + radiusM) or polygon (>= 3 vertices), kind keep-in or keep-out. Pass remove: true to delete one.',
    inputSchema: {
      type: 'object' as const,
      properties: {
        id: { type: 'string', description: 'Geofence id' },
        kind: { type: 'string', enum: ['keep-in', 'keep-out'], description: 'keep-in or keep-out' },
        circle: {
          type: 'object',
          properties: { lat: num, lon: num, radiusM: num },
          description: 'Circle fence (center + radius in metres)',
        },
        polygon: {
          type: 'array',
          items: { type: 'object', properties: { lat: num, lon: num } },
          description: 'Polygon vertices in order',
        },
        label: { type: 'string' },
        remove: { type: 'boolean', description: 'Delete the fence with this id' },
      },
      required: ['id'],
    },
  },
  {
    name: 'geofence_check',
    description: 'Check the current fused position (or a given lat/lon) against all geofences, using the 95% accuracy radius: inside / outside / uncertain per fence, and an overall ok / possible-violation / violation.',
    inputSchema: {
      type: 'object' as const,
      properties: {
        lat: { ...num, description: 'Check this point instead of the current position (optional)' },
        lon: { ...num, description: 'Longitude for lat (optional)' },
        radiusM: { ...num, description: 'Uncertainty radius to use with lat/lon (default 0)' },
      },
    },
  },
  {
    name: 'prove_location',
    description: 'Sign the current fused position as a location proof (gridstamp-receipt/v1, type location-fix, Ed25519), chained to the previous proof. passed = integrity not suspect/unavailable AND 95% radius <= requiredAccuracyM. With visual: true it also captures a camera frame and checks it against the stored map at the fused pose (map-based visual proof-of-location), signs that spatial proof too, cross-links the two receipts and returns a combined verdict: confirmed, suspect (camera and GNSS disagree beyond the uncertainty: do not trust the position) or unverified (no map here). Verifiable offline with export_public_key + gridstamp-verify. Without visual it proves what the robot asserted, not that the sensors were truthful.',
    inputSchema: {
      type: 'object' as const,
      properties: {
        requiredAccuracyM: { ...num, description: '95% radius needed to pass, metres (default 10)' },
        label: { type: 'string', description: 'Label, e.g. "dock B7"' },
        visual: { type: 'boolean', description: 'Also run the camera-vs-map check at the fused pose (needs a camera and reference map configured on the server)' },
        locateBeyondM: { ...num, description: 'With visual: on disagreement, search this many metres beyond the 95% radius to estimate the offset (default 0)' },
      },
    },
  },
] as const;

export type GpsToolName = (typeof GPS_TOOLS)[number]['name'];
export const GPS_TOOL_NAMES: ReadonlySet<string> = new Set(GPS_TOOLS.map(t => t.name));

export interface McpToolResult {
  content: { type: 'text'; text: string }[];
  isError?: boolean;
}

export interface GpsToolSessionOptions {
  readonly robotId: string;
  /** Ed25519 key for prove_location. Without it prove_location errors. */
  readonly signingKey?: ProvenanceKey;
  readonly positioning?: PositioningOptions;
  /** Static obstacle map. Default: an empty local stub (fences only). */
  readonly map?: MapProvider;
  /** Persist the location-proof chain across restarts. */
  readonly persist?: { load(): LocationProof[]; save(proofs: LocationProof[]): void };
  /** Clock (tests). */
  readonly now?: () => number;
  /**
   * Camera + reference map for prove_location's visual backstop. Without it,
   * prove_location with visual: true returns an error (an MCP client has no
   * camera; the robot-side process embedding this session supplies one).
   */
  readonly visual?: {
    readonly captureFrame: () => CameraFrame | Promise<CameraFrame>;
    readonly referenceMap: ReferenceMapProvider | SplatScene;
    readonly intrinsics: CameraIntrinsics;
    readonly hmacSecret: string;
    /** Fused ENU position -> camera pose in the map frame (see mapPoseFromEnu). */
    readonly toMapPose: (enu: Vec3) => Pose;
    readonly lpips?: LpipsOptions | false;
  };
}

const ok = (v: unknown): McpToolResult => ({ content: [{ type: 'text', text: JSON.stringify(v, null, 2) }] });
const err = (msg: string): McpToolResult => ({ content: [{ type: 'text', text: msg }], isError: true });

function finite(v: unknown, name: string): number {
  const n = Number(v);
  if (v === undefined || v === null || v === '' || !Number.isFinite(n)) throw new Error(`${name} must be a finite number`);
  return n;
}
function optFinite(v: unknown, name: string): number | undefined {
  return v === undefined || v === null ? undefined : finite(v, name);
}

export class GpsToolSession {
  readonly positioning: Positioning;
  private readonly fences = new Map<string, Geofence>();
  private readonly map: MapProvider;
  private proofs: LocationProof[];
  private readonly now: () => number;

  constructor(private readonly opts: GpsToolSessionOptions) {
    this.positioning = new Positioning(opts.positioning);
    this.map = opts.map ?? new StubMapProvider('empty-stub');
    this.proofs = opts.persist?.load() ?? [];
    this.now = opts.now ?? Date.now;
  }

  /**
   * Handle a GPS tool call synchronously. Returns undefined if `name` is not a
   * GPS tool. prove_location with visual: true needs `handleAsync`.
   */
  handle(name: string, args: Record<string, unknown> = {}): McpToolResult | undefined {
    if (!GPS_TOOL_NAMES.has(name)) return undefined;
    if (name === 'prove_location' && args.visual === true) {
      return err('prove_location with visual: true is asynchronous; call handleAsync.');
    }
    try {
      return this.dispatch(name as GpsToolName, args);
    } catch (e) {
      return err(`Error: ${(e as Error).message}`);
    }
  }

  /** Handle any GPS tool call, including the asynchronous visual prove_location. */
  async handleAsync(name: string, args: Record<string, unknown> = {}): Promise<McpToolResult | undefined> {
    if (name !== 'prove_location' || args.visual !== true) return this.handle(name, args);
    try {
      return await this.proveWithVisual(args);
    } catch (e) {
      return err(`Error: ${(e as Error).message}`);
    }
  }

  private async proveWithVisual(a: Record<string, unknown>): Promise<McpToolResult> {
    if (!this.opts.signingKey) return err('prove_location needs Ed25519 signing (server is in legacy HMAC mode).');
    const v = this.opts.visual;
    if (!v) return err('No camera / reference map is configured for this server, so visual: true is not available. Call prove_location without visual, or embed GpsToolSession with options.visual on the robot.');
    const est = this.positioning.estimate();
    if (!est) return err('No position yet: report a GNSS fix first.');
    const frame = await v.captureFrame();
    const r = await proveLocationWithVisual(est, {
      robotId: this.opts.robotId,
      key: this.opts.signingKey,
      hmacSecret: v.hmacSecret,
      frame,
      referenceMap: v.referenceMap,
      intrinsics: v.intrinsics,
      toMapPose: v.toMapPose,
      lpips: v.lpips,
      requiredAccuracy: optFinite(a.requiredAccuracyM, 'requiredAccuracyM'),
      locateBeyondM: optFinite(a.locateBeyondM, 'locateBeyondM'),
      label: a.label ? String(a.label) : undefined,
      prev: this.proofs[this.proofs.length - 1] ?? null,
    });
    this.proofs.push(r.location);
    if (this.proofs.length > 100_000) this.proofs.shift();
    this.opts.persist?.save(this.proofs);
    return ok({
      verdict: r.verdict,
      reasons: r.reasons,
      locationProof: r.location,
      // Portable receipt (pixel digests, no pixels). Verify the pair with
      // verifyLocationVisualLink(locationProof, spatialReceipt, publicKey).
      spatialReceipt: toSpatialProofReceipt(r.spatial),
      candidatesRendered: r.candidates,
    });
  }

  private dispatch(name: GpsToolName, a: Record<string, unknown>): McpToolResult {
    switch (name) {
      case 'report_gnss_fix': {
        const r = this.positioning.addGnssFix({
          lat: finite(a.lat, 'lat'),
          lon: finite(a.lon, 'lon'),
          alt: optFinite(a.alt, 'alt'),
          horizontalAccuracy: finite(a.horizontalAccuracy, 'horizontalAccuracy'),
          verticalAccuracy: optFinite(a.verticalAccuracy, 'verticalAccuracy'),
          timestamp: optFinite(a.timestamp, 'timestamp') ?? this.now(),
        });
        return ok({
          accepted: r.accepted,
          flags: r.flags,
          threats: r.threats.map(t => ({ severity: t.severity, details: t.details })),
          horizontalInnovationM: r.horizontalInnovation ?? null,
          integrity: this.positioning.estimate()?.integrity.status ?? 'unavailable',
        });
      }
      case 'report_odometry': {
        const r = this.positioning.addOdometry({
          velocity: { x: finite(a.east, 'east'), y: finite(a.north, 'north'), z: optFinite(a.up, 'up') ?? 0 },
          sigma: optFinite(a.sigma, 'sigma'),
          timestamp: optFinite(a.timestamp, 'timestamp') ?? this.now(),
        });
        return ok({ accepted: r.accepted, flags: r.flags });
      }
      case 'locate': {
        const est = this.positioning.estimate(optFinite(a.at, 'at'));
        if (!est) return ok({ status: 'unavailable', reason: 'No position yet: report a GNSS fix first.' });
        return ok({
          timestamp: est.timestamp,
          wgs84: est.wgs84,
          enu: est.enu,
          origin: this.positioning.localFrame?.origin ?? null,
          velocityEnu: est.velocityEnu,
          speedMps: est.speed,
          accuracy: est.accuracy,
          integrity: { status: est.integrity.status, flags: est.integrity.flags },
          sources: est.sources,
        });
      }
      case 'navigate_to': {
        const est = this.positioning.estimate();
        const frame = this.positioning.localFrame;
        if (!est || !frame) return err('No position yet: report a GNSS fix first.');
        const untrusted = est.integrity.status === 'suspect' || est.integrity.status === 'unavailable';
        if (untrusted && a.allowUntrustedPosition !== true) {
          return err(`Refusing to plan: position integrity is ${est.integrity.status} (${est.integrity.flags.join(', ')}). Pass allowUntrustedPosition: true to override.`);
        }
        const target = frame.toEnu({ lat: finite(a.lat, 'lat'), lon: finite(a.lon, 'lon'), alt: frame.origin.alt });
        try {
          const route = planRoute(est.enu, target, {
            frame,
            fences: [...this.fences.values()],
            map: this.map,
            speedMps: optFinite(a.speedMps, 'speedMps'),
            resolution: optFinite(a.resolution, 'resolution'),
            clearance: optFinite(a.clearance, 'clearance'),
          });
          return ok({
            from: est.wgs84,
            startAccuracy95M: est.accuracy.horizontal95,
            integrity: est.integrity.status,
            distanceM: route.distanceM,
            etaSeconds: route.etaSeconds,
            waypoints: route.waypoints.map(w => ({ lat: w.wgs84.lat, lon: w.wgs84.lon, east: w.enu.x, north: w.enu.y })),
            mapId: route.mapId,
            fencesApplied: [...this.fences.keys()],
          });
        } catch (e) {
          if (e instanceof NoRouteError) return err(e.message);
          throw e;
        }
      }
      case 'geofence_set': {
        const id = String(a.id ?? '');
        if (!id) throw new Error('id is required');
        if (a.remove === true) {
          const existed = this.fences.delete(id);
          return ok({ removed: existed, id, total: this.fences.size });
        }
        let fence: Geofence;
        const kind = a.kind === 'keep-in' || a.kind === 'keep-out' ? a.kind : undefined;
        if (!kind) throw new Error('kind must be keep-in or keep-out');
        const label = a.label ? String(a.label).slice(0, 200) : undefined;
        if (a.circle && typeof a.circle === 'object') {
          const c = a.circle as Record<string, unknown>;
          fence = { id, kind, label, shape: { type: 'circle', center: { lat: finite(c.lat, 'circle.lat'), lon: finite(c.lon, 'circle.lon') }, radiusM: finite(c.radiusM, 'circle.radiusM') } };
        } else if (Array.isArray(a.polygon)) {
          if (a.polygon.length > 1000) throw new Error('polygon has too many vertices (max 1000)');
          fence = { id, kind, label, shape: { type: 'polygon', vertices: a.polygon.map((v: any, i: number) => ({ lat: finite(v?.lat, `polygon[${i}].lat`), lon: finite(v?.lon, `polygon[${i}].lon`) })) } };
        } else {
          throw new Error('give either circle or polygon');
        }
        validateGeofence(fence);
        if (!this.fences.has(id) && this.fences.size >= 500) throw new Error('too many geofences (max 500)');
        this.fences.set(id, fence);
        return ok({ set: id, kind, shape: fence.shape.type, total: this.fences.size });
      }
      case 'geofence_check': {
        let frame = this.positioning.localFrame;
        let pos;
        let radius: number;
        if (a.lat !== undefined || a.lon !== undefined) {
          const p = { lat: finite(a.lat, 'lat'), lon: finite(a.lon, 'lon') };
          if (!frame) frame = new LocalFrame(p);
          pos = frame.toEnu({ ...p, alt: frame.origin.alt });
          radius = optFinite(a.radiusM, 'radiusM') ?? 0;
        } else {
          const est = this.positioning.estimate();
          if (!est || !frame) return err('No position yet: report a GNSS fix or pass lat/lon.');
          pos = est.enu;
          radius = est.accuracy.horizontal95;
        }
        const r = checkGeofences(pos, radius, [...this.fences.values()], frame);
        return ok(r);
      }
      case 'prove_location': {
        if (!this.opts.signingKey) return err('prove_location needs Ed25519 signing (server is in legacy HMAC mode).');
        const est = this.positioning.estimate();
        if (!est) return err('No position yet: report a GNSS fix first.');
        const proof = createLocationProof(est, {
          robotId: this.opts.robotId,
          key: this.opts.signingKey,
          requiredAccuracy: optFinite(a.requiredAccuracyM, 'requiredAccuracyM'),
          label: a.label ? String(a.label) : undefined,
          prev: this.proofs[this.proofs.length - 1] ?? null,
        });
        this.proofs.push(proof);
        if (this.proofs.length > 100_000) this.proofs.shift();
        this.opts.persist?.save(this.proofs);
        return ok(proof);
      }
    }
  }

  /** The location-proof chain so far (oldest first). */
  getProofs(): readonly LocationProof[] {
    return this.proofs;
  }
}
