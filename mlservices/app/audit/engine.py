"""
engine.py - the Phase 5 cross-file business audit, start to finish.

  load every file (Phase 4 schema + column mapping, user corrections win)
  -> group the files by role (POs, GRNs, invoices, payments, inventory, sales)
  -> duplicate invoices -> three-way match -> payments -> vendor list -> inventory and sales
  -> Benford's law on invoice amounts -> vendor summary -> summary, coverage, insights
  -> Excel audit report
Every finding says WHERE to look (file + original row number) and, when money may be lost,
how much ("exposure"). Exposure is potential, not proven: a person reviews each finding.
"""
import time
from collections import Counter
from datetime import date, datetime

import pandas as pd

from app.audit.benford import benford_test
from app.audit.common import amt, CHECKS, GROUPS, LIMITS, ROLES, Findings, money, normalize_options
from app.audit.loader import load_document
from app.audit.matching import _item_level, add_item_key, find_duplicates, three_way_match
from app.audit.payments import check_payments
from app.audit.stock import check_stock
from app.audit.vendors import check_vendors, vendor_summary

AUDIT_VERSION = 5


def _has(frame, column):
    return frame is not None and column in frame and frame[column].notna().any()


def coverage(frames, has_vendor_list):
    """Which checks could run with the files given, and why the others could not."""
    po, grn, inv, pay = (frames.get(k) for k in ("purchase_order", "goods_receipt", "invoice", "payment"))
    stock, sales = frames.get("inventory"), frames.get("sales")
    need = {
        "price_above_po": (po is not None and inv is not None and _has(po, "price"), "needs purchase orders with a unit price and invoices"),
        "billed_not_received": (grn is not None and inv is not None, "needs goods receipts and invoices"),
        "billed_over_ordered": (po is not None and inv is not None and grn is None,
                                "used only when there is no goods receipt file" if grn is not None else "needs purchase orders and invoices"),
        "invoice_without_po": (po is not None and inv is not None, "needs purchase orders and invoices"),
        "vendor_mismatch": (po is not None and inv is not None and _has(po, "vendor_key") and _has(inv, "vendor_key"),
                            "needs a vendor column in both purchase orders and invoices"),
        "receipt_without_po": (po is not None and grn is not None, "needs purchase orders and goods receipts"),
        "over_delivery": (po is not None and grn is not None, "needs purchase orders and goods receipts"),
        "received_not_invoiced": (grn is not None and inv is not None, "needs goods receipts and invoices"),
        "duplicate_invoice": (inv is not None, "needs invoices"),
        "invoice_number_conflict": (inv is not None, "needs invoices"),
        "possible_duplicate": (_has(inv, "date") and _has(inv, "vendor_key"), "needs invoices with a vendor and an invoice date"),
        "payment_without_invoice": (pay is not None and inv is not None, "needs payments and invoices"),
        "duplicate_payment": (pay is not None and inv is not None, "needs payments and invoices"),
        "overpayment": (pay is not None and inv is not None, "needs payments and invoices"),
        "payment_vendor_mismatch": (_has(pay, "vendor_key") and _has(inv, "vendor_key"), "needs a vendor column in payments and invoices"),
        "payment_before_invoice": (_has(pay, "date") and _has(inv, "date"), "needs payment dates and invoice dates"),
        "late_payment": (_has(pay, "date") and (_has(inv, "date") or _has(inv, "due_date")), "needs payment dates and invoice or due dates"),
        "overdue_unpaid": (pay is not None and (_has(inv, "date") or _has(inv, "due_date")), "needs payments and invoice or due dates"),
        "unknown_vendor": (has_vendor_list, "your vendor list (Vendors page) is empty"),
        "blocked_vendor": (has_vendor_list, "your vendor list (Vendors page) is empty"),
        "invoice_before_po": (_has(po, "date") and _has(inv, "date"), "needs PO dates and invoice dates"),
        "receipt_before_po": (_has(po, "date") and _has(grn, "date"), "needs PO dates and receipt dates"),
        "late_delivery": (_has(po, "due_date") and _has(grn, "date"), "needs a due / expected delivery date on the POs and receipt dates"),
        "negative_stock": (stock is not None, "needs an inventory file"),
        "item_not_in_inventory": (stock is not None and (grn is not None or sales is not None), "needs inventory plus goods receipts or sales"),
        "sold_below_cost": (sales is not None and (po is not None or inv is not None), "needs sales plus purchase orders or invoices"),
    }
    return [{"check": key, "label": CHECKS[key]["label"], "group": CHECKS[key]["group"], "severity": CHECKS[key]["severity"],
             "ran": bool(ok), "reason": None if ok else why} for key, (ok, why) in need.items()]


