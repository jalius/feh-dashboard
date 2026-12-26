/* A real drive, start to finish: connect, crank, drive, phone off, open the page again. Twice. Nobody presses Connect: each time the
 * readings must come back by themselves, with what came before still in the plot. The phone can leave the link in any of these states.
 *   node tests/drive.test.mjs */
import { run, sleep } from './harness.mjs';
const LATE = `(async () => { const dev = await navigator.bluetooth.requestDevice(), g = dev.gatt, connect = g.connect; let once = true;
  g.connect = async () => { const s = await connect(), get = s.getPrimaryService; return { getPrimaryService: async u => { const v = await get(u), d = await v.getCharacteristic('00000002'), start = d.startNotifications;
    if (once) { once = false; d.startNotifications = async () => { d.startNotifications = start; const r = await start(); __mute(); dev.dispatchEvent(new Event('gattserverdisconnected')); return r; }; } return v; } }; }; __drop(); })(); 0`;
const ASLEEP = [      // what is wrong when the page wakes, and how long it may take
  ['nothing wrong', '0', 10],
  ['link dropped', '__drop(); 0', 15],
  ['link up but readings dead', '__mute(); 0', 30],
  ['drop notice comes late, while reconnecting', LATE, 15],
  ['logger out of range, back after 6 s', `__car.away = true; __drop(); setTimeout(() => { __car.away = false; }, 6000); 0`, 25],
  ['logger hangs, answers after 6 s', `__car.hang = true; __drop(); setTimeout(() => { __car.hang = false; }, 6000); 0`, 35],
];
await run(({ open, check }) => ASLEEP.map(([name, wrong, max]) => async () => {
  const p = await open(); const state = s => p.cmd('Page.setWebLifecycleState', { state: s });
  const fresh = () => p.ev(`(() => { const q = plots.HV_V.pts; return /^connected · /.test(document.getElementById('c-link').textContent) && linked() && q.length > 1 && performance.now() - q.at(-1)[0] < 2000; })()`);     // an unchanged value is plotted about once a second
  await p.car({ set: { RPM: 0 } }); await sleep(1000); await p.car({ set: { HV_V: 226, HV_A: 90 } }); await sleep(600);
  await p.car({ set: { RPM: 1200, HV_V: 332, HV_A: -20, VSS: 50 } }); await sleep(2000);
  check(`${name}: live through crank and drive`, await fresh(), await p.see());
  for (const round of [1, 2]) {
    const before = await p.ev(`plots.HV_V.pts.length ? plots.HV_V.pts[0][0] : 0`);
    await state('frozen'); await sleep(5000);
    await p.ev(wrong); await state('active');
    const t0 = Date.now(); let ok = false;
    await sleep(2500);                                       // readings from before the sleep don't count
    while (!ok && Date.now() - t0 < max * 1000) { await sleep(500); ok = await fresh(); if (ok) { await sleep(2000); ok = await fresh(); } }
    check(`${name}, reopened ${round}: readings back by themselves${ok ? ` (${Math.round((Date.now() - t0) / 1000)} s)` : ` within ${max} s`}`, ok, await p.ev(`document.getElementById('c-link').textContent`));
    if (!ok) break;
    check(`${name}, reopened ${round}: the drive so far is still in the plot`, await p.ev(`plots.HV_V.pts[0][0] <= ${before}`), before);
  }
  const n = await p.ev('__car.opens'); await sleep(5000);
  const live = await fresh(), m = await p.ev('__car.opens');
  check(`${name}: then stays connected and live`, live && n === m, { opens: [n, m], live, link: await p.ev(`document.getElementById('c-link').textContent`), age: await p.ev('performance.now() - plots.HV_V.pts.at(-1)[0]') });
  check(`${name}: no script errors`, !p.errors.length, p.errors.slice(0, 2)); await p.close();
}));
