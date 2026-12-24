/* Runs the real index.html in headless Chrome against a fake Bluetooth logger that speaks the firmware's frame format, and
 * checks what the page SHOWS. Nothing inside the page is called or replaced except navigator.bluetooth.
 *   node tests/live.test.mjs [folder with index.html]      needs Node 22+ and Google Chrome, nothing to install
 * Lines marked todo are known and open; they don't fail the run.
 * What the fake logger does when pack data stops (hold = repeats the last value, nan = sends "no value") covers both
 * possibilities, because the firmware source isn't in this repo. */
import http from 'node:http'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { spawn } from 'node:child_process';
const ROOT = path.resolve(process.argv[2] || path.join(import.meta.dirname, '..'));
const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const sleep = ms => new Promise(r => setTimeout(r, ms));

function fakeLogger() {                     // runs in the page before its own scripts
  const SIGS = [['VBAT_12V','V'],['HV_V','V'],['HV_A','A'],['DEL_MOD_V','V'],['DISCHRG_LMT','W'],['MAX_CHRG','W'],['SOC','%'],
    ['HEV_VEHSTAT',''],['MAX_SOC','%'],['MIN_SOC','%'],['AVG_SOC','%'],['RPM','rpm'],['VSS','km/h']];
  const car = window.__car = { mode: 'live', n: 0, sent: {}, hold: {}, set: {}, frames: true, up0: +(sessionStorage.up0 || 0), born: +(sessionStorage.born || Date.now()), drive: null };
  if (sessionStorage.up0) car.drive = true;                              // a reload: the same car goes on
  const up = () => car.up0 + (Date.now() - car.born) / 1000;             // seconds since the logger started
  // for the energy checks: the first 10 minutes from the logger's start draw 20 A, then the pack charges at 60 A; every value moves a little
  const amps = t => (t < 600 ? 20 : -60) + (Math.floor(t * 10) % 2 ? 0.25 : -0.25);
  window.__truth = () => { const t = up(); return -320 * 20 * Math.min(t, 600) / 3600 + 320 * 60 * Math.max(0, t - 600) / 3600; };
  const chr = (read, write) => { const c = new EventTarget(); let off = 0; c.value = null;
    c.writeValue = async b => { if (write) write(b); else off = new DataView(b.buffer).getUint16(0, true); };
    c.readValue = async () => { const a = new TextEncoder().encode(JSON.stringify(read())).slice(off, off + 480); return new DataView(a.buffer); };
    c.startNotifications = async () => c; return c; };
  const data = chr(() => ({}), () => {});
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
  window.__drop = () => { dev.gatt.connected = false; dev.dispatchEvent(new Event('gattserverdisconnected')); };
  const chars = { 6: { get: () => car.drive ? hist : null }, 1: chr(() => ({ sigs: SIGS, fw: 'test', file: 'run_test.csv' })), 2: data, 3: chr(() => ({}), () => {}), 4: chr(() => ({}), () => {}), 5: chr(() => ({ codes: [], t: 0 })) };
  const svc = { getCharacteristic: async u => { let c = chars[+u[7]]; if (c && c.get) c = c.get(); if (!c) throw new Error('none'); return c; } };
  const dev = new EventTarget(); dev.gatt = { connected: false, connect: async () => { if (car.away) throw new Error('out of range'); dev.gatt.connected = true; return { getPrimaryService: async () => svc }; } };
  Object.defineProperty(navigator, 'bluetooth', { value: { requestDevice: async () => dev } });
  setInterval(() => {
    if (!car.frames || !dev.gatt.connected) return;
    const n = car.n++;                       // whole volts, like the car's own readings
    const live = { HV_V: 320 + n % 7, HV_A: 2 + (n % 5) / 4, DEL_MOD_V: 0.25 + (n % 3) / 16, DISCHRG_LMT: 20000, MAX_CHRG: 19750, SOC: 45, HEV_VEHSTAT: 0,
                   MAX_SOC: 60, MIN_SOC: 45, AVG_SOC: 52, RPM: 0, VSS: 0, ...(car.drive ? { HV_V: 320, HV_A: amps(up()) } : {}), ...car.set };
    if (car.mode === 'live') car.hold = live;
    const dv = new DataView(new ArrayBuffer(8 + 4 * SIGS.length));
    dv.setUint8(0, 1); dv.setUint8(1, 1); dv.setUint8(2, 0); dv.setUint8(3, SIGS.length); dv.setUint32(4, up() * 1000, true);
    SIGS.forEach(([k], i) => { const v = k === 'VBAT_12V' ? 12 + (n % 10) / 10 : car.mode === 'nan' ? NaN : car.hold[k]; car.sent[k] = v; dv.setFloat32(8 + 4 * i, v, true); });
    data.value = dv; data.dispatchEvent(new Event('characteristicvaluechanged'));
  }, 100);
}

