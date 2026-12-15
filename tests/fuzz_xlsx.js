// Corrupted and truncated workbooks must be rejected with an Error (never hang, crash, or return junk silently).
const DQ = require('../src/checker.js'), fs = require('fs'), path = require('path');
const files = ['messy.xlsx', 'hidden_first.xlsx', 'excel_made.xlsx'].map((f) => fs.readFileSync(path.join(__dirname, 'fixtures', f)));
let seed = +process.argv[3] || 7; const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
const N = +process.argv[2] || 600; let ok = 0, rejected = 0; const bad = [];
(async () => {
  const t0 = Date.now();
  for (let n = 0; n < N; n++) {
    const src = files[n % files.length], u = Uint8Array.from(src);
    const mode = n % 4;
    let buf;
    if (mode === 0) buf = u.slice(0, Math.floor(rnd() * u.length));                       // truncated
    else if (mode === 1) { for (let k = 0, m = 1 + Math.floor(rnd() * 20); k < m; k++) u[Math.floor(rnd() * u.length)] = Math.floor(rnd() * 256); buf = u; } // random byte flips
    else if (mode === 2) { const a = Math.floor(rnd() * u.length), b = Math.min(u.length, a + Math.floor(rnd() * 200)); buf = Uint8Array.from([...u.slice(0, a), ...u.slice(b)]); } // chunk removed
    else buf = Uint8Array.from({ length: Math.floor(rnd() * 3000) }, () => Math.floor(rnd() * 256)); // pure noise
    const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    try {
      const w = await Promise.race([DQ.readWorkbook(ab), new Promise((_, rj) => setTimeout(() => rj(new Error('HANG')), 8000))]);
      if (typeof w.csv !== 'string') bad.push('non-string csv'); else { DQ.analyze(w.csv, { rowOffset: w.rowOffset || 0 }); ok++; }
    } catch (e) { if (!(e instanceof Error) || e.message === 'HANG') bad.push(mode + ': ' + (e && e.message)); else rejected++; }
  }
  console.log(`${N} corrupted workbooks in ${((Date.now() - t0) / 1000).toFixed(1)} s: ${rejected} rejected cleanly, ${ok} still readable, ${bad.length} bad`);
  bad.slice(0, 8).forEach((b) => console.log(' -', b));
  process.exit(bad.length ? 1 : 0);
})();
