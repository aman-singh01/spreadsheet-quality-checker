// Run with:  node --test tests/
const test = require('node:test');
const assert = require('node:assert');
const DQ = require('../src/checker.js');

const find = (r, type, col) => r.issues.find((i) => i.type === type && (col === undefined || i.col === col));
const rowsOf = (i) => (i ? i.rows.slice().sort((a, b) => a - b) : []);

test('every defect seeded in the synthetic sample is found, on the right rows', () => {
  const r = DQ.analyze(DQ.sampleCSV(), { nowYear: 2025 });
  assert.deepStrictEqual(rowsOf(find(r, 'impossible value', 'age')), [6, 15]);
  assert.deepStrictEqual(rowsOf(find(r, 'text in a number column', 'age')), [10]);
  assert.deepStrictEqual(rowsOf(find(r, 'possible typo', 'city')), [31]);
  assert.deepStrictEqual(rowsOf(find(r, 'same value written differently', 'city')), [21, 41]);
  assert.deepStrictEqual(rowsOf(find(r, 'stray spaces', 'city')), [22]);
  assert.deepStrictEqual(rowsOf(find(r, 'phone number looks wrong', 'mobile')), [34, 61]);
  assert.deepStrictEqual(rowsOf(find(r, 'placeholder for missing', 'mobile')), [51]);
  assert.deepStrictEqual(rowsOf(find(r, 'invalid email', 'email')), [26]);
  assert.deepStrictEqual(rowsOf(find(r, 'impossible date', 'registered_on')), [45]);
  assert.deepStrictEqual(rowsOf(find(r, 'mixed date formats', 'registered_on')), [46]);
  assert.deepStrictEqual(rowsOf(find(r, 'date in the future', 'registered_on')), [81]);
  assert.deepStrictEqual(rowsOf(find(r, 'looks like a placeholder number', 'monthly_income')), [56]);
  assert.deepStrictEqual(rowsOf(find(r, 'duplicate ID', 'beneficiary_id')), [92]);
  assert.deepStrictEqual(rowsOf(find(r, 'duplicate rows')), [102]);
  assert.deepStrictEqual(rowsOf(find(r, 'wrong number of fields')), [111]);
});

test('no false alarms on the sample beyond the seeded defects', () => {
  const r = DQ.analyze(DQ.sampleCSV(), { nowYear: 2025 });
  const hm = r.issues.filter((i) => i.sev === 'high' || i.sev === 'medium').map((i) => `${i.type}|${i.col}`).sort();
  assert.deepStrictEqual(hm, [
    'date in the future|registered_on', 'duplicate ID|beneficiary_id', 'duplicate rows|null', 'impossible date|registered_on',
    'impossible value|age', 'invalid email|email', 'looks like a placeholder number|monthly_income', 'mixed date formats|registered_on',
    'phone number looks wrong|mobile', 'placeholder for missing|mobile', 'possible typo|city', 'same value written differently|city',
    'text in a number column|age', 'wrong number of fields|null',
  ].sort());
});

function cleanTable(n) {
  let seed = 5;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  const pick = (a) => a[Math.floor(rnd() * a.length)];
  const lines = ['student_id,ward,state,marks,percent,joined,phone,email'];
  for (let i = 1; i <= n; i++) {
    lines.push([`S${i}`, `Ward ${1 + Math.floor(rnd() * 12)}`, pick(['Kerala', 'Bihar', 'Assam', 'Punjab', 'Goa']), 30 + Math.floor(rnd() * 70),
      (rnd() * 100).toFixed(1), `2023-0${1 + Math.floor(rnd() * 9)}-1${Math.floor(rnd() * 9)}`, `+91 98${String(10000000 + i).padStart(8, '0')}`, `s${i}@school.example`].join(','));
  }
  return lines.join('\n');
}

test('a clean table raises no high or medium flags (Ward 1 vs Ward 2 and +91 phones are fine)', () => {
  const r = DQ.analyze(cleanTable(400), { nowYear: 2025 });
  const bad = r.issues.filter((i) => i.sev === 'high' || i.sev === 'medium');
  assert.deepStrictEqual(bad.map((i) => i.type + '|' + i.col), []);
  assert.strictEqual(r.summary.affectedRows, 0);
});

