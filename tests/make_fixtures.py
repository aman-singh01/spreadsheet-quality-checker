"""Regenerates tests/fixtures/*.xlsx with openpyxl (a real, independent xlsx writer). Run: python tests/make_fixtures.py"""
import datetime as dt
import openpyxl

# 1) header on row 3 (two empty rows above), Hindi + XML-special text, dates, bool, formula, text numbers, a second sheet
wb = openpyxl.Workbook()
ws = wb.active
ws.title = "Beneficiaries"
ws.append([]); ws.append([])
ws.append(["id", "name", "age", "joined", "amount", "member", "code"])
rows = [
    ("B1", "आशा शर्मा", 34, dt.date(2024, 3, 5), 1200.5, True, "007"),
    ("B2", "Ravi & <Sons>", 250, dt.date(2024, 4, 15), 800, False, "012"),
    ("B3", "Meena", 29, dt.datetime(2024, 5, 1, 14, 30), 0.1 + 0.2, True, "105"),
    ("B4", "Imran", 41, dt.date(2024, 6, 30), "=C7*2", True, "999"),
]
for r in rows: ws.append(r)
for c in ws["D"][3:]: c.number_format = "dd/mm/yyyy"
ws["D6"].number_format = "yyyy-mm-dd hh:mm"
wb.create_sheet("Other").append(["ignored", "sheet"])
wb.save("tests/fixtures/messy.xlsx")

# 2) first sheet hidden: the first VISIBLE sheet must be read
wb = openpyxl.Workbook()
a = wb.active; a.title = "Hidden"; a.append(["secret"]); a.sheet_state = "hidden"
b = wb.create_sheet("Visible"); b.append(["x", "y"]); b.append([1, 2]); b.append([3, 4])
wb.save("tests/fixtures/hidden_first.xlsx")
print("ok")
