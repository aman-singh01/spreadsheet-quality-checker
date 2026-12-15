# Writes a messy workbook with real Microsoft Excel (COM), so the reader is tested on Excel's own output.
param([string]$Out)
$x = New-Object -ComObject Excel.Application
$x.Visible = $false; $x.DisplayAlerts = $false
$wb = $x.Workbooks.Add()
$ws = $wb.Worksheets.Item(1); $ws.Name = "Members"
$ws.Cells.Item(1,1).Value2 = "Quarterly list (title row)"
$h = "id","name","age","joined","amount","phone","city","active"
for ($i=0;$i -lt 8;$i++){ $ws.Cells.Item(3,$i+1).Value2 = $h[$i] }
$rows = @(
 @(1,"Asha Verma",34,"2024-03-05",1200.5,"9876543210","Delhi",$true),
 @(2,"Ravi  Kumar",250,"2024-13-02",900,"98765","delhi",$true),
 @(3,("Meena (" + [string][char]0x0939 + [char]0x093F + [char]0x0928 + [char]0x094D + [char]0x0926 + [char]0x0940 + ")"),29,"2024-03-07",1e3,"9123456780","Delhi",$false),
 @(4,"O'Neil & <Co>",41,"2024-04-01",0.1,"9812345678","Mumbai",$true),
 @(4,"O'Neil & <Co>",41,"2024-04-01",0.1,"9812345678","Mumbai",$true))
$r=4
foreach($row in $rows){ for($c=0;$c -lt 8;$c++){ $cell = $ws.Cells.Item($r,$c+1); [void]$cell.GetType().InvokeMember("Value2",[Reflection.BindingFlags]::SetProperty,$null,$cell,@([object]$row[$c])) }; $r++ }
# real Excel date cells + formatted number + formula + merged cell + text-formatted leading zero
$ws.Range("D4").Value2 = 45356; $ws.Range("D4").NumberFormat = "dd-mmm-yyyy"
$ws.Range("D6").Value2 = 45358; $ws.Range("D6").NumberFormat = "dd/mm/yyyy"
$ws.Range("A9").Formula = "=SUM(A4:A8)"
$ws.Range("F6").NumberFormat = "@"; $ws.Range("F6").Value2 = "0098765432"
$ws.Range("A10:C10").Merge(); $ws.Range("A10").Value2 = "merged note"
$ws2 = $wb.Worksheets.Add([Type]::Missing,$ws); $ws2.Name = "Other"; $ws2.Cells.Item(1,1).Value2 = "x"
$wb.SaveAs($Out, 51)  # keep $Out a short path: Excel refuses paths over 218 characters
$wb.Close($false); $x.Quit()
[System.Runtime.InteropServices.Marshal]::ReleaseComObject($x) | Out-Null
