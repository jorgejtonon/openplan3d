import { describe, expect, it, vi } from 'vitest';
import { get } from 'svelte/store';
import { readFileSync } from 'node:fs';
import { installPrompt, listenForInstallPrompt, promptInstall, type InstallPromptEvent } from '$lib/stores/installPrompt';
import { nativeFileName } from '$lib/native/appBridge';
import { isDesktopApp, onLaunchFiles, pickLaunchFile } from '$lib/native/launchFiles';

describe('installable app', () => {
  it('declares a home-screen app that opens standalone with maskable icons', () => {
    const manifest = JSON.parse(readFileSync('static/manifest.webmanifest', 'utf8'));
    expect(manifest.display).toBe('standalone');
    expect(manifest.start_url).toBe('./'); // Relative: works at the root and under /openplan3d.
    expect(manifest.icons.some((i: { purpose: string; sizes: string }) => i.purpose === 'maskable' && i.sizes === '512x512')).toBe(true);
    expect(manifest.icons.some((i: { sizes: string }) => i.sizes === '192x192')).toBe(true);
    const html = readFileSync('src/app.html', 'utf8');
    expect(html).toContain('href="%sveltekit.assets%/manifest.webmanifest"');
  });

  it('keeps the Windows window buttons off the toolbar and opens drawings and projects from the computer', () => {
    const manifest = JSON.parse(readFileSync('static/manifest.webmanifest', 'utf8'));
    // window-controls-overlay would draw minimize/maximize/close over the top-right buttons (Save, Export).
    expect(JSON.stringify(manifest.display_override ?? [])).not.toContain('window-controls-overlay');
    const handlers = manifest.file_handlers as { action: string; accept: Record<string, string[]> }[];
    const target = (ext: string) => handlers.find(h => Object.values(h.accept).some(list => list.includes(ext)))?.action;
    expect(target('.dwg')).toBe('./cad/');
    expect(target('.dxf')).toBe('./cad/');
    expect(target('.json')).toBe('./');
    expect(readFileSync('cad/index.html', 'utf8')).toContain('href="../manifest.webmanifest"');
  });

  it('keeps the browser install offer for our button and shows it once', async () => {
    const handlers: Record<string, (event: Event) => void> = {};
    listenForInstallPrompt({ addEventListener: (type: string, handler: (event: Event) => void) => { handlers[type] = handler; } } as unknown as Window);
    const prompt = vi.fn(async () => {});
    const event = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), { prompt, userChoice: Promise.resolve({ outcome: 'accepted' as const }) }) as InstallPromptEvent;
    handlers.beforeinstallprompt(event);
    expect(event.defaultPrevented).toBe(true);
    expect(get(installPrompt)).toBe(event);
    expect(await promptInstall(event)).toBe(true);
    expect(prompt).toHaveBeenCalledOnce();
    expect(get(installPrompt)).toBeNull();
    expect(await promptInstall(null)).toBe(false);
  });
});

describe('Android app files', () => {
  it('names saved files so the phone storage accepts them', () => {
    expect(nativeFileName('Casa: Lote 3 / A3.pdf')).toBe('Casa- Lote 3 - A3.pdf');
    expect(nativeFileName('  ')).toBe('arquivo');
  });

  it('packages the static build with the plugins the app uses', () => {
    const config = readFileSync('capacitor.config.ts', 'utf8');
    expect(config).toContain("webDir: 'site'");
    const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
    for (const plugin of ['@capacitor/filesystem', '@capacitor/share', '@capacitor/app', '@capacitor/screen-orientation', '@capacitor/status-bar']) {
      expect(pkg.dependencies[plugin]).toBeTruthy();
    }
  });
});

describe('Android download interception', () => {
  class FakeAnchor {
    href = ''; attrs = new Map<string, string>(); clicked = 0;
    hasAttribute(name: string) { return this.attrs.has(name); }
    getAttribute(name: string) { return this.attrs.get(name) ?? null; }
    click() { this.clicked++; }
  }
  it('saves exported files even when the exporter revokes the URL immediately', async () => {
    const { interceptDownloads } = await import('$lib/native/appBridge');
    let counter = 0;
    const url = { createObjectURL: (_object: Blob | MediaSource) => `blob:app/${++counter}`, revokeObjectURL: vi.fn((_url: string) => {}) };
    const saved: [Blob, string][] = [];
    interceptDownloads({ anchor: FakeAnchor, url }, async (blob, name) => { saved.push([blob, name]); }, 5);
    const pdf = new Blob(['%PDF'], { type: 'application/pdf' });
    const link = new FakeAnchor();
    link.href = url.createObjectURL(pdf);
    link.attrs.set('download', 'Prancha - A3.pdf');
    link.click();
    url.revokeObjectURL(link.href);
    await new Promise(r => setTimeout(r, 0));
    expect(saved).toEqual([[pdf, 'Prancha - A3.pdf']]);
    expect(link.clicked).toBe(0); // Not handed to the WebView, which cannot download.

    const external = new FakeAnchor();
    external.href = 'https://example.com/guide';
    external.click();
    expect(external.clicked).toBe(1); // Ordinary links keep working.
  });
});

describe('files opened from the computer', () => {
  const dwg = () => new File(['AC1032'], 'Planta.DWG');
  const json = () => new File(['{}'], 'casa.json');

  it('reads the files the installed web app was launched with', async () => {
    let consumer: ((params: unknown) => Promise<void>) | undefined;
    const scope = { launchQueue: { setConsumer: (c: typeof consumer) => { consumer = c; } } };
    const got: File[][] = [];
    onLaunchFiles(files => got.push(files), scope);
    await consumer!({ files: [{ getFile: async () => json() }, { getFile: async () => { throw new Error('gone'); } }, { getFile: async () => dwg() }] });
    await consumer!({ files: [] });
    expect(got.map(list => list.map(f => f.name))).toEqual([['casa.json', 'Planta.DWG']]);
    expect(isDesktopApp(scope)).toBe(false);
  });

  it('reads the files the Windows desktop app was opened with, now and later', async () => {
    let send: ((files: { name: string; data: Uint8Array }[]) => void) | undefined;
    const launchQueue = { setConsumer: vi.fn() };
    const scope = { op3dDesktop: { onOpenFiles: (cb: typeof send) => { send = cb; } }, launchQueue };
    const got: File[][] = [];
    onLaunchFiles(files => got.push(files), scope);
    send!([{ name: 'Planta.dxf', data: new TextEncoder().encode('0\nEOF\n') }]);
    send!([]);
    expect(got).toHaveLength(1);
    expect(got[0][0].name).toBe('Planta.dxf');
    expect(await got[0][0].text()).toBe('0\nEOF\n');
    expect(launchQueue.setConsumer).not.toHaveBeenCalled(); // One source only, so no file opens twice.
    expect(isDesktopApp(scope)).toBe(true);
  });

  it('does nothing in a browser that cannot open files from the computer', () => {
    const consumer = vi.fn();
    onLaunchFiles(consumer, {});
    expect(consumer).not.toHaveBeenCalled();
    expect(isDesktopApp({})).toBe(false);
  });

  it('picks the drawing or the project among several files', () => {
    expect(pickLaunchFile([json(), dwg()], ['.dwg', '.dxf'])?.name).toBe('Planta.DWG');
    expect(pickLaunchFile([dwg(), json()], ['.json'])?.name).toBe('casa.json');
    expect(pickLaunchFile([json()], ['.dwg'])?.name).toBe('casa.json');
    expect(pickLaunchFile([], ['.dwg'])).toBeUndefined();
  });
});
