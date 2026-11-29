import { describe, expect, it } from 'vitest';
import type { Door, Floor, Wall } from '$lib/models/types';
import { createDefaultProject } from '$lib/stores/project';
import { buildSnapGeometry, findSnap, measureReading, wallFaceLengths, wallFaces } from '$lib/utils/osnap';
import { roomBoxSize, roomDisplayArea } from '$lib/utils/roomArea';
import { resolveRoomGeometry, resolveRooms } from '$lib/utils/roomDetection';
import { floorNetArea } from '$lib/utils/technicalSheet';
import { wallDimensionLabel } from '$lib/utils/wallDimensionLabel';
import { formatArea, formatLength, parseLengthInput, upgradeSettings, ABNT_SETTINGS, type LengthStyle } from '$lib/stores/settings';

/** A room 4,00 x 3,00 m inside, 15 cm walls: centrelines 415 x 315, outside 430 x 330. */
function room(): Floor {
  const p = [{ x: 0, y: 0 }, { x: 415, y: 0 }, { x: 415, y: 315 }, { x: 0, y: 315 }];
  const floor = createDefaultProject('Medidas').floors[0];
  floor.walls = p.map((start, i): Wall => ({ id: `w${i}`, start, end: p[(i + 1) % 4], thickness: 15, height: 280, color: '#eee' }));
  return floor;
}
const near = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y) < 1e-6;

describe('what a tape measure reads on a drawn room', () => {
  it('gives each face its own length: 4,00 m inside, 4,30 m outside, 4,15 m on the centreline', () => {
    const floor = room();
    const top = floor.walls[0];
    const faces = wallFaceLengths(top, floor);
    expect([faces.left, faces.right].sort((a, b) => a - b)).toEqual([400, 430]);
    expect(wallDimensionLabel(top, floor.walls, 'edge').exact).toBe(400);
    expect(wallDimensionLabel(top, floor.walls, 'centerline').exact).toBe(415);
  });

  it('prints the net room area ("área útil") and clear room size, not the centreline ones', () => {
    const floor = room();
    const [label] = resolveRooms(floor);
    expect(label.area).toBeCloseTo(13.07, 2); // centreline polygon
    expect(roomDisplayArea(label, floor, 'net')).toBe(12);
    expect(roomDisplayArea(label, floor, 'centerline')).toBeCloseTo(13.07, 2);
    expect(floorNetArea(floor)).toBe(12); // the sheet's "ÁREA ÚTIL"
    const [{ polygon }] = resolveRoomGeometry(floor);
    expect(roomBoxSize(polygon, floor.walls, true)).toEqual({ width: 400, depth: 300 });
    expect(roomBoxSize(polygon, floor.walls, false)).toEqual({ width: 415, depth: 315 });
  });
});

describe('object snaps for the measure and dimension tools', () => {
  it('lands on the inner and outer corners, not on the wall centreline', () => {
    const floor = room(), geometry = buildSnapGeometry(floor);
    expect(findSnap(geometry, { x: 9, y: 10 }, 5)).toEqual({ point: { x: 7.5, y: 7.5 }, kind: 'endpoint' });
    expect(findSnap(geometry, { x: -6, y: -9 }, 5)).toEqual({ point: { x: -7.5, y: -7.5 }, kind: 'endpoint' });
    expect(findSnap(geometry, { x: 405, y: 309 }, 5)).toEqual({ point: { x: 407.5, y: 307.5 }, kind: 'endpoint' });
  });

  it('measures the clear span face to face with Shift (ortho) and the perpendicular', () => {
    const floor = room(), geometry = buildSnapGeometry(floor);
    const start = findSnap(geometry, { x: 9, y: 150 }, 5);
    expect(start).toEqual({ point: { x: 7.5, y: 150 }, kind: 'nearest' });
    const end = findSnap(geometry, { x: 405, y: 158 }, 5, start.point, true);
    expect(end.point).toEqual({ x: 407.5, y: 150 });
    expect(measureReading(start.point, end.point)).toMatchObject({ distance: 400, dx: 400, dy: 0, angle: 0 });
    // Without Shift, the foot of the perpendicular onto the far face is offered.
    const perpendicular = findSnap(geometry, { x: 406, y: 151 }, 5, start.point, false);
    expect(perpendicular).toEqual({ point: { x: 407.5, y: 150 }, kind: 'perpendicular' });
  });

  it('opens the face at a door and offers its jambs', () => {
    const floor = room();
    floor.doors = [{ id: 'd', wallId: 'w0', position: 0.5, width: 80, height: 210, type: 'single', swingDirection: 'left', flipSide: false } as Door];
    const inner = wallFaces(floor.walls[0], floor, { openings: true }).find(f => f.segments.some(s => s.a.y === 7.5))!;
    const ends = inner.segments.flatMap(s => [s.a.x, s.b.x]).sort((a, b) => a - b);
    expect(ends).toEqual([7.5, 167.5, 247.5, 407.5]);
    const geometry = buildSnapGeometry(floor);
    expect(findSnap(geometry, { x: 169, y: 9 }, 5)).toEqual({ point: { x: 167.5, y: 7.5 }, kind: 'endpoint' });
    // Door width measured jamb to jamb: 80 cm.
    expect(measureReading({ x: 167.5, y: 7.5 }, { x: 247.5, y: 7.5 }).distance).toBe(80);
  });

  it('cuts a face where a partition meets it (T junction)', () => {
    const floor = room();
    floor.walls.push({ id: 'p', start: { x: 200, y: 0 }, end: { x: 200, y: 315 }, thickness: 10, height: 280, color: '#eee' });
    const geometry = buildSnapGeometry(floor);
    expect(findSnap(geometry, { x: 194, y: 9 }, 4)).toEqual({ point: { x: 195, y: 7.5 }, kind: 'endpoint' });
    expect(findSnap(geometry, { x: 206, y: 9 }, 4)).toEqual({ point: { x: 205, y: 7.5 }, kind: 'endpoint' });
    // The partition's own faces start at the outer wall's face, not inside it.
    const ends = wallFaces(floor.walls[4], floor).flatMap(f => f.segments.flatMap(s => [s.a.y, s.b.y]));
    expect(Math.min(...ends)).toBe(7.5);
    expect(Math.max(...ends)).toBe(307.5);
  });

  it('treats a wall drawn in two straight pieces as one face', () => {
    const floor = room();
    const top = floor.walls[0];
    floor.walls.splice(0, 1, { ...top, id: 'a', end: { x: 200, y: 0 } }, { ...top, id: 'b', start: { x: 200, y: 0 } });
    const geometry = buildSnapGeometry(floor);
    const hit = findSnap(geometry, { x: 200, y: 9 }, 4);
    expect(hit.kind).not.toBe('endpoint');
    expect(near(hit.point, { x: 200, y: 7.5 })).toBe(true);
  });

  it('snaps to furniture corners and column centres', () => {
    const floor = room();
    floor.columns = [{ id: 'c', position: { x: 100, y: 100 }, rotation: 0, shape: 'square', diameter: 20, height: 280, color: '#999' }];
    const geometry = buildSnapGeometry(floor);
    expect(findSnap(geometry, { x: 91, y: 91 }, 4)).toEqual({ point: { x: 90, y: 90 }, kind: 'endpoint' });
    expect(findSnap(geometry, { x: 101, y: 99 }, 4)).toEqual({ point: { x: 100, y: 100 }, kind: 'center' });
  });
});

