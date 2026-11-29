'use strict';
// OpenPlan3D for Windows: the same static site as GitHub Pages, served from inside the app as
// app://openplan3d/, so it works offline and keeps projects in the app's own storage.
const { app, BrowserWindow, protocol, ipcMain, shell, dialog } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { ORIGIN, mimeFor, resolveAppFile, filesFromArgs, groupByPage, isAppUrl } = require('./paths.cjs');

const APP_DIR = path.join(__dirname, 'app');
/** The largest file handed to a page (a 300 MB DWG would freeze the viewer anyway). */
const MAX_FILE_BYTES = 300 * 1024 * 1024;

protocol.registerSchemesAsPrivileged([{
  scheme: 'app',
  privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true, codeCache: true },
}]);

/** Files waiting for the page in each window: the page asks for them once it is ready. */
const pending = new Map();

function readLaunchFiles(files) {
  const out = [];
  for (const file of files) {
    try {
      const size = fs.statSync(file).size;
      if (size > MAX_FILE_BYTES) {
        dialog.showErrorBox('OpenPlan3D', `O arquivo é grande demais para abrir (${Math.round(size / 1048576)} MB):\n${file}`);
        continue;
      }
      out.push({ name: path.basename(file), data: new Uint8Array(fs.readFileSync(file)) });
    } catch (error) {
      dialog.showErrorBox('OpenPlan3D', `Não foi possível ler o arquivo:\n${file}\n\n${error && error.message ? error.message : error}`);
    }
  }
  return out;
}

function handleKeys(win, input) {
  if (input.type !== 'keyDown') return false;
  const ctrl = input.control || input.meta;
  const key = input.key;
  const contents = win.webContents;
  if (key === 'F11') { win.setFullScreen(!win.isFullScreen()); return true; }
  if (key === 'F12' || (ctrl && input.shift && (key === 'I' || key === 'i'))) { contents.toggleDevTools(); return true; }
  if (key === 'F5' || (ctrl && !input.shift && (key === 'r' || key === 'R'))) { contents.reload(); return true; }
  if (ctrl && (key === '=' || key === '+')) { contents.setZoomLevel(Math.min(contents.getZoomLevel() + 0.5, 4)); return true; }
  if (ctrl && key === '-') { contents.setZoomLevel(Math.max(contents.getZoomLevel() - 0.5, -3)); return true; }
  if (ctrl && key === '0') { contents.setZoomLevel(0); return true; }
  return false;
}

function openWindow(url, files = []) {
  const win = new BrowserWindow({
    width: 1400, height: 900, minWidth: 800, minHeight: 560,
    show: false, title: 'OpenPlan3D', backgroundColor: '#0f172a',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false,
    },
  });
  win.removeMenu();
  if (files.length) pending.set(win.webContents.id, readLaunchFiles(files));
  const id = win.webContents.id;
  win.on('closed', () => pending.delete(id));
  win.once('ready-to-show', () => { if (BrowserWindow.getAllWindows().length === 1) win.maximize(); win.show(); });

  const contents = win.webContents;
  contents.on('before-input-event', (event, input) => { if (handleKeys(win, input)) event.preventDefault(); });
  // Links to the web (guide, GitHub, the other planners) open in the computer's browser.
  contents.setWindowOpenHandler(({ url: target }) => {
    if (isAppUrl(target)) { openWindow(target); return { action: 'deny' }; }
    // "Open in another planner" opens a blank tab first and sends it to the site afterwards.
    if (target === 'about:blank') return { action: 'allow', overrideBrowserWindowOptions: { show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } } };
    if (/^(https?|mailto):/i.test(target)) void shell.openExternal(target);
    return { action: 'deny' };
  });
  contents.on('did-create-window', child => {
    let handled = false;
    const toBrowser = target => {
      if (handled || !/^https?:/i.test(target || '')) return false;
      handled = true;
      void shell.openExternal(target);
      setImmediate(() => { if (!child.isDestroyed()) child.close(); });
      return true;
    };
    child.webContents.on('will-navigate', (event, target) => { event.preventDefault(); toBrowser(target); });
    child.webContents.on('did-start-navigation', (details, target) => {
      if (toBrowser((details && details.url) || target)) child.webContents.stop();
    });
    // A blank window that never gets a link (the planner reported an error) does not linger.
    setTimeout(() => { if (!child.isDestroyed()) child.close(); }, 120_000);
  });
  contents.on('will-navigate', (event, target) => {
    if (isAppUrl(target)) return;
    event.preventDefault();
    if (/^(https?|mailto):/i.test(target)) void shell.openExternal(target);
  });
  void win.loadURL(url);
  return win;
}

function openFiles(files) {
  for (const group of groupByPage(files)) openWindow(group.url, group.files);
}

// One running copy: every window shares the projects saved in this app, and the storage
// cannot be opened by two copies at once. A second double click opens a window here instead.
const lock = app.requestSingleInstanceLock({ args: process.argv.slice(app.isPackaged ? 1 : 2), cwd: process.cwd() });
if (!lock) {
  app.quit();
} else {
  app.on('second-instance', (_event, argv, workingDirectory, data) => {
    const args = data && Array.isArray(data.args) ? data.args : argv.slice(1);
    const files = filesFromArgs(args, (data && data.cwd) || workingDirectory);
    if (files.length) { openFiles(files); return; }
    const [win] = BrowserWindow.getAllWindows();
    if (win) { if (win.isMinimized()) win.restore(); win.focus(); } else openWindow(`${ORIGIN}/`);
  });

  app.whenReady().then(() => {
    protocol.handle('app', async request => {
      const file = resolveAppFile(APP_DIR, request.url);
      if (!file) return new Response('Não encontrado', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } });
      try {
        const body = await fs.promises.readFile(file);
        return new Response(body, { headers: { 'content-type': mimeFor(file), 'cache-control': 'no-cache' } });
      } catch {
        return new Response('Erro ao ler o arquivo', { status: 500, headers: { 'content-type': 'text/plain; charset=utf-8' } });
      }
    });
    ipcMain.handle('op3d:take-files', event => {
      const files = pending.get(event.sender.id) || [];
      pending.delete(event.sender.id);
      return files;
    });

    const files = filesFromArgs(process.argv.slice(app.isPackaged ? 1 : 2), process.cwd());
    if (files.length) openFiles(files);
    else openWindow(`${ORIGIN}/`);
  });

  app.on('window-all-closed', () => app.quit());
}