def build_insights(summary, findings, vendors, benford, coverage_list):
    notes = []
    s = summary
    notes.append(f"{s['findings']['total']} finding(s) across {s['files']} file(s): {s['findings']['high']} high, "
                 f"{s['findings']['medium']} medium and {s['findings']['low']} low severity.")
    if s["exposure"]:
        top = max(s["exposure_by_check"].items(), key=lambda kv: kv[1])
        notes.append(f"Potential exposure is {amt(s['exposure'])}, mostly from \"{CHECKS[top[0]]['label']}\" ({amt(top[1])}). "
                     "It becomes savings only after a reviewer confirms it.")
    if s["match"]["lines"]:
        notes.append(f"{s['match']['matched']} of {s['match']['lines']} PO lines ({s['match']['match_rate']}%) match cleanly across "
                     f"{' · '.join(s['match']['documents'])}.")
    for item in [f for f in findings if f["severity"] == "high"][:3]:
        notes.append(item["message"])
    flagged = [v for v in vendors if v["flag_level"] == "high"]
    if flagged:
        notes.append(f"Vendor{'s' if len(flagged) > 1 else ''} with the most red flags: "
                     + ", ".join(f"{v['vendor']} ({v['findings']} findings, flag score {v['flag_score']})" for v in flagged[:3]) + ".")
    late = [v for v in vendors if v["on_time_pct"] is not None and v["on_time_pct"] < 80]
    if late:
        worst = min(late, key=lambda v: v["on_time_pct"])
        notes.append(f"{worst['vendor']} delivered on time only {worst['on_time_pct']}% of the time ({worst['late_deliveries']} late of {worst['deliveries']}).")
    notes.append(benford["verdict"])
    skipped = [c for c in coverage_list if not c["ran"]]
    if skipped:
        notes.append(f"{len(skipped)} of {len(coverage_list)} checks could not run with these files (see Files & coverage).")
    return notes[:10]


