# Spreadsheet Data Quality Checker

![The checker on a made-up sample, English, light theme](docs/screenshots/results-en-light.png)

![The same result in Hindi, dark theme](docs/screenshots/results-hi-dark.png)

![On a phone, in Hindi](docs/screenshots/results-phone-hi.png)

*Screenshots use the built-in synthetic sample, not real data.*

A single web page that checks a spreadsheet (Excel `.xlsx` or CSV) and lists, in plain language, what looks wrong: duplicates, gaps, typos, impossible values, inconsistent dates. It can also give you a tidied copy with only the safe fixes applied. It is meant for small organisations (NGOs, schools, clinics, volunteer groups) that run on messy spreadsheets and have no analyst.

**Your data stays on your computer.** The page has no server and makes no network requests: the file is read in the browser, and a Content-Security-Policy in the page blocks any connection. It also works offline once saved.

`docs/index.html` is the whole tool (one file, no dependencies). Open it in a browser, drop in a spreadsheet, read the list. **New to this? Read [GUIDE.md](GUIDE.md)** (or [GUIDE.hi.md](GUIDE.hi.md) in Hindi), a plain-language guide for non-technical users. **Your own rules:** a rules box takes plain-words checks, one per line (`age: between 0 and 100`, `status: one of Active, Closed, Pending`, `id: unique`, `phone: required`, `email: email`, `joined: date`, `name: max length 50`, `pincode: matches ^\d{6}$`, `left: after joined`). Rule breaks are listed as high-priority problems with Excel row numbers, bad rule lines are reported (with a "did you mean" for misspelt column names) and never stop the check. A `matches` pattern is a JavaScript regular expression you write yourself; patterns that repeat a repeated group, such as `(a+)+`, are refused because they can freeze a check, and a check that still runs longer than two minutes is stopped with a message.

The page, every message, the summary and the downloaded problem list and change log are available in English and Hindi (switch at the top right, or open the page with `#hi`; Hindi browsers get Hindi by default). Try `examples/sample_beneficiaries_synthetic.csv`, a made-up table (no real people) with defects planted on purpose. Command line: `node cli.js data.csv --tidy tidied.csv`.

## What it checks

| Severity | Check |
|---|---|
| High (very likely an error) | rows with the wrong number of fields; repeated IDs; exact duplicate rows when the table has a unique ID; text inside a numeric column; impossible values (age outside 0 to 120, percentage outside 0 to 100, negative amounts, out-of-range years, latitude/longitude outside their range); dates that do not exist (31 February), unreadable dates, mixed day-first and month-first dates; columns that are entirely empty; duplicate column names |
| Medium (worth a look) | exact duplicate rows in a table with no unique ID (may be genuine repeats); columns more than 5% blank (a mostly empty column is called out); placeholders used for missing data (N/A, none, "-", unknown); the same value spelled differently by case or punctuation; rare near-copies of a common value that may be typos; invalid emails; phone numbers that are not 10-digit Indian mobiles; placeholder numbers such as 9999999; coordinates of exactly 0; unusually large or small numbers; future dates in "joined" or "birth" columns; ambiguous day/month dates; mixed date styles |
| Low | stray or doubled spaces; blank values under 5%; blank rows; constant columns |
| Info | columns that hold personal data (email, phone, national ID); an ID column whose values repeat in most rows (a grouping key, not a unique ID) |

**Outputs:** a ranked list with the affected spreadsheet rows and what to do about each; a column-by-column table; a summary you can paste into an email; a CSV of every flagged cell; and an optional **tidied copy** with a change log.

**The tidied copy only makes changes that cannot alter meaning:** trim extra spaces and drop blank rows; turn placeholders such as "N/A" into empty cells; use one spelling where values differ only by case or punctuation (the most common one). Removing exact duplicate rows is available but off by default, since repeats can be genuine. Typos, impossible values and odd dates are never auto-fixed. Every change is listed (row, column, was, now, why) and the original file is never touched.

Blank cells are reported but deliberately not counted as "rows with a problem": a column that only applies to some records is not a data error, and counting it made every file look 80 to 100% bad in early testing (below).

## What it cannot do

- It finds **inconsistency, not truth.** It cannot know a person's real age, only that 250 is not an age. Every flag is a hint for a person to judge. Typo suggestions can be wrong (two similar-looking places may both be real); short names are skipped to limit that.
- Excel `.xlsx` and CSV only (not old `.xls`, `.ods`, Google Sheets links). For a workbook, only the first visible sheet is read; merged cells keep their value in the top-left cell and formulas show the last value Excel saved. CSV text is detected as UTF-8, UTF-16 or Excel's Windows-1252 default.
- Phone checks assume 10-digit Indian mobile numbers (landlines and numbers with two entries in one cell are flagged too); ignore them for other countries.
- Rules key off column names in English (age, phone, email, dob, lat, lon). Columns named another way get the general checks only.
- Large files work: checks run in a background worker so the page stays responsive (200,000 rows took about 2 seconds in my test; time grows with the number of cells, roughly 2 seconds per million, so a 50,000-row, 200-column sheet took about 18 seconds). A workbook that unpacks to more than 200 MB is refused, even if its header claims otherwise. Up to about 50 MB; beyond 500,000 rows only the first 500,000 are checked, and the report says so.

