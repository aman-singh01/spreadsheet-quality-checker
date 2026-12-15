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
