import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';

// A room 4.00 x 3.00 m inside (15 cm walls on 415 x 315 centrelines), with two notes marking where
// the clicks go: just inside the left face and near the right face, slightly off the same line.
const project = {
  id: 'measure-precision', name: 'Measure precision', createdAt: '2026-11-29T00:00:00.000Z', updatedAt: '2026-11-29T00:00:00.000Z',
  activeFloorId: 'f0',
  floors: [{
    id: 'f0', name: 'Ground', level: 0,
    walls: [[0, 0, 415, 0], [415, 0, 415, 315], [415, 315, 0, 315], [0, 315, 0, 0]].map(([x1, y1, x2, y2], i) => ({
      id: `w${i}`, start: { x: x1, y: y1 }, end: { x: x2, y: y2 }, thickness: 15, height: 280, color: '#eeeeee',
    })),
    rooms: [], doors: [], windows: [], furniture: [], stairs: [], columns: [], guides: [], measurements: [], annotations: [],
    textAnnotations: [
      { id: 'p1', x: 10, y: 100, text: 'P1', fontSize: 12, color: '#1e293b', rotation: 0 },
      { id: 'p2', x: 404, y: 106, text: 'P2', fontSize: 12, color: '#1e293b', rotation: 0 },
    ],
  }],
};

test('measures face to face exactly, with object snaps and Shift, and labels clear spans and net area', async ({ page }) => {
  await page.addInitScript(() => {
    // Brazilian standard in English, so labels read 4.00 m (the decimal comma is unit-tested).
    localStorage.setItem('o3d_settings', JSON.stringify({ lengthUnit: 'm', lengthDecimals: 2, wallMeasureMode: 'edge', areaBasis: 'net', settingsVersion: 2 }));
    const fill = CanvasRenderingContext2D.prototype.fillText;
    const seen: Record<string, { x: number; y: number }> = {};
    (window as unknown as { __marks: typeof seen }).__marks = seen;
    CanvasRenderingContext2D.prototype.fillText = function (text, x, y, maxWidth) {
      if ((text === 'P1' || text === 'P2') && this.canvas.getAttribute('aria-label') === 'Floor plan editor canvas') {
        const p = new DOMPoint(x, y).matrixTransform(this.getTransform()), b = this.canvas.getBoundingClientRect();
        seen[text] = { x: b.x + p.x * b.width / this.canvas.width, y: b.y + p.y * b.height / this.canvas.height };
      }
      return fill.call(this, text, x, y, maxWidth);
    };
  });
  await page.goto('/editor');
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Import JSON', exact: true }).click();
  await (await chooser).setFiles({ name: 'measure.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(project)) });
  // Net area in the status bar: 4.00 x 3.00 = 12.00 m², not the 13.07 m² of the centrelines.
  await expect(page.getByRole('application')).toContainText('12.00 m²');
  await page.getByTitle('Zoom to Fit (F)', { exact: true }).first().press('Enter');
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  const marks = await page.evaluate(() => (window as unknown as { __marks: Record<string, { x: number; y: number }> }).__marks);
  expect(marks.P1 && marks.P2).toBeTruthy();

  await page.keyboard.press('m');
  await page.mouse.click(marks.P1.x, marks.P1.y);
  await page.keyboard.down('Shift');
  await page.mouse.move(marks.P2.x, marks.P2.y);
  await page.mouse.click(marks.P2.x, marks.P2.y);
  await page.keyboard.up('Shift');

  await page.getByRole('button', { name: 'Export', exact: true }).click();
  const pending = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download JSON', exact: true }).click();
  const saved = JSON.parse(await readFile((await (await pending).path())!, 'utf8'));
  const [measurement] = saved.floors[0].measurements;
  // Both ends on the inner faces (x exact), on one horizontal line: exactly the 4.00 m clear span.
  expect(measurement).toMatchObject({ x1: 7.5, x2: 407.5 });
  expect(measurement.y2).toBe(measurement.y1);
  expect(Math.abs(measurement.y1 - 100)).toBeLessThan(3);
  expect(Math.hypot(measurement.x2 - measurement.x1, measurement.y2 - measurement.y1)).toBe(400);
});
