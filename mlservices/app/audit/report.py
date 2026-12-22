"""
report.py - the downloadable Excel AUDIT report (Phase 5, OpenPyXL + Matplotlib).

Sheets: Summary, Findings, Three-way match, Payments, Vendors, Benford, Files & coverage, Charts.
Findings carry the file name and original row numbers, so every flag can be traced to its source.
"""
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
from openpyxl import Workbook
from openpyxl.drawing.image import Image
from openpyxl.styles import Font, PatternFill

from app.analytics.report import BOLD, TITLE, _png, _table, _widths
from app.audit.common import CHECKS

SEVERITY_FILL = {"high": PatternFill("solid", fgColor="FBE3E3"), "medium": PatternFill("solid", fgColor="FDF0DA"),
                 "low": PatternFill("solid", fgColor="E8F5EE")}


def _rows_text(rows):
    return "; ".join(f"{r['file']} row {r['row']}" for r in rows[:12]) + (" …" if len(rows) > 12 else "")


def _charts(result):
    images = []
    summary = result["summary"]
    if summary["by_check"]:
        items = sorted(summary["by_check"].items(), key=lambda kv: kv[1])
        figure, axis = plt.subplots(figsize=(7, 0.35 * len(items) + 1.2))
        colors = [{"high": "#d93a3a", "medium": "#e0930f", "low": "#1fa35f"}[CHECKS[k]["severity"]] for k, _ in items]
        axis.barh([CHECKS[k]["label"] for k, _ in items], [v for _, v in items], color=colors)
        axis.set_title("Findings by check (red = high, amber = medium, green = low)")
        axis.set_xlabel("Findings")
        images.append(_png(figure))
    benford = result["benford"]
    if benford.get("observed_pct"):
        figure, axis = plt.subplots(figsize=(7, 3.2))
        x = np.arange(1, 10)
        axis.bar(x, benford["observed_pct"], color="#1fa35f", label="Invoice amounts")
        axis.plot(x, benford["expected_pct"], color="#13253f", marker="o", label="Benford's law")
        axis.set_xticks(x)
        axis.set_xlabel("First digit")
        axis.set_ylabel("% of amounts")
        axis.set_title(f"Benford's law (n = {benford['n']}, {benford.get('conformity', '')})")
        axis.legend()
        images.append(_png(figure))
    return images


