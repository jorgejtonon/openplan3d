'use strict';
// Pure helpers of the Windows desktop app, kept apart from Electron so `npm test` can check them.
const path = require('node:path');
const fs = require('node:fs');

/** The app is served as app://openplan3d/, a secure origin of its own (storage, crypto, workers). */
const HOST = 'openplan3d';
const ORIGIN = `app://${HOST}`;

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json',
  '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.gif': 'image/gif', '.ico': 'image/x-icon', '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json',
  '.bin': 'application/octet-stream', '.ktx2': 'image/ktx2', '.hdr': 'application/octet-stream', '.ttf': 'font/ttf',
  '.otf': 'font/otf', '.woff': 'font/woff', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8',
  '.dxf': 'application/dxf', '.dwg': 'application/acad', '.pdf': 'application/pdf', '.zip': 'application/zip',
  '.map': 'application/json; charset=utf-8', '.xml': 'application/xml',
};

function mimeFor(file) {
  return MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
}

function defaultStat(file) {
  try { const s = fs.statSync(file); return s.isFile() ? 'file' : s.isDirectory() ? 'dir' : null; } catch { return null; }
}

/**
 * The file in `root` that an app:// URL asks for, or null (404). Unknown pages fall back to the
 * single-page app, as on GitHub Pages: /cad/… to the drawing viewer, anything else to index.html.
 * Missing assets (a name with an extension) stay 404, so a script never receives an HTML page.
 */
function resolveAppFile(root, url, stat = defaultStat) {
  let parsed;
  try { parsed = new URL(url); } catch { return null; }
  if (parsed.protocol !== 'app:' || parsed.host !== HOST) return null;
  let pathname;
  try { pathname = decodeURIComponent(parsed.pathname); } catch { return null; }
  // Backslashes would be folder separators on Windows: no page ever asks for one.
  if (pathname.includes('\0') || pathname.includes('\\')) return null;
  const base = path.resolve(root);
  const target = path.resolve(base, '.' + path.posix.normalize('/' + pathname));
  if (target !== base && !target.startsWith(base + path.sep)) return null;
  const kind = stat(target);
  if (kind === 'file') return target;
  if (kind === 'dir') {
    const index = path.join(target, 'index.html');
    if (stat(index) === 'file') return index;
  }
  if (path.posix.extname(pathname)) return null;
  const cad = pathname === '/cad' || pathname.startsWith('/cad/');
  const fallback = path.join(base, cad ? 'cad' : '', 'index.html');
  return stat(fallback) === 'file' ? fallback : null;
}

/** Drawings open in the DWG/DXF viewer; anything else (a project .json) on the projects page. */
function launchPath(fileName) {
  return /\.(dwg|dxf)$/i.test(fileName) ? '/cad/index.html' : '/';
}

/**
 * The files among command-line arguments: what Windows passes on a double click or "Open with".
 * Switches (--flag) and anything that is not an existing file are ignored.
 */
function filesFromArgs(args, cwd, stat = defaultStat) {
  const files = [];
  for (const arg of args) {
    if (typeof arg !== 'string' || !arg || arg.startsWith('-')) continue;
    const file = path.resolve(cwd || process.cwd(), arg);
    if (stat(file) === 'file' && !files.includes(file)) files.push(file);
  }
  return files;
}

/** Groups files by the page that opens them: one window per page. */
function groupByPage(files) {
  const groups = new Map();
  for (const file of files) {
    const page = launchPath(path.basename(file));
    if (!groups.has(page)) groups.set(page, []);
    groups.get(page).push(file);
  }
  return [...groups].map(([page, list]) => ({ url: ORIGIN + page, files: list }));
}

function isAppUrl(url) {
  try { const u = new URL(url); return u.protocol === 'app:' && u.host === HOST; } catch { return false; }
}

module.exports = { HOST, ORIGIN, mimeFor, resolveAppFile, launchPath, filesFromArgs, groupByPage, isAppUrl };
