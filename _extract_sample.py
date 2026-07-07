import json, re, sys
import openpyxl

wb = openpyxl.load_workbook("pickup_sample.xlsx", read_only=True, data_only=True)
ws = wb[wb.sheetnames[0]]
rows = ws.iter_rows(values_only=True)
header = next(rows)
header = [str(h) if h is not None else "" for h in header]

def find_col(keys):
    for i, h in enumerate(header):
        hl = h.lower()
        for k in keys:
            if k.lower() in hl:
                return i
    return None

zi = find_col(["Consignee Post Code", "收件人邮编", "post_code", "邮编"])
if zi is None:
    print("ZIP column not found. Headers:", header, file=sys.stderr)
    sys.exit(1)

counts = {}
total = 0
for r in rows:
    if zi >= len(r):
        continue
    z = r[zi]
    if z is None:
        continue
    z = str(z).strip()[:5]
    if not re.match(r"^\d{5}$", z):
        continue
    counts[z] = counts.get(z, 0) + 1
    total += 1

json.dump({"counts": counts, "total": total, "zipcol": header[zi]}, open("_sample_counts.json", "w"))
print("zip column:", header[zi])
print("total pieces:", total, "| distinct zips:", len(counts))
