/* What the live page does when things go wrong: links that drop, stall or refuse, codes read twice, long sessions.
 *   node tests/faults.test.mjs */
import { run, sleep } from './harness.mjs';
await run(({ open, check }) => {
  const txt = (p, id) => p.ev(`document.getElementById('${id}').textContent`);
  const clickT = (p, id) => p.ev(`document.getElementById('${id}').click(); 0`);
  return [
  async () => {                              // frames stop, link still up
    const p = await open(); await p.car({ frames: false }); await sleep(8000); const s = await p.see();
    check('stalled link: tiles go gray', s.t['Pack voltage'].gray && s.t['Pack current'].gray, s.t['Pack voltage']);
    check('stalled link: the label says so', !/^connected · /.test(await txt(p, 'c-link')), await txt(p, 'c-link'));
    await p.car({ frames: true }); await sleep(1500);
    check('stalled link: recovers by itself', /^connected · /.test(await txt(p, 'c-link')) && !(await p.see()).t['Pack voltage'].gray, await txt(p, 'c-link')); await p.close();
  },
  async () => {                              // link drops
    const p = await open(); await p.car({ away: true }); await p.ev('__drop(); 0'); await sleep(1500);
    check('dropped link: bus label is not still green', !/awake/.test(await txt(p, 'c-bus')), await txt(p, 'c-bus')); await p.close();
  },
  async () => {                              // key off: no value for the pack; power is computed by the page
    const p = await open(); await p.car({ mode: 'nan' }); await sleep(5000); const s = await p.see();
    check('key off (nan): power plot is gray too', s.p.HV_KW.gray, s.p.HV_KW.v); await p.close();
  },
  async () => {                              // every attempt fails after the link came up: one retry at a time
    const p = await open(); await p.car({ noService: true, opens: 0 }); await p.ev('__drop(); 0'); await sleep(14000); const n = await p.ev('__car.opens');
    check('failing link: retries do not pile up', n <= 8, n); await p.close();
  },
  async () => {                              // Connect pressed again while connected, chooser closed
    const p = await open(); await p.car({ cancel: true }); await clickT(p, 'connect'); await sleep(500);
    check('chooser closed while connected: still says connected', /^connected/.test(await txt(p, 'c-link')), await txt(p, 'c-link'));
    await p.car({ cancel: false, opens: 0 }); for (let i = 0; i < 3; i++) { await clickT(p, 'connect'); await sleep(700); }
    await p.car({ opens: 0 }); await p.ev('__drop(); 0'); await sleep(3000); const n = await p.ev('__car.opens');
    check('Connect pressed again: one reconnect per drop', n === 1, n); await p.close();
  },
  async () => {                              // Chrome refuses overlapping Bluetooth operations
    const p = await open(); await p.ev(`sessionStorage.up0 = 700; sessionStorage.strict = 1; 0`); await p.reload(); await sleep(2500);
    check('one Bluetooth operation at a time: codes still load', /P0A7D/.test(await txt(p, 'dtc-body')), await txt(p, 'dtc-body'));
    check('one Bluetooth operation at a time: history still loads', await p.ev('plots.HV_A.pts.length') > 1000, await p.ev('plots.HV_A.pts.length')); await p.close();
  },
  async () => {                              // Refresh pressed twice: long answers read in chunks must not mix, nor be refused
    const p = await open(); await p.ev(`__car.strict = true; __car.dtc = { t: 7, scanning: false, mods: Array.from({ length: 30 }, (_, i) => ['M' + i, '7' + i, 'KWP', '', [['P0A' + (10 + i), -1, 0x20]]]) }; 0`);
    const r = await p.ev(`(async () => { const a = await Promise.allSettled([0, 1, 3].map(async d => { await new Promise(r => setTimeout(r, d)); return readDtc(); })); return a.map(x => x.status === 'fulfilled' ? x.value && x.value.mods.length : String(x.reason)); })()`);
    check('codes: three reads at once all come back whole', r.every(x => x === 30), r);
    await p.ev(`__car.dtc = { t: 7, scanning: false, mods: [['PCM', '7E0', 'KWP', '<b id=evil>no answer</b>', []]] }; 0`); await p.ev('readDtc().then(() => 0, () => 0)');
    check('codes: text from the car is shown as text', !(await p.ev(`!!document.getElementById('evil')`)), 'became markup');
    const e = await p.ev(`(async () => { __car.dtc = { t: 0, scanning: false }; try { await readDtc(); return 'ok'; } catch (e) { return String(e); } })()`);
    check('codes: a car that is asleep (no list yet) is no error', e === 'ok', e); await p.close();
  },
  async () => {                              // stuck halfway: link up, but the logger never answers
    const p = await open(); await p.car({ hang: true }); await p.ev('__drop(); 0'); await sleep(2500); await p.car({ hang: false });
    await clickT(p, 'connect'); await sleep(2500);
    check('stuck connection: Connect starts over', /^connected · /.test(await txt(p, 'c-link')) && !(await p.see()).t['Pack voltage'].gray, await txt(p, 'c-link')); await p.close();
  },
  async () => {                              // long session: signals without a visible plot must not grow for ever
    const p = await open(); const r = await p.ev(`(async () => { const n = performance.now(); for (const k of ['RPM', 'HV_V']) plots[k].pts = Array.from({ length: 20000 }, (_, i) => [n - 3600e3 + i * 180, i % 9]);
      await new Promise(r => setTimeout(r, 1500)); return { hidden: n - plots.RPM.pts[0][0], shown: n - plots.HV_V.pts[0][0] }; })()`);
    check('long session: old readings of hidden plots are dropped', r.hidden < 17 * 60e3, r);
    const t = await p.ev(`(async () => { document.querySelector('[data-tab=tools]').click(); const n = performance.now(); plots.HV_V.pts = Array.from({ length: 20000 }, (_, i) => [n - 3600e3 + i * 180, i % 9]); await new Promise(r => setTimeout(r, 1500)); return n - plots.HV_V.pts[0][0]; })()`);
    check('long session: and while another tab is open', t < 17 * 60e3, t); await p.close();
  },
  async () => {                              // crank while the phone was away
    const p = await open(); await p.car({ away: true }); await p.ev('__drop(); 0'); await sleep(1500);
    await p.ev(`__car.set = { RPM: 1200 }; __car.away = false; 0`); await sleep(6500);
    const r = await p.ev('({ missed: RD && RD.missed, crank: RD && RD.crankAt != null, tile: document.querySelector("[data-key=Start-up]").textContent })');
    check('crank during a dropout is not taken for one it saw', r.crank && r.missed, r); await p.close();
  },
  async () => {                              // engine speed from before key-off must not count as a crank at the next key-on
    const p = await open(); await p.car({ set: { RPM: 1500 } }); await sleep(1000); await p.car({ mode: 'nan' }); await sleep(13000);
    const off = await p.ev('({ rd: !!RD })'); await p.car({ mode: 'live', set: { RPM: 0 }, none: ['RPM'] }); await sleep(1500);
    const r = await p.ev('({ crank: RD && RD.crankAt != null, tile: document.querySelector("[data-key=Start-up]").textContent })');
    check('new key-on: an old engine speed is not a crank', !r.crank, { off, r }); await p.close();
  },
  async () => {                              // the layout is fixed: tiles never come and go, whatever is or isn't being read
    const p = await open(), keys = () => p.ev(`[...document.querySelectorAll('#status .tile')].map(e => e.dataset.key).join()`), all = await keys();
    await p.car({ mode: 'nan' }); await sleep(13000); const off = await keys(); check('layout: same tiles with the key off', off === all, off);
    await p.ev(`sessionStorage.quiet = 1; 0`); await p.reload(); const none = await keys(); check('layout: same tiles before the first battery reading', none === all, none); await p.close();
  },
  ];
});
