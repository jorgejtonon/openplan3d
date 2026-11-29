/**
 * Object snaps (OSNAP) for the plan's measuring tools, in the AutoCAD sense: the measure and
 * dimension tools land exactly on a wall face corner, a door jamb, a face midpoint, the foot of a
 * perpendicular or the nearest point of a face, instead of wherever the mouse was.
 *
 * Walls are modelled on their centreline, so the faces a tape measure touches are derived here:
 * each wall side is offset by half its thickness, capped square at ends joined to another wall,
 * then clipped where it runs inside another wall's body and opened where a door or window cuts
 * it. What remains are the visible faces; their ends are real corners and jambs.
 */
import type { Floor, Point, Wall } from '$lib/models/types';
import { wallPathProfile, wallPathSpans } from './wallProfiles';
import { columnPlanCorners } from './columnPlanGeometry';
import { getFurnitureSize } from './furnitureCatalog';
import { stairPlanRegions } from './stairPlanGeometry';

export type SnapKind = 'endpoint' | 'midpoint' | 'perpendicular' | 'nearest' | 'center' | 'axis';

export interface SnapSegment {
  a: Point;
  b: Point;
  /** Whether a and b are real corners (false where a curved wall's facets meet). */
  ends: [boolean, boolean];
  /** Midpoints are offered for wall faces and object edges, not for helper lines across a wall. */
  midpoint: boolean;
}

export interface SnapGeometry {
  segments: SnapSegment[];
  points: { point: Point; kind: SnapKind }[];
}

export interface SnapResult {
  point: Point;
  kind: SnapKind | null;
}

/** Screen radius, in pixels, within which a feature captures the cursor (AutoCAD's APERTURE). */
export const SNAP_APERTURE_PX = 14;
const JOIN_TOLERANCE = 1.5;

const sub = (a: Point, b: Point) => ({ x: a.x - b.x, y: a.y - b.y });
const dist = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
const clean = (v: number) => Math.round(v * 1e6) / 1e6;
/** Interpolation, rounded to a millionth of a centimetre so corners land on exact values. */
const lerp = (a: Point, b: Point, t: number) => ({ x: clean(a.x + (b.x - a.x) * t), y: clean(a.y + (b.y - a.y) * t) });

/** Unit direction leaving `point` along a wall that ends there (straight walls only). */
function away(wall: Wall, point: Point): Point | null {
  if (wall.curvePoint) return null;
  const other = dist(wall.start, point) < JOIN_TOLERANCE ? wall.end : wall.start, len = dist(other, point);
  return len > 1e-6 ? { x: (other.x - point.x) / len, y: (other.y - point.y) / len } : null;
}

/**
 * How a wall end meets other wall ends: not at all, at a corner (capped square so the corner
 * closes), or as the straight continuation of a wall of the same thickness (no cap and no corner:
 * a wall drawn in two pieces still has one face).
 */
function endJoint(point: Point, wall: Wall, walls: Wall[]): 'free' | 'corner' | 'straight' {
  const meeting = walls.filter(o => o !== wall && (dist(o.start, point) < JOIN_TOLERANCE || dist(o.end, point) < JOIN_TOLERANCE));
  if (!meeting.length) return 'free';
  const mine = away(wall, point);
  if (mine && meeting.length === 1 && Math.abs(meeting[0].thickness - wall.thickness) < 0.01) {
    const theirs = away(meeting[0], point);
    if (theirs && mine.x * theirs.x + mine.y * theirs.y < -0.99985) return 'straight';
  }
  return 'corner';
}

function endJoined(point: Point, wall: Wall, walls: Wall[]): boolean {
  return endJoint(point, wall, walls) === 'corner';
}

/** Body of a wall span: a rectangle around its centreline, with square caps where requested. */
function spanBody(start: Point, end: Point, half: number, capStart: number, capEnd: number): Point[] | null {
  const length = dist(start, end);
  if (!(length > 1e-6) || !(half > 0)) return null;
  const ux = (end.x - start.x) / length, uy = (end.y - start.y) / length, nx = -uy, ny = ux;
  const s = { x: start.x - ux * capStart, y: start.y - uy * capStart }, e = { x: end.x + ux * capEnd, y: end.y + uy * capEnd };
  return [
    { x: s.x + nx * half, y: s.y + ny * half }, { x: e.x + nx * half, y: e.y + ny * half },
    { x: e.x - nx * half, y: e.y - ny * half }, { x: s.x - nx * half, y: s.y - ny * half },
  ];
}

