import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 9890;
const edge = spawn(EDGE, [
  '--headless=new', '--disable-gpu', '--hide-scrollbars',
  '--window-size=560,900', `--remote-debugging-port=${PORT}`, 'about:blank'
]);
const sleep = ms => new Promise(r => setTimeout(r, ms));
await sleep(1500);

const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
const page = list.find(t => t.type === 'page');
const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0; const pending = new Map();
ws.addEventListener('message', ev => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
});
await new Promise(r => ws.addEventListener('open', r));
const send = (method, params = {}) => new Promise(res => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
const evalJs = async expr => (await send('Runtime.evaluate', { expression: expr, returnByValue: true })).result.result.value;

await send('Page.enable');
await send('Page.navigate', { url: 'http://127.0.0.1:4173/' });

// Wait for asset load to finish (setupDropdowns runs only after loadAssets resolves).
let loaded = false;
for (let i = 0; i < 40; i++) {
  await sleep(1000);
  const pct = await evalJs(`document.querySelector('#loading-label')?.textContent || ''`);
  const hidden = await evalJs(`document.querySelector('#loading')?.classList.contains('hidden') === true`);
  if (hidden) { loaded = true; break; }
  if (i % 5 === 0) console.log('waiting for load...', pct);
}
console.log('assetsLoaded:', loaded);

// Force the settings dialog open regardless of 3D state, then drive the custom dropdown.
await evalJs(`document.querySelector('#settings').classList.remove('hidden'); true`);
await sleep(200);
await evalJs(`document.querySelector('.dropdown .dropdown-trigger').click(); true`);
await sleep(250);
const openState = await evalJs(`document.querySelector('.dropdown').classList.contains('open')`);
// Click the "World Class" option (data-value 1.1).
await evalJs(`document.querySelector('.dropdown-list li[data-value="1.1"]').click(); true`);
await sleep(200);
const result = JSON.parse(await evalJs(`JSON.stringify({
  selectValue: document.querySelector('#set-keeper').value,
  triggerLabel: document.querySelector('.dropdown-value').textContent,
  closedAfterPick: !document.querySelector('.dropdown').classList.contains('open'),
  fontApplied: getComputedStyle(document.querySelector('.dropdown-trigger')).fontFamily
})`));

const pass = openState === true && result.selectValue === '1.1'
  && result.triggerLabel === 'World Class' && result.closedAfterPick === true;
console.log('openedOnClick:', openState);
console.log('result:', result);
console.log(pass ? 'CHECK PASS' : 'CHECK FAIL');

// Re-open for a screenshot of the styled list.
await evalJs(`document.querySelector('.dropdown .dropdown-trigger').click(); true`);
await sleep(250);
const box = JSON.parse(await evalJs(`(() => { const r = document.querySelector('.settings-card').getBoundingClientRect(); return JSON.stringify({x:r.x,y:r.y,w:r.width,h:r.height}); })()`));
const shot = await send('Page.captureScreenshot', { format: 'png', clip: { x: box.x, y: box.y, width: box.w, height: box.h + 120, scale: 2 } });
writeFileSync('settings.tmp.png', Buffer.from(shot.result.data, 'base64'));
console.log('saved settings.tmp.png');
ws.close(); edge.kill(); process.exit(pass ? 0 : 1);
