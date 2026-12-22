"""
make_phase5_audit.py - writes the SYNTHETIC Phase 5 demo files (not real company data).

    python datasets/synthetic/make_phase5_audit.py

Creates datasets/synthetic/phase5_audit/: purchase_orders.csv, goods_receipts.csv, invoices.csv,
payments.csv, inventory.csv, sales.csv. Everything is fixed (no randomness), so the audit
result is the same every time. The planted problems are listed in datasets/synthetic/README.md.
"""
import csv
import os
from datetime import date, timedelta

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "phase5_audit")

ITEMS = {"Steel bolts M8": 12.50, "Safety gloves": 85.00, "Copper wire 2.5mm": 640.00, "Packing tape": 48.00,
         "Welding rods": 310.00, "Corrugated boxes": 22.00, "Hydraulic oil 20L": 4200.00}
TERMS = {"Acme Traders": 30, "Zenith Supplies": 45, "Kaveri Steel": 30, "Nova Packaging": 15, "Orbit Logistics": 30}

# PO number, vendor, item, quantity, order date
ORDERS = [
    (1001, "Acme Traders", "Steel bolts M8", 500, date(2026, 1, 5)),
    (1002, "Zenith Supplies", "Packing tape", 120, date(2026, 1, 6)),
    (1003, "Kaveri Steel", "Copper wire 2.5mm", 40, date(2026, 1, 7)),
    (1004, "Acme Traders", "Safety gloves", 40, date(2026, 1, 8)),
    (1005, "Acme Traders", "Steel bolts M8", 800, date(2026, 1, 9)),
    (1006, "Nova Packaging", "Corrugated boxes", 400, date(2026, 1, 12)),
    (1007, "Kaveri Steel", "Copper wire 2.5mm", 50, date(2026, 1, 13)),
    (1008, "Zenith Supplies", "Corrugated boxes", 250, date(2026, 1, 14)),
    (1009, "Zenith Supplies", "Packing tape", 90, date(2026, 1, 15)),
    (1010, "Zenith Supplies", "Corrugated boxes", 200, date(2026, 1, 16)),
    (1011, "Kaveri Steel", "Welding rods", 60, date(2026, 1, 19)),
    (1012, "Acme Traders", "Steel bolts M8", 600, date(2026, 1, 20)),
    (1013, "Nova Packaging", "Packing tape", 150, date(2026, 1, 21)),
    (1014, "Acme Traders", "Safety gloves", 25, date(2026, 1, 22)),
    (1015, "Kaveri Steel", "Welding rods", 45, date(2026, 2, 2)),
    (1016, "Nova Packaging", "Corrugated boxes", 300, date(2026, 2, 3)),
    (1017, "Zenith Supplies", "Packing tape", 100, date(2026, 2, 4)),
    (1018, "Acme Traders", "Steel bolts M8", 400, date(2026, 2, 5)),
    (1019, "Kaveri Steel", "Copper wire 2.5mm", 30, date(2026, 2, 9)),
    (1020, "Orbit Logistics", "Hydraulic oil 20L", 6, date(2026, 2, 10)),
    (1021, "Acme Traders", "Safety gloves", 30, date(2026, 2, 11)),
    (1022, "Zenith Supplies", "Corrugated boxes", 180, date(2026, 2, 12)),
    (1023, "Kaveri Steel", "Welding rods", 35, date(2026, 2, 16)),
    (1024, "Nova Packaging", "Corrugated boxes", 220, date(2026, 2, 17)),
]
LATE = {1003: 15, 1007: 18, 1011: 16, 1019: 20, 1023: 14}   # Kaveri Steel delivers late (days after order; due is +10)


def d(value):
    return value.isoformat()


def dmy(value):
    return value.strftime("%d/%m/%Y")


def write(name, header, rows):
    with open(os.path.join(OUT, name), "w", newline="", encoding="utf-8") as handle:
        writer = csv.writer(handle)
        writer.writerow(header)
        writer.writerows(rows)


