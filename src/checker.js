/* Data-quality checker engine. Pure functions, no dependencies, no network. Runs in a browser or in Node.
 *
 *   const r = DQ.analyze(csvText);   // r.issues, r.columns, r.summary
 *
 * Severity: high = very likely an error, fix before using the data; medium = probably worth a look;
 * low = tidy-up; info = a note. Every flag is a hint for a person to judge, not a verdict: the checker cannot know
 * what is true, only what is inconsistent.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.DQ = factory();
})(this, function () {
  'use strict';

  const MISSING = new Set(['na', 'n/a', 'n.a.', 'nan', 'null', 'none', 'nil', '-', '--', '?', 'unknown', 'missing', 'not available', '#n/a']);
  const CAP = 2000; // most affected cells stored per issue (counts stay exact)

  /* ---------------- CSV parsing ---------------- */
  function detectDelimiter(text) {
    // the header line decides: the separator that appears most often outside quotes (ties go to comma)
    const head = text.split(/\r?\n/, 1)[0];
    let best = ',', bestN = 0;
    for (const d of [',', ';', '\t', '|']) {
      let n = 0, q = false;
      for (const ch of head) { if (ch === '"') q = !q; else if (ch === d && !q) n++; }
      if (n > bestN) { bestN = n; best = d; }
    }
    return best;
  }

  function parseCSV(text) {
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    const delim = detectDelimiter(text);
    const rows = [];
    let row = [], field = '', q = false, i = 0;
    const n = text.length;
    while (i < n) {
      const ch = text[i];
      if (q) {
        if (ch === '"') { if (text[i + 1] === '"') { field += '"'; i += 2; continue; } q = false; i++; continue; }
        field += ch; i++; continue;
      }
      if (ch === '"' && field === '') { q = true; i++; continue; }
      if (ch === delim) { row.push(field); field = ''; i++; continue; }
      if (ch === '\r') { i++; continue; }
      if (ch === '\n') { row.push(field); rows.push(row); row = []; field = ''; i++; continue; }
      field += ch; i++;
    }
    if (field !== '' || row.length) { row.push(field); rows.push(row); }
    return { rows, delim };
  }

  /* ---------------- value helpers ---------------- */
  const NUM_RE = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;
  function parseNum(s) {
    let t = s.trim().replace(/^(rs\.?|inr|₹|\$|€|£)\s*/i, '').replace(/%$/, '').trim();
    if (/^[+-]?\d{1,3}(,\d{2,3})+(\.\d+)?$/.test(t)) t = t.replace(/,/g, ''); // 1,200 or 1,00,000
    return NUM_RE.test(t) ? Number(t) : null;
  }
  const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
  function validYMD(y, m, d) {
    if (m < 1 || m > 12 || d < 1) return false;
    const dim = [31, (y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0)) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1];
    return d <= dim;
  }
  /* syntactic date parse: returns {kind, a, b, c, ...} or null. kind: 'ymd' | 'xxy' (day/month ambiguous) | 'dmony' */
  function dateShape(s) {
    let m;
    s = s.trim();
    if ((m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[ T].*)?$/.exec(s))) return { kind: 'ymd', y: +m[1], m: +m[2], d: +m[3] };
    if ((m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})$/.exec(s))) return { kind: 'xxy', a: +m[1], b: +m[2], y: +m[3] < 100 ? 2000 + +m[3] : +m[3], sep: s.match(/[-/.]/)[0] };
    if ((m = /^(\d{1,2})[ -]([A-Za-z]{3,9})[ ,-]+(\d{2}|\d{4})$/.exec(s))) {
      const mo = MONTHS[m[2].slice(0, 4).toLowerCase()] || MONTHS[m[2].slice(0, 3).toLowerCase()];
      if (mo) return { kind: 'dmony', d: +m[1], m: mo, y: +m[3] < 100 ? 2000 + +m[3] : +m[3] };
    }
    return null;
  }
  function lev(a, b, max) {
    if (Math.abs(a.length - b.length) > max) return max + 1;
    let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
      const cur = [i];
      let rowMin = i;
      for (let j = 1; j <= b.length; j++) {
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
        if (cur[j] < rowMin) rowMin = cur[j];
      }
      if (rowMin > max) return max + 1;
      prev = cur;
    }
    return prev[b.length];
  }
  function phoneDigits(v) {
    const d = v.replace(/[\s().-]/g, '');
    if (/^\+?91\d{10}$/.test(d)) return d.replace(/^\+?91/, '');
    if (/^0\d{10}$/.test(d)) return d.slice(1);
    return d;
  }
  const normKey = (s) => s.toLowerCase().replace(/[^a-z0-9ऀ-ॿ]+/g, '');
  const stripDigits = (s) => s.replace(/\d+/g, '#');
  const median = (a) => { const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

  /* ---------------- analysis ---------------- */
  function analyze(text, opts = {}) {
    const nowYear = opts.nowYear || new Date().getFullYear();
    const OFF = opts.rowOffset || 0, maxRows = opts.maxRows || 500000; // OFF: rows above the header in the original sheet, so reported row numbers match the spreadsheet
    const { rows: allRows, delim } = parseCSV(text);
    const issues = [];
    const add = (sev, type, col, msg, fix, cells) => {
      const c = cells || [];
      issues.push({ sev, type, col, msg, fix, count: c.length || 1, rows: c.slice(0, CAP).map((x) => x.row), cells: c.slice(0, CAP), examples: c.slice(0, 5) });
    };
    if (!allRows.length) return { empty: true, issues, columns: [], summary: { rows: 0, cols: 0 } };

    // header
    let header = allRows[0].map((h, i) => (h.trim() === '' ? `(column ${i + 1})` : h.trim()));
    const seenH = new Map();
    header.forEach((h) => seenH.set(h.toLowerCase(), (seenH.get(h.toLowerCase()) || 0) + 1));
    const dupH = [...seenH].filter(([, c]) => c > 1).map(([h]) => h);
    if (dupH.length) add('high', 'duplicate column names', null, `Repeated column names: ${dupH.join(', ')}.`, 'Rename them so each column has a unique name; tools often silently keep only one.', []);
    if (allRows[0].some((h) => h.trim() === '')) add('medium', 'blank column name', null, 'One or more columns have no name.', 'Give every column a name.', []);
    const ncol = header.length;

    let data = allRows.slice(1), truncatedFrom = 0;
    if (data.length > maxRows) { truncatedFrom = data.length; data = data.slice(0, maxRows); }
    const rowFlags = new Map(); // row -> count of medium/high flags
    const flag = (row) => rowFlags.set(row, (rowFlags.get(row) || 0) + 1);
    // ragged rows
    const ragged = [];
    data.forEach((r, i) => { if (!(r.length === 1 && r[0].trim() === '') && r.length !== ncol) ragged.push({ row: i + 2 + OFF, value: `${r.length} fields (expected ${ncol})` }); });
    if (ragged.length) add('high', 'wrong number of fields', null, `${ragged.length} row(s) have a different number of fields than the header.`, 'Usually an unquoted comma, a stray line break or a merged cell. Fix at source before analysing: values may sit in the wrong columns.', ragged);
    // blank rows
    const blankRows = [];
    data.forEach((r, i) => { if (r.every((c) => c.trim() === '')) blankRows.push({ row: i + 2 + OFF, value: '(blank row)' }); });
    if (blankRows.length) add('low', 'blank rows', null, `${blankRows.length} completely blank row(s).`, 'Delete them.', blankRows);
    const keep = data.map((r, i) => i).filter((i) => !data[i].every((c) => c.trim() === ''));
    const nrow = keep.length;
    const get = (i, c) => (data[i][c] === undefined ? '' : data[i][c]);

    // duplicate rows
    const seenRow = new Map(), dupRows = [];
    for (const i of keep) {
      const k = data[i].map((c) => c.trim()).join('\u0001');
      if (seenRow.has(k)) dupRows.push({ row: i + 2 + OFF, value: `same as row ${seenRow.get(k)}` });
      else seenRow.set(k, i + 2 + OFF);
    }
    const KEY_RE = /(^|[^a-z])id([^a-z]|$)|(uid|aadhaar|aadhar|serial|reference|ref[ _]?(no|number)|(student|patient|employee|member|beneficiary|household|customer|case|roll)[ _]*(no|number|id))/;
    const dupRowIdx = new Set(dupRows.map((x) => x.row - 2 - OFF));
    let hasUniqueKey = false;
    header.forEach((h, c) => {
      if (!KEY_RE.test(h.toLowerCase())) return;
      const v = keep.filter((i) => !dupRowIdx.has(i)).map((i) => (data[i][c] || '').trim()).filter(Boolean); // distinct records only
      if (v.length > 1 && new Set(v).size / v.length >= 0.95) hasUniqueKey = true;
    });
    if (dupRows.length) add(hasUniqueKey ? 'high' : 'medium', 'duplicate rows', null, `${dupRows.length} row(s) are exact copies of an earlier row.`, hasUniqueKey ? 'Check whether they are the same record entered twice (then remove) or genuinely repeated events.' : 'This table has no unique ID, so these may be genuine repeats (for example two identical purchases) or double entry. Check a few against the source.', dupRows);

    ragged.forEach((x) => flag(x.row));
    dupRows.forEach((x) => flag(x.row));
    const dupRowSet = new Set(dupRows.map((x) => x.row));
    const columns = [];

    for (let c = 0; c < ncol; c++) {
      const name = header[c], lname = name.toLowerCase();
      const ks = keep.filter((i) => data[i].length > c), N = ks.length;
      const raw = ks.map((i) => data[i][c]), rowNo = ks.map((i) => i + 2 + OFF);
      const t = raw.map((v) => v.trim());
      const blank = [], token = [], present = [];
      t.forEach((v, k) => {
        if (v === '') blank.push(k);
        else if (MISSING.has(v.toLowerCase())) token.push(k);
        else present.push(k);
      });
      const col = { name, type: 'text', n: N, missing: blank.length + token.length, blank: blank.length, unique: 0, issues: 0, canon: null };
      const addC = (sev, type, msg, fix, ks, valFn) => {
        add(sev, type, name, msg, fix, ks.map((k) => ({ row: rowNo[k], value: valFn ? valFn(k) : raw[k] })));
        col.issues++;
        if ((sev === 'high' || sev === 'medium') && type !== 'blank values') ks.forEach((k) => flag(rowNo[k]));
      };
      col.unique = new Set(present.map((k) => t[k])).size;

      // missing
      if (N && present.length === 0) addC('high', 'empty column', 'Every value in this column is blank or a placeholder.', 'Drop the column or find the missing data.', [], null);
      else {
        if (blank.length) { const share = blank.length / N; addC(share > 0.05 ? 'medium' : 'low', 'blank values', `${blank.length} of ${N} (${(share * 100).toFixed(1)}%) are blank${share > 0.5 ? ': this column is mostly empty' : ''}.`, share > 0.5 ? 'A mostly empty column may only apply to some records (that can be fine) or may not be collected at all. Confirm which, and keep it out of averages if it is not reliable.' : share > 0.05 ? 'Decide whether blank means "unknown", "not applicable" or "forgot to enter", and record that consistently. Large gaps can bias any average.' : 'Fill in if the true value is known.', blank, () => '(blank)'); }
        if (token.length) addC('medium', 'placeholder for missing', `${token.length} value(s) are placeholders such as N/A, none, "-" or unknown.`, 'Use one consistent way to mark missing data, ideally an empty cell, so tools do not read "N/A" as a real value.', token);
      }
      // whitespace
      const ws = [];
      raw.forEach((v, k) => { if (v !== '' && (v !== v.trim() || /\s{2,}/.test(v))) ws.push(k); });
      if (ws.length) addC('low', 'stray spaces', `${ws.length} value(s) have leading, trailing or doubled spaces.`, 'Trim the spaces: "Delhi " and "Delhi" count as different values in most tools.', ws);

      if (!present.length) { columns.push(col); continue; }
      const nums = present.map((k) => parseNum(t[k]));
      const numOK = nums.filter((x) => x !== null).length;
      const dshape = present.map((k) => dateShape(t[k]));
      const dateOK = dshape.filter(Boolean).length;
      const idLike = /(^|[^a-z])(id|no|number|code|aadhaar|aadhar|pan|ref|pin|pincode|zip|phone|mobile|contact)([^a-z]|$)/.test(lname) || /(_id|id$)/.test(lname);
      const digitish = present.filter((k) => (t[k].match(/\d/g) || []).length >= 7 && !/[A-Za-z]{3,}/.test(t[k])).length;
      const phoneLike = /(phone|mobile|contact|cell|tel|whatsapp)/.test(lname) && present.length > 0 && digitish / present.length >= 0.5;
      const keyLike = KEY_RE.test(lname);
      const emailLike = /e-?mail/.test(lname) || present.filter((k) => t[k].includes('@')).length / present.length > 0.6;

      const geo = /^(lat|latitude)$/.test(lname) ? 90 : /^(lon|lng|long|longitude)$/.test(lname) ? 180 : 0;
      if (geo && numOK / present.length >= 0.9) {
        col.type = 'coordinate';
        const bad = present.filter((k, j) => nums[j] !== null && Math.abs(nums[j]) > geo);
        if (bad.length) addC('high', 'impossible coordinate', `${bad.length} value(s) outside the valid range of ±${geo}.`, 'Latitude and longitude may be swapped or mistyped.', bad);
        const zero = present.filter((k, j) => nums[j] === 0);
        if (zero.length) addC('medium', 'coordinate is exactly 0', `${zero.length} value(s) are exactly 0, which is usually a default for "no location".`, 'Blank them out if the location is unknown.', zero);
        const bt = present.filter((k, j) => nums[j] === null);
        if (bt.length) addC('high', 'text in a number column', `${bt.length} value(s) are not numbers.`, 'Correct the typo.', bt);
      } else if (phoneLike) {
        col.type = 'phone';
        const bad = present.filter((k) => !/^[6-9]\d{9}$/.test(phoneDigits(t[k])));
        if (bad.length) addC('medium', 'phone number looks wrong', `${bad.length} number(s) are not a 10-digit Indian mobile number (after removing +91 or 0).`, 'Common causes: a missing or extra digit, a landline (starts 0 to 5), or two numbers typed in one cell. Ignore this flag if the data is not from India.', bad);
      } else if ((numOK / present.length >= 0.9 || (numOK >= 3 && present.length - numOK <= 2 && numOK / present.length >= 0.7)) && !dshape.every(Boolean)) {
        col.type = idLike ? 'code' : 'number';
        const bad = present.filter((k, j) => nums[j] === null);
        if (bad.length) addC('high', 'text in a number column', `${bad.length} value(s) are not numbers in a column that is otherwise numeric.`, 'Correct the typo, or move the note elsewhere. One text cell can turn the whole column into text in a spreadsheet.', bad);
        if (!idLike) {
          const pairs = present.map((k, j) => [k, nums[j]]).filter((p) => p[1] !== null);
          const xs = pairs.map((p) => p[1]);
          const hint = (re) => re.test(lname);
          const impossible = [];
          const why = (k, x) => {
            if (hint(/(^|[^a-z])age([^a-z]|$)/) && (x < 0 || x > 120)) return 'age outside 0 to 120';
            if (hint(/(percent|pct|%)/) && (x < 0 || x > 100)) return 'percentage outside 0 to 100';
            if (hint(/(qty|quantity|count|amount|price|salary|fee|fare|marks|score|weight|height|distance|income|cost)/) && x < 0) return 'negative value';
            if (hint(/(^|[^a-z])year([^a-z]|$)/) && Number.isInteger(x) && (x < 1900 || x > nowYear + 1)) return 'year out of range';
            return null;
          };
          pairs.forEach(([k, x]) => { const w = why(k, x); if (w) impossible.push({ k, w }); });
          if (impossible.length) {
            add('high', 'impossible value', name, `${impossible.length} value(s) look impossible (${[...new Set(impossible.map((x) => x.w))].join('; ')}).`, 'Check the source record. Often a typo, a unit mix-up or a placeholder such as 999.', impossible.map((x) => ({ row: rowNo[x.k], value: raw[x.k] })));
            col.issues++; impossible.forEach((x) => flag(rowNo[x.k]));
          }
            const ph = pairs.filter(([k]) => /^(-?9{3,}|-99|-999)$/.test(t[k])).map((p) => p[0]);
          if (ph.length && ph.length <= Math.max(5, N * 0.05)) addC('medium', 'looks like a placeholder number', `${ph.length} value(s) such as 999 or 9999999 are often used to mean "unknown" rather than a real amount.`, 'If it means unknown, blank it out; left in, it distorts averages.', ph);
          const bad2 = new Set(impossible.map((x) => x.k).concat(ph));
          if (xs.length >= 20) {
            const med = median(xs), mad = median(xs.map((x) => Math.abs(x - med)));
            if (mad > 0) {
              const out = pairs.filter(([k, x]) => !bad2.has(k) && Math.abs(0.6745 * (x - med) / mad) > 6);
              if (out.length && out.length <= Math.max(5, N * 0.02)) addC('medium', 'unusual number', `${out.length} value(s) are far from the rest (typical value ${med.toLocaleString()}, most values within ±${(mad * 4).toLocaleString()}).`, 'May be a real extreme or a typo (extra zero, wrong unit). Check against the source.', out.map((p) => p[0]));
            }
          }
        }
      } else if (dateOK / present.length >= 0.8) {
        col.type = 'date';
        const syntactic = present.filter((k, j) => !dshape[j]);
        if (syntactic.length) addC('high', 'unreadable date', `${syntactic.length} value(s) are not recognisable dates.`, 'Use one format, ideally YYYY-MM-DD.', syntactic);
        const xx = dshape.filter((s) => s && s.kind === 'xxy');
        let dayFirst = null;
        if (xx.some((s) => s.a > 12)) dayFirst = true; else if (xx.some((s) => s.b > 12)) dayFirst = false;
        if (xx.length && dayFirst === null) add('medium', 'ambiguous dates', name, 'Every day/month date here has both parts 12 or less, so 03/04/2024 could be 3 April or 4 March.', 'Write dates as YYYY-MM-DD, or confirm the convention with whoever entered the data.', []), col.issues++;
        if (xx.some((s) => s.a > 12) && xx.some((s) => s.b > 12)) {
          const k = present.filter((kk, j) => dshape[j] && dshape[j].kind === 'xxy' && ((dshape[j].a > 12) || (dshape[j].b > 12)));
          add('high', 'mixed date conventions', name, 'Some dates are day-first and some month-first.', 'Re-enter or convert so one convention is used throughout.', k.map((kk) => ({ row: rowNo[kk], value: raw[kk] }))); col.issues++;
        }
        const invalid = [], future = [];
        present.forEach((k, j) => {
          const s = dshape[j]; if (!s) return;
          let y = s.y, m, d;
          if (s.kind === 'xxy') { if (dayFirst === false) { m = s.a; d = s.b; } else { d = s.a; m = s.b; } if (dayFirst === null && d <= 12 && m <= 12) { /* ambiguous but valid either way */ } }
          else { m = s.m; d = s.d; }
          if (!validYMD(y, m, d)) invalid.push(k);
          else if (/(dob|birth|joined|join|registered|created|enrol|admission|date)/.test(lname) && y > nowYear) future.push(k);
        });
        if (invalid.length) addC('high', 'impossible date', `${invalid.length} date(s) do not exist on the calendar (such as 31 February).`, 'Correct from the source record.', invalid);
        if (future.length) addC('medium', 'date in the future', `${future.length} date(s) are in the future for a column that describes something that already happened.`, 'Check for a typo in the year.', future);
        const kinds = new Set(dshape.filter(Boolean).map((s) => s.kind === 'xxy' ? 'xx' + s.sep + 'yy' : s.kind));
        if (kinds.size > 1) {
          const kindOf = (s) => (s.kind === 'xxy' ? 'xx' + s.sep + 'yy' : s.kind), cnt = new Map();
          dshape.filter(Boolean).forEach((s) => cnt.set(kindOf(s), (cnt.get(kindOf(s)) || 0) + 1));
          const major = [...cnt].sort((a, b) => b[1] - a[1])[0][0];
          const odd = present.filter((k, j) => dshape[j] && kindOf(dshape[j]) !== major);
          addC('medium', 'mixed date formats', `Most dates are written one way, but ${odd.length} use a different style.`, 'Standardise to YYYY-MM-DD.', odd);
        }
        if (/(dob|birth)/.test(lname)) {
          const old = present.filter((k, j) => dshape[j] && nowYear - dshape[j].y > 110);
          if (old.length) addC('high', 'implausible age', `${old.length} birth date(s) imply an age over 110.`, 'Likely a wrong century or a default date such as 01/01/1900.', old);
        }
      } else {
        // text column
        const bools = new Set(present.map((k) => t[k].toLowerCase()));
        if (emailLike) {
          col.type = 'email';
          const bad = present.filter((k) => !/^[^\s@,;]+@[^\s@,;]+\.[A-Za-z]{2,}$/.test(t[k]));
          if (bad.length) addC('medium', 'invalid email', `${bad.length} value(s) are not valid email addresses.`, 'Correct or remove them.', bad);
        } else if (bools.size <= 2 && present.length >= 5 && [...bools].every((v) => ['yes', 'no', 'y', 'n', 'true', 'false', '0', '1', 'male', 'female', 'm', 'f'].includes(v))) {
          col.type = 'two values';
        } else if (col.unique <= Math.max(30, N * 0.1) && col.unique >= 2) {
          col.type = 'category';
          // variants that differ only by case, spacing or punctuation
          const freq = new Map();
          present.forEach((k) => freq.set(t[k], (freq.get(t[k]) || 0) + 1));
          const groups = new Map();
          for (const v of freq.keys()) { const key = normKey(v); if (!key) continue; (groups.get(key) || groups.set(key, []).get(key)).push(v); }
          const variantCells = [], fixes = [];
          for (const vs of groups.values()) if (vs.length > 1) {
            vs.sort((a, b) => freq.get(b) - freq.get(a));
            fixes.push(vs.map((v) => `"${v}" (${freq.get(v)})`).join(' / '));
            col.canon = col.canon || {}; vs.slice(1).forEach((v) => { col.canon[v] = vs[0]; });
            present.forEach((k) => { if (vs.includes(t[k]) && t[k] !== vs[0]) variantCells.push(k); });
          }
          if (fixes.length) addC('medium', 'same value written differently', `Spelled differently by case or punctuation only: ${fixes.slice(0, 4).join('; ')}${fixes.length > 4 ? '…' : ''}.`, 'Pick one spelling for each. Counts and filters treat them as different categories.', variantCells);
          // near-duplicate spellings (possible typos); never flags values that differ only in digits (Ward 1 vs Ward 2)
          const reps = [...groups.values()].map((vs) => vs[0]).sort((a, b) => freq.get(b) - freq.get(a)).slice(0, 300);
          const typoCells = [], typoNotes = [];
          for (let a = 0; a < reps.length; a++) for (let b = a + 1; b < reps.length; b++) {
            const big = reps[a], small = reps[b];
            if (freq.get(small) * 5 > freq.get(big)) continue; // both common: probably two real categories
            if (stripDigits(big) === stripDigits(small)) continue;
            const nb = normKey(big), ns = normKey(small), L = Math.min(nb.length, ns.length);
            const maxd = L >= 11 ? 2 : L >= 7 ? 1 : 0;
            if (maxd && lev(nb, ns, maxd) <= maxd) { typoNotes.push(`"${small}" (${freq.get(small)}) may mean "${big}" (${freq.get(big)})`); present.forEach((k) => { if (t[k] === small) typoCells.push(k); }); }
          }
          if (typoCells.length) addC('medium', 'possible typo', `${typoNotes.slice(0, 4).join('; ')}${typoNotes.length > 4 ? '…' : ''}.`, 'Check each against the source and correct. Rare near-copies of a common value are often typos, but not always.', typoCells);
        }
      }
      // placeholder-like constant
      if (present.length > 1 && col.unique === 1 && N >= 5) addC('low', 'constant column', `Every value is "${t[present[0]]}".`, 'A column that never varies carries no information for analysis.', []);
      // duplicate keys
      if (keyLike && !phoneLike && present.length > 1) {
        const m = new Map(); present.forEach((k) => (m.get(t[k]) || m.set(t[k], []).get(t[k])).push(k));
        const dups = []; for (const ks of m.values()) if (ks.length > 1) ks.slice(1).forEach((k) => { if (!dupRowSet.has(rowNo[k])) dups.push(k); });
        if (dups.length > present.length * 0.2) add('info', 'ID repeats in most rows', name, `${(100 * dups.length / present.length).toFixed(0)}% of rows repeat an earlier value, so this looks like a grouping key (one ID, many rows), not a unique ID.`, 'No action needed if each ID is meant to have several rows.', []);
        else if (dups.length) addC('high', 'duplicate ID', `${dups.length} value(s) repeat an ID that appears earlier (and are not whole-row copies).`, 'An ID column should be unique. Check whether two different records share an ID, or one record is entered twice.', dups);
      }
      if (/(aadhaar|aadhar)/.test(lname) || /^\d{12}$/.test(t[present[0]] || '') && idLike) add('info', 'personal data', name, 'This column looks like it holds a national ID number.', 'Keep this file private; remove the column before sharing. This tool does not upload your data.', []);
      if (emailLike || phoneLike) add('info', 'personal data', name, `This column holds contact details (${emailLike ? 'email' : 'phone'}).`, 'Keep the file private; remove or mask the column before sharing. This tool does not upload your data.', []);
      columns.push(col);
    }

    const affected = [...rowFlags.keys()].length;
    const bySev = { high: 0, medium: 0, low: 0, info: 0 };
    issues.forEach((i) => bySev[i.sev]++);
    const order = { high: 0, medium: 1, low: 2, info: 3 };
    issues.sort((a, b) => order[a.sev] - order[b.sev] || b.count - a.count);
    const cellsTotal = columns.reduce((a, c) => a + c.n, 0), cellsBlank = columns.reduce((a, c) => a + c.blank, 0);
    const summary = { rows: nrow, truncatedFrom, cols: ncol, delim, bySev, affectedRows: affected, affectedShare: nrow ? affected / nrow : 0, blankShare: cellsTotal ? cellsBlank / cellsTotal : 0 };
    return { issues, columns, summary };
  }

  function plainSummary(r, fileName) {
    if (r.empty) return 'The file is empty.';
    const s = r.summary, hi = r.issues.filter((i) => i.sev === 'high'), me = r.issues.filter((i) => i.sev === 'medium');
    const lines = [`Data-quality check${fileName ? ' of ' + fileName : ''}: ${s.rows.toLocaleString()} rows, ${s.cols} columns.`];
    if (s.truncatedFrom) lines.push(`Note: the file has ${s.truncatedFrom.toLocaleString()} rows; only the first ${s.rows.toLocaleString()} were checked.`);
    lines.push(s.affectedRows ? `${(s.affectedShare * 100).toFixed(1)}% of rows (${s.affectedRows.toLocaleString()}) have at least one record-level problem flagged high or medium (blank cells are counted separately: ${(s.blankShare * 100).toFixed(1)}% of all cells are blank).` : `No record-level problems flagged high or medium. ${(s.blankShare * 100).toFixed(1)}% of all cells are blank.`);
    if (hi.length) { lines.push('', 'Fix first (very likely errors):'); hi.forEach((i) => lines.push(`- ${i.col ? i.col + ': ' : ''}${i.type}. ${i.msg}`)); }
    if (me.length) { lines.push('', 'Worth a look:'); me.forEach((i) => lines.push(`- ${i.col ? i.col + ': ' : ''}${i.type}. ${i.msg}`)); }
    lines.push('', 'These are hints for a person to judge: the checker finds inconsistency, not truth.');
    return lines.join('\n');
  }

  function issuesCSV(r) {
    const q = (v) => '"' + String(v === undefined ? '' : v).replace(/"/g, '""') + '"';
    const out = [['severity', 'issue', 'column', 'row', 'value', 'what to do'].map(q).join(',')];
    for (const i of r.issues) {
      if (!i.cells.length) out.push([i.sev, i.type, i.col || '', '', i.msg, i.fix].map(q).join(','));
      else for (const c of i.cells) out.push([i.sev, i.type, i.col || '', c.row, c.value, i.fix].map(q).join(','));
    }
    return out.join('\r\n');
  }

  /* ---------------- safe clean-up: only changes that cannot alter meaning, each one logged ---------------- */
  function csvLine(cells, delim) {
    return cells.map((v) => (v.includes(delim) || /["\n\r]/.test(v) || /^\s|\s$/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v)).join(delim);
  }
  function clean(text, o = {}) {
    const opt = Object.assign({ trim: true, placeholders: true, variants: true, duplicates: false }, o), OFF = o.rowOffset || 0;
    const r = analyze(text, { maxRows: Infinity }), { rows, delim } = parseCSV(text);
    if (!rows.length) return { csv: '', log: [], rowsIn: 0, rowsOut: 0, cellsChanged: 0 };
    const header = rows[0], out = [csvLine(header, delim)], log = [], seen = new Set();
    let rowsRemoved = 0;
    for (let i = 1; i < rows.length; i++) {
      const row = rows[i].slice();
      if (opt.trim && row.every((c) => c.trim() === '')) { rowsRemoved++; log.push({ row: i + 1 + OFF, col: '', from: '(blank row)', to: '(removed)', why: 'blank row removed' }); continue; }
      for (let c = 0; c < row.length; c++) {
        const v = row[c]; let nv = v; const why = [];
        if (opt.trim) { const t = nv.trim().replace(/[ \t]{2,}/g, ' '); if (t !== nv) { nv = t; why.push('spaces trimmed'); } }
        if (opt.placeholders && nv.trim() !== '' && MISSING.has(nv.trim().toLowerCase())) { nv = ''; why.push('placeholder emptied'); }
        const canon = r.columns[c] && r.columns[c].canon;
        if (opt.variants && canon && canon[nv.trim()] !== undefined) { nv = canon[nv.trim()]; why.push('spelling unified'); }
        if (nv !== v) { row[c] = nv; log.push({ row: i + 1 + OFF, col: header[c] || '', from: v, to: nv, why: why.join(', ') }); }
      }
      if (opt.duplicates) {
        const k = row.map((c) => c.trim()).join('\u0001');
        if (seen.has(k)) { rowsRemoved++; log.push({ row: i + 1 + OFF, col: '', from: '(whole row)', to: '(removed)', why: 'exact duplicate removed' }); continue; }
        seen.add(k);
      }
      out.push(csvLine(row, delim));
    }
    return { csv: out.join('\r\n') + '\r\n', log, rowsIn: rows.length - 1, rowsOut: out.length - 1, rowsRemoved, cellsChanged: log.filter((l) => l.col !== '').length };
  }
  function logCSV(log) {
    const q = (v) => '"' + String(v).replace(/"/g, '""') + '"';
    return [['spreadsheet row', 'column', 'was', 'now', 'why'].map(q).join(',')].concat(log.map((l) => [l.row, l.col, l.from, l.to, l.why].map(q).join(','))).join('\r\n');
  }

  /* ---------------- reading real-world files: text encodings and Excel workbooks ---------------- */
  const MAX_ENTRY = 200 * 1024 * 1024;
  function decodeBuffer(buf) {
    const u = new Uint8Array(buf);
    if (u[0] === 0xff && u[1] === 0xfe) return { text: new TextDecoder('utf-16le').decode(u.subarray(2)), encoding: 'UTF-16' };
    if (u[0] === 0xfe && u[1] === 0xff) return { text: new TextDecoder('utf-16be').decode(u.subarray(2)), encoding: 'UTF-16' };
    try { return { text: new TextDecoder('utf-8', { fatal: true }).decode(u), encoding: 'UTF-8' }; }
    catch (e) { return { text: new TextDecoder('windows-1252').decode(u), encoding: 'Windows-1252 (the Excel "CSV" default; save as "CSV UTF-8" if accented or Hindi letters look wrong)' }; }
  }
  async function inflateRaw(bytes) {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    const out = new Uint8Array(await new Response(stream).arrayBuffer());
    if (out.length > MAX_ENTRY) throw new Error('A part of this workbook is too large when unpacked.');
    return out;
  }
  function readZip(buf) {
    const u = new Uint8Array(buf), dv = new DataView(buf);
    let eocd = -1;
    for (let i = u.length - 22; i >= Math.max(0, u.length - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) throw new Error('This does not look like an .xlsx workbook. It may be an old .xls, a password-protected file or damaged. In Excel, use File, Save As, "Excel Workbook (.xlsx)" or "CSV UTF-8".');
    const n = dv.getUint16(eocd + 10, true);
    let p = dv.getUint32(eocd + 16, true);
    const files = new Map();
    for (let k = 0; k < n; k++) {
      if (p + 46 > u.length || dv.getUint32(p, true) !== 0x02014b50) throw new Error('This workbook file is damaged.');
      const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true), usize = dv.getUint32(p + 24, true);
      const nl = dv.getUint16(p + 28, true), el = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true), lho = dv.getUint32(p + 42, true);
      files.set(new TextDecoder().decode(u.subarray(p + 46, p + 46 + nl)), { method, csize, usize, lho });
      p += 46 + nl + el + cl;
    }
    return async (name) => {
      const f = files.get(name);
      if (!f) return null;
      if (f.usize > MAX_ENTRY) throw new Error('A part of this workbook is too large when unpacked.');
      const o = f.lho, start = o + 30 + dv.getUint16(o + 26, true) + dv.getUint16(o + 28, true);
      const data = u.subarray(start, start + f.csize);
      if (f.method === 0) return new TextDecoder('utf-8').decode(data);
      if (f.method === 8) return new TextDecoder('utf-8').decode(await inflateRaw(data));
      throw new Error('This workbook uses a compression method that is not supported.');
    };
  }
  const xmlText = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (m, e) => {
    if (e[0] === '#') { const cp = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return cp > 0 && cp < 0x110000 ? String.fromCodePoint(cp) : ''; }
    return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[e.toLowerCase()];
  }).replace(/_x([0-9A-Fa-f]{4})_/g, (m, h) => String.fromCharCode(parseInt(h, 16)));
  const attr = (tag, name) => { const m = new RegExp('\\b' + name + '="([^"]*)"').exec(tag); return m ? xmlText(m[1]) : null; };
  const colIndex = (ref) => { let n = 0; for (const ch of /^[A-Z]+/.exec(ref)[0]) n = n * 26 + ch.charCodeAt(0) - 64; return n - 1; };
  const BUILTIN_DATE = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58]);
  function isDateCode(code) {
    const c = code.replace(/"[^"]*"/g, '').replace(/\[[^\]]*\]/g, '').replace(/\\./g, '').replace(/_./g, '');
    return /^(?!general$)/i.test(c) && /[dmyhs]/i.test(c) && !/^[#0?.,%\s$€£]*(e[+-]?0+)?$/i.test(c);
  }
  function serialToText(v, is1904) {
    const base = Date.UTC(1899, 11, 30) + (is1904 ? 1462 * 86400000 : 0), ms = Math.round(v * 86400000), d = new Date(base + ms);
    const pad = (x) => String(x).padStart(2, '0'), date = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
    return v % 1 === 0 ? date : `${date} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
  }
  /* Reads the first sheet of an .xlsx into CSV text. Dates come out as YYYY-MM-DD. Merged cells, formulas' formatting and
     other sheets are ignored; formulas show the value Excel last saved. */
  async function readWorkbook(buf) {
    const get = readZip(buf);
    const wb = await get('xl/workbook.xml');
    if (!wb) throw new Error('This does not look like an Excel workbook (no workbook part found).');
    const sheetTags = wb.match(/<sheet\b[^>]*>/g) || [];
    if (!sheetTags.length) throw new Error('The workbook has no sheets.');
    const rels = (await get('xl/_rels/workbook.xml.rels')) || '';
    const relTarget = (id) => { const t = (rels.match(/<Relationship\b[^>]*>/g) || []).find((x) => attr(x, 'Id') === id); return t ? attr(t, 'Target') : null; };
    const firstVisible = sheetTags.find((t) => !/state="(hidden|veryHidden)"/.test(t)) || sheetTags[0];
    let target = relTarget(attr(firstVisible, 'r:id')) || 'worksheets/sheet1.xml';
    target = target.replace(/^\//, '').replace(/^xl\//, '');
    const sheetXml = await get('xl/' + target);
    if (!sheetXml) throw new Error('Could not find the first sheet inside the workbook.');
    const sst = await get('xl/sharedStrings.xml');
    const strings = sst ? (sst.match(/<si\b[\s\S]*?<\/si>/g) || []).map((si) => [...si.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '').matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((m) => xmlText(m[1])).join('')) : [];
    const styles = (await get('xl/styles.xml')) || '';
    const custom = new Map((styles.match(/<numFmt\b[^>]*>/g) || []).map((t) => [+attr(t, 'numFmtId'), attr(t, 'formatCode') || '']));
    const xfBlock = (/<cellXfs\b[\s\S]*?<\/cellXfs>/.exec(styles) || [''])[0];
    const dateStyle = (xfBlock.match(/<xf\b[^>]*>/g) || []).map((t) => { const id = +(attr(t, 'numFmtId') || 0); return BUILTIN_DATE.has(id) || (custom.has(id) && isDateCode(custom.get(id))); });
    const is1904 = /<workbookPr\b[^>]*date1904="(1|true)"/.test(wb);
    const grid = new Map();
    let maxCol = 0;
    for (const m of sheetXml.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const tag = m[1], body = m[2] || '', ref = attr(tag, 'r');
      if (!ref) continue;
      const t = attr(tag, 't'), si = attr(tag, 's');
      let v = '';
      const vm = /<v>([\s\S]*?)<\/v>/.exec(body);
      if (t === 's') v = vm ? (strings[+vm[1]] ?? '') : '';
      else if (t === 'inlineStr') v = [...body.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((x) => xmlText(x[1])).join('');
      else if (t === 'b') v = vm && vm[1] === '1' ? 'TRUE' : 'FALSE';
      else if (vm) {
        v = xmlText(vm[1]);
        if (t === undefined || t === null || t === 'n') {
          const num = Number(v);
          if (v !== '' && Number.isFinite(num)) v = si !== null && dateStyle[+si] ? serialToText(num, is1904) : (/\d{16,}|\.\d{12,}/.test(v) && !/e/i.test(v) ? String(Number(num.toPrecision(15))) : v);
        }
      }
      if (v === '') continue;
      const row = +/\d+$/.exec(ref)[0], col = colIndex(ref);
      if (!grid.has(row)) grid.set(row, new Map());
      grid.get(row).set(col, v);
      if (col > maxCol) maxCol = col;
    }
    const rowNums = [...grid.keys()].sort((a, b) => a - b);
    if (!rowNums.length) return { csv: '', sheetName: attr(firstVisible, 'name'), sheetCount: sheetTags.length, rowOffset: 0 };
    // Skip title/notes rows above the table: the header is the first row that is about as wide as the widest of the first 50 rows.
    const head = rowNums.filter((r) => r < rowNums[0] + 50), widest = Math.max(...head.map((r) => grid.get(r).size));
    const hdr = widest >= 2 ? head.find((r) => grid.get(r).size >= Math.max(2, Math.ceil(widest * 0.6))) : rowNums[0];
    const skipped = rowNums.filter((r) => r < hdr).length;
    // Ignore up to 3 trailing one-cell rows (totals, notes) when the table is at least 4 columns wide.
    let end = rowNums.length - 1, footer = 0;
    while (widest >= 4 && footer < 3 && end > 0 && rowNums[end] > hdr && grid.get(rowNums[end]).size <= 1) { end--; footer++; }
    const first = hdr, last = rowNums[end], lines = [];
    if (last - first > 1048576) throw new Error('The sheet is too large.');
    for (let r = first; r <= last; r++) {
      const cells = grid.get(r), arr = new Array(maxCol + 1).fill('');
      if (cells) for (const [c, v] of cells) arr[c] = v;
      lines.push(csvLine(arr, ','));
    }
    return { csv: lines.join('\n') + '\n', sheetName: attr(firstVisible, 'name'), sheetCount: sheetTags.length, rowOffset: first - 1, skippedRows: skipped, footerRows: footer };
  }

  /* ---------------- synthetic sample (clearly not real people) ---------------- */
  function sampleCSV() {
    let seed = 20240607;
    const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
    const pick = (a) => a[Math.floor(rnd() * a.length)];
    const first = ['Asha', 'Ravi', 'Meena', 'Imran', 'Sunita', 'Karan', 'Fatima', 'Deepak', 'Lakshmi', 'Arjun', 'Pooja', 'Vikram'];
    const last = ['Sharma', 'Verma', 'Khan', 'Patel', 'Singh', 'Nair', 'Das', 'Rao'];
    const cities = ['Delhi', 'Noida', 'Ghaziabad', 'Gurugram', 'Faridabad'];
    const rows = [['beneficiary_id', 'name', 'age', 'gender', 'city', 'mobile', 'email', 'registered_on', 'monthly_income']];
    for (let i = 1; i <= 120; i++) {
      const f = pick(first), l = pick(last);
      const d = 1 + Math.floor(rnd() * 28), m = 1 + Math.floor(rnd() * 12);
      rows.push([`B${String(1000 + i)}`, `${f} ${l}`, String(18 + Math.floor(rnd() * 60)), pick(['Male', 'Female']), pick(cities),
        `9${String(Math.floor(rnd() * 1e9)).padStart(9, '0')}`, `${f.toLowerCase()}.${l.toLowerCase()}${i}@example.org`,
        `2024-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`, String(8000 + Math.floor(rnd() * 22000))]);
    }
    // seeded defects (row numbers are spreadsheet rows: data row i is row i+1)
    rows[5][2] = '250'; rows[9][2] = 'forty'; rows[14][2] = '-3';
    rows[20][4] = 'delhi'; rows[21][4] = 'Delhi '; rows[30][4] = 'Ghazibad'; rows[40][4] = 'Noida.';
    rows[33][5] = '98765'; rows[50][5] = 'N/A'; rows[60][5] = '12345678901';
    rows[25][6] = 'asha.sharma_at_example'; rows[70][6] = '';
    rows[44][7] = '2024-02-31'; rows[45][7] = '15/03/2024'; rows[80][7] = '2031-01-05';
    rows[55][8] = '9999999'; rows[56][8] = '';
    rows[90][0] = rows[91][0]; // duplicate ID
    rows[100] = rows[101].slice(); // exact duplicate row
    rows[110] = rows[110].slice(0, 5); // short row
    return rows.map((r) => r.map((v) => (/[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v)).join(',')).join('\n');
  }

  return { analyze, parseCSV, plainSummary, issuesCSV, sampleCSV, clean, logCSV, decodeBuffer, readWorkbook };
});
