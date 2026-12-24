/* Runs every *.test.mjs side by side and prints only what matters.   npm test   (or: node tests/run.mjs, -v for every line) */
import fs from 'node:fs'; import path from 'node:path'; import { spawn } from 'node:child_process';
const dir = import.meta.dirname, t0 = Date.now(); let bad = 0, pass = 0, todo = 0;
await Promise.all(fs.readdirSync(dir).filter(f => f.endsWith('.test.mjs')).map(f => new Promise(done => {
  const p = spawn(process.execPath, [path.join(dir, f)]); let out = ''; p.stdout.on('data', d => out += d); p.stderr.on('data', d => out += d);
  p.on('close', code => { const L = out.trim().split('\n'), n = k => L.filter(x => x.startsWith(k)).length; pass += n('pass'); todo += n('todo'); if (code) bad++;
    console.log(`${code ? 'FAILED' : 'ok    '} ${f}: ${n('pass')} passed${n('FAIL') ? `, ${n('FAIL')} failed` : ''}${n('todo') ? `, ${n('todo')} known and open` : ''}`);
    for (const x of L) if (process.argv.includes('-v') || (code && !/^(pass|todo)/.test(x))) console.log('   ' + x.slice(0, 400)); done(); });
})));
console.log(`${bad ? 'FAILED' : 'all passed'}: ${pass} checks, ${todo} open, ${Math.round((Date.now() - t0) / 1000)} s`); process.exit(bad ? 1 : 0);
