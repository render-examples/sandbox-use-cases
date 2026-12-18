"""Reads /in/input.csv, sums its "amount" column, and writes the total to /out/result.csv.

Shows the files round-trip: inputs go up to /in/, the runner brings back whatever lands in /out/.
"""

import csv
import os

with open("/in/input.csv", newline="", encoding="utf-8") as f:
    total = sum(float(row["amount"]) for row in csv.DictReader(f))

os.makedirs("/out", exist_ok=True)
with open("/out/result.csv", "w", newline="", encoding="utf-8") as f:
    writer = csv.writer(f, lineterminator="\n")
    writer.writerow(["total"])
    writer.writerow([f"{total:g}"])

print(f"total: {total:g}")
