// Render Tidewire in headless Chrome, save a screenshot, report console errors.
// node tools/shot.mjs --port 4301 --cmd "CHART AAPL 1Y" [--out /abs/x.png] [--width 900 --height 560] [--theme night|day] [--wait 3500] [--eval "js"] [--full]
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const a = {};
for (let i = 2; i < process.argv.length; i++)
  if (process.argv[i].startsWith('--')) {
    const k = process.argv[i].slice(2),
      v = process.argv[i + 1];
    if (v == null || v.startsWith('--')) a[k] = true;
    else {
      a[k] = v;
      i++;
    }
  }
const W = +(a.width ?? 900),
  H = +(a.height ?? 560),
  port = a.port ?? 4173,
  u = new URL(`http://localhost:${port}/`);
if (!a.full) u.searchParams.set('solo', a.cmd ?? 'HELP');
if (a.theme) u.searchParams.set('theme', a.theme);
const dir = await mkdtemp(join(tmpdir(), 'tw-shot-'));
const bin = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const ch = spawn(
  bin,
  [
    '--headless=new',
    '--remote-debugging-port=0',
    `--user-data-dir=${dir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--hide-scrollbars',
    '--mute-audio',
    `--window-size=${W},${H}`,
    'about:blank',
  ],
  { stdio: ['ignore', 'ignore', 'pipe'] },
);
let code = 0;
try {
  const ws = await new Promise((ok, no) => {
    let b = '';
    const t = setTimeout(() => no(new Error('Chrome did not start')), 15000);
    ch.stderr.on('data', (d) => {
      b += d;
      const m = /DevTools listening on (ws:\S+)/.exec(b);
      if (m) {
        clearTimeout(t);
        ok(m[1]);
      }
    });
  });
  const sock = new WebSocket(ws);
  await new Promise((r) => {
    sock.onopen = r;
  });
  let id = 0;
  const wait = new Map(),
    logs = [];
  const send = (method, params = {}, sessionId) =>
    new Promise((ok, no) => {
      const n = ++id;
      wait.set(n, { ok, no });
      sock.send(JSON.stringify({ id: n, method, params, sessionId }));
    });
  sock.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d.id) {
      const w = wait.get(d.id);
      wait.delete(d.id);
      d.error ? w.no(new Error(d.error.message)) : w.ok(d.result);
      return;
    }
    if (d.method === 'Runtime.exceptionThrown')
      logs.push(`EXCEPTION ${d.params.exceptionDetails.exception?.description ?? d.params.exceptionDetails.text}`);
    if (d.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(d.params.type))
      logs.push(`${d.params.type.toUpperCase()} ${d.params.args.map((x) => x.value ?? x.description).join(' ')}`);
    if (d.method === 'Log.entryAdded' && d.params.entry.level === 'error')
      logs.push(`LOG ${d.params.entry.text} ${d.params.entry.url ?? ''}`);
  };
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  const S = (m, p) => send(m, p, sessionId);
  await Promise.all([
    S('Page.enable'),
    S('Runtime.enable'),
    S('Log.enable'),
    S('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false }),
  ]);
  await S('Page.navigate', { url: u.href });
  await new Promise((r) => setTimeout(r, +(a.wait ?? 3500)));
  if (a.eval) {
    const r = await S('Runtime.evaluate', { expression: a.eval, awaitPromise: true, returnByValue: true });
    console.log(
      'eval:',
      r.exceptionDetails ? r.exceptionDetails.exception?.description : JSON.stringify(r.result.value),
    );
    await new Promise((r2) => setTimeout(r2, 400));
  }
  if (a.out) {
    const { data } = await S('Page.captureScreenshot', { format: 'png' });
    await writeFile(a.out, Buffer.from(data, 'base64'));
    console.log('saved', a.out);
  }
  const over = await S('Runtime.evaluate', {
    returnByValue: true,
    expression: `(()=>{const b=document.querySelector('.panel-body');return b?{text:b.innerText.length,overflowX:b.scrollWidth-b.clientWidth,state:document.querySelector('.panel')?.dataset.state}:null})()`,
  });
  console.log('panel:', JSON.stringify(over.result.value));
  console.log(logs.length ? logs.join('\n') : 'console: clean');
  if (logs.length) code = 2;
  sock.close();
} catch (e) {
  console.error(e.message);
  code = 1;
} finally {
  ch.kill();
  await new Promise((r) => {
    ch.once('exit', r);
    setTimeout(r, 3000);
  });
  if (!a.keep) await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {});
}
process.exit(code);