const types = { '.html': 'text/html', '.js': 'text/javascript' };
const srv = http.createServer((q, r) => { const f = path.join(ROOT, path.normalize(q.url.split('?')[0]).replace(/^\/$/, '/index.html'));
  fs.readFile(f, (e, b) => { r.writeHead(e ? 404 : 200, { 'content-type': types[path.extname(f)] || 'application/octet-stream' }); r.end(b); }); });
await new Promise(r => srv.listen(0, '127.0.0.1', r));
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'feh-test-'));
const chrome = spawn(CHROME, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${prof}`, '--no-first-run', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', '--window-size=420,900', 'about:blank'], { stdio: 'ignore' });
let fails = 0;
try {
  const pf = path.join(prof, 'DevToolsActivePort'); for (let i = 0; i < 100 && !fs.existsSync(pf); i++) await sleep(100);
  await sleep(200); const port = fs.readFileSync(pf, 'utf8').split('\n')[0];
  const rs = new WebSocket((await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()).webSocketDebuggerUrl); await new Promise(r => rs.onopen = r);
  let rid = 0; const rw = {}; rs.onmessage = m => { const d = JSON.parse(m.data); if (d.id) rw[d.id](d); };
  const root = (method, params = {}) => new Promise((ok, no) => { rw[++rid] = d => d.error ? no(new Error(method + ': ' + d.error.message)) : ok(d.result); rs.send(JSON.stringify({ id: rid, method, params })); });
  async function open() {
    const { browserContextId } = await root('Target.createBrowserContext');   // own saved data: groups can run side by side
    const { targetId } = await root('Target.createTarget', { url: 'about:blank', browserContextId, width: 420, height: 900 });
    const ws = new WebSocket(`ws://127.0.0.1:${port}/devtools/page/${targetId}`); await new Promise(r => ws.onopen = r);
    let id = 0; const wait = {}, errors = [];
    ws.onmessage = m => { const d = JSON.parse(m.data); if (d.id) wait[d.id](d); else if (d.method === 'Runtime.exceptionThrown') errors.push(d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text); };
    const cmd = (method, params = {}) => new Promise(r => { wait[++id] = r; ws.send(JSON.stringify({ id, method, params })); });
    const ev = async s => { const r = await cmd('Runtime.evaluate', { expression: s, awaitPromise: true, returnByValue: true }); if (r.result.exceptionDetails) throw new Error(s + ': ' + JSON.stringify(r.result.exceptionDetails)); return r.result.result.value; };
    await cmd('Runtime.enable'); await cmd('Page.enable');
    await cmd('Page.addScriptToEvaluateOnNewDocument', { source: `(${fakeLogger})()` });
    await cmd('Page.navigate', { url: `http://127.0.0.1:${srv.address().port}/index.html` }); await sleep(800);
    await ev(`localStorage.clear()`); await ev(`document.getElementById('connect').click()`); await sleep(1500);
    const reload = async () => { await cmd('Page.reload'); await sleep(800); await ev(`document.getElementById('connect').click()`); await sleep(2500); };
    const see = () => ev(`(() => { const t = {}; for (const e of document.querySelectorAll('#status .tile')) t[e.dataset.key] = { v: e.querySelector('.v').textContent.trim(), s: (e.querySelector('.s') || {}).textContent || '', gray: e.classList.contains('stale') };
      const p = {}; for (const e of document.querySelectorAll('#plots .plot')) { const c = e.querySelector('canvas'); p[e.dataset.key] = { v: e.querySelector('.val').textContent.trim(), gray: e.classList.contains('stale'), img: c.width ? c.toDataURL().length + c.toDataURL().slice(-400) : '' }; } return { t, p }; })()`);
    return { ev, see, reload, shot: async f => fs.writeFileSync(f, Buffer.from((await cmd('Page.captureScreenshot')).result.data, 'base64')), cmd, errors, car: o => ev(`Object.assign(__car, ${JSON.stringify(o)}), 0`), close: () => { ws.close(); return root('Target.closeTarget', { targetId }); } };
  }
  const check = (name, ok, got) => { if (!ok) fails++; console.log(`${ok ? 'pass' : 'FAIL'}  ${name}${ok ? '' : '   got: ' + JSON.stringify(got)}`); };
  // key-off display: known and still open (stale pack values look live if the logger repeats them); listed, not counted as failures
  const todo = (name, ok, got) => console.log(`${ok ? 'pass' : 'todo'}  ${name}${ok ? '' : '   got: ' + JSON.stringify(got)}`);
  const PACK = ['HV_V', 'HV_A', 'DEL_MOD_V'];

  const E = async p => { const s = (await p.see()).t.Energy, n = t => +(t.match(/-?[\d.]+/) || [NaN])[0]; return { net: n(s.v), miss: /nothing/.test(s.s) ? 0 : +(s.s.match(/(\d+)% not/) || [])[1], s, truth: await p.ev('__truth()') }; };
  const near = (e, tol) => Math.abs(e.net - e.truth) <= tol;
  const go = async (p, up) => { await p.ev(`sessionStorage.up0 = ${up}; sessionStorage.born = Date.now(); 0`); await p.reload(); };
  const groups = [
  async () => {                                          // 1. live numbers move, in tiles and in plots
    const p = await open(), seen = { tv: new Set(), ta: new Set(), pv: new Set(), pa: new Set(), img: new Set() };
    for (let i = 0; i < 12; i++) { const s = await p.see(); seen.tv.add(s.t['Pack voltage'].v); seen.ta.add(s.t['Pack current'].v); seen.pv.add(s.p.HV_V.v); seen.pa.add(s.p.HV_A.v); seen.img.add(s.p.HV_V.img); await sleep(330); }
    for (const [k, n] of [['tv', 'voltage tile'], ['ta', 'current tile'], ['pv', 'voltage plot number'], ['pa', 'current plot number'], ['img', 'voltage plot line']]) check(`live: ${n} keeps changing`, seen[k].size >= 3, seen[k].size);
    const s = await p.see(); check('live: nothing is gray', !s.t['Pack voltage'].gray && !s.p.HV_V.gray, s.t['Pack voltage']);
    check('live: no script errors', !p.errors.length, p.errors); p.close();
  },
  ...['hold', 'nan'].map(mode => async () => {      // 2. key off: pack data stops, 12 V goes on
    const p = await open(); await p.car({ mode }); await sleep(18000);
    const a = await p.see(); await sleep(1100); const b = await p.see();
    for (const k of ['Pack voltage', 'Pack current', 'Module ΔV', 'State of charge']) (mode === 'hold' ? todo : check)(`key off (${mode}): ${k} tile is gray`, a.t[k].gray, a.t[k]);
    for (const k of PACK) (mode === 'hold' ? todo : check)(`key off (${mode}): ${k} plot is gray`, a.p[k].gray, a.p[k].v);
    check(`key off (${mode}): 12 V still live`, !a.p.VBAT_12V.gray && a.p.VBAT_12V.v !== undefined && a.p.VBAT_12V.img !== b.p.VBAT_12V.img, a.p.VBAT_12V.v);
    await p.car({ mode: 'live' }); await sleep(1500); const c = await p.see();
    check(`key back on (${mode}): pack live again`, !c.t['Pack voltage'].gray && !c.p.HV_V.gray, c.t['Pack voltage']); p.close();
  }),
  async () => {                                          // 3. a real resting reading that doesn't move must stay readable, marked as unchanged
    const p = await open(); await p.car({ set: { HV_V: 317, HV_A: 0, DEL_MOD_V: 0.3125 } }); await sleep(19000); const s = await p.see();
    check('steady: voltage still readable', s.t['Pack voltage'].v.startsWith('317'), s.t['Pack voltage']);
    todo('steady: says it is unchanged', /same for/.test(s.t['Pack voltage'].s), s.t['Pack voltage']); p.close();
  },
  async () => {                                          // 4. Bluetooth frames stop altogether
    const p = await open(); await p.car({ frames: false }); await sleep(8000); const s = await p.see();
    todo('no frames: voltage tile is gray', s.t['Pack voltage'].gray, s.t['Pack voltage']); p.close();
  },
  async () => {                                          // 5. energy: totals, history, dropouts, reloads
    const p = await open(); await go(p, 720); let e = await E(p);
    check('energy: 12 min into a drive, history gives the whole total', near(e, 6) && e.miss === 0, e);
    check('energy: plus means into the pack', e.net > 0 === e.truth > 0 && (e.net < 0 || e.s.v.startsWith('+')), e);
    await sleep(6000); e = await E(p); check('energy: keeps counting live', near(e, 6) && e.miss === 0, e);
    await p.ev(`__car.away = true; __drop(); 0`); await sleep(9000); const away = await E(p);
    await p.ev(`__car.away = false; 0`); await sleep(5500); e = await E(p);
    check('energy: stands still while disconnected', away.truth - away.net > 20, away);
    check('energy: a dropout is filled from history', near(e, 7) && e.miss === 0, e);
    const plot = await p.ev(`(() => { const x = plots.HV_A.pts.map(q => q[1]); return [Math.min(...x), Math.max(...x)]; })()`);
    check('history: current plot holds only real currents after a reconnect', plot[0] >= -61 && plot[1] <= 21, plot);
    for (const k of ['HV_V', 'HV_A', 'SOC', 'RPM', 'HV_KW']) {           // 12 minutes of history, a dropout and a reconnect: no hole, nothing twice
      const g = await p.ev(`(() => { const x = plots.${k}.pts.map(q => q[0]), d = x.slice(1).map((t, i) => t - x[i]); return { span: (x[x.length - 1] - x[0]) / 1000, gap: Math.max(...d), back: Math.min(...d), dense: x.length }; })()`);
      check(`history: ${k} plot has no holes after a reconnect`, g.span > 700 && g.gap < 2300 && g.back >= 0, g);
    }
    const kw = await p.ev(`(() => { const x = plots.HV_KW.pts.map(q => q[1]); return [Math.min(...x), Math.max(...x)]; })()`);
    check('history: power plot holds only real power', kw[0] > -19.6 && kw[1] < 6.6, kw);
    const n1 = await p.ev('plots.HV_A.pts.filter(q => q[0] < performance.now() - 20000).length'); await p.ev('__drop(); 0'); await sleep(3500);
    const n2 = await p.ev('plots.HV_A.pts.filter(q => q[0] < performance.now() - 23500).length');
    check('history: a second reconnect adds nothing twice', Math.abs(n2 - n1) <= 4, [n1, n2]);
    await p.reload(); e = await E(p); check('energy: a page reload keeps the total', near(e, 8) && e.miss === 0, e);
    await p.car({ mode: 'hold' }); await sleep(13000); const h1 = await E(p); await sleep(3000); const h2 = await E(p);
    check('energy: repeated old values are not counted', h1.net === h2.net, [h1, h2]);
    check('energy: no script errors', !p.errors.length, p.errors); p.close();
    },
  async () => {                              // 6. energy: joined late
    const q = await open(); await go(q, 3600); const e = await E(q);
    check('energy: first connected after an hour: about 75 % not seen', e.miss >= 74 && e.miss <= 76, e);
    check('energy: and only the 15 seen minutes counted', Math.abs(e.net - 320 * 60 * 900 / 3600) < 15, e); q.close();
  },
  async () => {                              // 7. tile order on a phone: voltage left of current, ΔV under current, each worst right below its live number
    const p = await open(); await p.cmd('Emulation.setDeviceMetricsOverride', { width: 393, height: 760, deviceScaleFactor: 2, mobile: true });
    const below = () => p.ev(`(() => { const b = k => document.querySelector('#status [data-key="' + k + '"]').getBoundingClientRect();
      return [['Module ΔV', 'Max ΔV'], ['Pack voltage', 'Min pack V'], ['State of charge', 'Lowest SOC']].map(([x, y]) => Math.abs(b(x).left - b(y).left) < 2 && b(y).top > b(x).top && b(y).top - b(x).bottom < 12)
        .concat(b('Pack voltage').top === b('Pack current').top && b('Pack voltage').left < b('Pack current').left, b('Module ΔV').left === b('Pack current').left && b('Module ΔV').top > b('Pack current').top); })()`);
    const order = () => p.ev(`[...document.querySelectorAll('#status .tile')].map(e => e.dataset.key)`);
    const save = o => p.ev(`localStorage.setItem('feh.order.tiles', ${JSON.stringify(JSON.stringify(o))}); 0`);
    let b = await below(); check('order: default has the pairs', b.every(Boolean), b);
    await p.ev(`localStorage.removeItem('feh.order.pairs')`);
    await save(['Start-up', 'Min pack V', 'Pack voltage', 'Module ΔV', 'Pack current', 'State of charge', 'Max ΔV', 'Lowest SOC', 'Crank sag', 'Min SOC', 'Avg SOC', 'Max SOC', 'Discharge limit', 'Charge limit', 'Drive mode', 'Parked for']);
    await p.reload(); b = await below(); check('order: an older saved order gets the pairs', b.every(Boolean), b);
    if (process.env.SHOT) await p.shot(process.env.SHOT);
    const own = await order(); own.splice(1, 0, own.splice(own.indexOf('Parked for'), 1)[0]); await save(own);
    await p.reload(); const now = await order(); check('order: your own arrangement stays after that', now.join() === own.join(), now);
    await p.close();
  },
  ];
  await Promise.all(groups.map(g => g()));
} finally { chrome.kill(); srv.close(); await sleep(300); fs.rmSync(prof, { recursive: true, force: true, maxRetries: 5 }); }
console.log(fails ? `${fails} FAILED` : 'all passed'); process.exit(fails ? 1 : 0);
