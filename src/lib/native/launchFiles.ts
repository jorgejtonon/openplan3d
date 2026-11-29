/**
 * Files the computer asked the app to open: a double click or "Open with" on a .dwg, .dxf or
 * project .json. The installed web app (Edge or Chrome) passes them through `launchQueue`; the
 * Windows desktop app passes them through `op3dDesktop`, which its preload script provides.
 */

export type LaunchedFile = { name: string; data: Uint8Array };

export type DesktopBridge = {
  /** Calls back with the files the desktop app was opened with, now and on every later open. */
  onOpenFiles(callback: (files: LaunchedFile[]) => void): void;
};

type LaunchParams = { files?: readonly { getFile?: () => Promise<File> }[] };
type LaunchQueue = { setConsumer(consumer: (params: LaunchParams) => void | Promise<void>): void };

export function desktopBridge(scope: object = globalThis): DesktopBridge | undefined {
  const bridge = (scope as { op3dDesktop?: DesktopBridge }).op3dDesktop;
  return typeof bridge?.onOpenFiles === 'function' ? bridge : undefined;
}

/** True inside the Windows desktop app (Electron). */
export function isDesktopApp(scope: object = globalThis): boolean {
  return !!desktopBridge(scope);
}

/** Calls `consumer` with the files the app was launched with, if any. */
export function onLaunchFiles(consumer: (files: File[]) => void, scope: object = globalThis): void {
  const bridge = desktopBridge(scope);
  if (bridge) {
    bridge.onOpenFiles(list => {
      const files = (list ?? []).map(f => new File([f.data as BlobPart], f.name));
      if (files.length) consumer(files);
    });
    return;
  }
  const queue = (scope as { launchQueue?: LaunchQueue }).launchQueue;
  if (typeof queue?.setConsumer !== 'function') return;
  queue.setConsumer(async params => {
    const handles = params?.files ?? [];
    const files = (await Promise.all(handles.map(h => h.getFile?.().catch(() => null) ?? null)))
      .filter((f): f is File => f instanceof File);
    if (files.length) consumer(files);
  });
}

/** The first file whose name ends in one of `extensions` (".dwg"), else the first file. */
export function pickLaunchFile(files: readonly File[], extensions: readonly string[]): File | undefined {
  const wanted = extensions.map(e => e.toLowerCase());
  return files.find(f => wanted.some(e => f.name.toLowerCase().endsWith(e))) ?? files[0];
}
