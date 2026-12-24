/* The analysis page on made-up drives, in the real page.   node tests/analysis.test.mjs */
import { run, sleep } from './harness.mjs';
/* in the page: builds logger files. drive(unix, {len, rpm, fresh}) -> CSV text */
function maker() {
  window.csv = (unix, { len = 60, crank = 5, fresh = true, soc = 50 } = {}) => {
    const L = [`# feh-fw test run_start=x unix=${unix} clock=real`, 't_ms,field,value'];
    for (let t = 1000; t < len * 1000; t += 100) {
      const on = crank != null && t >= crank * 1000, a = on && t < crank * 1000 + 2000 ? 20 + (t / 100) % 5 : on ? -10 - (t / 100) % 3 : 1 + (t / 100) % 2 / 4;
      L.push(`${t},HV_V,${(325 - a * 0.6).toFixed(3)}`, `${t},HV_A,${a}`);
      if (t % 300 === 100) L.push(`${t},RPM,${on ? 1200 : 0}`);
      if (t % 1000 === 0) L.push(`${t},MIN_SOC,${fresh && t < 2000 ? 0 : soc}`, `${t},SOC,${soc}`, `${t},HEV_VEHSTAT,0`, `${t},DEL_MOD_V,0.125`);
    }
    return L.join('\n') + '\n';
  };
  window.name_ = u => 'run_' + new Date(u * 1000).toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '_') + '.csv';
  window.entry = (u, o, wait = 0) => ({ name: name_(u), get: async () => { if (wait) await new Promise(r => setTimeout(r, wait)); return new File([csv(u, o)], name_(u)); } });
  window.T0 = 1798000000;
}
await run(({ open, check }) => {
  const start = async () => { const p = await open('analysis.html'); await p.ev(`(${maker})()`); return p; };
  return [
  async () => {                              // the owner's routine: key on, look, key off, jump, key on, crank
    const p = await start();
    await p.ev(`load([entry(T0, {}), entry(T0 + 36 * 3600, { crank: null, soc: 15 }), entry(T0 + 36 * 3600 + 600, { crank: null, soc: 15 }), entry(T0 + 36 * 3600 + 900, { soc: 15 })])`);
    check('analysis: four files make four runs', await p.ev('RUNS.length') === 4, await p.ev('RUNS.length'));
    await p.ev(`showTab('starts')`); const n = await p.ev(`document.querySelectorAll('#tbl tbody tr').length`), cell = await p.ev(`document.querySelector('#tbl tbody tr td:nth-child(3)')?.textContent`);
    check('analysis: a start after key-on checks still counts as parked 36 h', n === 1 && Math.abs(parseFloat(cell) - 36) < 0.5, { n, cell });
    check('analysis: no script errors', !p.errors.length, p.errors); await p.close();
  },
  async () => {                              // files are read newest first: picking a run while loading
    const p = await start();                 // the second file goes on from the first: one run in the end
    p.ev(`load([entry(T0, { len: 60 }, 2500), entry(T0 + 60, { crank: 0, fresh: false }), entry(T0 + 90000, {})])`); await sleep(1500);
    const key = await p.ev(`(() => { refresh(); const k = name_(T0 + 60) + '#0'; select(k); return sel === k; })()`); await sleep(2500);
    const r = await p.ev(`({ runs: RUNS.length, found: ITEMS.some(x => x.key === sel), marked: document.querySelectorAll('.run.sel').length })`);
    check('analysis: a run picked while loading stays picked when its file joins an earlier one', key && r.runs === 2 && r.found && r.marked === 1, { key, r }); await p.close();
  },
  async () => {                              // the starts table opened while loading: rows must open their own run
    const p = await start();
    p.ev(`load([entry(T0, {}, 2500), entry(T0 + 90000, {}), entry(T0 + 180000, {})])`); await sleep(1500);
    await p.ev(`refresh(); minPark = 0; showTab('starts'); 0`); await sleep(600);
    const want = await p.ev(`(() => { const t = document.querySelector('#tbl tbody tr'); const w = t.children[0].textContent; FILES.unshift(analyzeFile(name_(T0 - 90000), 1, new TextEncoder().encode(csv(T0 - 90000)).buffer)); refresh(); t.click(); const r = RUNS.find(x => x.key === sel); return [w, tShort(r.start_, r.tz)]; })()`);
    check('analysis: a table row opens its own run while files are still loading', want[0] === want[1], want); await p.close();
  },
  ];
});
