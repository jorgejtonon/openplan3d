import { expect, test } from '@playwright/test';

// A survey drawn in metres whose header says millimetres (as many AutoCAD templates leave it),
// with LUPREC 0. A 2.35 m line used to measure "~ 2 mm".
test('measures a metre survey with a millimetre header in metres, to the centimetre', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'The drawing viewer renders with WebGL; one engine is enough here.');
  await page.goto('/cad/index.html');
  await page.setInputFiles('#fileInput', 'tests/fixtures/cad/loteamento-metros-insunits-mm.dxf');
  const notice = page.locator('#toast');
  await expect(notice).toContainText('diz milímetros', { timeout: 60_000 });
  await expect(notice).toContainText('Medindo em metros');
  await expect(page.locator('#unitBtn')).toHaveText('m');

  const cli = page.locator('.ml-cli-text');
  for (const text of ['measuredistance', '0,0', '0,-2.35']) { await cli.fill(text); await cli.press('Enter'); }
  const badge = page.locator('#cad-container .ml-html-badge');
  await expect(badge.filter({ hasText: /^2\.35 m$/ })).toBeVisible();
  await expect(badge.filter({ hasText: /mm/ })).toHaveCount(0);

  // The unit can be set by hand; measurements follow.
  await page.locator('#unitBtn').click();
  await page.locator('#unitSelect').selectOption('cm');
  await page.locator('#unitGo').click();
  await expect(page.locator('#unitBtn')).toHaveText('cm');
  await expect(badge.filter({ hasText: /^~?\s*2\.4 cm$/ })).toBeVisible();
});
