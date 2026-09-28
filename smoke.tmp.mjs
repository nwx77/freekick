// Temporary browser smoke test over Chrome DevTools Protocol. Deleted after use.
// Usage: node smoke.tmp.mjs [aimX aimY]
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const [aimX, aimY] = process.argv.slice(2).map(Number);
const edge = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const profile = mkdtempSync(join(tmpdir(), 'freekick-smoke-'));
const browser = spawn(edge, [
  '--headless=new', '--no-first-run', '--disable-extensions',
  '--enable-unsafe-swiftshader', '--use-angle=swiftshader',
  '--remote-debugging-port=9333', `--user-data-dir=${profile}`, 'about:blank'
], { stdio: 'ignore' });

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
let target;
for (let i = 0; i < 40 && !target; i++) {
  await sleep(250);
  try { target = (await (await fetch('http://127.0.0.1:9333/json')).json()).find(t => t.type === 'page'); } catch {}
}
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise(resolve => ws.addEventListener('open', resolve, { once: true }));
let id = 0;
const pending = new Map();
const logs = [];
ws.addEventListener('message', ({ data }) => {
  const msg = JSON.parse(data);
  if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
  if (msg.method === 'Runtime.consoleAPICalled') logs.push(`${msg.params.type}: ${msg.params.args.map(a => a.value ?? a.description).join(' ')}`);
  if (msg.method === 'Runtime.exceptionThrown') logs.push(`EXCEPTION: ${msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text}`);
});
const send = (method, params = {}) => new Promise(resolve => { const n = ++id; pending.set(n, resolve); ws.send(JSON.stringify({ id: n, method, params })); });
const evaluate = async expression => (await send('Runtime.evaluate', { expression, returnByValue: true })).result?.result?.value;
const shot = async (name, clip) => writeFileSync(name, Buffer.from((await send('Page.captureScreenshot', { format: 'png', ...(clip ? { clip } : {}) })).result.data, 'base64'));
const zoom = { x: 440, y: 150, width: 400, height: 230, scale: 3 };

await send('Runtime.enable');
await send('Page.enable');
await send('Page.navigate', { url: 'http://127.0.0.1:4173/' });
for (let i = 0; i < 150; i++) {
  await sleep(500);
  if (await evaluate(`document.querySelector('#loading')?.classList.contains('hidden')`)) break;
}
await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
await sleep(3000);
console.log('render info:', JSON.stringify(await evaluate(`({ fans: window.__crowdCount, calls: __renderInfo.render.calls, triangles: __renderInfo.render.triangles })`)));
await shot('smoke-idle.tmp.png');
await shot('smoke-zoom.tmp.png', zoom);

if (process.argv[2] === 'celebrate') {
  for (const type of ['goal', 'ooh']) {
    await evaluate(`__crowd.react('${type}')`);
    // Wait for ~1.3 s of game time (software rendering runs far slower than real time).
    const t0 = Date.now();
    while (Date.now() - t0 < 90000 && (await evaluate(`__crowd.eventTime?.() ?? 99`)) < 1.3) await sleep(1000);
    await shot(`smoke-${type}-zoom.tmp.png`, zoom);
  }
}

if (Number.isFinite(aimX)) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: aimX, y: aimY });
  await sleep(500);
  const key = type => send('Input.dispatchKeyEvent', { type, code: 'Space', key: ' ', windowsVirtualKeyCode: 32 });
  await key('keyDown'); await sleep(700); await key('keyUp');
  const read = () => evaluate(`({ attempts: document.querySelector('#attempts').textContent, goals: document.querySelector('#goals').textContent, message: document.querySelector('#message').textContent })`);
  let state = await read();
  const t1 = Date.now();
  while (!state.message && Date.now() - t1 < 180000) { await sleep(300); state = await read(); }
  console.log('outcome:', JSON.stringify(state));
  await sleep(4000); // software rendering runs slowly, so this is well under a second of game time
  await shot('smoke-after.tmp.png');
  await shot('smoke-after-zoom.tmp.png', zoom);
}
console.log('logs:\n' + (logs.join('\n') || '(none)'));
ws.close();
browser.kill();
await sleep(500);
try { rmSync(profile, { recursive: true, force: true }); } catch {}
process.exit(0);
