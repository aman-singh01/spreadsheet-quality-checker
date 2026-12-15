const DQ = require('../src/checker.js');
const time = (label, fn) => { const t = Date.now(); let out; try { out = fn(); } catch (e) { out = 'THROWS ' + e.message; } console.log(label.padEnd(46), String(Date.now() - t).padStart(6) + ' ms', typeof out === 'string' ? out : ''); };
const mk = (nr, nc, f) => { const h = Array.from({ length: nc }, (_, i) => 'c' + i).join(','); const rows = [h]; for (let r = 0; r < nr; r++) rows.push(Array.from({ length: nc }, (_, c) => f(r, c)).join(',')); return rows.join('\n'); };
time('1,000,000 rows x 3 cols (capped to 500k)', () => { const r = DQ.analyze(mk(1000000, 3, (r, c) => (c === 0 ? r : c === 1 ? 'v' + (r % 50) : r % 100))); return 'rows=' + r.summary.rows + ' from ' + r.summary.truncatedFrom; });
time('50,000 rows x 200 cols', () => { const r = DQ.analyze(mk(50000, 200, (r, c) => (r * c) % 97)); return 'issues=' + r.issues.length; });
time('3 rows x 20,000 cols', () => { const r = DQ.analyze(mk(3, 20000, (r, c) => c)); return 'issues=' + r.issues.length; });
time('one 50 MB cell', () => { const r = DQ.analyze('a,b\n"' + 'x'.repeat(50e6) + '",1\n'); return 'rows=' + r.summary.rows; });
time('200,000 distinct short categories', () => { const r = DQ.analyze(mk(200000, 2, (r, c) => (c ? 'k' + r : r))); return 'issues=' + r.issues.length; });
time('150,000 rows, 300 near-duplicate spellings', () => { const r = DQ.analyze(mk(150000, 1, (r) => 'Place' + (r % 300) + (r % 7 === 0 ? ' ' : ''))); return 'issues=' + r.issues.length; });
time('every cell a unique long string, 20k rows', () => { const r = DQ.analyze(mk(20000, 5, (r, c) => 'long unique text value number ' + r + ' column ' + c)); return 'issues=' + r.issues.length; });
time('clean() on 300,000 rows', () => { const c = DQ.clean(mk(300000, 4, (r, c) => (c === 1 ? ' v' + (r % 30) + ' ' : r)), { duplicates: true }); return 'changed=' + c.cellsChanged; });
// user-written regex (the one place a user can supply code-like input): catastrophic backtracking
const evil = mk(20, 2, (r, c) => (c ? 'a'.repeat(34) + '!' : r));
time('rule: matches ^(a+)+$ on 34 chars (backtracking)', () => { const r = DQ.analyze(evil, { rules: 'c1: matches ^(a+)+$' }); return 'issues=' + r.issues.length; });
