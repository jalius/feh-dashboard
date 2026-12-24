/* The start-up rules and the offline copy, without a browser.   node tests/rules.test.mjs */
import fs from 'node:fs'; import path from 'node:path'; import vm from 'node:vm';
const ROOT = path.resolve(process.env.ROOT || path.join(import.meta.dirname, '..')), read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
let fails = 0; const check = (name, ok, got) => { if (!ok) fails++; console.log(`${ok ? 'pass' : 'FAIL'}  ${name}${ok ? '' : '   got: ' + JSON.stringify(got)}`); };

/* one start at 10 readings a second: rest volts, ohms, SOC, then `after` seconds of running */
const makeReadiness = vm.runInNewContext(read('readiness.js') + ';makeReadiness');
function start({ rest = 330, ohm = 0.6, soc = 50, after = 60, amps = 25, run = -10, shutAt = null, socEnd = soc }) {
  const T = makeReadiness(), said = [];
  for (let t = 0; t <= 5 + after; t += 0.1) {
    const on = t >= 5, a = on ? (t < 7 ? amps * (0.5 + (Math.round(t * 10) % 5) / 8) : run) : 1, s = { HV_A: a, HV_V: rest - ohm * a, RPM: on ? 1200 : 0, SOC: soc + (socEnd - soc) * Math.max(0, t - 5) / after, MIN_SOC: soc, DEL_MOD_V: 0.2, HEV_VEHSTAT: shutAt != null && t > 5 + shutAt ? 3 : 0 };
    T.step(1000 + t * 1000, n => s[n] ?? null, true); said.push(T.state());
  }
  return T.state();
}
let r = start({}); check('rules: a healthy start is ok', r.level === 'ok' && Math.abs(r.R - 0.6) < 0.01 && Math.abs(r.vrest - 330) < 1, r);
r = start({ soc: 15 }); check('rules: weakest module at 15 % warns', r.level === 'warn' && !r.readyAt && !r.gentleAt, r);
r = start({ soc: 15, socEnd: 45, after: 200 }); check('rules: and clears once SOC passes 40 %', !!r.readyAt && !!r.gentleAt, r);
r = start({ rest: 300, ohm: 1.6 }); check('rules: a pack that sags like Dec 21 warns', r.level === 'warn' && r.reasons.some(x => /sag/.test(x)) && r.reasons.some(x => /crank dip/.test(x)), r.reasons);
r = start({ rest: 312 }); check('rules: low at rest is a caution', r.level === 'caution', r);
r = start({ soc: 15, socEnd: 60, shutAt: 12, after: 200 }); check('rules: never ready after a shutdown', r.shut && !r.readyAt, r);

/* the offline worker on a slow or missing network */
async function worker(delay) {              // delay: file -> ms, or null = no network
  const on = {}, store = new Map([['https://x/index.html', 'old page'], ['https://x/readiness.js', 'old rules']]);
  const cache = { put: async (k, q) => store.set(k, await q.text()), addAll: async () => {} };
  vm.runInNewContext(read('sw.js'), { self: { registration: { scope: 'https://x/' }, addEventListener: (n, f) => on[n] = f }, Request, Response, URL, Error, Promise, console,
    setTimeout: (f, ms, ...a) => setTimeout(f, ms / 20, ...a),           // 20 times faster than life
    caches: { open: async () => cache, match: async k => store.has(k) ? new Response(store.get(k)) : undefined, keys: async () => [] },
    fetch: async k => { const d = delay(k); await new Promise(q => setTimeout(q, (d ?? 100) / 20)); if (d == null) throw new Error('offline'); return new Response(/readiness/.test(k) ? 'new rules' : 'new page'); } });
  const get = u => new Promise((ok, no) => on.fetch({ request: { method: 'GET', url: u, referrer: 'https://x/' }, waitUntil() {}, respondWith: p => p.then(q => q.text()).then(ok, no) }));
  return [await get('https://x/'), await get('https://x/readiness.js')].join(' + ');
}
const rules = k => /readiness/.test(k);
for (const [name, d, want] of [['good signal: all new', () => 100, 'new page + new rules'], ['no signal: all saved', () => null, 'old page + old rules'],
  ['slow rules: still not mixed', k => rules(k) ? 6000 : 100, 'new page + new rules'], ['slow page: still not mixed', k => rules(k) ? 100 : 6000, 'old page + old rules']]) { const got = await worker(d); check(`offline: ${name}`, got === want, got); }
console.log(fails ? `${fails} FAILED` : 'all passed'); process.exit(fails ? 1 : 0);
