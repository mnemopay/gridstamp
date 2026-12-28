/**
 * Geo navigation — "how do I get to X" and "am I allowed to be here".
 *
 *  - Geofences (circle / polygon, keep-in / keep-out) in WGS84, checked against
 *    a position AND its 95% uncertainty radius: a robot whose accuracy circle
 *    straddles a boundary gets 'uncertain', never a false 'inside'.
 *  - 2D route planning on an occupancy grid in the local ENU frame: obstacles
 *    from a pluggable MapProvider (a local stub ships here; no external map or
 *    geocoding API is called), keep-out fences blocked, keep-in fences enforced,
 *    8-connected A* with a binary heap (no corner cutting), then line-of-sight
 *    smoothing. The grid is the existing OccupancyGrid (one z layer).
 *  - ETA from route length and speed, and remaining distance from a position.
 */
import type { Vec3 } from '../types/index.js';
import { OccupancyGrid } from './pathfinding.js';
import { LocalFrame, assertGeodetic, type Geodetic } from '../positioning/geodesy.js';

// ============================================================
// GEOFENCES
// ============================================================

export type GeofenceShape =
  | { readonly type: 'circle'; readonly center: Geodetic; readonly radiusM: number }
  | { readonly type: 'polygon'; readonly vertices: readonly Geodetic[] };

export interface Geofence {
  readonly id: string;
  /** keep-in: the robot must stay inside. keep-out: the robot must stay outside. */
  readonly kind: 'keep-in' | 'keep-out';
  readonly shape: GeofenceShape;
  readonly label?: string;
}

export type FenceRelation = 'inside' | 'outside' | 'uncertain';

export interface GeofenceResult {
  readonly id: string;
  readonly kind: Geofence['kind'];
  readonly relation: FenceRelation;
  /** Distance to the boundary (m): positive inside the fence, negative outside. */
  readonly signedDistanceM: number;
  /** 'violation' only when the whole 95% circle is on the wrong side. */
  readonly verdict: 'ok' | 'possible-violation' | 'violation';
}

export interface GeofenceCheck {
  readonly status: 'ok' | 'possible-violation' | 'violation';
  readonly fences: readonly GeofenceResult[];
  /** The 95% radius used (m). */
  readonly radius95: number;
}

export function validateGeofence(f: Geofence): void {
  if (!f.id) throw new Error('geofence id is required');
  if (f.kind !== 'keep-in' && f.kind !== 'keep-out') throw new Error(`geofence ${f.id}: kind must be keep-in or keep-out`);
  if (f.shape.type === 'circle') {
    assertGeodetic(f.shape.center, `geofence ${f.id} center`);
    if (!(f.shape.radiusM > 0)) throw new Error(`geofence ${f.id}: radiusM must be > 0`);
  } else if (f.shape.type === 'polygon') {
    if (f.shape.vertices.length < 3) throw new Error(`geofence ${f.id}: polygon needs >= 3 vertices`);
    f.shape.vertices.forEach((v, i) => assertGeodetic(v, `geofence ${f.id} vertex ${i}`));
  } else {
    throw new Error(`geofence ${(f as Geofence).id}: unknown shape`);
  }
}

/** Signed horizontal distance (m) from an ENU point to the fence boundary; > 0 inside. */
export function signedDistanceToFence(p: Vec3, fence: Geofence, frame: LocalFrame): number {
  if (fence.shape.type === 'circle') {
    const c = frame.toEnu({ ...fence.shape.center, alt: frame.origin.alt });
    return fence.shape.radiusM - Math.hypot(p.x - c.x, p.y - c.y);
  }
  const poly = fence.shape.vertices.map(v => frame.toEnu({ ...v, alt: frame.origin.alt }));
  return signedDistanceToPolygon(p, poly);
}

/** Signed distance from point to a simple polygon (ENU, horizontal); > 0 inside. */
export function signedDistanceToPolygon(p: Vec3, poly: readonly Vec3[]): number {
  let inside = false;
  let minD = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i]!, b = poly[j]!;
    if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
    minD = Math.min(minD, distPointSegment(p, a, b));
  }
  return inside ? minD : -minD;
}

