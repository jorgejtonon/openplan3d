'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { resolveAppFile, launchPath, filesFromArgs, groupByPage, mimeFor, isAppUrl } = require('../paths.cjs');

const root = path.resolve('/opt/op3d/app');
const tree = new Map([
  [root, 'dir'], [path.join(root, 'index.html'), 'file'], [path.join(root, '_app'), 'dir'],
  [path.join(root, '_app', 'x.js'), 'file'], [path.join(root, 'cad'), 'dir'], [path.join(root, 'cad', 'index.html'), 'file'],
  [path.join(root, 'cad', 'assets', 'libredwg.wasm'), 'file'], [path.join(root, 'models', 'Sofá 2.glb'), 'file'],
]);
const stat = file => tree.get(file) ?? null;
const resolve = url => resolveAppFile(root, url, stat);

test('serves the built site and the drawing viewer', () => {
  assert.equal(resolve('app://openplan3d/'), path.join(root, 'index.html'));
  assert.equal(resolve('app://openplan3d/_app/x.js?v=1'), path.join(root, '_app', 'x.js'));
  assert.equal(resolve('app://openplan3d/cad/'), path.join(root, 'cad', 'index.html'));
  assert.equal(resolve('app://openplan3d/cad/index.html'), path.join(root, 'cad', 'index.html'));
  assert.equal(resolve('app://openplan3d/cad/assets/libredwg.wasm'), path.join(root, 'cad', 'assets', 'libredwg.wasm'));
  assert.equal(resolve('app://openplan3d/models/Sof%C3%A1%202.glb'), path.join(root, 'models', 'Sofá 2.glb'));
});

test('pages fall back to the app, missing assets stay missing', () => {
  assert.equal(resolve('app://openplan3d/editor?id=abc'), path.join(root, 'index.html'));
  assert.equal(resolve('app://openplan3d/cad/desenho'), path.join(root, 'cad', 'index.html'));
  assert.equal(resolve('app://openplan3d/_app/missing.js'), null);
});

test('never leaves the app folder or serves another origin', () => {
  tree.set(path.resolve('/etc/passwd'), 'file');
  // The URL is read as /etc/passwd inside the app folder: not there, so the app's page.
  assert.equal(resolve('app://openplan3d/../../etc/passwd'), path.join(root, 'index.html'));
  assert.equal(resolve('app://openplan3d/%2e%2e/%2e%2e/secret.txt'), null);
  assert.equal(resolve('app://openplan3d/..%5C..%5Csecret.txt'), null);
  assert.equal(resolve('app://other/index.html'), null);
  assert.equal(resolve('file:///opt/op3d/app/index.html'), null);
  assert.equal(resolve('app://openplan3d/%E0%A4%A'), null);
});

test('sends drawings to the viewer and projects to the projects page', () => {
  assert.equal(launchPath('Planta.DWG'), '/cad/index.html');
  assert.equal(launchPath('corte.dxf'), '/cad/index.html');
  assert.equal(launchPath('Casa.openplan.json'), '/');
  const files = [path.resolve('/d/a.dwg'), path.resolve('/d/b.json'), path.resolve('/d/c.dxf')];
  assert.deepEqual(groupByPage(files), [
    { url: 'app://openplan3d/cad/index.html', files: [files[0], files[2]] },
    { url: 'app://openplan3d/', files: [files[1]] },
  ]);
});

test('reads only existing files from the command line', () => {
  const cwd = path.resolve('/Users/jorge/Desktop');
  const real = new Set([path.join(cwd, 'Planta.dwg'), path.resolve('/d/b.json')]);
  const fileStat = f => (real.has(f) ? 'file' : null);
  assert.deepEqual(
    filesFromArgs(['--allow-file-access-from-files', 'Planta.dwg', path.resolve('/d/b.json'), 'nada.dxf', '', 'Planta.dwg'], cwd, fileStat),
    [path.join(cwd, 'Planta.dwg'), path.resolve('/d/b.json')],
  );
});

test('labels files so the browser runs scripts and WebAssembly', () => {
  assert.match(mimeFor('a.js'), /^text\/javascript/);
  assert.equal(mimeFor('a.wasm'), 'application/wasm');
  assert.match(mimeFor('index.html'), /^text\/html/);
  assert.equal(mimeFor('a.unknown'), 'application/octet-stream');
  assert.equal(isAppUrl('app://openplan3d/cad/'), true);
  assert.equal(isAppUrl('https://github.com'), false);
});
