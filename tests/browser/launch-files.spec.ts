import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';

// Windows hands the app the file the person double-clicked: the installed web app through
// `launchQueue`, the desktop app through `op3dDesktop` (desktop/preload.cjs).
type Launch = { name: string; base64: string };

async function launchWith(page: Page, files: Launch[], via: 'launchQueue' | 'desktop') {
  await page.addInitScript(([files, via]) => {
    const bytes = (b64: string) => Uint8Array.from(atob(b64), c => c.charCodeAt(0));
    if (via === 'desktop') {
      (window as unknown as { op3dDesktop: unknown }).op3dDesktop = {
        onOpenFiles(cb: (list: { name: string; data: Uint8Array }[]) => void) { setTimeout(() => cb(files.map(f => ({ name: f.name, data: bytes(f.base64) }))), 50); },
      };
    } else {
      // Chromium already has a read-only launchQueue; replace it for the test.
      Object.defineProperty(window, 'launchQueue', { configurable: true, value: {
        setConsumer(consumer: (params: unknown) => void) {
          setTimeout(() => consumer({ files: files.map(f => ({ getFile: async () => new File([bytes(f.base64)], f.name) })) }), 50);
        },
      } });
    }
  }, [files, via] as const);
}
const fixture = async (name: string, as = name) => ({ name: as, base64: (await readFile(`tests/fixtures/${name}`)).toString('base64') });

test('a project file opened from the desktop app goes straight to the editor', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  await launchWith(page, [await fixture('native-import.openplan.json', 'Casa.openplan.json')], 'desktop');
  await page.goto('/');
  await expect(page).toHaveURL(/\/editor\?id=/);
  await page.goto('/');
  await expect(page.getByText('QA Project Import Safety').first()).toBeVisible();
  expect(errors).toEqual([]);
});

test('a library backup opened from the installed app is previewed in Restore, without the welcome', async ({ page }) => {
  await launchWith(page, [await fixture('library-backup.json', 'backup.json')], 'launchQueue');
  await page.goto('/');
  const dialog = page.getByRole('dialog', { name: 'Restore library backup', exact: true });
  await expect(dialog).toContainText('1 project ready to restore');
  await expect(page.getByRole('dialog')).toHaveCount(1);
});

test('a file that is not a plan explains that nothing was imported', async ({ page }) => {
  await launchWith(page, [{ name: 'notas.json', base64: Buffer.from('{nope').toString('base64') }], 'launchQueue');
  await page.goto('/');
  await expect(page.getByRole('alert')).toContainText('Could not read this file. No project was imported.');
  await expect(page).not.toHaveURL(/editor/);
});
