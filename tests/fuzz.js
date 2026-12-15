// Robustness fuzzing: random and malformed inputs must never throw, hang, or produce undefined/NaN text.
// Usage: node tests/fuzz.js [iterations] [seed]
const DQ = require('../src/checker.js');
const N = +process.argv[2] || 3000;
let seed = +process.argv[3] || 12345;
const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
const pick = (a) => a[Math.floor(rnd() * a.length)];
const int = (lo, hi) => lo + Math.floor(rnd() * (hi - lo + 1));
const NASTY = ['', ' ', '  x  ', '"', '""', '"a', 'a"b', ',', ';', '\t', '\n', '\r\n', '\r', 'NULL', 'N/A', '-', '999', '-99', '9999999', '1e308', '-1e308', '1e999', 'Infinity', 'NaN', '0x1F', '٣٤', '३४', '०१/०२/२०२४', 'दिल्ली', 'Delhi', 'delhi ', 'DELHI', '😀', '\u0000', '\ufeff', '\u202e', '<script>x</script>', '=1+1', '@SUM(A1)', '31/02/2024', '2024-13-45', '00/00/0000', '1/1/1', '12/12/12', '2024-02-30', '99/99/9999', 'a@b', 'a@b.co', '+91 98765 43210', '98765', '12345678901234567890', '-0', '+', '.', '1,00,000', 'Rs. 500', '50%', '１２３', '\u00a0', 'x'.repeat(5000)];
const HEAD = ['id', 'name', 'age', 'dob', 'email', 'phone', 'city', 'amount', 'lat', 'lon', 'status', 'pincode', 'ID', '', ' ', 'a,b', 'दिनांक', 'date', 'year', 'percent', '😀'];
const cell = () => (rnd() < 0.5 ? pick(NASTY) : rnd() < 0.5 ? String(int(-5, 300)) : pick(['Asha', 'Ravi', 'Delhi', 'Mumbai', 'Active', 'Closed', '2024-01-0' + int(1, 9), '1' + int(0, 2) + '/0' + int(1, 9) + '/2024', 'a' + int(0, 9) + '@x.org', '98765' + int(10000, 99999)]));
const q = (v, d) => (/[",\n\r]/.test(v) || v.includes(d) || rnd() < 0.05 ? '"' + v.replace(/"/g, rnd() < 0.9 ? '""' : '\\"') + '"' : v);
function table() {
  const d = pick([',', ';', '\t', '|']), nc = int(0, 14), nr = int(0, rnd() < 0.05 ? 3000 : 60), nl = pick(['\n', '\r\n', '\r']);
  const rows = [Array.from({ length: nc }, () => pick(HEAD))];
  for (let i = 0; i < nr; i++) rows.push(Array.from({ length: rnd() < 0.08 ? int(0, nc + 3) : nc }, cell));
  let s = rows.map((r) => r.map((c) => q(c, d)).join(d)).join(nl);
  if (rnd() < 0.1) s = s.slice(0, int(0, s.length)); // truncated mid-record
  if (rnd() < 0.05) s = '\ufeff' + s;
  return s;
}
function garbage() { const n = int(0, 4000); let s = ''; for (let i = 0; i < n; i++) s += String.fromCharCode(rnd() < 0.7 ? int(0, 127) : int(0, 0xffff)); return s; }
const RULES = ['age: between 0 and 100', 'status: one of Active, Closed', 'id: unique', 'phone: required', 'email: email', 'dob: date', 'city: max length 5', 'amount: at least 0', 'pincode: matches ^\\d{6}$', 'dob: after date', 'x: y z', '"a,b": required', ':', 'age:', 'matches', 'city: matches (', 'city: one of', 'age: between 5 and', 'a'.repeat(300) + ': required', 'name: matches ' + 'a'.repeat(300), '# note', '\u0000: required'];
const rulesText = () => Array.from({ length: int(0, 6) }, () => pick(RULES)).join(pick(['\n', '\r\n']));
const BADRE = /undefined|NaN|\[object|Infinity/g;
// text the checker generated itself must not contain these; tokens that came from the user's own data are fine
const leaks = (out, input) => (out.match(BADRE) || []).some((m) => !input.includes(m));
const fails = []; let slowest = 0, slowIn = '';
const fail = (kind, input, err) => { if (fails.length < 12) fails.push({ kind, err: String((err && err.stack) || err).split('\n').slice(0, 3).join(' | '), input: JSON.stringify(input).slice(0, 220) }); };
const t0 = Date.now();
for (let n = 0; n < N; n++) {
  const text = rnd() < 0.12 ? garbage() : table(), rules = rnd() < 0.5 ? rulesText() : '', off = rnd() < 0.2 ? int(0, 5) : 0;
  const s = process.hrtime.bigint();
  try {
    const r = DQ.analyze(text, { rules, rowOffset: off });
    for (const i of r.issues) {
      for (const lang of ['en', 'hi']) { const x = DQ.localize(i, lang); if (leaks(x.msg + x.fix + x.type, text)) fail('bad text ' + i.key, text, x.msg); }
      for (const c of i.cells) if (!Number.isInteger(c.row) || c.row < 2 + off) fail('bad row number', text, JSON.stringify(c));
    }
    if (r.summary && (r.summary.affectedShare > 1 || r.summary.blankShare > 1 || Number.isNaN(r.summary.affectedShare))) fail('bad share', text, JSON.stringify(r.summary));
    for (const lang of ['en', 'hi']) { const sm = DQ.plainSummary(r, 'f.csv', lang); if (leaks(sm, text)) fail('bad summary', text, sm.slice(0, 200)); DQ.issuesCSV(r, lang); }
    const c = DQ.clean(text, { duplicates: rnd() < 0.5, rowOffset: off });
    DQ.logCSV(c.log, 'hi');
    const again = DQ.analyze(c.csv || '');          // cleaned output must itself be parseable
    if (c.csv && again.summary && c.csv.length && !again.empty && again.summary.cols === undefined) fail('unparseable clean output', text, '');
  } catch (e) { fail('exception', text, e); }
  const ms = Number(process.hrtime.bigint() - s) / 1e6;
  if (ms > slowest) { slowest = ms; slowIn = text.length + ' chars, rules=' + JSON.stringify(rules).slice(0, 60); }
}
console.log(`${N} inputs in ${((Date.now() - t0) / 1000).toFixed(1)} s; slowest ${slowest.toFixed(0)} ms (${slowIn}); failures: ${fails.length}`);
fails.forEach((f) => console.log(' -', f.kind, '|', f.err, '|', f.input));
process.exit(fails.length ? 1 : 0);