/** Parameter interval (0..1) of segment a→b inside convex polygon `poly`, or null when the segment
 * only touches it (a face lying on another wall's face or cap is not hidden by it). */
function insideInterval(a: Point, b: Point, poly: Point[], tolerance = 1e-6): [number, number] | null {
  let t0 = 0, t1 = 1;
  const d = sub(b, a);
  const cx = poly.reduce((s, p) => s + p.x, 0) / poly.length, cy = poly.reduce((s, p) => s + p.y, 0) / poly.length;
  const planes: { p: Point; nx: number; ny: number }[] = [];
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i], q = poly[(i + 1) % poly.length];
    let nx = -(q.y - p.y), ny = q.x - p.x;
    const len = Math.hypot(nx, ny);
    if (len < 1e-9) continue;
    nx /= len; ny /= len;
    // Inward normal: toward the centroid.
    if ((cx - p.x) * nx + (cy - p.y) * ny < 0) { nx = -nx; ny = -ny; }
    planes.push({ p, nx, ny });
    const f0 = (a.x - p.x) * nx + (a.y - p.y) * ny, fd = d.x * nx + d.y * ny;
    if (Math.abs(fd) < 1e-12) { if (f0 <= tolerance) return null; continue; }
    const t = -f0 / fd;
    if (fd > 0) t0 = Math.max(t0, t); else t1 = Math.min(t1, t);
    if (t0 >= t1) return null;
  }
  // Exact boundaries, but only when the middle of the piece is really inside.
  const m = lerp(a, b, (t0 + t1) / 2);
  if (planes.some(({ p, nx, ny }) => (m.x - p.x) * nx + (m.y - p.y) * ny <= tolerance)) return null;
  return t1 - t0 > 1e-9 ? [t0, t1] : null;
}

/** [0,1] minus the given intervals. */
function remaining(cuts: [number, number][]): [number, number][] {
  const sorted = cuts.map(([a, b]) => [Math.max(0, a), Math.min(1, b)] as [number, number]).filter(([a, b]) => b > a).sort((p, q) => p[0] - q[0]);
  const out: [number, number][] = [];
  let at = 0;
  for (const [a, b] of sorted) {
    if (a > at) out.push([at, a]);
    at = Math.max(at, b);
  }
  if (at < 1) out.push([at, 1]);
  return out.filter(([a, b]) => b - a > 1e-6);
}


interface FaceOptions { openings?: boolean }

/**
 * Visible faces of one wall, as segments, with or without the gaps doors and windows cut.
 * `side` +1 is the left of start→end (screen coordinates), −1 the right.
 */