## How it was tested

`npm test` (Node 18+, no packages) runs 38 tests, and CI runs them on Node 18, 20 and 22:
- a synthetic table with 15 planted defects: each must be found on the correct row, and nothing else may be flagged at high or medium severity;
- a clean 400-row table of the kind that trips naive checkers (`Ward 1` vs `Ward 2`, `+91` phone numbers, two common similar-looking categories) must raise no high or medium flags;
- CSV parsing edge cases (quotes, embedded line breaks, Windows line endings, BOM, semicolon and tab separators); empty and header-only files; 100,000 rows in a few seconds;
- a workbook saved by real Microsoft Excel (`tests/make_excel_fixture.ps1`: title row above the header, Excel date cells, a formula total and merged note below the table, text-formatted leading zeros) and real `.xlsx` files written by openpyxl: Hindi and XML-special text, dates, booleans, leading-zero codes, a header on row 3 with reported row numbers still matching Excel, a hidden first sheet, and a clear error for non-xlsx input; Windows-1252 and UTF-16 text decoding; the 500,000-row cap;
- the five real-data fixes below, each as a regression test;
- the tidied copy: changes are logged, nothing outside the chosen options changes, and a tidied file re-checks clean without hiding real problems.

### Real public data

I then ran it on four real public files (none are redistributed here; run `node cli.js` on them yourself):

| File | Rows | What it flagged |
|---|---|---|
| Titanic passengers (`datasciencedojo/datasets`) | 891 | Cabin blank in 687 rows, Age in 177; 2 names with stray spaces. Nothing else. |
| India PIN-code gazetteer (`datameet/pincode`) | 11,042 | accuracy blank in 8,865 rows; 150 rows without coordinates. |
| Candidate affidavit details, India 2014 (`datameet/india-election-data`) | 138,674 | 880 repeated rows (medium: no unique ID); 16,326 labels with stray spaces; two values of 99999. ID column recognised as a grouping key. |
| Covid vaccination centres (`datameet/covid-vaccination-centers`) | 42,321 | 11 repeated rows; 74 mobile values that are not 10-digit mobiles (wrong length, landline-like, or two numbers in one cell); 3 placeholders in a contact column; 1,762 names and 1,187 addresses with doubled spaces; the city column 98% blank. |

**The first run on these files was wrong in five ways, and the tool was changed:**
1. It reported 129,631 "duplicate IDs" in the election file, a long table where one candidate ID legitimately spans many rows. Now an ID that repeats in most rows is a note, not an error.
2. It ran a phone check on a "contact" column that holds people's names (7,620 false flags). Phone checks now need the values to look like numbers.
3. It suggested "Kannur" might be a typo of "Kanpur" (two real cities). Typo suggestions now skip short names.
4. It rated columns with over 20% blanks as errors and counted blanks as bad rows, so every file looked 79 to 100% bad. Blanks are now reported separately.
5. It called repeated rows "high" in a table with no unique ID, where repeats can be genuine. That is now "medium" with a note.

Honest limits: the `.xlsx` reader has been tested on files from Microsoft Excel (365/2013 desktop) and openpyxl, not LibreOffice or Google Sheets exports. The page ran correctly in Chromium and Firefox (Excel upload, Windows-1252 CSV, 100,000-row paste through the worker, a script-injection probe); Safari/WebKit is untested. Accessibility: automated axe-core audit with no violations on the start and results states, computed AA colour contrast in light and dark, and keyboard order checked; no real screen reader or user with a disability has tested it. The real-user pilot plan is in [PILOT.md](PILOT.md). The Hindi translation was written by me (an AI) and is tested only mechanically (every message exists in both languages with the same numbers; nothing renders as `undefined`): it needs review by a fluent Hindi reader, and a screen reader in Hindi has not been tried. Also, the four real files above were used to tune the checker, so they are not an independent test, and there is no ground truth for what is really wrong in them: I characterised the flagged phone values by their pattern, not by checking each against its source. More datasets, ideally spreadsheets from small organisations that agree to a check, are the next test. The two files that contain staff names and contact numbers were summarised by counts only.

## Build

```
npm run build   # inlines src/checker.js into docs/index.html and refreshes the sample CSV
npm test
```

`src/checker.js` is the engine (usable from Node: `require('./src/checker.js').analyze(csvText)`, `.clean(csvText, options)`), `src/index.template.html` is the page.

Licence: MIT.