test('parser: quotes, embedded commas and line breaks, CRLF, BOM, semicolons', () => {
  const t = '﻿a;b\r\n"x;1";"he said ""hi"""\r\n"multi\nline";3\r\n';
  const { rows, delim } = DQ.parseCSV(t);
  assert.strictEqual(delim, ';');
  assert.deepStrictEqual(rows, [['a', 'b'], ['x;1', 'he said "hi"'], ['multi\nline', '3']]);
  assert.deepStrictEqual(DQ.parseCSV('a\tb\n1\t2').rows, [['a', 'b'], ['1', '2']]);
});

test('ambiguous day/month dates are flagged; a day above 12 settles the convention', () => {
  const amb = DQ.analyze('d\n01/02/2024\n03/04/2024\n05/06/2024\n07/08/2024\n09/10/2024\n');
  assert.ok(find(amb, 'ambiguous dates', 'd'));
  const ok = DQ.analyze('d\n01/02/2024\n13/04/2024\n05/06/2024\n07/08/2024\n09/10/2024\n');
  assert.ok(!find(ok, 'ambiguous dates', 'd'));
});

test('typos are not suggested between two common categories, nor for names differing only in digits', () => {
  const rows = ['c'];
  for (let i = 0; i < 30; i++) rows.push('Mumbai');
  for (let i = 0; i < 25; i++) rows.push('Mumbra'); // two real, common places
  for (let i = 0; i < 40; i++) rows.push('Group 1');
  for (let i = 0; i < 4; i++) rows.push('Group 2');
  const r = DQ.analyze(rows.join('\n'));
  assert.ok(!find(r, 'possible typo'));
});

test('a rare near-copy of a common value is suggested as a typo', () => {
  const rows = ['c'];
  for (let i = 0; i < 50; i++) rows.push('Hyderabad');
  rows.push('Hyderbad');
  const r = DQ.analyze(rows.join('\n'));
  assert.deepStrictEqual(rowsOf(find(r, 'possible typo', 'c')), [52]);
});

test('one stray word in a short numeric column is still caught', () => {
  const r = DQ.analyze('id;age\r\n1;34\r\n2;29\r\n3;abc\r\n4;31\r\n5;40\r\n');
  assert.deepStrictEqual(rowsOf(find(r, 'text in a number column', 'age')), [4]);
});

test('empty and header-only files do not crash', () => {
  assert.ok(DQ.analyze('').empty);
  const h = DQ.analyze('a,b,c\n');
  assert.strictEqual(h.summary.rows, 0);
});

test('plain summary and issues CSV are produced', () => {
  const r = DQ.analyze(DQ.sampleCSV(), { nowYear: 2025 });
  assert.match(DQ.plainSummary(r, 'sample.csv'), /Fix first/);
  const csv = DQ.issuesCSV(r);
  assert.ok(csv.split('\r\n').length > 20);
  assert.ok(csv.startsWith('"severity","issue","column","row","value","what to do"'));
});

test('handles 100,000 rows in a few seconds', () => {
  const t0 = Date.now();
  const r = DQ.analyze(cleanTable(100000), { nowYear: 2025 });
  assert.strictEqual(r.summary.rows, 100000);
  assert.ok(Date.now() - t0 < 8000, 'took ' + (Date.now() - t0) + ' ms');
});

/* ---- fixes driven by testing on real public data (Indian open-data CSVs, Titanic) ---- */
test('a long-format table (one ID, many rows) is not accused of duplicate IDs; blank cells do not count as bad rows', () => {
  const rows = ['ID,Key,Value'];
  for (let id = 1; id <= 40; id++) for (let k = 0; k < 5; k++) rows.push(`${id},item${k},${id * 10 + k}`);
  const r = DQ.analyze(rows.join('\n'));
  assert.ok(!find(r, 'duplicate ID'));
  assert.ok(find(r, 'ID repeats in most rows', 'ID'));
  const sparse = ['a,b'];
  for (let i = 0; i < 100; i++) sparse.push(`${i},${i % 10 === 0 ? 'x' : ''}`);
  const s = DQ.analyze(sparse.join('\n'));
  assert.strictEqual(s.summary.affectedRows, 0);
  assert.ok(find(s, 'blank values', 'b') && find(s, 'blank values', 'b').sev === 'medium');
});

