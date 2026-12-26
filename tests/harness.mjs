/* Shared by the browser tests: serves the pages, runs headless Chrome, and puts a fake Bluetooth logger that speaks the firmware's
 * frame format in front of the real page. Needs Node 22+ and Google Chrome (or CHROME=path), nothing to install.
 * SITE=https://... tests a published copy instead of these files; ROOT=folder another version.
 * The firmware source isn't in this repo, so where its behavior is unknown the fake can do either thing (hold / nan). */
import http from 'node:http'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { spawn } from 'node:child_process';
export const ROOT = path.resolve(process.env.ROOT || path.join(import.meta.dirname, '..'));
const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
export const sleep = ms => new Promise(r => setTimeout(r, ms));
/* nothing waits for ever: a step that gets no answer fails by name */
const limit = (p, ms, what) => { let t; return Promise.race([p, new Promise((_, no) => { t = setTimeout(no, ms, new Error(`no answer in ${ms / 1000} s: ${what}`)); })]).finally(() => clearTimeout(t)); };

function fakeLogger() {                     // runs in the page before its own scripts
  const SIGS = [['VBAT_12V','V'],['HV_V','V'],['HV_A','A'],['DEL_MOD_V','V'],['DISCHRG_LMT','W'],['MAX_CHRG','W'],['SOC','%'],
    ['HEV_VEHSTAT',''],['MAX_SOC','%'],['MIN_SOC','%'],['AVG_SOC','%'],['RPM','rpm'],['VSS','km/h']];
  const car = window.__car = { born_: Math.random(), mode: sessionStorage.quiet ? 'nan' : 'live', n: 0, sent: {}, hold: {}, set: {}, frames: true, strict: !!sessionStorage.strict, up0: +(sessionStorage.up0 || 0), born: +(sessionStorage.born || Date.now()), drive: null };
  if (sessionStorage.up0) car.drive = true;                              // a reload: the same car goes on
  const up = () => car.up0 + (Date.now() - car.born) / 1000;             // seconds since the logger started
  // for the energy checks: the first 10 minutes from the logger's start draw 20 A, then the pack charges at 60 A; every value moves a little
  const amps = t => (t < 600 ? 20 : -60) + (Math.floor(t * 10) % 2 ? 0.25 : -0.25);
  window.__truth = () => { const t = up(); return -320 * 20 * Math.min(t, 600) / 3600 + 320 * 60 * Math.max(0, t - 600) / 3600; };
  // like Chrome: a second Bluetooth operation while one is running is refused
  Object.assign(car, { flags: 1, busy: false, noService: false, opens: 0, dtcReads: 0, dtc: { mods: [['PCM', '7E0', 'KWP', '', [['P0A7D', -1, 0x20]]]], t: 5, scanning: false } });
  const op = async f => { if (!dev.gatt.connected) throw new DOMException('GATT Server is disconnected.', 'NetworkError'); if (car.deaf) return new Promise(() => {}); if (car.strict && car.busy) throw new DOMException('GATT operation already in progress.', 'NetworkError'); car.busy = true; try { await new Promise(r => setTimeout(r, car.strict ? 15 : 0)); return f(); } finally { car.busy = false; } };
  const chr = (read, write) => { const c = new EventTarget(); let off = 0; c.value = null;
    c.writeValue = b => op(() => { if (write) write(b); else off = new DataView(b.buffer).getUint16(0, true); });
    c.readValue = () => op(() => { const a = new TextEncoder().encode(JSON.stringify(read())).slice(off, off + 480); return new DataView(a.buffer); });
    c.startNotifications = async () => c; return c; };
  const data = chr(() => ({}), () => {}); let notify = false;            // readings only come once asked for, on this connection
  data.startNotifications = () => op(() => { notify = true; return data; });
  const hist = chr(() => ({}), b => {
    const q = new DataView(b.buffer, b.byteOffset, b.byteLength); if (q.getUint8(0) !== 1) return;
    const mask = q.getBigUint64(1, true), ids = SIGS.map((_, i) => i).filter(i => mask >> BigInt(i) & 1n), end = Math.floor(up()) - 1, m = Math.min(q.getUint16(9, true), end + 1);
    const n = ids.length, buf = new DataView(new ArrayBuffer(12 + n * 12 + n * m * 4));
    buf.setUint32(0, buf.byteLength, true); buf.setUint8(4, 1); buf.setUint8(5, n); buf.setUint16(6, m, true); buf.setUint32(8, end, true);
    let d = 12 + 12 * n;
    ids.forEach((i, j) => { const k = SIGS[i][0], base = -500, step = 0.03125; buf.setUint8(12 + 12 * j, i); buf.setFloat32(16 + 12 * j, base, true); buf.setFloat32(20 + 12 * j, step, true);
      for (let x = 0; x < m; x++, d += 4) { const t = end - m + 1 + x, v = k === 'HV_A' ? amps(t + 0.05) : k === 'HV_V' ? 320 : 40 + i, c = k === 'HV_A' ? Math.round(v) : v;
        for (const [o, w] of [[0, c - (k === 'HV_A' ? 0.25 : 0)], [2, c + (k === 'HV_A' ? 0.25 : 0)]]) buf.setInt16(d + o, Math.round((w - base) / step) - 32767, true); } });
    const all = new Uint8Array(buf.buffer);
    (async () => { for (let o = 0; o < all.length; o += 480) { const c = all.slice(o, o + 480), f = new Uint8Array(4 + c.length); new DataView(f.buffer).setUint32(0, o, true); f.set(c, 4);
      hist.value = new DataView(f.buffer); hist.dispatchEvent(new Event('characteristicvaluechanged')); if (o % 9600 === 0) await new Promise(r => setTimeout(r)); } })(); });
  window.__mute = () => { notify = false; };
  window.__drop = () => { if (!dev.gatt.connected) return; dev.gatt.connected = false; notify = false; dev.dispatchEvent(new Event('gattserverdisconnected')); };
  const chars = { 6: { get: () => car.drive ? hist : null }, 1: chr(() => ({ sigs: SIGS, fw: 'test', file: 'run_test.csv' })), 2: data, 3: chr(() => ({}), () => {}), 4: chr(() => ({}), () => {}), 5: chr(() => { car.dtcReads++; return car.dtc; }) };
  const svc = { getCharacteristic: async u => { let c = chars[+u[7]]; if (c && c.get) c = c.get(); if (!c) throw new Error('none'); return c; } };
  const dev = new EventTarget(); dev.gatt = { connected: false, disconnect: () => window.__drop(), connect: async () => { car.opens++; if (car.away) throw new Error('out of range'); dev.gatt.connected = true; if (car.noService) { setTimeout(() => { dev.gatt.connected = false; dev.dispatchEvent(new Event('gattserverdisconnected')); }); return { getPrimaryService: async () => { throw new Error('GATT Server is disconnected'); } }; } return { getPrimaryService: () => car.hang ? new Promise(() => {}) : Promise.resolve(svc) }; } };
  Object.defineProperty(navigator, 'bluetooth', { value: { requestDevice: async () => { if (car.cancel) throw new DOMException('User cancelled the requestDevice() chooser.', 'NotFoundError'); return dev; } } });
  setInterval(() => {
    if (!car.frames || !dev.gatt.connected || !notify) return;
    const n = car.n++;                       // whole volts, like the car's own readings
    const live = { HV_V: 320 + n % 7, HV_A: 2 + (n % 5) / 4, DEL_MOD_V: 0.25 + (n % 3) / 16, DISCHRG_LMT: 20000, MAX_CHRG: 19750, SOC: 45, HEV_VEHSTAT: 0,
                   MAX_SOC: 60, MIN_SOC: 45, AVG_SOC: 52, RPM: 0, VSS: 0, ...(car.drive ? { HV_V: 320, HV_A: amps(up()) } : {}), ...car.set };
    if (car.mode === 'live') car.hold = live;
    const dv = new DataView(new ArrayBuffer(8 + 4 * SIGS.length));
    dv.setUint8(0, 1); dv.setUint8(1, car.flags); dv.setUint8(2, 0); dv.setUint8(3, SIGS.length); dv.setUint32(4, up() * 1000, true);
    SIGS.forEach(([k], i) => { const v = k === 'VBAT_12V' ? 12 + (n % 10) / 10 : (car.mode === 'nan' || (car.none || []).includes(k)) ? NaN : car.hold[k]; car.sent[k] = v; dv.setFloat32(8 + 4 * i, v, true); });
    data.value = dv; data.dispatchEvent(new Event('characteristicvaluechanged'));
  }, 100);
}


