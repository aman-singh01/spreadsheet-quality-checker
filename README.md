# Spreadsheet data-quality checker

A single web page that checks a CSV spreadsheet and lists, in plain language, what looks wrong: duplicates, gaps, typos, impossible values, inconsistent dates. It is meant for small organisations (NGOs, schools, clinics, volunteer groups) that run on messy spreadsheets and have no analyst.

**Your data stays on your computer.** The page has no server and makes no network requests: the file is read in the browser, and a Content-Security-Policy in the page blocks any connection. It also works offline once saved.

`docs/index.html` is the whole tool (one file, no dependencies). Open it in a browser, drop in a CSV, read the list. Try `examples/sample_beneficiaries_synthetic.csv`, a made-up table (no real people) with defects planted on purpose.

## What it checks

| Severity | Check |
|---|---|
| High (very likely an error) | rows with the wrong number of fields; exact duplicate rows; repeated IDs; text inside a numeric column; impossible values (age outside 0 to 120, percentage outside 0 to 100, negative amounts, out-of-range years); dates that do not exist (31 February), unreadable dates, mixed day-first and month-first dates; empty columns, columns with over 20% blanks; duplicate column names |
| Medium (worth a look) | placeholders used for missing data (N/A, none, "-", unknown); the same value spelled differently by case or punctuation; rare near-copies of a common value that may be typos; invalid emails; phone numbers that are not 10-digit Indian mobiles; placeholder numbers such as 9999999; unusually large or small numbers; future dates in "joined" or "birth" columns; ambiguous day/month dates; mixed date styles |
| Low | stray or doubled spaces; blank values under 5%; blank rows; constant columns |
| Info | columns that hold personal data (email, phone, national ID), with a reminder to keep the file private |

Outputs: a ranked list with the affected spreadsheet rows and what to do about each, a column-by-column table, a summary you can paste into an email, and a CSV of every flagged cell.

## What it cannot do

- It finds **inconsistency, not truth.** It cannot know a person's real age, only that 250 is not an age. Every flag is a hint for a person to judge. Typo suggestions can be wrong (two similar-looking places may both be real).
- CSV only (Excel: File, Save As, "CSV UTF-8"). It reads the file as text; it does not change it.
- Phone checks assume 10-digit Indian mobile numbers; ignore them for other countries.
- Rules key off column names in English (age, phone, email, dob). Columns named another way get the general checks only.
- Large files (about 50 MB, 100,000+ rows) work but take a few seconds.

## How it was tested

`npm test` (Node 18+, no packages) runs 11 tests:
- a synthetic table with 15 planted defects: each must be found on the correct row, and nothing else may be flagged at high or medium severity;
- a clean 400-row table of the kind that trips naive checkers (`Ward 1` vs `Ward 2`, `+91` phone numbers, two common similar-looking categories) must raise no high or medium flags;
- CSV parsing edge cases (quotes, embedded line breaks, Windows line endings, BOM, semicolon and tab separators);
- empty and header-only files; 100,000 rows in a few seconds.

Honest limit: the planted-defect tests prove the checks work as designed, not that they catch what real spreadsheets contain. Real-world validation on public datasets is the next step.

## Build

```
npm run build   # inlines src/checker.js into docs/index.html and refreshes the sample CSV
npm test
```

`src/checker.js` is the engine (usable from Node too: `require('./src/checker.js').analyze(csvText)`), `src/index.template.html` is the page.

Licence: MIT.
