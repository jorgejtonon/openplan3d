// Starts the built Windows app with a DXF and a project file, as a double click would, and
// checks through the DevTools protocol that each opened where it should.
// Usage: node test/smoke-windows.mjs <OpenPlan3D.exe> [extra arguments placed first, e.g. "electron ." on Linux]
import { spawn, spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const exe = resolve(process.argv[2] ?? 'dist/win-unpacked/OpenPlan3D.exe');
const dxf = resolve('../cad/public/templates/novo-m.dxf');
const project = resolve('../tests/fixtures/native-import.openplan.json');
const port = 9339;
const app = spawn(exe, [...process.argv.slice(3), dxf, project, `--remote-debugging-port=${port}`, '--enable-unsafe-swiftshader'], { stdio: 'inherit' });

function stop() {
  if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(app.pid), '/T', '/F']);
  else app.kill();
}

async function targets() {
  try { return await (await fetch(`http://127.0.0.1:${port}/json/list`)).json(); } catch { return []; }
}

async function evaluate(target, expression) {
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((ok, fail) => { ws.onopen = ok; ws.onerror = fail; });
  const reply = new Promise(ok => { ws.onmessage = event => { const m = JSON.parse(String(event.data)); if (m.id === 1) ok(m.result?.result?.value); }; });
  ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, returnByValue: true } }));
  const value = await Promise.race([reply, sleep(10_000).then(() => undefined)]);
  ws.close();
  return value;
}

async function waitFor(label, check, timeout = 120_000) {
  const end = Date.now() + timeout;
  let seen = [];
  while (Date.now() < end) {
    seen = (await targets()).filter(t => t.type === 'page');
    for (const target of seen) {
      try { if (await check(target)) { console.log(`OK   ${label}: ${target.url}`); return true; } } catch { /* page still loading */ }
    }
    await sleep(1000);
  }
  console.log(`FAIL ${label}. Windows: ${seen.map(t => t.url).join(' | ') || 'none'}`);
  return false;
}

const results = [
  await waitFor('DXF opens in the drawing viewer', async t => t.url.startsWith('app://openplan3d/cad/')
    && await evaluate(t, `(() => { const text = document.body.innerText; return text.includes('novo-m.dxf') && !text.includes('Abrindo'); })()`)),
  await waitFor('project file opens in the editor', async t => /^app:\/\/openplan3d\/editor\?id=/.test(t.url)
    && /QA Project Import Safety/.test(await evaluate(t, 'document.body.innerText') ?? '')),
];
stop();
process.exit(results.every(Boolean) ? 0 : 1);