function distPointSegment(p: Vec3, a: Vec3, b: Vec3): number {
  const dx = b.x - a.x, dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/**
 * Check a position (ENU) with a 95% horizontal radius against fences.
 * radius95 = 0 treats the position as exact.
 */
export function checkGeofences(
  position: Vec3,
  radius95: number,
  fences: readonly Geofence[],
  frame: LocalFrame,
): GeofenceCheck {
  const r = Math.max(0, radius95);
  const results = fences.map((f): GeofenceResult => {
    const d = signedDistanceToFence(position, f, frame);
    const relation: FenceRelation = d > r ? 'inside' : d < -r ? 'outside' : 'uncertain';
    const wrongSide = f.kind === 'keep-out' ? 'inside' : 'outside';
    const verdict = relation === wrongSide ? 'violation' : relation === 'uncertain' ? 'possible-violation' : 'ok';
    return { id: f.id, kind: f.kind, relation, signedDistanceM: d, verdict };
  });
  const status = results.some(x => x.verdict === 'violation')
    ? 'violation'
    : results.some(x => x.verdict === 'possible-violation') ? 'possible-violation' : 'ok';
  return { status, fences: results, radius95: r };
}

// ============================================================
// MAP PROVIDER (pluggable, local)
// ============================================================

/**
 * Source of static obstacles in the ENU frame. Implement this over your own
 * floor plan, occupancy map or splat-derived map. GridStamp ships only the
 * local stub below and calls no external map service.
 */
export interface MapProvider {
  readonly id: string;
  /** True if a robot of radius `clearance` (m) centred at `p` would hit an obstacle. */
  isBlocked(p: Vec3, clearance: number): boolean;
}

export type StubObstacle =
  | { readonly type: 'rect'; readonly min: { x: number; y: number }; readonly max: { x: number; y: number } }
  | { readonly type: 'circle'; readonly center: { x: number; y: number }; readonly radius: number };

/** In-memory map: axis-aligned rectangles and circles in ENU metres. */
export class StubMapProvider implements MapProvider {
  constructor(readonly id: string = 'stub', private readonly obstacles: readonly StubObstacle[] = []) {}

  isBlocked(p: Vec3, clearance: number): boolean {
    for (const o of this.obstacles) {
      if (o.type === 'rect') {
        const dx = Math.max(o.min.x - p.x, 0, p.x - o.max.x);
        const dy = Math.max(o.min.y - p.y, 0, p.y - o.max.y);
        if (Math.hypot(dx, dy) <= clearance) return true;
      } else if (Math.hypot(p.x - o.center.x, p.y - o.center.y) <= o.radius + clearance) {
        return true;
      }
    }
    return false;
  }
}

// ============================================================
// ROUTE PLANNING (2D grid A*)
// ============================================================

export interface RoutePlanOptions {
  readonly frame: LocalFrame;
  readonly fences?: readonly Geofence[];
  readonly map?: MapProvider;
  /** Grid cell size (m). Default 0.5. */
  readonly resolution?: number;
  /** Extra search area around start/goal (m). Default 25. */
  readonly margin?: number;
  /** Robot radius / safety clearance (m). Default 0.3. */
  readonly clearance?: number;
  /** Cruise speed for ETA (m/s). Default 1.0. */
  readonly speedMps?: number;
  /** Refuse grids larger than this (cells). Default 400_000. */
  readonly maxCells?: number;
  /** Line-of-sight smoothing of the grid path. Default true. */
  readonly smooth?: boolean;
}

export interface RouteWaypoint {
  readonly enu: Vec3;
  readonly wgs84: Required<Geodetic>;
}

export interface Route {
  readonly waypoints: readonly RouteWaypoint[];
  readonly distanceM: number;
  readonly etaSeconds: number;
  readonly speedMps: number;
  readonly resolution: number;
  readonly cellsExpanded: number;
  readonly mapId: string | null;
}

export class NoRouteError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NoRouteError';
  }
}