export function wallFaces(wall: Wall, floor: Pick<Floor, 'walls' | 'doors' | 'windows'>, options: FaceOptions = {}): { side: 1 | -1; segments: SnapSegment[] }[] {
  const walls = floor.walls, half = wall.thickness / 2;
  if (!(half > 0)) return [];
  const spans = wallPathSpans(wall);
  const capStart = endJoined(wall.start, wall, walls) ? half : 0, capEnd = endJoined(wall.end, wall, walls) ? half : 0;
  const startStraight = endJoint(wall.start, wall, walls) === 'straight', endStraight = endJoint(wall.end, wall, walls) === 'straight';
  // Bodies of every other wall (all spans), the clippers for this wall's faces.
  const others: Point[][] = [];
  for (const other of walls) {
    if (other === wall || !(other.thickness > 0)) continue;
    const oHalf = other.thickness / 2;
    const oSpans = wallPathSpans(other);
    const oCapS = endJoined(other.start, other, walls) ? oHalf : 0, oCapE = endJoined(other.end, other, walls) ? oHalf : 0;
    oSpans.forEach((span, i) => {
      const body = spanBody(span.start, span.end, oHalf, i === 0 ? oCapS : 0, i === oSpans.length - 1 ? oCapE : 0);
      if (body) others.push(body);
    });
  }
  // Openings as distance intervals along the wall path.
  const profile = wallPathProfile(wall);
  const holes = !options.openings ? [] : [...floor.doors, ...floor.windows].filter(o => o.wallId === wall.id && Number.isFinite(o.position) && o.width > 0)
    .map(o => { const c = profile.distanceAt(o.position); return [Math.max(0, c - o.width / 2), Math.min(profile.length, c + o.width / 2)] as [number, number]; })
    .filter(([l, r]) => r > l);

  const result: { side: 1 | -1; segments: SnapSegment[] }[] = [];
  for (const side of [1, -1] as const) {
    const segments: SnapSegment[] = [];
    let walked = 0;
    spans.forEach((span, i) => {
      const length = dist(span.start, span.end);
      if (length < 1e-6) return;
      const ux = (span.end.x - span.start.x) / length, uy = (span.end.y - span.start.y) / length;
      const nx = -uy * side * half, ny = ux * side * half;
      const cs = i === 0 ? capStart : 0, ce = i === spans.length - 1 ? capEnd : 0;
      const a = { x: span.start.x - ux * cs + nx, y: span.start.y - uy * cs + ny };
      const b = { x: span.end.x + ux * ce + nx, y: span.end.y + uy * ce + ny };
      const total = length + cs + ce;
      const cuts: [number, number][] = [];
      for (const body of others) { const hit = insideInterval(a, b, body); if (hit) cuts.push(hit); }
      for (const [l, r] of holes) {
        // Distance along the path → parameter on this (capped) face segment.
        const from = (l - walked + cs) / total, to = (r - walked + cs) / total;
        if (to > 0 && from < 1) cuts.push([from, to]);
      }
      for (const [t0, t1] of remaining(cuts)) {
        const realStart = !(t0 < 1e-6 && (i > 0 || startStraight)), realEnd = !(t1 > 1 - 1e-6 && (i < spans.length - 1 || endStraight));
        segments.push({ a: lerp(a, b, t0), b: lerp(a, b, t1), ends: [realStart, realEnd], midpoint: !wall.curvePoint });
      }
      walked += length;
    });
    result.push({ side, segments });
  }
  return result;
}

/** Length of each face of a straight wall, between the corners it meets (openings ignored). */
export function wallFaceLengths(wall: Wall, floor: Pick<Floor, 'walls' | 'doors' | 'windows'>): { left: number; right: number } {
  const faces = wallFaces(wall, floor, { openings: false });
  const total = (side: 1 | -1) => faces.find(f => f.side === side)?.segments.reduce((s, seg) => s + dist(seg.a, seg.b), 0) ?? 0;
  return { left: total(1), right: total(-1) };
}

function rectangle(center: Point, halfWidth: number, halfDepth: number, degrees: number): Point[] {
  const angle = degrees * Math.PI / 180, c = Math.cos(angle), s = Math.sin(angle);
  return [[-halfWidth, -halfDepth], [halfWidth, -halfDepth], [halfWidth, halfDepth], [-halfWidth, halfDepth]]
    .map(([x, y]) => ({ x: center.x + x * c - y * s, y: center.y + x * s + y * c }));
}

function ring(points: Point[], midpoint = true): SnapSegment[] {
  return points.map((a, i) => ({ a, b: points[(i + 1) % points.length], ends: [true, true] as [boolean, boolean], midpoint }));
}

