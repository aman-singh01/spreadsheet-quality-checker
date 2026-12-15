# How to use the spreadsheet data-quality checker

For anyone who keeps lists in a spreadsheet: beneficiaries, students, patients, donors, inventory, survey answers. No technical knowledge needed.

## In three steps

1. **Open the page** (or open `docs/index.html` from this project in your browser; it also works with the internet switched off).
2. **Drop your file on the box.** Excel (`.xlsx`) and CSV both work. For an Excel workbook, the first sheet is checked.
3. **Read the list from the top.** Red "high" items are very likely mistakes. Amber "worth a look" items need a person to decide. Grey items are tidy-ups.

Each item shows the exact spreadsheet rows, so you can jump to them. Row numbers match what you see in Excel.

## Is my data safe?

Your file is read inside your own browser and is never uploaded. You can check this yourself: switch off your internet and use the page (it still works), or open your browser's developer tools, look at the Network tab and see that nothing is sent. The page also tells the browser to refuse any connection.

Still, keep spreadsheets with personal details (names with phone numbers, ID numbers, health information) on trusted computers, and do not email them around. The checker will remind you when a column looks like contact details or an ID number.

## What the labels mean

| You see | What it means | What to do |
|---|---|---|
| **impossible value** | For example an age of 250 or a date of 31 February | Find the real value in your records and correct it |
| **duplicate ID / duplicate rows** | The same person or record appears twice | Decide if it is double entry (remove one) or a genuine repeat |
| **text in a number column** | A word sits among numbers, such as "forty" under Age | Correct it; one word can break totals and averages |
| **same value written differently** | "Delhi", "delhi" and "Delhi " count as three places in filters and pivot tables | Pick one spelling (the tidied copy can do this for you) |
| **possible typo** | A rare spelling very close to a common one, such as "Ghazibad" next to "Ghaziabad" | Check it; it might be a typo, or a different real place |
| **placeholder for missing** | "N/A", "none", "-" typed where the cell should be empty | Leave the cell empty instead (the tidied copy can do this) |
| **blank values** | Empty cells. A mostly-empty column may only apply to some records, which can be fine | Fill in what you can; decide what blank means |
| **phone number looks wrong** | Not a 10-digit mobile (a digit missing, a landline, or two numbers in one cell) | Check against the source |
| **ambiguous dates** | 03/04/2024 could be 3 April or 4 March | Write dates as 2024-04-03 so nobody has to guess |

## Your own rules (optional)

The built-in checks cannot know your rules, such as "age must be 18 to 60" or "status must be Active, Closed or Pending". Open **Add your own rules**, press **Insert examples**, edit them, and press **Check again with these rules**. One rule per line:

```
age: between 0 and 100
status: one of Active, Closed, Pending
id: unique
phone: required
left: after joined
```

The box lists all the wording you can use. Anything that breaks a rule appears as a high-priority problem with its spreadsheet rows. If a rule line is misspelt or names a column that does not exist, you are told which line and what it might mean.

## The tidied copy

Under the summary you can download a cleaned copy and a **change log**. The tidied copy only does things that cannot change meaning (trimming extra spaces, turning "N/A" into an empty cell, using one spelling where only the capital letters or punctuation differed). It never touches your original, and it never "fixes" an age or a date for you. Open the change log (row, column, was, now, why) to review every change.

## Common questions

**It flagged something that is fine.** That happens: the checker sees inconsistency, not truth. It cannot know that a "Ward 12" exists or that a donation really was 9,999,999. Treat each flag as a question to answer, and please report wrong flags (the project's issue page; use a made-up example, never real data).

**My Hindi or accented letters look wrong.** Save as "CSV UTF-8" (Excel: File, Save As, choose "CSV UTF-8"), or use the `.xlsx` file directly. The page tells you if it had to guess the encoding.

**My title or notes are above the column names.** For Excel files the checker skips title rows above the table and total/note rows (up to three one-cell rows) below it, and tells you it did. Row numbers still match your sheet. For CSV files, the first row must be the column names.

**Google Sheets.** Use File, Download, Microsoft Excel (.xlsx) or CSV, then drop that file here.

**Only the first sheet is checked.** Move the sheet you want to the front, or save it on its own.

**Merged cells, formulas.** Merged cells are read as one value in the top-left cell. Formulas are read as the last value Excel saved.

**Very large files.** Up to about 50 MB works. Beyond 500,000 rows only the first 500,000 are checked, and the report says so.

**Other countries.** Everything works except the phone check, which assumes 10-digit Indian mobile numbers; ignore that flag elsewhere.
