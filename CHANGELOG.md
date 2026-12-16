# Changelog

## 1.2.2
- Robustness: fuzz tests (random and malformed tables, corrupted workbooks, stress sizes), a decompression-bomb guard that stops reading at 200 MB even if the file lies about its size, refusal of regular expressions that can backtrack catastrophically, and a two-minute watchdog that stops a stuck check.
- Fix found by the first GitHub CI run: reading `.xlsx` in the Node engine and command line failed on Node 18 and 20 (no `deflate-raw` in their DecompressionStream); it now falls back to zlib there. Browsers were not affected.
- Phone layout: touch targets of at least 44 px, stacked buttons, language switch above the title on small screens.

## 1.2.1
- New look: warmer palette, serif headings, soft gradient background, severity-coloured finding cards, upload icon, light and dark themes, print styles. Only fonts already on the device are used, so the page still makes no network requests. All text and controls meet WCAG AA contrast.

## 1.2.0
- Your own rules: plain-words checks (ranges, allowed values, unique, required, email, date, length, pattern, date order between columns), in English and Hindi, with Excel row numbers and clear messages for rules that cannot be used.

## 1.1.0
- Hindi interface: page, every finding and fix, the copy-able summary, the downloaded problem list and change log, and a Hindi user guide. Language switch at the top right; `#hi` link; follows the browser language by default. The Hindi is AI-assisted and has not been reviewed by a native reader.
- Engine messages now come from a catalog (`key` + parameters), so more languages can be added in one place.

## 1.0.0
- Reads Excel (.xlsx, first visible sheet, dates as YYYY-MM-DD, row numbers match the sheet) and CSV in UTF-8, UTF-16 or Excel's Windows-1252 default.
- Checks run in a background worker, so large files do not freeze the page; first 500,000 rows are checked and the report says so.
- Tidied copy with change log (trim spaces, placeholders to blanks, unify spellings, optional duplicate removal).
- Coordinate checks; blank cells reported separately from record-level problems.
- Fixes from testing on four real public datasets: long-format ID columns, name-valued "contact" columns, short-name typo suggestions, duplicate-row severity.
- Excel files: skips title rows above the table and up to three one-cell total/note rows below it, and says so. Found by testing on a workbook saved by real Microsoft Excel.
- Accessibility pass (keyboard, screen-reader announcements, AA contrast in light and dark), Content-Security-Policy, command-line runner, CI.

## 0.1.0
- First version: CSV checker with ranked, plain-language findings.