describe('AutoCAD-style lengths', () => {
  const style = (unit: LengthStyle['unit'], decimals = 2, comma = true): LengthStyle => ({ unit, decimals, comma, areaBasis: 'net' });
  it('writes fixed precision with a decimal comma in Portuguese', () => {
    expect(formatLength(415, 'metric', style('m'))).toBe('4,15 m');
    expect(formatLength(400, 'metric', style('m'))).toBe('4,00 m');
    expect(formatLength(7.5, 'metric', style('m'))).toBe('0,08 m');
    expect(formatLength(7.5, 'metric', style('m', 3))).toBe('0,075 m');
    expect(formatLength(415, 'metric', style('cm'))).toBe('415 cm');
    expect(formatLength(415.25, 'metric', style('cm', 3))).toBe('415,3 cm');
    expect(formatLength(415.25, 'metric', style('mm', 3))).toBe('4153 mm');
    expect(formatLength(-0.001, 'metric', style('m'))).toBe('0,00 m');
    expect(formatArea(12, 'metric', style('m'))).toBe('12,00 m²');
    expect(formatLength(415, 'metric', style('m', 2, false))).toBe('4.15 m');
  });

  it('keeps the classic labels when lengths are automatic', () => {
    const classic = style('auto', 2, false);
    expect(formatLength(400, 'metric', classic)).toBe('4 m');
    expect(formatLength(86, 'metric', classic)).toBe('86 cm');
    expect(formatArea(12, 'metric', classic)).toBe('12.0 m²');
  });

  it('accepts a decimal comma when typing a length', () => {
    expect(parseLengthInput('4,15 m', 'metric')).toBeCloseTo(415);
    expect(parseLengthInput('415,5', 'metric')).toBeCloseTo(415.5);
    expect(parseLengthInput('4.15m', 'metric')).toBeCloseTo(415);
    expect(parseLengthInput('1,2,3', 'metric')).toBeNull();
  });

  it('gives Portuguese users the Brazilian standard once, and leaves later choices alone', () => {
    expect(upgradeSettings({}, 'pt')).toMatchObject(ABNT_SETTINGS);
    expect(upgradeSettings({ wallMeasureMode: 'centerline', gridSize: 10 }, 'pt')).toMatchObject({ ...ABNT_SETTINGS, gridSize: 10 });
    expect(upgradeSettings({}, 'en')).toMatchObject({ lengthUnit: 'auto', wallMeasureMode: 'centerline', areaBasis: 'centerline' });
    expect(upgradeSettings({ settingsVersion: 2, wallMeasureMode: 'centerline', lengthUnit: 'cm' }, 'pt'))
      .toMatchObject({ wallMeasureMode: 'centerline', lengthUnit: 'cm' });
  });
});

describe('clear spans and printed numbers', () => {
  it('stops a partition at the faces of the walls it meets in a T', () => {
    const floor = room();
    const partition: Wall = { id: 'p', start: { x: 200, y: 0 }, end: { x: 200, y: 315 }, thickness: 10, height: 280, color: '#eee' };
    floor.walls.push(partition);
    expect(wallDimensionLabel(partition, floor.walls, 'edge').exact).toBe(300);
    expect(wallFaceLengths(partition, floor)).toEqual({ left: 300, right: 300 });
  });

  it('rounds sheet numbers like a calculator', async () => {
    const { formatMeters, formatSquareMeters } = await import('$lib/utils/sheetFrame');
    expect(formatMeters(202.5, 'pt')).toBe('2,03');
    expect(formatMeters(187.5, 'pt')).toBe('1,88');
    expect(formatSquareMeters(6.075, 'pt')).toBe('6,08 m²');
  });
});