test('a "contact" column that holds names is not checked as a phone number', () => {
  const rows = ['contact,mobile'];
  for (let i = 0; i < 20; i++) rows.push(`Dr Person ${String.fromCharCode(65 + i)},9${String(100000000 + i)}`);
  const r = DQ.analyze(rows.join('\n'));
  assert.ok(!find(r, 'phone number looks wrong', 'contact'));
  assert.ok(!find(r, 'phone number looks wrong', 'mobile'));
});

test('exact duplicate rows are only "high" when the table has a unique ID', () => {
  const withId = DQ.analyze('id,x\n1,a\n2,b\n3,c\n4,d\n4,d\n');
  assert.strictEqual(find(withId, 'duplicate rows').sev, 'high');
  const noId = DQ.analyze('x,y\na,1\nb,2\nc,3\nc,3\n');
  assert.strictEqual(find(noId, 'duplicate rows').sev, 'medium');
});

test('latitude and longitude outside their valid range, or exactly 0, are flagged', () => {
  const r = DQ.analyze('lat,lon\n28.6,77.2\n19.0,72.8\n91.5,77.0\n12.9,77.6\n0,0\n');
  assert.deepStrictEqual(rowsOf(find(r, 'impossible coordinate', 'lat')), [4]);
  assert.deepStrictEqual(rowsOf(find(r, 'coordinate is exactly 0', 'lat')), [6]);
});

test('similar short names (Kannur / Kanpur) are not offered as typos', () => {
  const rows = ['c'];
  for (let i = 0; i < 80; i++) rows.push('Kanpur');
  rows.push('Kannur');
  assert.ok(!find(DQ.analyze(rows.join('\n')), 'possible typo'));
});

/* ---- safe clean-up ---- */
test('clean: trims, empties placeholders, unifies spellings, keeps everything else, logs every change', () => {
  const src = 'id,city,note\n1,Delhi,ok\n2,delhi ,N/A\n3,Delhi,  two  spaces \n4,Delhi,ok\n5,Mumbai,keep, me\n'.replace('keep, me', '"keep, me"');
  const c = DQ.clean(src);
  const lines = c.csv.trim().split('\r\n');
  assert.strictEqual(lines[2], '2,Delhi,');
  assert.strictEqual(lines[3], '3,Delhi,two spaces');
  assert.strictEqual(lines[5], '5,Mumbai,"keep, me"');
  assert.strictEqual(c.rowsIn, 5); assert.strictEqual(c.rowsOut, 5);
  assert.ok(c.log.every((l) => l.row >= 2 && l.why));
  assert.strictEqual(c.cellsChanged, c.log.length);
  assert.match(DQ.logCSV(c.log), /placeholder emptied/);
});

test('clean: duplicates are removed only when asked, and a cleaned file re-checks clean', () => {
  const src = 'id,x\n1,a\n2,b\n2,b\n3,c\n';
  assert.strictEqual(DQ.clean(src).rowsOut, 4);
  const d = DQ.clean(src, { duplicates: true });
  assert.strictEqual(d.rowsOut, 3);
  assert.ok(!find(DQ.analyze(d.csv), 'duplicate rows'));
  const messy = DQ.sampleCSV();
  const again = DQ.analyze(DQ.clean(messy).csv, { nowYear: 2025 });
  for (const t of ['stray spaces', 'placeholder for missing', 'same value written differently']) assert.ok(!find(again, t), t);
  assert.ok(find(again, 'impossible value', 'age'), 'cleaning must not hide real problems');
});