def run_audit(request, today=None):
    """request = {"files": [{path, name, role, mapping, dataset_id}], "vendors": [...], "options": {...},
                  "as_of": "YYYY-MM-DD" | None, "report_path": "..." | None}"""
    started = time.perf_counter()
    options = normalize_options(request.get("options"))
    specs = request.get("files") or []
    if not specs:
        raise ValueError("Choose at least two files to audit.")
    if len(specs) > LIMITS["max_files"]:
        raise ValueError(f"Choose at most {LIMITS['max_files']} files for one audit.")
    as_of = pd.Timestamp(request.get("as_of") or today or date.today()).normalize()

    documents = [load_document(spec) for spec in specs]
    frames = {}
    for document in documents:
        frame = document["frame"]
        frames[document["role"]] = frame if document["role"] not in frames else pd.concat([frames[document["role"]], frame], ignore_index=True)
    if "invoice" not in frames:
        raise ValueError("Include at least one invoice file: the audit checks invoices against orders, receipts and payments.")
    if not {"purchase_order", "goods_receipt", "payment"} & set(frames):
        raise ValueError("Add purchase orders, goods receipts or payments as well: one invoice file has nothing to be compared with.")

    po, grn, inv, pay = (frames.get(k) for k in ("purchase_order", "goods_receipt", "invoice", "payment"))
    level = _item_level([po, grn, inv])
    add_item_key([po, grn, inv], level)

    findings = Findings()
    find_duplicates(inv, findings)
    links, terms = check_vendors(frames, request.get("vendors") or [], findings)
    matches, deliveries = three_way_match(po, grn, inv, options, findings) if (po is not None or grn is not None) else ([], [])
    payments = check_payments(inv, pay, terms, options, as_of, findings) if pay is not None else []
    check_stock(frames.get("inventory"), grn, frames.get("sales"), po, inv, findings)
    benford = benford_test(inv.loc[~inv["is_copy"] & (inv["total"] > 0), "total"].tolist())

    items = findings.finish()
    vendors = vendor_summary(frames, links, items, deliveries)
    cover = coverage(frames, bool(request.get("vendors")))

    severity = Counter(item["severity"] for item in items)
    by_check = Counter(item["check"] for item in items)
    exposure_by_check = {}
    for item in items:
        if item["exposure"]:
            exposure_by_check[item["check"]] = round(exposure_by_check.get(item["check"], 0) + item["exposure"], 2)
    matched = sum(1 for m in matches if m["status"] == "matched")
    live_inv = inv[~inv["is_copy"]]
    summary = {
        "files": len(documents),
        "documents": {
            "purchase_orders": int(po["po_key"].nunique()) if po is not None else 0,
            "goods_receipts": int(grn["grn"].nunique() or len(grn)) if grn is not None else 0,
            "invoices": int(live_inv["invoice_key"].nunique()),
            "payments": int(len(pay)) if pay is not None else 0,
            "inventory_items": int(len(frames["inventory"])) if "inventory" in frames else 0,
            "sales_lines": int(len(frames["sales"])) if "sales" in frames else 0,
        },
        "invoice_lines": int(len(inv)),
        "invoiced_total": money(live_inv["total"].sum()),
        "paid_total": money(pay["paid"].sum()) if pay is not None else None,
        "findings": {"total": len(items), "high": severity.get("high", 0), "medium": severity.get("medium", 0), "low": severity.get("low", 0)},
        "by_check": dict(by_check),
        "by_group": dict(Counter(item["group"] for item in items)),
        "exposure": money(sum(item["exposure"] or 0 for item in items)),
        "exposure_by_check": exposure_by_check,
        "match": {
            "level": {"item_code_key": "PO + item code", "item_name_key": "PO + item name"}.get(level, "whole PO"),
            "documents": [ROLES[r]["short"] for r in ("purchase_order", "goods_receipt", "invoice") if r in frames],
            "lines": len(matches), "matched": matched,
            "exceptions": sum(1 for m in matches if m["status"] == "exception"),
            "open": sum(1 for m in matches if m["status"] == "open"),
            "match_rate": round(100 * matched / len(matches), 1) if matches else None,
        },
        "vendors": {"total": len(vendors), "flagged": sum(1 for v in vendors if v["findings"]),
                    "not_in_list": sum(1 for v in vendors if v["in_vendor_list"] is False)},
        "checks_run": sum(1 for c in cover if c["ran"]), "checks_total": len(cover),
        "vendor_list_size": len(request.get("vendors") or []),
        "as_of": as_of.date().isoformat(),
    }

    limit = LIMITS["max_findings"]
    result = {
        "ok": True, "audit_version": AUDIT_VERSION, "audited_at": datetime.now().isoformat(timespec="seconds"),
        "options": options, "summary": summary,
        "files": [{k: v for k, v in d.items() if k != "frame"} for d in documents],
        "coverage": cover,
        "groups": [{"key": k, "label": g["label"]} for k, g in GROUPS.items()],
        "findings": items[:limit], "findings_truncated": len(items) > limit,
        "matches": matches[:LIMITS["max_rows_listed"]], "payments": payments[:LIMITS["max_rows_listed"]],
        "vendors": vendors, "benford": benford,
    }
    result["insights"] = build_insights(summary, items, vendors, benford, cover)

    if request.get("report_path"):
        from app.audit.report import write_audit_report
        write_audit_report(request["report_path"], result)
        import os
        result["report_file"] = {"path": request["report_path"], "size": os.path.getsize(request["report_path"])}
    result["timing_ms"] = round((time.perf_counter() - started) * 1000)
    return result
