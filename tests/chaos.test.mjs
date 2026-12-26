/* Must never get stuck: half a minute of random faults, then everything works again and nobody touches the page. It has 45 s to be
 * fully live by itself.   node tests/chaos.test.mjs      SEEDS=1,2,3 repeats given runs */
import { run, sleep } from './harness.mjs';
const seeds = (process.env.SEEDS || '1,2,3,4,5,6').split(',').map(Number);
const HEALTHY = { away: false, hang: false, deaf: false, noService: false, frames: true, mode: 'live', cancel: false };
await run(({ open, check }) => {
  const recovers = async (p, name, log) => {
    let s, live = false, t0 = Date.now(), prev = null;
    while (!live && Date.now() - t0 < 45000) {
      await sleep(1000); s = { link: await p.ev(`document.getElementById('c-link').textContent`), v: (await p.see()).t['Pack voltage'] };
      const sent = await p.ev(`(() => { const x = last.HV_V; return { shown: x && x.v, sent: __car.sent.HV_V, n: plots.HV_V.pts.length ? performance.now() - plots.HV_V.pts.at(-1)[0] : 1e9 }; })()`);
      live = /^connected · /.test(s.link) && !s.v.gray && prev != null && s.v.v !== prev && sent.n < 1500; prev = s.v.v;
    }
    check(`${name}: live again by itself${live ? ` (${Math.round((Date.now() - t0) / 1000)} s)` : ''}`, live, { ...s, log });
    const n = await p.ev('__car.opens'); await sleep(4000); const m = await p.ev('__car.opens');
    check(`${name}: and then stays put`, n === m, [n, m]); check(`${name}: no script errors`, !p.errors.length, p.errors.slice(0, 2));
  };
  const one = (name, fault, during = 6000) => async () => { const p = await open(); await p.ev(fault); await sleep(during); await p.car(HEALTHY); await recovers(p, name, fault); await p.close(); };
  return [
    one('link up, readings stop for good', `__car.frames = false; 0`),
    one('logger hangs while connecting', `__car.hang = true; __drop(); 0`),
    one('logger goes deaf while connecting', `__car.deaf = true; __drop(); 0`),
    one('out of range', `__car.away = true; __drop(); 0`, 12000),
    // the notifications are lost for good on this connection: only a new one brings them back
    async () => { const p = await open(); await p.ev('__mute(); 0'); await recovers(p, 'readings lost until reconnected', 'mute'); await p.close(); },
    ...seeds.map(seed => async () => {
      let x = seed * 7919; const rnd = n => (x = (x * 48271) % 2147483647) % n, log = [], p = await open();
      const F = [['drop', '__drop()'], ['away', '__car.away = true; __drop()'], ['back', '__car.away = false'], ['hang', '__car.hang = true'], ['unhang', '__car.hang = false'], ['deaf', '__car.deaf = true'], ['hears', '__car.deaf = false'],
        ['refuses', '__car.noService = true'], ['accepts', '__car.noService = false'], ['stall', '__car.frames = false'], ['flow', '__car.frames = true'], ['mute', '__mute()'], ['key off', `__car.mode = 'nan'`], ['key on', `__car.mode = 'live'`],
        ['Connect', `document.getElementById('connect').click()`], ['chooser closed', `__car.cancel = true; document.getElementById('connect').click(); setTimeout(() => __car.cancel = false, 50)`], ['codes', `document.getElementById('dtc-refresh').click()`]];
      for (const end = Date.now() + 25000; Date.now() < end;) { const f = F[rnd(F.length)]; log.push(f[0]); await p.ev(f[1] + '; 0'); await sleep(100 + rnd(2500)); }
      await p.car(HEALTHY); await recovers(p, `random faults ${seed}`, log.join(', ')); await p.close();
    }),
  ];
});
