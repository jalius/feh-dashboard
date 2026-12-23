/* Start-up readiness: is the pack fit to drive off yet? The same rules as the live tile in index.html (keep the two in step).
 * Watches the engine crank right after key-on: the pack's voltage dip, volts lost per amp (sag), module spread; plus
 * key-on SOC, weakest module and resting voltage. The discharge limit is left out on purpose: a low one is the car protecting
 * the pack, and before the Dec 1 shutdown it still read 32 kW. After a warning:
 *   ready         45 s since the crank, SOC 40 % or more, and 15 s without the voltage being low for the load
 *   drive gently  45 s since the crank and SOC 25 % or more (back to waiting under 22 %), but not ready yet
 * Low for the load: under 285 V after adding back 0.6 V per amp drawn, about this pack's normal sag.
 * A hybrid shutdown (HEV_VEHSTAT 3) ends it until the next key-on.
 *
 * Used by analysis.html (what the tile would have said at each recorded start). Everything lives inside makeReadiness():
 * the page sends that function's own text to its workers, so it must not use anything outside itself.
 *   v(name)   latest value of a signal, or null          now   milliseconds, any origin
 *   pts(name) back-filled history as [[ms, value], ...]  awake is the car on? */
function makeReadiness() {
const RT = { crank_v_min: 270, crank_r: 0.8, crank_dmv: 1.0, min_soc: 25, rest_v: 305, rest_soc: 40, caution_v: 320,
             wait_s: 45, ready_soc: 40, gentle_soc: 25, gentle_drop: 3, low_v: 285, low_r: 0.6, low_clear_s: 15 };
let RD = null;                             // readiness state for this key cycle
function reset(now) {
  RD = { keyOn: now, crankAt: null, rpmPrev: null, stopped: false, buf: [], pairs: [], soc0: null, msoc0: null,
         level: null, reasons: [], lastAt: now, lowAt: null, gentleAt: null, readyAt: null, shut: false,
         vrest: null, vmin: null, R: null, dmv: null, missed: false };
}
function step(now, v, awake) {
  if (!awake) { if (RD && now - RD.lastAt > 10000) RD = null; return; }   // car off: next wake is a new key cycle
  if (!RD) reset(now);
  const r = RD; r.lastAt = now;
  const V = v('HV_V'), A = v('HV_A'), rpm = v('RPM'), soc = v('SOC'), msoc = v('MIN_SOC');
  if (r.soc0 == null && soc > 0) r.soc0 = soc;
  if (r.msoc0 == null && msoc > 0) r.msoc0 = msoc;
  if (v('HEV_VEHSTAT') === 3) r.shut = true;
  if (r.crankAt == null) {                                  // before the crank: keep the last 2 s
    if (V != null && A != null) { r.buf.push([now, V, A, v('DEL_MOD_V')]); while (r.buf.length && r.buf[0][0] < now - 2000) r.buf.shift(); }
    if (rpm != null) {
      if (rpm < 50) r.stopped = true;                       // the engine was off at some point after key-on
      if (rpm > 300) {                                      // a slow start can pass 50..300 between readings
        r.crankAt = now;
        if (!r.stopped) r.missed = true;                    // engine already running when we connected
      }
      r.rpmPrev = rpm;
    }
    return;
  }
  const since = (now - r.crankAt) / 1000;
  if (since <= 3 && V != null && A != null) r.buf.push([now, V, A, v('DEL_MOD_V')]);
  if (r.level == null && since > 3) evaluate(r);
  if (r.level == null) return;
  if (V > 50 && A != null && V + RT.low_r * Math.max(0, A) < RT.low_v) r.lowAt = now;
  if (r.shut || r.readyAt) return;
  if (since < RT.wait_s || soc == null) return;
  if (soc < RT.gentle_soc - (r.gentleAt != null ? RT.gentle_drop : 0)) r.gentleAt = null;
  else if (r.gentleAt == null) r.gentleAt = now;
  if (soc >= RT.ready_soc && (r.lowAt == null || now - r.lowAt >= RT.low_clear_s * 1000)) r.readyAt = now;
}
function evaluate(r) {
  const crank = r.buf;                                      // 2 s before the crank to 3 s after
  r.vmin = crank.length ? Math.min(...crank.map(c => c[1])) : null;
  const d = crank.map(c => c[3]).filter(x => x != null); r.dmv = d.length ? Math.max(...d) : null;
  if (crank.length >= 5 && !r.missed) {                     // volts lost per amp: least squares of V on A
    const n = crank.length, ma = crank.reduce((s, c) => s + c[2], 0) / n, mv = crank.reduce((s, c) => s + c[1], 0) / n;
    const sxx = crank.reduce((s, c) => s + (c[2] - ma) ** 2, 0);
    if (sxx > 20) { r.R = -crank.reduce((s, c) => s + (c[2] - ma) * (c[1] - mv), 0) / sxx; r.vrest = mv + r.R * ma; }
  }
  const msoc = r.msoc0 != null ? r.msoc0 : r.soc0, why = [];
  if (!r.missed) {
    if (r.vmin != null && r.vmin < RT.crank_v_min) why.push(`crank dip to ${r.vmin.toFixed(0)} V`);
    if (r.R != null && r.R > RT.crank_r) why.push(`sag ${r.R.toFixed(2)} V/A`);
    if (r.dmv != null && r.dmv > RT.crank_dmv) why.push(`module ΔV ${r.dmv.toFixed(2)} V`);
  }
  if (msoc != null && msoc < RT.min_soc) why.push(`weakest module ${msoc.toFixed(0)} %`);
  if (r.vrest != null && r.soc0 != null && r.vrest < RT.rest_v && r.soc0 >= RT.rest_soc) why.push(`SOC ${r.soc0.toFixed(0)} % but ${r.vrest.toFixed(0)} V`);
  r.reasons = why;
  r.level = why.length ? 'warn' : (r.vrest != null && r.vrest < RT.caution_v) ? 'caution' : 'ok';
  if (r.level === 'caution') r.reasons = [`resting ${r.vrest.toFixed(0)} V`];
}
/* Connected after the crank: rebuild it from the back-filled history (per-second min and max of every signal).
 * Coarser than live (each second gives two points, its min and max), so the sag fit pairs each second's highest
 * current with its lowest voltage and vice versa. Runs once the whole history has arrived. */
function fromHistory(pts, now, v, awake) {
  const r = RD;
  if (!r || r.fromHistory) return;
  // a crank seen live after connecting counts only if the history has no key-on crank of its own (connecting
  // during an engine auto-stop would otherwise take the next hybrid restart for the crank)
  const P = n => pts(n).filter(p => p[0] < r.keyOn);
  const sec = ps => {                                      // {second start: [min, max]} from the back-fill's 2 points per second
    const m = new Map();
    for (const [t, x] of ps) { const s = Math.floor(t / 1000) * 1000; const e = m.get(s); m.set(s, e ? [Math.min(e[0], x), Math.max(e[1], x)] : [x, x]); }
    return m;
  };
  // the key-on is the start of the latest unbroken stretch of history (a gap = car off); the crank is the first
  // stopped -> running within 2 minutes of it. Later ones are the hybrid restarting its engine while driving.
  const rpm = [...sec(P('RPM'))].sort((a, b) => a[0] - b[0]);
  let keyOn = null;
  for (let i = 0; i < rpm.length; i++) if (i === 0 || rpm[i][0] - rpm[i - 1][0] > 5000) keyOn = rpm[i][0];
  let crank = null, stopped = false;
  for (let i = 0; i < rpm.length && keyOn != null; i++) {
    const [s, [mn, mx]] = rpm[i];
    if (s < keyOn) continue;
    if (s - keyOn > 120000) break;
    if (mn < 50) stopped = true;                            // the engine was off at some point after key-on
    if (mx > 300 && (stopped || s - keyOn <= 3000)) { crank = s; break; }
  }
  if (crank == null) return;                                // key-on not in the last 15 minutes, or no crank seen: keep the partial check
  const V = sec(P('HV_V')), A = sec(P('HV_A')), D = sec(P('DEL_MOD_V'));
  r.fromHistory = true; r.missed = false; r.crankAt = crank; r.buf = []; r.gentleAt = null; r.readyAt = null;
  for (let s = crank - 2000; s <= crank + 3000; s += 1000) {
    const u = V.get(s), a = A.get(s), d = D.get(s);
    if (!u || !a) continue;
    r.buf.push([s, u[0], a[1], d ? d[1] : null], [s + 500, u[1], a[0], d ? d[0] : null]);
  }
  const first = (n, after) => { const p = P(n).find(q => q[0] >= after && !(q[1] === 0 && /SOC/.test(n))); return p ? p[1] : null; };
  r.soc0 = first('SOC', crank - 2000); r.msoc0 = first('MIN_SOC', crank - 2000);
  r.level = null; evaluate(r);
  // since the crank: voltage low for the load, a shutdown
  for (const [s, [lo]] of V) if (s > crank && lo > 50 && A.has(s) && lo + RT.low_r * Math.max(0, A.get(s)[1]) < RT.low_v) r.lowAt = Math.max(r.lowAt || 0, s);
  if (P('HEV_VEHSTAT').some(p => p[0] > crank && p[1] === 3)) r.shut = true;
  step(now, v, awake);                             // let the clear rules run on the current values
}

return { RT, step, fromHistory, state: () => RD };
}