/* runs the groups side by side, each in a browser context of its own; exits 1 if a check failed */
export async function run(makeGroups) {
const types = { '.html': 'text/html', '.js': 'text/javascript' };
const srv = http.createServer((q, r) => { const f = path.join(ROOT, path.normalize(q.url.split('?')[0]).replace(/^\/$/, '/index.html'));
  fs.readFile(f, (e, b) => { r.writeHead(e ? 404 : 200, { 'content-type': types[path.extname(f)] || 'application/octet-stream' }); r.end(b); }); });
await new Promise(r => srv.listen(0, '127.0.0.1', r));
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'feh-test-'));
const chrome = spawn(CHROME, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${prof}`, '--no-first-run', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', '--window-size=420,900', 'about:blank'], { stdio: 'ignore' });
  const pf = path.join(prof, 'DevToolsActivePort'); for (let i = 0; i < 100 && !fs.existsSync(pf); i++) await sleep(100);
  await sleep(200); const port = fs.readFileSync(pf, 'utf8').split('\n')[0];
  const rs = new WebSocket((await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()).webSocketDebuggerUrl); await new Promise(r => rs.onopen = r);
  let rid = 0; const rw = {}; rs.onmessage = m => { const d = JSON.parse(m.data); if (d.id) rw[d.id](d); };
  const root = (method, params = {}) => limit(new Promise((ok, no) => { rw[++rid] = d => d.error ? no(new Error(method + ': ' + d.error.message)) : ok(d.result); rs.send(JSON.stringify({ id: rid, method, params })); }), 30000, method);
  async function open(page = 'index.html') {
    const { browserContextId } = await root('Target.createBrowserContext');   // own saved data: groups can run side by side
    const { targetId } = await root('Target.createTarget', { url: 'about:blank', browserContextId, width: 420, height: 900 });
    const ws = new WebSocket(`ws://127.0.0.1:${port}/devtools/page/${targetId}`); await limit(new Promise(r => ws.onopen = r), 30000, 'opening a page');
    let id = 0; const wait = {}, errors = [];
    ws.onmessage = m => { const d = JSON.parse(m.data); if (d.id) wait[d.id](d); else if (d.method === 'Runtime.exceptionThrown') errors.push(d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text); };
    const cmd = (method, params = {}) => limit(new Promise(r => { wait[++id] = r; ws.send(JSON.stringify({ id, method, params })); }), 30000, `${method} ${(params.expression || '').slice(0, 90)}`);
    // the page has run its scripts (a fixed wait was too short on a busy computer)
    const ready = async old => { for (let i = 0; i < 150; i++) { await sleep(100); if (await ev(`document.readyState === 'complete' && location.protocol.startsWith('http') && window.__car && window.__car.born_ !== ${JSON.stringify(old)} ? 1 : 0`).catch(() => 0)) return; } throw new Error('the page did not load'); };
    const ev = async s => { const r = await cmd('Runtime.evaluate', { expression: s, awaitPromise: true, returnByValue: true }); if (r.result.exceptionDetails) throw new Error(s + ': ' + JSON.stringify(r.result.exceptionDetails)); return r.result.result.value; };
    await cmd('Runtime.enable'); await cmd('Page.enable');
    await cmd('Page.addScriptToEvaluateOnNewDocument', { source: `(${fakeLogger})()` });
    await cmd('Page.navigate', { url: `${process.env.SITE || `http://127.0.0.1:${srv.address().port}`}/${page}` }); await ready(0);
    await ev(`localStorage.clear()`);
    if (page === 'index.html') { await ev(`document.getElementById('connect').click()`); await sleep(1500); }
    const reload = async () => { const old = await ev('__car.born_'); await cmd('Page.reload'); await ready(old); await ev(`document.getElementById('connect').click()`); await sleep(2500); };
    const see = () => ev(`(() => { const t = {}; for (const e of document.querySelectorAll('#status .tile')) t[e.dataset.key] = { v: e.querySelector('.v').textContent.trim(), s: (e.querySelector('.s') || {}).textContent || '', gray: e.classList.contains('stale') };
      const p = {}; for (const e of document.querySelectorAll('#plots .plot')) { const c = e.querySelector('canvas'); p[e.dataset.key] = { v: e.querySelector('.val').textContent.trim(), gray: e.classList.contains('stale'), img: c.width ? c.toDataURL().length + c.toDataURL().slice(-400) : '' }; } return { t, p }; })()`);
    return { ev, see, reload, shot: async f => fs.writeFileSync(f, Buffer.from((await cmd('Page.captureScreenshot')).result.data, 'base64')), cmd, errors, car: o => ev(`Object.assign(__car, ${JSON.stringify(o)}), 0`), close: () => { ws.close(); return root('Target.closeTarget', { targetId }); } };
  }
  let fails = 0;
  const check = (name, ok, got) => { if (!ok) fails++; console.log(`${ok ? 'pass' : 'FAIL'}  ${name}${ok ? '' : '   got: ' + JSON.stringify(got)}`); };
  const todo = (name, ok, got) => console.log(`${ok ? 'pass' : 'todo'}  ${name}${ok ? '' : '   got: ' + JSON.stringify(got)}`);   // known and open: listed, not a failure
  try { await Promise.all(makeGroups({ open, check, todo }).map(g => limit(g(), 90000, 'whole group').catch(e => check(`group crashed: ${e.message}`, false, e.stack)))); }
  finally { chrome.kill(); srv.close(); await sleep(300); fs.rmSync(prof, { recursive: true, force: true, maxRetries: 5 }); }
  console.log(fails ? `${fails} FAILED` : 'all passed'); process.exit(fails ? 1 : 0);
}