/** Everything the measuring tools can snap to on a floor. */
export function buildSnapGeometry(floor: Floor): SnapGeometry {
  const segments: SnapSegment[] = [];
  const points: SnapGeometry['points'] = [];
  for (const wall of floor.walls) {
    const faces = wallFaces(wall, floor, { openings: true });
    for (const face of faces) segments.push(...face.segments);
    // Lines across the wall at each face gap (jambs, free ends): nearest/perpendicular targets.
    const left = faces.find(f => f.side === 1)?.segments ?? [], right = faces.find(f => f.side === -1)?.segments ?? [];
    const half = wall.thickness / 2;
    for (const seg of left) {
      for (const [p, real] of [[seg.a, seg.ends[0]], [seg.b, seg.ends[1]]] as const) {
        if (!real) continue;
        const across = right.flatMap(r => [r.a, r.b]).find(q => Math.abs(dist(p, q) - wall.thickness) < 0.75 && dist(p, q) <= half * 2 + 0.75);
        if (across) segments.push({ a: p, b: across, ends: [false, false], midpoint: false });
      }
    }
    points.push({ point: wall.start, kind: 'axis' }, { point: wall.end, kind: 'axis' });
  }
  for (const column of floor.columns ?? []) {
    if (column.shape === 'square') segments.push(...ring(columnPlanCorners(column)));
    else {
      const r = column.diameter / 2;
      for (const [dx, dy] of [[r, 0], [0, r], [-r, 0], [0, -r]]) points.push({ point: { x: column.position.x + dx, y: column.position.y + dy }, kind: 'endpoint' });
    }
    points.push({ point: column.position, kind: 'center' });
  }
  for (const item of floor.furniture ?? []) {
    const { width, depth } = getFurnitureSize(item);
    if (!(Math.abs(width) > 0 && Math.abs(depth) > 0)) continue;
    segments.push(...ring(rectangle(item.position, Math.abs(width) / 2, Math.abs(depth) / 2, item.rotation || 0)));
    points.push({ point: item.position, kind: 'center' });
  }
  for (const stair of floor.stairs ?? []) {
    for (const r of stairPlanRegions(stair)) {
      const local = { x: r.x + r.width / 2, y: r.y + r.height / 2 };
      const angle = stair.rotation * Math.PI / 180, c = Math.cos(angle), s = Math.sin(angle);
      const center = { x: stair.position.x + local.x * c - local.y * s, y: stair.position.y + local.x * s + local.y * c };
      segments.push(...ring(rectangle(center, r.width / 2, r.height / 2, stair.rotation)));
    }
  }
  for (const item of [...floor.measurements ?? [], ...floor.annotations ?? []]) {
    points.push({ point: { x: item.x1, y: item.y1 }, kind: 'endpoint' }, { point: { x: item.x2, y: item.y2 }, kind: 'endpoint' });
  }
  return { segments, points };
}

function project(p: Point, a: Point, b: Point): { point: Point; t: number } {
  const d = sub(b, a), len2 = d.x * d.x + d.y * d.y;
  const t = len2 > 0 ? ((p.x - a.x) * d.x + (p.y - a.y) * d.y) / len2 : 0;
  return { point: lerp(a, b, t), t };
}

const PRIORITY: Record<SnapKind, number> = { endpoint: 0, center: 0, midpoint: 1, perpendicular: 1, axis: 2, nearest: 3 };

/**
 * The snapped point for a cursor position. `aperture` is in plan units (cm): divide
 * SNAP_APERTURE_PX by the zoom. With `base` (the first point of a measure), the foot of the
 * perpendicular onto a face is offered too. With `ortho`, the result is forced horizontal or
 * vertical from `base`, keeping the snapped feature's coordinate (measure a clear span straight).
 */
export function findSnap(geometry: SnapGeometry, cursor: Point, aperture: number, base: Point | null = null, ortho = false): SnapResult {
  let best: SnapResult & { score: number } = { point: cursor, kind: null, score: Infinity };
  const offer = (point: Point, kind: SnapKind) => {
    const d = dist(point, cursor);
    if (d > aperture) return;
    // Points beat lines; among the same rank the closest wins.
    const score = PRIORITY[kind] * aperture * 2 + d;
    if (score < best.score) best = { point, kind, score };
  };
  for (const seg of geometry.segments) {
    if (seg.ends[0]) offer(seg.a, 'endpoint');
    if (seg.ends[1]) offer(seg.b, 'endpoint');
    if (seg.midpoint && dist(seg.a, seg.b) > 1) offer(lerp(seg.a, seg.b, 0.5), 'midpoint');
    if (base) {
      const foot = project(base, seg.a, seg.b);
      if (foot.t > 1e-6 && foot.t < 1 - 1e-6 && dist(foot.point, base) > 0.5) offer(foot.point, 'perpendicular');
    }
    const near = project(cursor, seg.a, seg.b);
    if (near.t >= 0 && near.t <= 1) offer(near.point, 'nearest');
  }
  for (const { point, kind } of geometry.points) offer(point, kind);
  let { point, kind } = best;
  if (ortho && base) {
    const horizontal = Math.abs(cursor.x - base.x) >= Math.abs(cursor.y - base.y);
    point = horizontal ? { x: point.x, y: base.y } : { x: base.x, y: point.y };
  }
  return { point, kind };
}

/** Distance, its horizontal and vertical parts, and the angle (degrees, counter-clockwise from +X as on paper). */
export function measureReading(a: Point, b: Point) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const angle = ((Math.atan2(-dy, dx) * 180 / Math.PI) + 360) % 360;
  return { distance: Math.hypot(dx, dy), dx: Math.abs(dx), dy: Math.abs(dy), angle };
}
