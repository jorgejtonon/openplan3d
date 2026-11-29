/**
 * The area printed for a room. Rooms are traced on wall centrelines, so `room.area` includes half
 * of every surrounding wall; a tape measure (and "área útil" in Brazilian practice) only sees the
 * floor between the faces. With Settings → Room areas = net, labels, schedules, sheets and exports
 * all show the area inside the faces; the centreline area stays available as `room.area`.
 */
import type { Floor, Room, Wall } from '$lib/models/types';
import { currentLengthStyle } from '$lib/stores/settings';
import { resolveRoomGeometry } from './roomDetection';
import { roomHoles } from './roomNesting';
import { interiorRoomArea } from './interiorArea';

type AreaFloor = Pick<Floor, 'walls' | 'rooms'>;

const roomKey = (walls: string[]) => [...walls].sort().join('|');

function signature(floor: AreaFloor): string {
  return floor.walls.map(w => `${w.id}:${w.start.x},${w.start.y},${w.end.x},${w.end.y},${w.thickness},${w.curvePoint ? `${w.curvePoint.x},${w.curvePoint.y}` : ''}`).join(';')
    + '#' + (floor.rooms ?? []).map(r => `${roomKey(r.walls)}:${r.floorOpening ? 1 : 0}`).join(';');
}

/** Walls whose body can reach the room: cheaper and well inside the area integrator's budget. */
function nearbyWalls(ring: { x: number; y: number }[], walls: Wall[]): Wall[] {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of ring) { minX = Math.min(minX, p.x); minY = Math.min(minY, p.y); maxX = Math.max(maxX, p.x); maxY = Math.max(maxY, p.y); }
  return walls.filter(w => {
    const pad = w.thickness / 2 + 1;
    const xs = [w.start.x, w.end.x, w.curvePoint?.x ?? w.start.x], ys = [w.start.y, w.end.y, w.curvePoint?.y ?? w.start.y];
    return Math.max(...xs) + pad >= minX && Math.min(...xs) - pad <= maxX && Math.max(...ys) + pad >= minY && Math.min(...ys) - pad <= maxY;
  });
}

const cache = new Map<string, Map<string, number | null>>();

/** Net (between faces) area of every room on the floor, in m², keyed by the room's wall set. */
export function netRoomAreas(floor: AreaFloor): Map<string, number | null> {
  const sig = signature(floor);
  const hit = cache.get(sig);
  if (hit) return hit;
  const geometry = resolveRoomGeometry(floor, floor.rooms ?? []);
  const holes = roomHoles(geometry.map(g => g.polygon));
  const areas = new Map<string, number | null>();
  geometry.forEach((g, i) => {
    const area = g.room.floorOpening ? 0 : interiorRoomArea(g.polygon, holes[i], nearbyWalls(g.polygon, floor.walls));
    areas.set(roomKey(g.room.walls), area);
  });
  cache.set(sig, areas);
  if (cache.size > 12) cache.delete(cache.keys().next().value!);
  return areas;
}

/** Area to print for a room (m²): net or centreline, as Settings say; centreline when net is unknown. */
export function roomDisplayArea(room: Room, floor: AreaFloor, basis = currentLengthStyle().areaBasis): number {
  if (basis !== 'net' || room.floorOpening) return room.area;
  return netRoomAreas(floor).get(roomKey(room.walls)) ?? room.area;
}

/**
 * Width and depth of a room's bounding box, in cm: on centrelines, or (clear) between the faces
 * of the walls lying on each side of the box, as a tape measure reads them.
 */
export function roomBoxSize(ring: { x: number; y: number }[], walls: Wall[], clear: boolean): { width: number; depth: number } {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of ring) { minX = Math.min(minX, p.x); minY = Math.min(minY, p.y); maxX = Math.max(maxX, p.x); maxY = Math.max(maxY, p.y); }
  if (!clear) return { width: maxX - minX, depth: maxY - minY };
  const straight = walls.filter(w => !w.curvePoint);
  /** Half thickness of the walls running along x = value (vertical) or y = value (horizontal). */
  const inset = (axis: 'x' | 'y', value: number, from: number, to: number) => {
    let half = 0;
    for (const w of straight) {
      const other = axis === 'x' ? 'y' : 'x';
      if (Math.abs(w.start[axis] - value) > 0.5 || Math.abs(w.end[axis] - value) > 0.5) continue;
      const lo = Math.min(w.start[other], w.end[other]), hi = Math.max(w.start[other], w.end[other]);
      if (hi - lo > 0.5 && hi > from + 0.5 && lo < to - 0.5) half = Math.max(half, w.thickness / 2);
    }
    return half;
  };
  const width = maxX - minX - inset('x', minX, minY, maxY) - inset('x', maxX, minY, maxY);
  const depth = maxY - minY - inset('y', minY, minX, maxX) - inset('y', maxY, minX, maxX);
  return { width: Math.max(0, width), depth: Math.max(0, depth) };
}
