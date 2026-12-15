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

  /* ---------------- message catalog: every sentence the checker shows, in English and Hindi ---------------- */
  const WHY = {
    en: { age: 'age outside 0 to 120', pct: 'percentage outside 0 to 100', neg: 'negative value', year: 'year out of range' },
    hi: { age: 'उम्र 0 से 120 के बाहर', pct: 'प्रतिशत 0 से 100 के बाहर', neg: 'ऋणात्मक मान', year: 'वर्ष सीमा से बाहर' },
  };
  const MSG = {
    en: {
      dupHeader: (p) => [`Repeated column names: ${p.names}.`, 'Rename them so each column has a unique name; tools often silently keep only one.'],
      blankHeader: () => ['One or more columns have no name.', 'Give every column a name.'],
      ragged: (p) => [`${p.n} row(s) have a different number of fields than the header.`, 'Usually an unquoted comma, a stray line break or a merged cell. Fix at source before analysing: values may sit in the wrong columns.'],
      blankRows: (p) => [`${p.n} completely blank row(s).`, 'Delete them.'],
      dupRows: (p) => [`${p.n} row(s) are exact copies of an earlier row.`, p.key ? 'Check whether they are the same record entered twice (then remove) or genuinely repeated events.' : 'This table has no unique ID, so these may be genuine repeats (for example two identical purchases) or double entry. Check a few against the source.'],
      emptyCol: () => ['Every value in this column is blank or a placeholder.', 'Drop the column or find the missing data.'],
      blank: (p) => [`${p.n} of ${p.N} (${p.pct}%) are blank${p.level === 'mostly' ? ': this column is mostly empty' : ''}.`, p.level === 'mostly' ? 'A mostly empty column may only apply to some records (that can be fine) or may not be collected at all. Confirm which, and keep it out of averages if it is not reliable.' : p.level === 'big' ? 'Decide whether blank means "unknown", "not applicable" or "forgot to enter", and record that consistently. Large gaps can bias any average.' : 'Fill in if the true value is known.'],
      placeholder: (p) => [`${p.n} value(s) are placeholders such as N/A, none, "-" or unknown.`, 'Use one consistent way to mark missing data, ideally an empty cell, so tools do not read "N/A" as a real value.'],
      spaces: (p) => [`${p.n} value(s) have leading, trailing or doubled spaces.`, 'Trim the spaces: "Delhi " and "Delhi" count as different values in most tools.'],
      badCoord: (p) => [`${p.n} value(s) outside the valid range of ±${p.geo}.`, 'Latitude and longitude may be swapped or mistyped.'],
      zeroCoord: (p) => [`${p.n} value(s) are exactly 0, which is usually a default for "no location".`, 'Blank them out if the location is unknown.'],
      nonNumCoord: (p) => [`${p.n} value(s) are not numbers.`, 'Correct the typo.'],
      phone: (p) => [`${p.n} number(s) are not a 10-digit Indian mobile number (after removing +91 or 0).`, 'Common causes: a missing or extra digit, a landline (starts 0 to 5), or two numbers typed in one cell. Ignore this flag if the data is not from India.'],
      textInNum: (p) => [`${p.n} value(s) are not numbers in a column that is otherwise numeric.`, 'Correct the typo, or move the note elsewhere. One text cell can turn the whole column into text in a spreadsheet.'],
      impossible: (p) => [`${p.n} value(s) look impossible (${p.why.map((w) => WHY.en[w]).join('; ')}).`, 'Check the source record. Often a typo, a unit mix-up or a placeholder such as 999.'],
      phNum: (p) => [`${p.n} value(s) such as 999 or 9999999 are often used to mean "unknown" rather than a real amount.`, 'If it means unknown, blank it out; left in, it distorts averages.'],
      unusual: (p) => [`${p.n} value(s) are far from the rest (typical value ${p.med}, most values within ±${p.spread}).`, 'May be a real extreme or a typo (extra zero, wrong unit). Check against the source.'],
      unreadableDate: (p) => [`${p.n} value(s) are not recognisable dates.`, 'Use one format, ideally YYYY-MM-DD.'],
      ambiguous: () => ['Every day/month date here has both parts 12 or less, so 03/04/2024 could be 3 April or 4 March.', 'Write dates as YYYY-MM-DD, or confirm the convention with whoever entered the data.'],
      mixedConv: () => ['Some dates are day-first and some month-first.', 'Re-enter or convert so one convention is used throughout.'],
      impossibleDate: (p) => [`${p.n} date(s) do not exist on the calendar (such as 31 February).`, 'Correct from the source record.'],
      futureDate: (p) => [`${p.n} date(s) are in the future for a column that describes something that already happened.`, 'Check for a typo in the year.'],
      mixedFmt: (p) => [`Most dates are written one way, but ${p.n} use a different style.`, 'Standardise to YYYY-MM-DD.'],
      implausibleAge: (p) => [`${p.n} birth date(s) imply an age over 110.`, 'Likely a wrong century or a default date such as 01/01/1900.'],
      invalidEmail: (p) => [`${p.n} value(s) are not valid email addresses.`, 'Correct or remove them.'],
      variants: (p) => [`Spelled differently by case or punctuation only: ${p.items}${p.more ? '…' : ''}.`, 'Pick one spelling for each. Counts and filters treat them as different categories.'],
      typo: (p) => [`${p.notes.map((x) => `"${x.small}" (${x.fs}) may mean "${x.big}" (${x.fb})`).join('; ')}${p.more ? '…' : ''}.`, 'Check each against the source and correct. Rare near-copies of a common value are often typos, but not always.'],
      constant: (p) => [`Every value is "${p.v}".`, 'A column that never varies carries no information for analysis.'],
      groupKey: (p) => [`${p.pct}% of rows repeat an earlier value, so this looks like a grouping key (one ID, many rows), not a unique ID.`, 'No action needed if each ID is meant to have several rows.'],
      dupId: (p) => [`${p.n} value(s) repeat an ID that appears earlier (and are not whole-row copies).`, 'An ID column should be unique. Check whether two different records share an ID, or one record is entered twice.'],
      natId: () => ['This column looks like it holds a national ID number.', 'Keep this file private; remove the column before sharing. This tool does not upload your data.'],
      ruleBroken: (p) => [`${p.n} value(s) break your rule "${p.rule}".`, 'Correct the value, or edit the rule if the rule is wrong.'],
      ruleBad: (p) => [`Rule on line ${p.line} ("${p.text}") could not be used: ${p.why === 'column' ? `there is no column named "${p.col}"${p.hint ? ` (did you mean "${p.hint}"?)` : ''}` : p.why === 'regex' ? 'the pattern after "matches" is not a valid pattern' : p.why === 'regexRisk' ? 'the pattern repeats a repeated group, which can make the check extremely slow; simplify it (for example ^\\d{6}$)' : 'the wording was not understood'}.`, 'Fix or delete this line in the rules box. Examples: age: between 0 and 100 / status: one of Active, Closed / id: unique'],
      contact: (p) => [`This column holds contact details (${p.kind}).`, 'Keep the file private; remove or mask the column before sharing. This tool does not upload your data.'],
    },
    hi: {
      dupHeader: (p) => [`दोहराए गए कॉलम नाम: ${p.names}।`, 'हर कॉलम का नाम अलग रखें; कई टूल चुपचाप सिर्फ़ एक कॉलम रख लेते हैं।'],
      blankHeader: () => ['एक या अधिक कॉलम का नाम नहीं है।', 'हर कॉलम को नाम दें।'],
      ragged: (p) => [`${p.n} पंक्ति(यों) में खानों की संख्या हेडर से अलग है।`, 'आमतौर पर बिना उद्धरण चिह्न वाला अल्पविराम, अनचाहा लाइन-ब्रेक या मर्ज किया हुआ सेल इसका कारण होता है। विश्लेषण से पहले स्रोत में ठीक करें: मान गलत कॉलम में जा सकते हैं।'],
      blankRows: (p) => [`${p.n} पंक्ति(यां) बिल्कुल खाली हैं।`, 'इन्हें हटा दें।'],
      dupRows: (p) => [`${p.n} पंक्ति(यां) पहले की किसी पंक्ति की हूबहू नक़ल हैं।`, p.key ? 'देखें कि क्या यह एक ही रिकॉर्ड दो बार दर्ज हुआ है (तो हटा दें) या सचमुच दोहराई गई घटनाएँ हैं।' : 'इस तालिका में कोई यूनिक आईडी नहीं है, इसलिए ये असली दोहराव (जैसे दो एक जैसी खरीद) या दोहरी प्रविष्टि हो सकती हैं। कुछ को स्रोत से मिलाकर देखें।'],
      emptyCol: () => ['इस कॉलम का हर मान खाली है या सिर्फ़ प्लेसहोल्डर है।', 'कॉलम हटा दें या छूटा हुआ डेटा ढूँढें।'],
      blank: (p) => [`${p.N} में से ${p.n} (${p.pct}%) खाली हैं${p.level === 'mostly' ? ': यह कॉलम ज़्यादातर खाली है' : ''}।`, p.level === 'mostly' ? 'ज़्यादातर खाली कॉलम सिर्फ़ कुछ रिकॉर्ड पर लागू हो सकता है (यह ठीक हो सकता है) या हो सकता है इसे इकट्ठा ही नहीं किया जाता। पक्का करें कि कौन-सा है, और भरोसेमंद न हो तो औसत में इसे न लें।' : p.level === 'big' ? 'तय करें कि खाली का मतलब "पता नहीं", "लागू नहीं" या "भरना भूल गए" में से क्या है, और इसे हर जगह एक जैसा दर्ज करें। बड़े खाली हिस्से किसी भी औसत को बिगाड़ सकते हैं।' : 'सही मान पता हो तो भर दें।'],
      placeholder: (p) => [`${p.n} मान प्लेसहोल्डर हैं, जैसे N/A, none, "-" या unknown।`, 'गुम डेटा दर्शाने का एक ही तरीका रखें, बेहतर है खाली सेल, ताकि टूल "N/A" को असली मान न समझें।'],
      spaces: (p) => [`${p.n} मानों में आगे, पीछे या दोहरे खाली स्थान हैं।`, 'खाली स्थान हटा दें: ज़्यादातर टूल में "Delhi " और "Delhi" अलग-अलग मान गिने जाते हैं।'],
      badCoord: (p) => [`${p.n} मान ±${p.geo} की वैध सीमा से बाहर हैं।`, 'अक्षांश और देशांतर उलटे या गलत लिखे हो सकते हैं।'],
      zeroCoord: (p) => [`${p.n} मान ठीक 0 हैं, जो अक्सर "स्थान पता नहीं" का डिफ़ॉल्ट होता है।`, 'स्थान पता न हो तो इन्हें खाली कर दें।'],
      nonNumCoord: (p) => [`${p.n} मान संख्या नहीं हैं।`, 'गलती सुधारें।'],
      phone: (p) => [`${p.n} नंबर 10 अंकों के भारतीय मोबाइल नंबर नहीं हैं (+91 या 0 हटाने के बाद)।`, 'आम कारण: एक अंक कम या ज़्यादा, लैंडलाइन नंबर (0 से 5 से शुरू), या एक सेल में दो नंबर। डेटा भारत का न हो तो इस चेतावनी को अनदेखा करें।'],
      textInNum: (p) => [`${p.n} मान उस कॉलम में संख्या नहीं हैं जो बाकी जगह संख्याओं का है।`, 'गलती सुधारें, या नोट कहीं और रखें। स्प्रेडशीट में एक टेक्स्ट सेल पूरे कॉलम को टेक्स्ट बना सकता है।'],
      impossible: (p) => [`${p.n} मान असंभव लगते हैं (${p.why.map((w) => WHY.hi[w]).join('; ')})।`, 'स्रोत रिकॉर्ड से जाँचें। अक्सर यह टाइपो, इकाई की गड़बड़ी, या 999 जैसा प्लेसहोल्डर होता है।'],
      phNum: (p) => [`999 या 9999999 जैसे ${p.n} मान अक्सर असली रकम नहीं, "पता नहीं" दर्शाने के लिए डाले जाते हैं।`, 'अगर इसका मतलब "पता नहीं" है तो खाली कर दें; रहने दिया तो औसत बिगड़ेगा।'],
      unusual: (p) => [`${p.n} मान बाकियों से बहुत दूर हैं (सामान्य मान ${p.med}, ज़्यादातर मान ±${p.spread} के भीतर)।`, 'यह असली चरम मान या टाइपो (एक शून्य ज़्यादा, गलत इकाई) हो सकता है। स्रोत से जाँचें।'],
      unreadableDate: (p) => [`${p.n} मान पहचानने योग्य तारीख़ नहीं हैं।`, 'एक ही रूप रखें, बेहतर है YYYY-MM-DD।'],
      ambiguous: () => ['यहाँ हर दिन/महीना वाली तारीख़ में दोनों हिस्से 12 या उससे कम हैं, इसलिए 03/04/2024 का मतलब 3 अप्रैल या 4 मार्च, दोनों हो सकता है।', 'तारीख़ें YYYY-MM-DD में लिखें, या डेटा भरने वाले से पुष्टि करें कि कौन-सा क्रम है।'],
      mixedConv: () => ['कुछ तारीख़ें दिन-पहले और कुछ महीना-पहले क्रम में हैं।', 'दोबारा दर्ज करें या बदलें ताकि पूरे कॉलम में एक ही क्रम हो।'],
      impossibleDate: (p) => [`${p.n} तारीख़ें कैलेंडर में मौजूद ही नहीं हैं (जैसे 31 फ़रवरी)।`, 'स्रोत रिकॉर्ड से सुधारें।'],
      futureDate: (p) => [`${p.n} तारीख़ें भविष्य की हैं, जबकि कॉलम किसी हो चुकी बात का है।`, 'साल में टाइपो देखें।'],
      mixedFmt: (p) => [`ज़्यादातर तारीख़ें एक तरह से लिखी हैं, पर ${p.n} अलग शैली में हैं।`, 'सबको YYYY-MM-DD में एक जैसा करें।'],
      implausibleAge: (p) => [`${p.n} जन्मतिथियों से उम्र 110 से ज़्यादा बनती है।`, 'शायद सदी गलत है, या 01/01/1900 जैसी डिफ़ॉल्ट तारीख़ है।'],
      invalidEmail: (p) => [`${p.n} मान वैध ईमेल पते नहीं हैं।`, 'सुधारें या हटाएँ।'],
      variants: (p) => [`सिर्फ़ अक्षर-रूप (बड़े/छोटे) या विराम-चिह्न के फ़र्क़ से अलग लिखे गए: ${p.items}${p.more ? '…' : ''}।`, 'हर एक के लिए एक ही वर्तनी चुनें। गिनती और फ़िल्टर इन्हें अलग श्रेणियाँ मानते हैं।'],
      typo: (p) => [`${p.notes.map((x) => `"${x.small}" (${x.fs}) शायद "${x.big}" (${x.fb}) हो सकता है`).join('; ')}${p.more ? '…' : ''}।`, 'हर एक को स्रोत से जाँचकर सुधारें। किसी आम मान की दुर्लभ मिलती-जुलती वर्तनी अक्सर टाइपो होती है, पर हमेशा नहीं।'],
      constant: (p) => [`हर मान "${p.v}" है।`, 'जो कॉलम कभी बदलता नहीं, उसमें विश्लेषण के लिए कोई जानकारी नहीं होती।'],
      groupKey: (p) => [`${p.pct}% पंक्तियाँ पहले आ चुका मान दोहराती हैं, इसलिए यह यूनिक आईडी नहीं, बल्कि समूह की कुंजी (एक आईडी, कई पंक्तियाँ) लगती है।`, 'अगर हर आईडी की कई पंक्तियाँ होनी ही हैं तो कुछ करने की ज़रूरत नहीं।'],
      dupId: (p) => [`${p.n} मान ऐसी आईडी दोहराते हैं जो पहले आ चुकी है (और पूरी पंक्ति की नक़ल नहीं हैं)।`, 'आईडी कॉलम यूनिक होना चाहिए। देखें कि दो अलग रिकॉर्ड एक आईडी साझा कर रहे हैं या एक ही रिकॉर्ड दो बार दर्ज है।'],
      natId: () => ['यह कॉलम राष्ट्रीय पहचान संख्या (जैसे आधार) जैसा लगता है।', 'इस फ़ाइल को निजी रखें; साझा करने से पहले यह कॉलम हटा दें। यह टूल आपका डेटा अपलोड नहीं करता।'],
      ruleBroken: (p) => [`${p.n} मान आपके नियम "${p.rule}" को तोड़ते हैं।`, 'मान सुधारें, या नियम गलत हो तो नियम बदलें।'],
      ruleBad: (p) => [`पंक्ति ${p.line} का नियम ("${p.text}") इस्तेमाल नहीं हो सका: ${p.why === 'column' ? `"${p.col}" नाम का कोई कॉलम नहीं है${p.hint ? ` (क्या आपका मतलब "${p.hint}" था?)` : ''}` : p.why === 'regex' ? '"matches" के बाद का पैटर्न मान्य नहीं है' : p.why === 'regexRisk' ? 'पैटर्न में दोहराए गए समूह को फिर दोहराया गया है, जिससे जाँच बहुत धीमी हो सकती है; इसे सरल करें (जैसे ^\\d{6}$)' : 'शब्द-रचना समझ में नहीं आई'}।`, 'नियम-बॉक्स में इस पंक्ति को सुधारें या हटाएँ। उदाहरण: age: between 0 and 100 / status: one of Active, Closed / id: unique'],
      contact: (p) => [`यह कॉलम संपर्क जानकारी (${p.kind === 'email' ? 'ईमेल' : 'फ़ोन'}) रखता है।`, 'फ़ाइल को निजी रखें; साझा करने से पहले कॉलम हटाएँ या छिपाएँ। यह टूल आपका डेटा अपलोड नहीं करता।'],
    },
  };
  const TYPES_HI = {
    'duplicate column names': 'कॉलम नाम दोहराए गए', 'blank column name': 'कॉलम का नाम नहीं', 'wrong number of fields': 'खानों की गलत संख्या',
    'blank rows': 'खाली पंक्तियाँ', 'duplicate rows': 'दोहराई गई पंक्तियाँ', 'empty column': 'खाली कॉलम', 'blank values': 'खाली मान',
    'placeholder for missing': 'गुम मान की जगह प्लेसहोल्डर', 'stray spaces': 'फ़ालतू खाली स्थान', 'impossible coordinate': 'असंभव निर्देशांक',
    'coordinate is exactly 0': 'निर्देशांक ठीक 0', 'text in a number column': 'संख्या वाले कॉलम में टेक्स्ट', 'phone number looks wrong': 'फ़ोन नंबर गलत लगता है',
    'impossible value': 'असंभव मान', 'looks like a placeholder number': 'प्लेसहोल्डर संख्या जैसा', 'unusual number': 'असामान्य संख्या',
    'unreadable date': 'न पढ़ी जा सकने वाली तारीख़', 'ambiguous dates': 'अस्पष्ट तारीख़ें', 'mixed date conventions': 'तारीख़ का मिला-जुला क्रम',
    'impossible date': 'असंभव तारीख़', 'date in the future': 'भविष्य की तारीख़', 'mixed date formats': 'तारीख़ के मिले-जुले रूप', 'implausible age': 'असंभव उम्र',
    'invalid email': 'अमान्य ईमेल', 'same value written differently': 'एक ही मान अलग-अलग लिखा', 'possible typo': 'संभावित टाइपो', 'constant column': 'स्थिर कॉलम',
    'ID repeats in most rows': 'आईडी ज़्यादातर पंक्तियों में दोहराई', 'rule broken': 'आपका नियम टूटा', 'rule problem': 'नियम में समस्या', 'duplicate ID': 'दोहराई गई आईडी', 'personal data': 'निजी जानकारी',
  };
  const KINDS_HI = { text: 'टेक्स्ट', coordinate: 'निर्देशांक', phone: 'फ़ोन', code: 'कोड', number: 'संख्या', date: 'तारीख़', email: 'ईमेल', 'two values': 'दो मान', category: 'श्रेणी' };
  const SEV = { en: { high: 'high', medium: 'medium', low: 'low', info: 'info' }, hi: { high: 'ज़रूरी', medium: 'देखें', low: 'छोटा सुधार', info: 'जानकारी' } };
  const LOGWHY_HI = { 'blank row removed': 'खाली पंक्ति हटाई', 'spaces trimmed': 'खाली स्थान हटाए', 'placeholder emptied': 'प्लेसहोल्डर खाली किया', 'spelling unified': 'वर्तनी एक जैसी की', 'exact duplicate removed': 'हूबहू दोहराव हटाया' };
  const isHi = (lang) => lang === 'hi';
  // translate an issue's text, a column kind, a severity, or a generated cell value into the chosen language
  function localize(issue, lang) {
    const L = isHi(lang) ? 'hi' : 'en', [msg, fix] = MSG[L][issue.key](issue.p);
    return { type: L === 'hi' ? TYPES_HI[issue.type] || issue.type : issue.type, msg, fix };
  }
  const kindLabel = (k, lang) => (isHi(lang) ? KINDS_HI[k] || k : k);
  const sevLabel = (s, lang) => SEV[isHi(lang) ? 'hi' : 'en'][s];
  function cellText(v, lang) {
    if (!isHi(lang) || typeof v !== 'string') return v;
    const fixed = { '(blank)': '(खाली)', '(blank row)': '(खाली पंक्ति)', '(removed)': '(हटाई गई)', '(whole row)': '(पूरी पंक्ति)' };
    if (fixed[v]) return fixed[v];
    let m = /^same as row (\d+)$/.exec(v); if (m) return `पंक्ति ${m[1]} जैसी ही`;
    m = /^(\d+) fields \(expected (\d+)\)$/.exec(v); if (m) return `${m[1]} खाने (अपेक्षित ${m[2]})`;
    return v;
  }
  const whyText = (w, lang) => (isHi(lang) ? w.split(', ').map((x) => LOGWHY_HI[x] || x).join(', ') : w);
  const makeErr = (code, message) => { const e = new Error(message); e.code = code; return e; };

  /* ---------------- your own rules, written in plain words ----------------
   *   age: between 0 and 100          status: one of Active, Closed, Pending     phone: required
   *   id: unique                      email: email                               joined: date
   *   amount: at least 0              name: max length 50                        pincode: matches ^\d{6}$
   *   end_date: after start_date      "Date of birth": before joined
   * One rule per line; lines starting with # are notes. Blank cells pass every rule except "required". */
  const RULE_NUM = '(-?\\d[\\d,]*\\.?\\d*|-?\\.\\d+)';
  const numArg = (s) => Number(String(s).replace(/,/g, ''));
  // a group that itself repeats, followed by a repeat (e.g. (a+)+ or (\w*)*): exponential backtracking on some inputs
  const RISKY_RE = /\((?:[^()\\]|\\.)*(?:[+*]|\{\d+,\d*\})(?:[^()\\]|\\.)*\)(?:[+*]|\{\d+,\d*\})|\((?:[^()\\]|\\.)*\|(?:[^()\\]|\\.)*\)(?:[+*]|\{\d+,\d*\})/;
  function parseRules(text) {
    const rules = [], errors = [];
    String(text || '').split(/\r?\n/).forEach((raw, idx) => {
      const line = raw.trim(), ln = idx + 1;
      if (!line || line[0] === '#') return;
      let col, spec, m = /^"([^"]+)"\s*:\s*(.+)$/.exec(line) || /^([^:]+?)\s*:\s*(.+)$/.exec(line);
      if (!m) return errors.push({ line: ln, text: line, why: 'syntax' });
      col = m[1].trim(); spec = m[2].trim();
      const low = spec.toLowerCase().replace(/\s+/g, ' '), base = { line: ln, text: line, col };
      let r;
      if (low === 'required') r = { kind: 'required' };
      else if (low === 'unique') r = { kind: 'unique' };
      else if (low === 'number') r = { kind: 'number' };
      else if (low === 'whole number' || low === 'integer') r = { kind: 'integer' };
      else if (low === 'date') r = { kind: 'date' };
      else if (low === 'email') r = { kind: 'email' };
      else if ((m = /^(?:one of|in)\s+(.+)$/.exec(spec.replace(/\s+/g, ' ')) )) {
        const list = [...m[1].matchAll(/\s*(?:"([^"]*)"|([^,"]+))\s*(?:,|$)/g)].map((x) => (x[1] !== undefined ? x[1] : x[2]).trim()).filter((x) => x !== '');
        r = list.length ? { kind: 'oneof', list: new Set(list.map((x) => x.toLowerCase())) } : null;
      } else if ((m = new RegExp('^(?:number )?between ' + RULE_NUM + ' and ' + RULE_NUM + '$').exec(low))) r = { kind: 'between', lo: numArg(m[1]), hi: numArg(m[2]) };
      else if ((m = new RegExp('^at least ' + RULE_NUM + '$').exec(low))) r = { kind: 'min', lo: numArg(m[1]) };
      else if ((m = new RegExp('^at most ' + RULE_NUM + '$').exec(low))) r = { kind: 'max', hi: numArg(m[1]) };
      else if ((m = /^(max|min)(?:imum)? length (\d+)$/.exec(low))) r = { kind: m[1] + 'len', n: +m[2] };
      else if ((m = /^matches\s+(.+)$/i.exec(spec))) {
        try { if (m[1].length > 200) throw new Error('long'); r = { kind: 'regex', re: new RegExp(m[1]) }; } catch (e) { return errors.push({ line: ln, text: line, why: 'regex' }); }
        if (RISKY_RE.test(m[1])) return errors.push({ line: ln, text: line, why: 'regexRisk' }); // nested repetition such as (a+)+ can freeze the page
      } else if ((m = /^(on or after|on or before|after|before)\s+"?([^"]+?)"?$/i.exec(spec.replace(/\s+/g, ' ')))) r = { kind: 'order', op: m[1].toLowerCase(), other: m[2].trim() };
      if (!r) return errors.push({ line: ln, text: line, why: 'syntax' });
      rules.push(Object.assign(base, r));
    });
    return { rules, errors };
  }
  const ordDate = (s) => { const d = dateShape(s); if (!d) return null; const day = d.kind === 'xxy' ? d.a : d.d, mon = d.kind === 'xxy' ? d.b : d.m; return validYMD(d.y, mon, day) ? d.y * 10000 + mon * 100 + day : null; };
  /* returns indexes (into `keep`) that break the rule; getCol(name) -> column index or -1 */
  function checkRule(rule, c, keep, data, colOf) {
    const val = (i) => (data[i][c] === undefined ? '' : data[i][c]).trim();
    const bad = [], isBlank = (v) => v === '';
    for (const i of keep) {
      const v = val(i);
      if (rule.kind === 'required') { if (isBlank(v) || MISSING.has(v.toLowerCase())) bad.push(i); continue; }
      if (isBlank(v)) continue;
      let ok = true;
      switch (rule.kind) {
        case 'number': ok = parseNum(v) !== null; break;
        case 'integer': { const n = parseNum(v); ok = n !== null && Number.isInteger(n); break; }
        case 'date': ok = ordDate(v) !== null; break;
        case 'email': ok = /^[^\s@,;]+@[^\s@,;]+\.[A-Za-z]{2,}$/.test(v); break;
        case 'oneof': ok = rule.list.has(v.toLowerCase()); break;
        case 'between': { const n = parseNum(v); ok = n !== null && n >= rule.lo && n <= rule.hi; break; }
        case 'min': { const n = parseNum(v); ok = n !== null && n >= rule.lo; break; }
        case 'max': { const n = parseNum(v); ok = n !== null && n <= rule.hi; break; }
        case 'maxlen': ok = [...v].length <= rule.n; break;
        case 'minlen': ok = [...v].length >= rule.n; break;
        case 'regex': ok = rule.re.test(v.length > 2000 ? v.slice(0, 2000) : v); break;
        case 'order': {
          const o = (data[i][rule.oc] === undefined ? '' : data[i][rule.oc]).trim();
          const a = ordDate(v), b = isBlank(o) ? null : ordDate(o);
          if (isBlank(o)) break; // nothing to compare with
          ok = a !== null && b !== null && (rule.op === 'after' ? a > b : rule.op === 'before' ? a < b : rule.op === 'on or after' ? a >= b : a <= b);
          break;
        }
        default: break;
      }
      if (!ok) bad.push(i);
    }
    if (rule.kind === 'unique') {
      const seen = new Map(); bad.length = 0;
      for (const i of keep) { const v = val(i); if (isBlank(v)) continue; if (seen.has(v)) bad.push(i); else seen.set(v, i); }
    }
    return bad;
  }
  function closest(name, header) {
    let best = null, bd = 3;
    for (const h of header) { const d = lev(h.toLowerCase(), name.toLowerCase(), 3); if (d < bd) { bd = d; best = h; } }
    return best;
  }

  /* ---------------- analysis ---------------- */
  function analyze(text, opts = {}) {
    const nowYear = opts.nowYear || new Date().getFullYear();
    const OFF = opts.rowOffset || 0, maxRows = opts.maxRows || 500000; // OFF: rows above the header in the original sheet, so reported row numbers match the spreadsheet
    const { rows: allRows, delim } = parseCSV(text);
    const issues = [];
    const add = (sev, type, col, key, p, cells) => {
      const c = cells || [], [msg, fix] = MSG.en[key](p);
      issues.push({ sev, type, col, key, p, msg, fix, count: c.length || 1, rows: c.slice(0, CAP).map((x) => x.row), cells: c.slice(0, CAP), examples: c.slice(0, 5) });
    };
    if (!allRows.length) return { empty: true, issues, columns: [], summary: { rows: 0, cols: 0 } };

    // header
    let header = allRows[0].map((h, i) => (h.trim() === '' ? `(column ${i + 1})` : h.trim()));
    const seenH = new Map();
    header.forEach((h) => seenH.set(h.toLowerCase(), (seenH.get(h.toLowerCase()) || 0) + 1));
    const dupH = [...seenH].filter(([, c]) => c > 1).map(([h]) => h);
    if (dupH.length) add('high', 'duplicate column names', null, 'dupHeader', { names: dupH.join(', ') }, []);
    if (allRows[0].some((h) => h.trim() === '')) add('medium', 'blank column name', null, 'blankHeader', {}, []);
    const ncol = header.length;

    let data = allRows.slice(1), truncatedFrom = 0;
    if (data.length > maxRows) { truncatedFrom = data.length; data = data.slice(0, maxRows); }
    const rowFlags = new Map(); // row -> count of medium/high flags
    const flag = (row) => rowFlags.set(row, (rowFlags.get(row) || 0) + 1);
    // ragged rows
    const ragged = [];
    data.forEach((r, i) => { if (!(r.length === 1 && r[0].trim() === '') && r.length !== ncol) ragged.push({ row: i + 2 + OFF, value: `${r.length} fields (expected ${ncol})` }); });
    if (ragged.length) add('high', 'wrong number of fields', null, 'ragged', { n: ragged.length }, ragged);
    // blank rows
    const blankRows = [];
    data.forEach((r, i) => { if (r.every((c) => c.trim() === '')) blankRows.push({ row: i + 2 + OFF, value: '(blank row)' }); });
    if (blankRows.length) add('low', 'blank rows', null, 'blankRows', { n: blankRows.length }, blankRows);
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
    if (dupRows.length) add(hasUniqueKey ? 'high' : 'medium', 'duplicate rows', null, 'dupRows', { n: dupRows.length, key: hasUniqueKey }, dupRows);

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
      const addC = (sev, type, key, p, ks, valFn) => {
        add(sev, type, name, key, p, ks.map((k) => ({ row: rowNo[k], value: valFn ? valFn(k) : raw[k] })));
        col.issues++;
        if ((sev === 'high' || sev === 'medium') && type !== 'blank values') ks.forEach((k) => flag(rowNo[k]));
      };
      col.unique = new Set(present.map((k) => t[k])).size;

      // missing
      if (N && present.length === 0) addC('high', 'empty column', 'emptyCol', {}, [], null);
      else {
        if (blank.length) { const share = blank.length / N; addC(share > 0.05 ? 'medium' : 'low', 'blank values', 'blank', { n: blank.length, N, pct: (share * 100).toFixed(1), level: share > 0.5 ? 'mostly' : share > 0.05 ? 'big' : 'small' }, blank, () => '(blank)'); }
        if (token.length) addC('medium', 'placeholder for missing', 'placeholder', { n: token.length }, token);
      }
      // whitespace
      const ws = [];
      raw.forEach((v, k) => { if (v !== '' && (v !== v.trim() || /\s{2,}/.test(v))) ws.push(k); });
      if (ws.length) addC('low', 'stray spaces', 'spaces', { n: ws.length }, ws);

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
        if (bad.length) addC('high', 'impossible coordinate', 'badCoord', { n: bad.length, geo }, bad);
        const zero = present.filter((k, j) => nums[j] === 0);
        if (zero.length) addC('medium', 'coordinate is exactly 0', 'zeroCoord', { n: zero.length }, zero);
        const bt = present.filter((k, j) => nums[j] === null);
        if (bt.length) addC('high', 'text in a number column', 'nonNumCoord', { n: bt.length }, bt);
      } else if (phoneLike) {
        col.type = 'phone';
        const bad = present.filter((k) => !/^[6-9]\d{9}$/.test(phoneDigits(t[k])));
        if (bad.length) addC('medium', 'phone number looks wrong', 'phone', { n: bad.length }, bad);
      } else if ((numOK / present.length >= 0.9 || (numOK >= 3 && present.length - numOK <= 2 && numOK / present.length >= 0.7)) && !dshape.every(Boolean)) {
        col.type = idLike ? 'code' : 'number';
        const bad = present.filter((k, j) => nums[j] === null);
        if (bad.length) addC('high', 'text in a number column', 'textInNum', { n: bad.length }, bad);
        if (!idLike) {
          const pairs = present.map((k, j) => [k, nums[j]]).filter((p) => p[1] !== null);
          const xs = pairs.map((p) => p[1]);
          const hint = (re) => re.test(lname);
          const impossible = [];
          const why = (k, x) => {
            if (hint(/(^|[^a-z])age([^a-z]|$)/) && (x < 0 || x > 120)) return 'age';
            if (hint(/(percent|pct|%)/) && (x < 0 || x > 100)) return 'pct';
            if (hint(/(qty|quantity|count|amount|price|salary|fee|fare|marks|score|weight|height|distance|income|cost)/) && x < 0) return 'neg';
            if (hint(/(^|[^a-z])year([^a-z]|$)/) && Number.isInteger(x) && (x < 1900 || x > nowYear + 1)) return 'year';
            return null;
          };
          pairs.forEach(([k, x]) => { const w = why(k, x); if (w) impossible.push({ k, w }); });
          if (impossible.length) {
            add('high', 'impossible value', name, 'impossible', { n: impossible.length, why: [...new Set(impossible.map((x) => x.w))] }, impossible.map((x) => ({ row: rowNo[x.k], value: raw[x.k] })));
            col.issues++; impossible.forEach((x) => flag(rowNo[x.k]));
          }
            const ph = pairs.filter(([k]) => /^(-?9{3,}|-99|-999)$/.test(t[k])).map((p) => p[0]);
          if (ph.length && ph.length <= Math.max(5, N * 0.05)) addC('medium', 'looks like a placeholder number', 'phNum', { n: ph.length }, ph);
          const bad2 = new Set(impossible.map((x) => x.k).concat(ph));
          if (xs.length >= 20) {
            const med = median(xs), mad = median(xs.map((x) => Math.abs(x - med)));
            if (mad > 0) {
              const out = pairs.filter(([k, x]) => !bad2.has(k) && Math.abs(0.6745 * (x - med) / mad) > 6);
              if (out.length && out.length <= Math.max(5, N * 0.02)) addC('medium', 'unusual number', 'unusual', { n: out.length, med: med.toLocaleString(), spread: (mad * 4).toLocaleString() }, out.map((p) => p[0]));
            }
          }
        }
      } else if (dateOK / present.length >= 0.8) {
        col.type = 'date';
        const syntactic = present.filter((k, j) => !dshape[j]);
        if (syntactic.length) addC('high', 'unreadable date', 'unreadableDate', { n: syntactic.length }, syntactic);
        const xx = dshape.filter((s) => s && s.kind === 'xxy');
        let dayFirst = null;
        if (xx.some((s) => s.a > 12)) dayFirst = true; else if (xx.some((s) => s.b > 12)) dayFirst = false;
        if (xx.length && dayFirst === null) add('medium', 'ambiguous dates', name, 'ambiguous', {}, []), col.issues++;
        if (xx.some((s) => s.a > 12) && xx.some((s) => s.b > 12)) {
          const k = present.filter((kk, j) => dshape[j] && dshape[j].kind === 'xxy' && ((dshape[j].a > 12) || (dshape[j].b > 12)));
          add('high', 'mixed date conventions', name, 'mixedConv', {}, k.map((kk) => ({ row: rowNo[kk], value: raw[kk] }))); col.issues++;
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
        if (invalid.length) addC('high', 'impossible date', 'impossibleDate', { n: invalid.length }, invalid);
        if (future.length) addC('medium', 'date in the future', 'futureDate', { n: future.length }, future);
        const kinds = new Set(dshape.filter(Boolean).map((s) => s.kind === 'xxy' ? 'xx' + s.sep + 'yy' : s.kind));
        if (kinds.size > 1) {
          const kindOf = (s) => (s.kind === 'xxy' ? 'xx' + s.sep + 'yy' : s.kind), cnt = new Map();
          dshape.filter(Boolean).forEach((s) => cnt.set(kindOf(s), (cnt.get(kindOf(s)) || 0) + 1));
          const major = [...cnt].sort((a, b) => b[1] - a[1])[0][0];
          const odd = present.filter((k, j) => dshape[j] && kindOf(dshape[j]) !== major);
          addC('medium', 'mixed date formats', 'mixedFmt', { n: odd.length }, odd);
        }
        if (/(dob|birth)/.test(lname)) {
          const old = present.filter((k, j) => dshape[j] && nowYear - dshape[j].y > 110);
          if (old.length) addC('high', 'implausible age', 'implausibleAge', { n: old.length }, old);
        }
      } else {
        // text column
        const bools = new Set(present.map((k) => t[k].toLowerCase()));
        if (emailLike) {
          col.type = 'email';
          const bad = present.filter((k) => !/^[^\s@,;]+@[^\s@,;]+\.[A-Za-z]{2,}$/.test(t[k]));
          if (bad.length) addC('medium', 'invalid email', 'invalidEmail', { n: bad.length }, bad);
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
          if (fixes.length) addC('medium', 'same value written differently', 'variants', { items: fixes.slice(0, 4).join('; '), more: fixes.length > 4 }, variantCells);
          // near-duplicate spellings (possible typos); never flags values that differ only in digits (Ward 1 vs Ward 2)
          const reps = [...groups.values()].map((vs) => vs[0]).sort((a, b) => freq.get(b) - freq.get(a)).slice(0, 300);
          const typoCells = [], typoNotes = [];
          for (let a = 0; a < reps.length; a++) for (let b = a + 1; b < reps.length; b++) {
            const big = reps[a], small = reps[b];
            if (freq.get(small) * 5 > freq.get(big)) continue; // both common: probably two real categories
            if (stripDigits(big) === stripDigits(small)) continue;
            const nb = normKey(big), ns = normKey(small), L = Math.min(nb.length, ns.length);
            const maxd = L >= 11 ? 2 : L >= 7 ? 1 : 0;
            if (maxd && lev(nb, ns, maxd) <= maxd) { typoNotes.push({ small, fs: freq.get(small), big, fb: freq.get(big) }); present.forEach((k) => { if (t[k] === small) typoCells.push(k); }); }
          }
          if (typoCells.length) addC('medium', 'possible typo', 'typo', { notes: typoNotes.slice(0, 4), more: typoNotes.length > 4 }, typoCells);
        }
      }
      // placeholder-like constant
      if (present.length > 1 && col.unique === 1 && N >= 5) addC('low', 'constant column', 'constant', { v: t[present[0]] }, []);
      // duplicate keys
      if (keyLike && !phoneLike && present.length > 1) {
        const m = new Map(); present.forEach((k) => (m.get(t[k]) || m.set(t[k], []).get(t[k])).push(k));
        const dups = []; for (const ks of m.values()) if (ks.length > 1) ks.slice(1).forEach((k) => { if (!dupRowSet.has(rowNo[k])) dups.push(k); });
        if (dups.length > present.length * 0.2) add('info', 'ID repeats in most rows', name, 'groupKey', { pct: (100 * dups.length / present.length).toFixed(0) }, []);
        else if (dups.length) addC('high', 'duplicate ID', 'dupId', { n: dups.length }, dups);
      }
      if (/(aadhaar|aadhar)/.test(lname) || /^\d{12}$/.test(t[present[0]] || '') && idLike) add('info', 'personal data', name, 'natId', {}, []);
      if (emailLike || phoneLike) add('info', 'personal data', name, 'contact', { kind: emailLike ? 'email' : 'phone' }, []);
      columns.push(col);
    }

    // user-written rules
    let ruleInfo = null;
    if (opts.rules && String(opts.rules).trim()) {
      const { rules, errors } = parseRules(opts.rules), find = (n) => header.findIndex((h) => h.toLowerCase() === String(n).toLowerCase());
      let broken = 0;
      for (const rule of rules) {
        const c = find(rule.col);
        if (c < 0) { errors.push({ line: rule.line, text: rule.text, why: 'column', col: rule.col, hint: closest(rule.col, header) }); continue; }
        if (rule.kind === 'order') {
          rule.oc = find(rule.other);
          if (rule.oc < 0) { errors.push({ line: rule.line, text: rule.text, why: 'column', col: rule.other, hint: closest(rule.other, header) }); continue; }
        }
        const bad = checkRule(rule, c, keep, data);
        if (bad.length) {
          broken++;
          add('high', 'rule broken', header[c], 'ruleBroken', { n: bad.length, rule: rule.text }, bad.map((i) => ({ row: i + 2 + OFF, value: (data[i][c] === undefined ? '' : data[i][c]) || '(blank)' })));
          columns[c].issues++; bad.forEach((i) => flag(i + 2 + OFF));
        }
      }
      errors.sort((a, b) => a.line - b.line).forEach((e) => add('medium', 'rule problem', null, 'ruleBad', e, []));
      ruleInfo = { count: rules.length, broken, errors: errors.length };
    }

    const affected = [...rowFlags.keys()].length;
    const bySev = { high: 0, medium: 0, low: 0, info: 0 };
    issues.forEach((i) => bySev[i.sev]++);
    const order = { high: 0, medium: 1, low: 2, info: 3 };
    issues.sort((a, b) => order[a.sev] - order[b.sev] || b.count - a.count);
    const cellsTotal = columns.reduce((a, c) => a + c.n, 0), cellsBlank = columns.reduce((a, c) => a + c.blank, 0);
    const summary = { rules: ruleInfo, rows: nrow, truncatedFrom, cols: ncol, delim, bySev, affectedRows: affected, affectedShare: nrow ? affected / nrow : 0, blankShare: cellsTotal ? cellsBlank / cellsTotal : 0 };
    return { issues, columns, summary };
  }

  function plainSummary(r, fileName, lang) {
    const hi_ = isHi(lang), n = (x) => x.toLocaleString(hi_ ? 'en-IN' : undefined);
    if (r.empty) return hi_ ? 'फ़ाइल खाली है।' : 'The file is empty.';
    const s = r.summary, hi = r.issues.filter((i) => i.sev === 'high'), me = r.issues.filter((i) => i.sev === 'medium');
    const pct = (s.affectedShare * 100).toFixed(1), bpct = (s.blankShare * 100).toFixed(1);
    const lines = [hi_ ? `डेटा-गुणवत्ता जाँच${fileName ? ' (' + fileName + ')' : ''}: ${n(s.rows)} पंक्तियाँ, ${s.cols} कॉलम।` : `Data-quality check${fileName ? ' of ' + fileName : ''}: ${s.rows.toLocaleString()} rows, ${s.cols} columns.`];
    if (s.truncatedFrom) lines.push(hi_ ? `ध्यान दें: फ़ाइल में ${n(s.truncatedFrom)} पंक्तियाँ हैं; सिर्फ़ पहली ${n(s.rows)} जाँची गईं।` : `Note: the file has ${s.truncatedFrom.toLocaleString()} rows; only the first ${s.rows.toLocaleString()} were checked.`);
    lines.push(hi_
      ? (s.affectedRows ? `${pct}% पंक्तियों (${n(s.affectedRows)}) में कम से कम एक रिकॉर्ड-स्तर की समस्या (ज़रूरी या देखें) मिली (खाली सेल अलग गिने गए हैं: सभी सेल का ${bpct}% खाली है)।` : `रिकॉर्ड-स्तर की कोई ज़रूरी या देखें वाली समस्या नहीं मिली। सभी सेल का ${bpct}% खाली है।`)
      : (s.affectedRows ? `${pct}% of rows (${s.affectedRows.toLocaleString()}) have at least one record-level problem flagged high or medium (blank cells are counted separately: ${bpct}% of all cells are blank).` : `No record-level problems flagged high or medium. ${bpct}% of all cells are blank.`));
    const item = (i) => { const t = localize(i, lang); return `- ${i.col ? i.col + ': ' : ''}${t.type}${hi_ ? '। ' : '. '}${t.msg}`; };
    if (hi.length) { lines.push('', hi_ ? 'पहले ठीक करें (बहुत संभव गलतियाँ):' : 'Fix first (very likely errors):'); hi.forEach((i) => lines.push(item(i))); }
    if (me.length) { lines.push('', hi_ ? 'देखने लायक:' : 'Worth a look:'); me.forEach((i) => lines.push(item(i))); }
    lines.push('', hi_ ? 'ये किसी व्यक्ति के परखने के संकेत हैं: चेकर असंगति ढूँढता है, सच्चाई नहीं।' : 'These are hints for a person to judge: the checker finds inconsistency, not truth.');
    return lines.join('\n');
  }

  function issuesCSV(r, lang) {
    const q = (v) => '"' + String(v === undefined ? '' : v).replace(/"/g, '""') + '"';
    const out = [(isHi(lang) ? ['गंभीरता', 'समस्या', 'कॉलम', 'पंक्ति', 'मान', 'क्या करें'] : ['severity', 'issue', 'column', 'row', 'value', 'what to do']).map(q).join(',')];
    for (const i of r.issues) {
      const t = localize(i, lang), sv = sevLabel(i.sev, lang);
      if (!i.cells.length) out.push([sv, t.type, i.col || '', '', t.msg, t.fix].map(q).join(','));
      else for (const c of i.cells) out.push([sv, t.type, i.col || '', c.row, cellText(c.value, lang), t.fix].map(q).join(','));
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
  function logCSV(log, lang) {
    const q = (v) => '"' + String(v).replace(/"/g, '""') + '"';
    return [(isHi(lang) ? ['स्प्रेडशीट पंक्ति', 'कॉलम', 'पहले', 'अब', 'कारण'] : ['spreadsheet row', 'column', 'was', 'now', 'why']).map(q).join(',')].concat(log.map((l) => [l.row, l.col, cellText(l.from, lang), cellText(l.to, lang), whyText(l.why, lang)].map(q).join(','))).join('\r\n');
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
    // older Node versions (18, 20) lack 'deflate-raw' in DecompressionStream; use zlib there (browsers never take this path)
    if (typeof process !== 'undefined' && process.versions && process.versions.node && typeof require === 'function') {
      let ok = true;
      try { new DecompressionStream('deflate-raw'); } catch (e) { ok = false; }
      if (!ok) {
        try { return new Uint8Array(require('zlib').inflateRawSync(bytes, { maxOutputLength: MAX_ENTRY })); }
        catch (e) { throw makeErr(/larger than|maxOutputLength|ERR_BUFFER_TOO_LARGE/i.test(String(e && (e.message + e.code))) ? 'tooLarge' : 'damaged', 'This workbook could not be unpacked.'); }
      }
    }
    // read in chunks and stop as soon as the output passes the limit, so a decompression bomb cannot exhaust memory
    const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
    const parts = []; let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > MAX_ENTRY) { try { await reader.cancel(); } catch (e) { /* ignore */ } throw makeErr('tooLarge', 'A part of this workbook is too large when unpacked.'); }
      parts.push(value);
    }
    const out = new Uint8Array(total); let o = 0;
    for (const c of parts) { out.set(c, o); o += c.length; }
    return out;
  }
  function readZip(buf) {
    const u = new Uint8Array(buf), dv = new DataView(buf);
    let eocd = -1;
    for (let i = u.length - 22; i >= Math.max(0, u.length - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) throw makeErr('notXlsx', 'This does not look like an .xlsx workbook. It may be an old .xls, a password-protected file or damaged. In Excel, use File, Save As, "Excel Workbook (.xlsx)" or "CSV UTF-8".');
    const n = dv.getUint16(eocd + 10, true);
    let p = dv.getUint32(eocd + 16, true);
    const files = new Map();
    for (let k = 0; k < n; k++) {
      if (p + 46 > u.length || dv.getUint32(p, true) !== 0x02014b50) throw makeErr('damaged', 'This workbook file is damaged.');
      const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true), usize = dv.getUint32(p + 24, true);
      const nl = dv.getUint16(p + 28, true), el = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true), lho = dv.getUint32(p + 42, true);
      files.set(new TextDecoder().decode(u.subarray(p + 46, p + 46 + nl)), { method, csize, usize, lho });
      p += 46 + nl + el + cl;
    }
    return async (name) => {
      const f = files.get(name);
      if (!f) return null;
      if (f.usize > MAX_ENTRY) throw makeErr('tooLarge', 'A part of this workbook is too large when unpacked.');
      const o = f.lho, start = o + 30 + dv.getUint16(o + 26, true) + dv.getUint16(o + 28, true);
      const data = u.subarray(start, start + f.csize);
      if (f.method === 0) return new TextDecoder('utf-8').decode(data);
      if (f.method === 8) return new TextDecoder('utf-8').decode(await inflateRaw(data));
      throw makeErr('compression', 'This workbook uses a compression method that is not supported.');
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
    if (!wb) throw makeErr('notXlsx', 'This does not look like an Excel workbook (no workbook part found).');
    const sheetTags = wb.match(/<sheet\b[^>]*>/g) || [];
    if (!sheetTags.length) throw makeErr('noSheets', 'The workbook has no sheets.');
    const rels = (await get('xl/_rels/workbook.xml.rels')) || '';
    const relTarget = (id) => { const t = (rels.match(/<Relationship\b[^>]*>/g) || []).find((x) => attr(x, 'Id') === id); return t ? attr(t, 'Target') : null; };
    const firstVisible = sheetTags.find((t) => !/state="(hidden|veryHidden)"/.test(t)) || sheetTags[0];
    let target = relTarget(attr(firstVisible, 'r:id')) || 'worksheets/sheet1.xml';
    target = target.replace(/^\//, '').replace(/^xl\//, '');
    const sheetXml = await get('xl/' + target);
    if (!sheetXml) throw makeErr('noSheet', 'Could not find the first sheet inside the workbook.');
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
    if (last - first > 1048576) throw makeErr('sheetLarge', 'The sheet is too large.');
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

  return { analyze, parseCSV, plainSummary, issuesCSV, sampleCSV, clean, logCSV, decodeBuffer, readWorkbook, parseRules, localize, kindLabel, sevLabel, cellText, whyText, MSG, TYPES_HI };
});