/** Plan a 2D route from `from` to `to` (both ENU; z is ignored and set to 0). */
export function planRoute(from: Vec3, to: Vec3, opts: RoutePlanOptions): Route {
  const res = opts.resolution ?? 0.5;
  const margin = opts.margin ?? 25;
  const clearance = opts.clearance ?? 0.3;
  const speed = opts.speedMps ?? 1.0;
  const maxCells = opts.maxCells ?? 400_000;
  const fences = opts.fences ?? [];
  fences.forEach(validateGeofence);
  if (!(res > 0) || !(speed > 0)) throw new Error('resolution and speedMps must be > 0');

  const bounds = {
    min: { x: Math.min(from.x, to.x) - margin, y: Math.min(from.y, to.y) - margin, z: -res / 2 },
    max: { x: Math.max(from.x, to.x) + margin, y: Math.max(from.y, to.y) + margin, z: res / 2 },
  };
  const grid = new OccupancyGrid(bounds, res);
  const nx = grid.sizeX, ny = grid.sizeY;
  if (nx * ny > maxCells) {
    throw new Error(`Route grid would be ${nx}x${ny} cells (> ${maxCells}); use a coarser resolution or plan in legs`);
  }

  const center = (ix: number, iy: number): Vec3 => ({
    x: bounds.min.x + (ix + 0.5) * res,
    y: bounds.min.y + (iy + 0.5) * res,
    z: 0,
  });

  // Rasterise obstacles + fences into the existing OccupancyGrid.
  const fenceBlocks = (p: Vec3): boolean => fences.some(f => {
    const d = signedDistanceToFence(p, f, opts.frame);
    return f.kind === 'keep-out' ? d > -clearance : d < clearance;
  });
  for (let iy = 0; iy < ny; iy++) {
    for (let ix = 0; ix < nx; ix++) {
      const c = center(ix, iy);
      if ((opts.map && opts.map.isBlocked(c, clearance)) || fenceBlocks(c)) grid.setOccupied(c);
    }
  }

  const cellOf = (p: Vec3): [number, number] => [
    Math.floor((p.x - bounds.min.x) / res),
    Math.floor((p.y - bounds.min.y) / res),
  ];
  const [sx, sy] = cellOf(from);
  const [gx, gy] = cellOf(to);
  if (!grid.isFree(center(sx, sy))) throw new NoRouteError('Start is inside an obstacle or a fence (including clearance)');
  if (!grid.isFree(center(gx, gy))) throw new NoRouteError('Goal is inside an obstacle or a fence (including clearance)');

  // A* over cell indices, 8-connected, octile heuristic, binary heap.
  const N = nx * ny;
  const g = new Float64Array(N).fill(Infinity);
  const parent = new Int32Array(N).fill(-1);
  const closed = new Uint8Array(N);
  const free = new Uint8Array(N);
  for (let iy = 0; iy < ny; iy++) for (let ix = 0; ix < nx; ix++) free[ix + iy * nx] = grid.isFree(center(ix, iy)) ? 1 : 0;
  const start = sx + sy * nx;
  const goal = gx + gy * nx;
  const h = (i: number): number => {
    const dx = Math.abs((i % nx) - gx), dy = Math.abs(Math.floor(i / nx) - gy);
    return (Math.max(dx, dy) + (Math.SQRT2 - 1) * Math.min(dx, dy)) * res;
  };
  const heap = new MinHeap();
  g[start] = 0;
  heap.push(start, h(start));
  let expanded = 0;
  const dirs: [number, number, number][] = [
    [1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1],
    [1, 1, Math.SQRT2], [1, -1, Math.SQRT2], [-1, 1, Math.SQRT2], [-1, -1, Math.SQRT2],
  ];
  while (heap.size > 0) {
    const cur = heap.pop();
    if (closed[cur]) continue;
    closed[cur] = 1;
    expanded++;
    if (cur === goal) break;
    const cx = cur % nx, cy = Math.floor(cur / nx);
    for (const [dx, dy, cost] of dirs) {
      const x = cx + dx, y = cy + dy;
      if (x < 0 || y < 0 || x >= nx || y >= ny) continue;
      const n = x + y * nx;
      if (!free[n] || closed[n]) continue;
      // No corner cutting: a diagonal step needs both orthogonal cells free.
      if (dx !== 0 && dy !== 0 && (!free[cx + dx + cy * nx] || !free[cx + (cy + dy) * nx])) continue;
      const ng = g[cur]! + cost * res;
      if (ng < g[n]!) {
        g[n] = ng;
        parent[n] = cur;
        heap.push(n, ng + h(n));
      }
    }
  }
  if (!closed[goal]) throw new NoRouteError('No route: goal is unreachable within the planning area');

  const cells: number[] = [];
  for (let c = goal; c !== -1; c = parent[c]!) cells.push(c);
  cells.reverse();
  let pts: Vec3[] = cells.map(c => center(c % nx, Math.floor(c / nx)));
  pts[0] = { x: from.x, y: from.y, z: 0 };
  pts[pts.length - 1] = { x: to.x, y: to.y, z: 0 };
  if (opts.smooth !== false) pts = smoothPath(pts, grid, res);

  const distanceM = pathLength(pts);
  return {
    waypoints: pts.map(p => ({ enu: p, wgs84: opts.frame.toGeodetic(p) })),
    distanceM,
    etaSeconds: distanceM / speed,
    speedMps: speed,
    resolution: res,
    cellsExpanded: expanded,
    mapId: opts.map?.id ?? null,
  };
}