def main():
    os.makedirs(OUT, exist_ok=True)
    po_rows, grn_rows, inv_rows, pay_rows = [], [], [], []
    invoices = {}   # invoice number -> (vendor, total, invoice date)
    grn_no = 3001
    for po, vendor, item, qty, ordered in ORDERS:
        price = ITEMS[item]
        due = ordered + timedelta(days=10)
        po_rows.append([f"PO-{po}", d(ordered), vendor, item, qty, f"{price:.2f}", d(due)])

        received = qty
        if po == 1007:
            received = 45                     # planted: 5 units short, but invoiced in full
        if po == 1010:
            received = 230                    # planted: over-delivery (30 extra units)
        receipt = ordered + timedelta(days=LATE.get(po, 7))
        grn_rows.append([f"GRN-{grn_no}", d(receipt), f"PO-{po}", vendor, item, received, "Main warehouse"])
        grn_no += 1

        number = 2000 + (po - 1000)
        invoiced, inv_price, inv_vendor = qty, price, vendor
        inv_date = receipt + timedelta(days=2)
        if po == 1004:
            inv_price = 92.00                 # planted: price above PO (85.00)
        if po == 1010:
            invoiced = 200                    # billed what was ordered, 30 received units not invoiced
        if po == 1012:
            inv_vendor = "Acme Tradres"       # planted: look-alike vendor bills Acme's PO
        if po == 1015:
            inv_date = date(2026, 1, 28)      # planted: invoice dated before the PO (2026-02-02)
        if po == 1021:
            number = 2005                     # planted: INV-2005 reused by Acme with another date
        gst = round(invoiced * inv_price * 0.18, 2)
        total = round(invoiced * inv_price + gst, 2)
        line = [f"INV-{number}", dmy(inv_date), inv_vendor, f"PO-{po}", item, invoiced, f"{inv_price:.2f}", f"{gst:.2f}", f"{total:.2f}"]
        inv_rows.append(line)
        if po == 1009:
            inv_rows.append(list(line))       # planted: exact duplicate invoice line
        if po == 1016:
            inv_rows.append(["INV-2041", dmy(inv_date), inv_vendor, f"PO-{po}", item, invoiced, f"{inv_price:.2f}", f"{gst:.2f}", f"{total:.2f}"])
            invoices["INV-2041"] = (inv_vendor, total, inv_date)   # planted: same vendor, date and total, new number
        key = f"INV-{number}"
        previous = invoices.get(key)
        invoices[key] = (inv_vendor, total + (previous[1] if previous else 0), min(inv_date, previous[2]) if previous else inv_date)

    # Planted: invoice from an unknown vendor against a PO that does not exist
    inv_rows.append(["INV-2030", dmy(date(2026, 2, 20)), "Shadow Enterprises", "PO-1099", "Steel bolts M8", 300, "12.50", "675.00", "4425.00"])
    invoices["INV-2030"] = ("Shadow Enterprises", 4425.00, date(2026, 2, 20))
    # Planted: goods received against a PO that does not exist
    grn_rows.append(["GRN-3099", d(date(2026, 2, 18)), "PO-1098", "Zenith Supplies", "Packing tape", 20, "Main warehouse"])

    pay_no = 5001
    unpaid = {"INV-2022", "INV-2023", "INV-2024"}            # planted: still unpaid, overdue
    for number, (vendor, total, inv_date) in invoices.items():
        if number in unpaid:
            continue
        terms = TERMS.get(vendor.replace("Tradres", "Traders"), 30)
        paid_on = inv_date + timedelta(days=max(1, terms - 3))
        amount = total
        if number == "INV-2003":
            amount = total + 500              # planted: overpayment of 500
        if number == "INV-2008":
            paid_on = inv_date - timedelta(days=3)   # planted: paid before the invoice date
        if number == "INV-2011":
            paid_on = inv_date + timedelta(days=70)  # planted: paid 40 days late (30-day terms)
        pay_rows.append([f"PAY-{pay_no}", d(paid_on), vendor, number, f"₹{amount:,.2f}", "NEFT"])
        pay_no += 1
        if number == "INV-2006":
            pay_rows.append([f"PAY-{pay_no}", d(paid_on + timedelta(days=6)), vendor, number, f"₹{amount:,.2f}", "NEFT"])
            pay_no += 1                       # planted: the same invoice paid twice
    # Planted: payment for an invoice that does not exist
    pay_rows.append([f"PAY-{pay_no}", d(date(2026, 3, 2)), "Zenith Supplies", "INV-2099", "₹18,500.00", "NEFT"])

    po_header = ["PO Number", "PO Date", "Vendor", "Item", "Qty", "Unit Price", "Due Date"]
    write("purchase_orders.csv", po_header, po_rows)
    write("goods_receipts.csv", ["GRN No", "GRN Date", "PO Number", "Supplier", "Material", "Qty Received", "Warehouse"], grn_rows)
    write("invoices.csv", ["Invoice No", "Invoice Date", "Vendor", "PO Number", "Item", "Qty", "Unit Price", "GST", "Total"], inv_rows)
    write("payments.csv", ["Payment Ref", "Payment Date", "Vendor", "Invoice No", "Amount Paid", "Mode"], pay_rows)
    # Inventory: Hydraulic oil is missing (it was received), Packing tape is negative.
    write("inventory.csv", ["Item", "Category", "Warehouse", "Stock On Hand"], [
        ["Steel bolts M8", "Fasteners", "Main warehouse", 940], ["Safety gloves", "Safety", "Main warehouse", 61],
        ["Copper wire 2.5mm", "Electrical", "Main warehouse", 38], ["Packing tape", "Packaging", "Main warehouse", -12],
        ["Welding rods", "Consumables", "Main warehouse", 52], ["Corrugated boxes", "Packaging", "Main warehouse", 615]])
    # Sales: Safety gloves sold below their 85.00 purchase price; LED panel light is not in inventory.
    write("sales.csv", ["Sale Date", "Customer", "Item", "Qty", "Selling Price", "Amount"], [
        [d(date(2026, 2, 3)), "Metro Builders", "Steel bolts M8", 300, "18.00", "5400.00"],
        [d(date(2026, 2, 6)), "Metro Builders", "Safety gloves", 20, "79.00", "1580.00"],
        [d(date(2026, 2, 9)), "Sunrise Retail", "Packing tape", 80, "65.00", "5200.00"],
        [d(date(2026, 2, 13)), "Sunrise Retail", "Corrugated boxes", 150, "30.00", "4500.00"],
        [d(date(2026, 2, 17)), "Delta Electricals", "Copper wire 2.5mm", 12, "780.00", "9360.00"],
        [d(date(2026, 2, 20)), "Delta Electricals", "LED panel light", 10, "1450.00", "14500.00"],
        [d(date(2026, 2, 24)), "Metro Builders", "Welding rods", 18, "395.00", "7110.00"]])
    print(f"Wrote 6 files to {OUT}")


if __name__ == "__main__":
    main()