test('clean: never alters values it was not asked to (original file untouched, only logged cells differ)', () => {
  const src = DQ.sampleCSV();
  const c = DQ.clean(src, { trim: false, placeholders: false, variants: false });
  assert.strictEqual(c.cellsChanged, 0);
  assert.deepStrictEqual(DQ.parseCSV(c.csv).rows.map((r) => r.join('|')), DQ.parseCSV(src).rows.map((r) => r.join('|')));
});

/* ---- real-world input: encodings, Excel workbooks, very large files ---- */
const fs = require('node:fs');
const path = require('node:path');
const ab = (file) => { const b = fs.readFileSync(path.join(__dirname, 'fixtures', file)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };

test('encodings: UTF-8, Excel\'s Windows-1252 "CSV" and UTF-16 are all decoded to the right text', () => {
  assert.strictEqual(DQ.decodeBuffer(new TextEncoder().encode('नाम,city\n').buffer).text, 'नाम,city\n');
  const w = DQ.decodeBuffer(Uint8Array.from([0x63, 0x61, 0x66, 0xe9, 0x2c, 0x78]).buffer);
  assert.strictEqual(w.text, 'café,x'); assert.match(w.encoding, /1252/);
  const u16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('a,b\n1,é', 'utf16le')]);
  assert.strictEqual(DQ.decodeBuffer(u16.buffer.slice(u16.byteOffset, u16.byteOffset + u16.length)).text, 'a,b\n1,é');
});

test('xlsx (written by openpyxl): first sheet, Hindi and XML-special text, dates as ISO, booleans, text numbers keep leading zeros', async () => {
  const r = await DQ.readWorkbook(ab('messy.xlsx'));
  assert.strictEqual(r.sheetName, 'Beneficiaries'); assert.strictEqual(r.sheetCount, 2); assert.strictEqual(r.rowOffset, 2);
  assert.deepStrictEqual(r.csv.trim().split('\n'), [
    'id,name,age,joined,amount,member,code',
    'B1,आशा शर्मा,34,2024-03-05,1200.5,TRUE,007',
    'B2,Ravi & <Sons>,250,2024-04-15,800,FALSE,012',
    'B3,Meena,29,2024-05-01 14:30,0.3,TRUE,105',
    'B4,Imran,41,2024-06-30,,TRUE,999']);
});

test('xlsx: reported row numbers match Excel even when the header is not on row 1', async () => {
  const x = await DQ.readWorkbook(ab('messy.xlsx'));
  const r = DQ.analyze(x.csv, { rowOffset: x.rowOffset, nowYear: 2025 });
  assert.deepStrictEqual(rowsOf(find(r, 'impossible value', 'age')), [5]); // 250 is on row 5 of the sheet
  const c = DQ.clean('a,b\n1, x\n', { rowOffset: 4 });
  assert.strictEqual(c.log[0].row, 6);
});

test('xlsx: a hidden first sheet is skipped; non-xlsx input gives a clear error', async () => {
  const r = await DQ.readWorkbook(ab('hidden_first.xlsx'));
  assert.strictEqual(r.sheetName, 'Visible'); assert.strictEqual(r.csv, 'x,y\n1,2\n3,4\n');
  await assert.rejects(() => DQ.readWorkbook(new TextEncoder().encode('this is just text, not a zip file at all............').buffer), /xlsx/);
});

test('very large files: only the first maxRows are checked, and the summary says so', () => {
  const rows = ['a,b']; for (let i = 0; i < 50; i++) rows.push(`${i},x`);
  const r = DQ.analyze(rows.join('\n'), { maxRows: 10 });
  assert.strictEqual(r.summary.rows, 10); assert.strictEqual(r.summary.truncatedFrom, 50);
  assert.match(DQ.plainSummary(r), /only the first 10/);
});