/** Greedy line-of-sight smoothing using OccupancyGrid.isLineFree. */
function smoothPath(pts: Vec3[], grid: OccupancyGrid, res: number): Vec3[] {
  if (pts.length <= 2) return pts;
  const out: Vec3[] = [pts[0]!];
  let i = 0;
  while (i < pts.length - 1) {
    let j = pts.length - 1;
    while (j > i + 1 && !grid.isLineFree(pts[i]!, pts[j]!, res / 4)) j--;
    out.push(pts[j]!);
    i = j;
  }
  return out;
}

function pathLength(pts: readonly Vec3[]): number {
  let d = 0;
  for (let i = 1; i < pts.length; i++) d += Math.hypot(pts[i]!.x - pts[i - 1]!.x, pts[i]!.y - pts[i - 1]!.y);
  return d;
}

/**
 * Remaining distance along a route from a position (projected onto the
 * nearest segment), and ETA at `speedMps` (default the route's speed).
 */
export function remainingRoute(route: Route, position: Vec3, speedMps?: number): { remainingM: number; etaSeconds: number; segment: number } {
  const pts = route.waypoints.map(w => w.enu);
  if (pts.length < 2) return { remainingM: 0, etaSeconds: 0, segment: 0 };
  let best = { d: Infinity, seg: 0, t: 0 };
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i]!, b = pts[i + 1]!;
    const dx = b.x - a.x, dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((position.x - a.x) * dx + (position.y - a.y) * dy) / len2));
    const d = Math.hypot(position.x - (a.x + t * dx), position.y - (a.y + t * dy));
    if (d < best.d) best = { d, seg: i, t };
  }
  const a = pts[best.seg]!, b = pts[best.seg + 1]!;
  let remaining = (1 - best.t) * Math.hypot(b.x - a.x, b.y - a.y);
  for (let i = best.seg + 1; i < pts.length - 1; i++) remaining += Math.hypot(pts[i + 1]!.x - pts[i]!.x, pts[i + 1]!.y - pts[i]!.y);
  const v = speedMps ?? route.speedMps;
  return { remainingM: remaining, etaSeconds: v > 0 ? remaining / v : Infinity, segment: best.seg };
}

/** Minimal binary min-heap of (index, priority). */
class MinHeap {
  private idx: number[] = [];
  private pri: number[] = [];

  get size(): number {
    return this.idx.length;
  }

  push(i: number, p: number): void {
    this.idx.push(i);
    this.pri.push(p);
    let c = this.idx.length - 1;
    while (c > 0) {
      const par = (c - 1) >> 1;
      if (this.pri[par]! <= this.pri[c]!) break;
      this.swap(c, par);
      c = par;
    }
  }

  pop(): number {
    const top = this.idx[0]!;
    const lastI = this.idx.pop()!;
    const lastP = this.pri.pop()!;
    if (this.idx.length > 0) {
      this.idx[0] = lastI;
      this.pri[0] = lastP;
      let c = 0;
      for (;;) {
        const l = 2 * c + 1, r = l + 1;
        let m = c;
        if (l < this.idx.length && this.pri[l]! < this.pri[m]!) m = l;
        if (r < this.idx.length && this.pri[r]! < this.pri[m]!) m = r;
        if (m === c) break;
        this.swap(c, m);
        c = m;
      }
    }
    return top;
  }

  private swap(a: number, b: number): void {
    [this.idx[a], this.idx[b]] = [this.idx[b]!, this.idx[a]!];
    [this.pri[a], this.pri[b]] = [this.pri[b]!, this.pri[a]!];
  }
}
