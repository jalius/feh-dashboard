/* What the live page shows: live and stale readings, energy, history, tile order.   node tests/live.test.mjs */
import { run, sleep } from './harness.mjs';
await run(({ open, check, todo }) => {
  const PACK = ['HV_V', 'HV_A', 'DEL_MOD_V'];

  const E = async p => { const s = (await p.see()).t.Energy, n = t => +(t.match(/-?[\d.]+/) || [NaN])[0]; return { net: n(s.v), miss: /nothing/.test(s.s) ? 0 : +(s.s.match(/(\d+)% not/) || [])[1], s, truth: await p.ev('__truth()') }; };
  const near = (e, tol) => Math.abs(e.net - e.truth) <= tol;
  const go = async (p, up) => { await p.ev(`sessionStorage.up0 = ${up}; sessionStorage.born = Date.now(); 0`); await p.reload(); };
  return [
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
});