def write_audit_report(path, result):
    summary = result["summary"]
    book = Workbook()

    sheet = book.active
    sheet.title = "Summary"
    sheet["A1"] = "AuditLens AI · Cross-file business audit"
    sheet["A1"].font = TITLE
    sheet["A2"] = f"Audited at {result['audited_at']} · as of {summary['as_of']} · {summary['files']} file(s)"
    rows = [
        ("Findings", summary["findings"]["total"]), ("High severity", summary["findings"]["high"]),
        ("Medium severity", summary["findings"]["medium"]), ("Low severity", summary["findings"]["low"]),
        ("Potential exposure (to be reviewed)", summary["exposure"]), ("Invoiced total", summary["invoiced_total"]),
        ("Paid total", summary["paid_total"]), ("PO lines matched", f"{summary['match']['matched']} of {summary['match']['lines']}"),
        ("Match rate (%)", summary["match"]["match_rate"]), ("Matched on", summary["match"]["level"]),
        ("Vendors in files", summary["vendors"]["total"]), ("Vendors not in vendor list", summary["vendors"]["not_in_list"]),
        ("Checks run", f"{summary['checks_run']} of {summary['checks_total']}"),
    ]
    next_row = _table(sheet, rows, ["Measure", "Value"], start_row=4)
    next_row = _table(sheet, [(k.replace("_", " "), v) for k, v in summary["documents"].items()], ["Documents", "Count"], start_row=next_row)
    next_row = _table(sheet, [(CHECKS[k]["label"], v) for k, v in sorted(summary["exposure_by_check"].items(), key=lambda kv: -kv[1])],
                      ["Exposure by check", "Amount"], start_row=next_row)
    next_row = _table(sheet, [(k.replace("_", " "), v) for k, v in result["options"].items()], ["Option", "Value"], start_row=next_row)
    sheet.cell(row=next_row, column=1, value="Insights").font = BOLD
    for offset, note in enumerate(result["insights"], 1):
        sheet.cell(row=next_row + offset, column=1, value=f"• {note}")
    sheet.cell(row=next_row + len(result["insights"]) + 2, column=1,
               value="Exposure is potential money at risk. It becomes verified savings only after a reviewer confirms it with evidence."
               ).font = Font(italic=True, color="666666")
    _widths(sheet, 70)

    sheet = book.create_sheet("Findings")
    columns = ["ID", "Severity", "Check", "Vendor", "PO", "GRN", "Invoice", "Payment", "Item", "Amount", "Exposure", "Message", "Where (file and row)", "Status"]
    _table(sheet, [(f["id"], f["severity"], f["label"], f["vendor"], f["po"], f["grn"], f["invoice"], f["payment"], f["item"],
                    f["amount"], f["exposure"], f["message"], _rows_text(f["rows"]), f.get("status", "open"))
                   for f in result["findings"]], columns)
    for index, finding in enumerate(result["findings"], start=2):
        sheet.cell(row=index, column=2).fill = SEVERITY_FILL[finding["severity"]]
    sheet.auto_filter.ref = f"A1:N{len(result['findings']) + 1}"
    sheet.freeze_panes = "A2"
    _widths(sheet, 60)

    sheet = book.create_sheet("Three-way match")
    _table(sheet, [(m["po"], m["item"], m["vendor"], m["ordered"], m["received"], m["invoiced"], m["po_price"], m["invoice_price"],
                    m["invoiced_amount"], m["grns"], m["invoices"], m["status"], ", ".join(CHECKS[c]["label"] for c in m["checks"]))
                   for m in result["matches"]],
           ["PO", "Item", "Vendor", "Ordered", "Received", "Invoiced", "PO price", "Invoice price", "Invoiced amount", "GRNs", "Invoices", "Status", "Problems"])
    sheet.freeze_panes = "A2"
    _widths(sheet)

    sheet = book.create_sheet("Payments")
    _table(sheet, [(p["invoice"], p["vendor"], p["invoice_date"], p["due_date"], p["total"], p["paid"], p["outstanding"], p["payments"],
                    p["last_payment"], p["status"]) for p in result["payments"]],
           ["Invoice", "Vendor", "Invoice date", "Due date", "Invoice total", "Paid", "Outstanding", "Payments", "Last payment", "Status"])
    sheet.freeze_panes = "A2"
    _widths(sheet)

    sheet = book.create_sheet("Vendors")
    _table(sheet, [(v["vendor"], {True: "yes", False: "NO"}.get(v["in_vendor_list"], "—"), v["code"], v["status"], v["purchase_orders"],
                    v["ordered_value"], v["invoices"], v["invoiced"], v["paid"], v["findings"], v["high"], v["exposure"],
                    v["deliveries"], v["late_deliveries"], v["on_time_pct"], v["flag_score"], v["flag_level"]) for v in result["vendors"]],
           ["Vendor", "In vendor list", "Code", "Status", "POs", "Ordered value", "Invoices", "Invoiced", "Paid", "Findings", "High",
            "Exposure", "Deliveries", "Late", "On time %", "Flag score", "Flag level"])
    sheet.freeze_panes = "A2"
    _widths(sheet)

    sheet = book.create_sheet("Benford")
    benford = result["benford"]
    sheet["A1"] = benford["verdict"]
    sheet["A1"].font = BOLD
    _table(sheet, [(d, benford["observed"][d - 1], (benford["observed_pct"] or [None] * 9)[d - 1], benford["expected_pct"][d - 1])
                   for d in range(1, 10)], ["First digit", "Count", "Observed %", "Expected % (Benford)"], start_row=3)
    _widths(sheet, 40)

    sheet = book.create_sheet("Files & coverage")
    next_row = _table(sheet, [(f["name"], f["role_label"], f["detected"]["label"], f["rows"], f["rows_used"],
                               ", ".join(m["column"] + " → " + m["label"] for m in f["mapping"] if m["field"]), "; ".join(f["notes"]))
                              for f in result["files"]],
                      ["File", "Used as", "Detected type", "Rows", "Rows used", "Column mapping", "Notes"])
    _table(sheet, [(c["label"], c["severity"], "ran" if c["ran"] else "skipped", c["reason"] or "") for c in result["coverage"]],
           ["Check", "Severity", "Ran?", "Why not"], start_row=next_row)
    _widths(sheet, 80)

    sheet = book.create_sheet("Charts")
    sheet["A1"] = "Charts"
    sheet["A1"].font = TITLE
    row = 3
    for image in _charts(result):
        picture = Image(image)
        sheet.add_image(picture, f"A{row}")
        row += int(picture.height / 20) + 2
    book.save(path)