// Workbook saved by real Microsoft Excel (tests/make_excel_fixture.ps1): title row above the header, Excel date cells
// with display formats, a formula total and a merged note below the table, text-formatted leading zeros, Hindi text.
test('reads a workbook saved by real Excel: skips title and footer rows, keeps Excel row numbers', async () => {
  const fs = require('fs'), path = require('path');
  const b = fs.readFileSync(path.join(__dirname, 'fixtures', 'excel_made.xlsx'));
  const w = await DQ.readWorkbook(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
  assert.equal(w.sheetName, 'Members');
  assert.equal(w.rowOffset, 2);
  assert.equal(w.skippedRows, 1);
  assert.equal(w.footerRows, 2);
  assert.ok(w.csv.startsWith('id,name,age,joined,amount,phone,city,active\n'));
  assert.ok(w.csv.includes('2024-03-05') && w.csv.includes('2024-03-07'), 'date cells with display formats become ISO dates');
  assert.ok(w.csv.includes('0098765432'), 'text-formatted leading zeros kept');
  assert.ok(w.csv.includes('हिन्दी'), 'Hindi text intact');
  const r = DQ.analyze(w.csv, { rowOffset: w.rowOffset });
  const at = (type, col) => r.issues.find((i) => i.type === type && (!col || i.col === col));
  assert.deepEqual(at('impossible value', 'age').cells.map((c) => c.row), [5]);
  assert.deepEqual(at('impossible date', 'joined').cells.map((c) => c.row), [5]);
  assert.ok(!r.issues.some((i) => i.type === 'blank values'), 'footer rows must not create blank-cell alarms');
});

test('a sparse last data row is kept when the table is narrow', async () => {
  const r = DQ.analyze('a,b,c\n1,2,3\n4,5,6\n7,,\n');
  assert.equal(r.summary.rows, 3);
});

// ---------- Hindi interface ----------
const DEVANAGARI = /[\u0900-\u097F]/;
const digitsOf = (s) => (s.match(/\d+/g) || []).sort().join(',');
const PARAMS = { n: 7, N: 90, pct: '12.5', level: 'big', names: 'a, b', geo: 90, why: ['age', 'pct', 'neg', 'year'], med: '10', spread: '20', items: '"x" (3) / "y" (1)', more: true, notes: [{ small: 'Ghazibad', fs: 2, big: 'Ghaziabad', fb: 40 }], v: 'z', kind: 'email', key: true };

test('Hindi catalog has every message the English one has, with the same numbers', () => {
  assert.deepEqual(Object.keys(DQ.MSG.hi).sort(), Object.keys(DQ.MSG.en).sort());
  for (const key of Object.keys(DQ.MSG.en)) {
    for (const variant of [{}, { level: 'mostly' }, { level: 'small' }, { key: false }, { kind: 'phone' }, { more: false }]) {
      const p = Object.assign({}, PARAMS, key === 'ruleBad' ? { why: 'column', line: 3, text: 'agee: required', col: 'agee', hint: 'age' } : {}, { rule: 'age: between 0 and 100' }, variant), en = DQ.MSG.en[key](p), hi = DQ.MSG.hi[key](p);
      for (const m of [...en, ...hi]) assert.ok(!/undefined|NaN|\[object/.test(m), key + ': ' + m);
      assert.ok(DEVANAGARI.test(hi[0]) && DEVANAGARI.test(hi[1]), key + ' must be translated');
      assert.equal(digitsOf(hi[0]), digitsOf(en[0]), key + ': numbers differ between English and Hindi');
    }
  }
});

test('every issue type the engine can raise has a Hindi name', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'src', 'checker.js'), 'utf8');
  const types = new Set([...src.matchAll(/add[C]?\((?:[^,]+\?[^,]+:[^,]+|'[a-z]+'), '([^']+)'/g)].map((m) => m[1]));
  assert.ok(types.size >= 25, 'found ' + types.size);
  for (const t of types) assert.ok(DQ.TYPES_HI[t], 'no Hindi name for: ' + t);
});

test('a real analysis renders fully in Hindi: summary, issues, CSV, change log', () => {
  const r = DQ.analyze(DQ.sampleCSV());
  assert.ok(r.issues.length >= 10);
  for (const i of r.issues) { const t = DQ.localize(i, 'hi'); assert.ok(DEVANAGARI.test(t.type + t.msg + t.fix), i.type); assert.equal(digitsOf(t.msg), digitsOf(i.msg)); }
  const sum = DQ.plainSummary(r, 'x.csv', 'hi');
  assert.ok(sum.includes('पहले ठीक करें') && sum.includes('x.csv') && !/undefined|NaN/.test(sum));
  assert.equal(DQ.plainSummary(r, 'x.csv'), DQ.plainSummary(r, 'x.csv', 'en'), 'English stays the default');
  const csv = DQ.issuesCSV(r, 'hi');
  assert.ok(csv.startsWith('"गंभीरता","समस्या"') && csv.includes('ज़रूरी'));
  assert.ok(DQ.issuesCSV(r).startsWith('"severity","issue"'));
  const c = DQ.clean(DQ.sampleCSV(), { duplicates: true });
  const log = DQ.logCSV(c.log, 'hi');
  assert.ok(log.startsWith('"स्प्रेडशीट पंक्ति"') && log.includes('खाली स्थान हटाए'));
  assert.ok(DQ.logCSV(c.log).includes('spaces trimmed'));
});

test('Hindi labels for generated cell values and column kinds', () => {
  assert.equal(DQ.cellText('(blank)', 'hi'), '(खाली)');
  assert.equal(DQ.cellText('same as row 12', 'hi'), 'पंक्ति 12 जैसी ही');
  assert.equal(DQ.cellText('3 fields (expected 5)', 'hi'), '3 खाने (अपेक्षित 5)');
  assert.equal(DQ.cellText('Delhi', 'hi'), 'Delhi', 'user data is never translated');
  assert.equal(DQ.cellText('(blank)', 'en'), '(blank)');
  assert.equal(DQ.kindLabel('date', 'hi'), 'तारीख़');
});

test('workbook errors carry a code the page can translate', async () => {
  await assert.rejects(() => DQ.readWorkbook(new TextEncoder().encode('not a zip at all, just text').buffer), (e) => e.code === 'notXlsx');
});

// ---------- your own rules ----------
const RCSV = 'id,name,age,status,joined,left,email,pin\n1,Asha,34,Active,2024-01-05,2024-06-01,a@b.co,110001\n2,Ravi,250,Closd,2024-02-01,2023-12-01,bad,1100\n2,,,Pending,05/03/2024,,m@x.org,110002\n';
const ruleRows = (rules, type = 'rule broken') => DQ.analyze(RCSV, { rules }).issues.filter((i) => i.type === type).map((i) => [i.col, i.cells.map((c) => c.row)]);

test('rules: ranges, allowed values, unique, required, email, pattern, date order, lengths', () => {
  assert.deepEqual(ruleRows('age: between 0 and 100'), [['age', [3]]]);
  assert.deepEqual(ruleRows('age: at most 40'), [['age', [3]]]);
  assert.deepEqual(ruleRows('age: at least 40'), [['age', [2]]]);
  assert.deepEqual(ruleRows('status: one of active, CLOSED, Pending'), [['status', [3]]]);
  assert.deepEqual(ruleRows('status: one of "Active", "Closed", "Pending"'), [['status', [3]]]);
  assert.deepEqual(ruleRows('id: unique'), [['id', [4]]]);
  assert.deepEqual(ruleRows('name: required'), [['name', [4]]]);
  assert.deepEqual(ruleRows('email: email'), [['email', [3]]]);
  assert.deepEqual(ruleRows('pin: matches ^\\d{6}$'), [['pin', [3]]]);
  assert.deepEqual(ruleRows('left: after joined'), [['left', [3]]]);
  assert.deepEqual(ruleRows('left: on or before joined'), [['left', [2]]]);
  assert.deepEqual(ruleRows('name: max length 3'), [['name', [2, 3]]]);
  assert.deepEqual(ruleRows('name: max length 4'), []);
  assert.deepEqual(ruleRows('name: min length 5'), [['name', [2, 3]]]);
  assert.deepEqual(ruleRows('age: whole number'), []);
  assert.deepEqual(ruleRows('joined: date'), []);
});

test('rules: blank cells pass everything except required; rows match the sheet; broken rows count as affected', () => {
  assert.deepEqual(ruleRows('age: between 0 and 100\nage: number'), [['age', [3]]]);
  const withOffset = DQ.analyze(RCSV, { rules: 'age: between 0 and 100', rowOffset: 4 });
  assert.deepEqual(withOffset.issues.find((i) => i.type === 'rule broken').cells.map((c) => c.row), [7]);
  const without = DQ.analyze('a,b\n1,x\n2,y\n3,z\n').summary.affectedRows;
  const withRule = DQ.analyze('a,b\n1,x\n2,y\n3,z\n', { rules: 'a: at most 1' }).summary;
  assert.equal(without, 0); assert.equal(withRule.affectedRows, 2); assert.deepEqual(withRule.rules, { count: 1, broken: 1, errors: 0 });
});

test('rules: bad lines are reported, never crash, and good rules still run', () => {
  const r = DQ.analyze(RCSV, { rules: '# note\nagee: required\noops\npin: matches (\nleft: after nothere\nage: between 0 and 100\n"status": one of A' });
  const bad = r.issues.filter((i) => i.type === 'rule problem');
  assert.deepEqual(bad.map((i) => [i.p.line, i.p.why]), [[2, 'column'], [3, 'syntax'], [4, 'regex'], [5, 'column']]);
  assert.equal(bad[0].p.hint, 'age');
  assert.ok(bad[0].msg.includes('did you mean "age"'));
  assert.ok(r.issues.some((i) => i.type === 'rule broken' && i.col === 'age'));
  assert.ok(r.issues.some((i) => i.type === 'rule broken' && i.col === 'status'));
  assert.ok(DQ.analyze(RCSV, { rules: '   \n\n' }).summary.rules === null);
});

test('rules: results are available in Hindi with the same numbers', () => {
  const r = DQ.analyze(RCSV, { rules: 'age: between 0 and 100\nagee: required\noops' });
  for (const i of r.issues.filter((x) => x.type === 'rule broken' || x.type === 'rule problem')) {
    const h = DQ.localize(i, 'hi'); assert.ok(DEVANAGARI.test(h.type + h.msg + h.fix)); assert.equal(digitsOf(h.msg), digitsOf(i.msg));
  }
  assert.ok(DQ.plainSummary(r, 'x.csv', 'hi').includes('आपके नियम'));
});

// ---------- robustness ----------
test('rules: patterns that can backtrack catastrophically are refused, ordinary ones are kept', () => {
  for (const pat of ['^(a+)+$', '^(\\w*)*$', '(a|aa)+$']) {
    const r = DQ.parseRules('c: matches ' + pat); assert.equal(r.rules.length, 0, pat); assert.equal(r.errors[0].why, 'regexRisk');
  }
  for (const pat of ['^\\d{6}$', '^(\\+91)?[6-9]\\d{9}$', '^[A-Z]{2}-\\d{4}$', '(ab)+c']) assert.equal(DQ.parseRules('c: matches ' + pat).rules.length, 1, pat);
  const t0 = Date.now(); DQ.analyze('a,c\n1,' + 'a'.repeat(40) + '!\n', { rules: 'c: matches ^(a+)+$' }); assert.ok(Date.now() - t0 < 1000);
});

test('fuzz: random and malformed tables never crash, hang or print undefined/NaN (short run)', () => {
  const { spawnSync } = require('child_process');
  const r = spawnSync(process.execPath, [require('path').join(__dirname, 'fuzz.js'), '250', '99'], { encoding: 'utf8', timeout: 120000 });
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

test('fuzz: corrupted workbooks are rejected cleanly (short run)', () => {
  const { spawnSync } = require('child_process');
  const r = spawnSync(process.execPath, [require('path').join(__dirname, 'fuzz_xlsx.js'), '120', '5'], { encoding: 'utf8', timeout: 120000 });
  assert.equal(r.status, 0, r.stdout + r.stderr);
});
