"""
Phase 5 tests: cross-file business audit.

Run:  python -m pytest test_audit.py -v
The demo files in datasets/synthetic/phase5_audit have planted problems (see that folder's README);
these tests check that every one is found, that exposure is counted once, and that the
original files are never changed.
"""
import hashlib
import math
import os
import random

import pytest
from openpyxl import load_workbook

from app.audit.benford import EXPECTED, benford_test
from app.audit.common import doc_key, normalize_options, vendor_key
from app.audit.engine import run_audit

DEMO = os.path.join(os.path.dirname(__file__), "datasets", "synthetic", "phase5_audit")
DEMO_FILES = ["purchase_orders.csv", "goods_receipts.csv", "invoices.csv", "payments.csv", "inventory.csv", "sales.csv"]
VENDORS = [
    {"code": "VEN-0001", "name": "Acme Traders", "status": "active", "paymentTermsDays": 30},
    {"code": "VEN-0002", "name": "Zenith Supplies", "status": "active", "paymentTermsDays": 45},
    {"code": "VEN-0003", "name": "Kaveri Steel", "status": "active", "paymentTermsDays": 30},
    {"code": "VEN-0004", "name": "Nova Packaging", "status": "active", "paymentTermsDays": 15},
    {"code": "VEN-0005", "name": "Orbit Logistics", "status": "blocked", "paymentTermsDays": 30},
]
EXPECTED_CHECKS = {
    "payment_without_invoice": 1, "duplicate_payment": 1, "billed_not_received": 2, "duplicate_invoice": 1, "overpayment": 1,
    "price_above_po": 1, "blocked_vendor": 1, "unknown_vendor": 2, "vendor_mismatch": 1, "invoice_without_po": 1,
    "invoice_before_po": 1, "possible_duplicate": 1, "invoice_number_conflict": 1, "payment_before_invoice": 1, "over_delivery": 1,
    "sold_below_cost": 1, "negative_stock": 1, "receipt_without_po": 1, "late_payment": 2, "overdue_unpaid": 3,
    "received_not_invoiced": 1, "item_not_in_inventory": 2, "late_delivery": 5,
}


def demo_request(names=DEMO_FILES, **extra):
    request = {"files": [{"path": os.path.join(DEMO, name), "name": name, "role": "auto"} for name in names],
               "vendors": VENDORS, "as_of": "2026-06-30"}
    request.update(extra)
    return request


def write_csv(folder, name, text):
    path = os.path.join(folder, name)
    with open(path, "w", encoding="utf-8", newline="") as handle:
        handle.write(text.strip() + "\n")
    return {"path": path, "name": name, "role": "auto"}


def sha256(path):
    with open(path, "rb") as handle:
        return hashlib.sha256(handle.read()).hexdigest()


@pytest.fixture(scope="module")
def demo(tmp_path_factory):
    report = str(tmp_path_factory.mktemp("audit") / "audit.xlsx")
    before = {name: sha256(os.path.join(DEMO, name)) for name in DEMO_FILES}
    result = run_audit(demo_request(report_path=report))
    return result, before, report


# ---------------------------------------------------------------- keys
def test_keys_ignore_case_spacing_zeros_and_legal_suffixes():
    assert doc_key("po-0501 ") == doc_key("PO 501") == "PO501"
    assert doc_key("INV/2026/007") == "INV20267"
    assert doc_key("  ") is None
    assert vendor_key("Acme Traders Pvt. Ltd.") == vendor_key("ACME  TRADERS") == "acme traders"
    assert vendor_key("M/s Kaveri Steel & Co.") == "kaveri steel"


# ---------------------------------------------------------------- the demo files
def test_demo_files_are_recognised_by_type(demo):
    result, _before, _report = demo
    roles = {f["name"]: f["role"] for f in result["files"]}
    assert roles == {"purchase_orders.csv": "purchase_order", "goods_receipts.csv": "goods_receipt", "invoices.csv": "invoice",
                     "payments.csv": "payment", "inventory.csv": "inventory", "sales.csv": "sales"}
    assert result["summary"]["match"]["level"] == "PO + item name"


def test_every_planted_problem_is_found(demo):
    result, _before, _report = demo
    assert result["summary"]["by_check"] == EXPECTED_CHECKS
    assert result["summary"]["findings"] == {"total": 33, "high": 12, "medium": 8, "low": 13}
    messages = " ".join(f["message"] for f in result["findings"])
    for text in ("INV-2099", "INV-2006", "INV-2009", "PO-1007", "PO-1016", "Acme Tradres", "Shadow Enterprises", "Orbit Logistics",
                 "GRN-3099", "Hydraulic oil 20L", "LED panel light"):
        assert text in messages, text
    look_alike = next(f for f in result["findings"] if f["check"] == "unknown_vendor" and f["vendor"] == "Acme Tradres")
    assert look_alike["details"]["look_alike"] == "Acme Traders"


def test_exposure_amounts_are_exact(demo):
    result, _before, _report = demo
    assert result["summary"]["exposure_by_check"] == {
        "payment_without_invoice": 18500.0,      # payment for INV-2099
        "duplicate_payment": 10384.0,            # INV-2006 paid twice: 400 x 22 x 1.18
        "billed_not_received": 9800.0,           # PO-1007: 5 x 640  +  PO-1016: 300 x 22
        "duplicate_invoice": 5097.6,             # INV-2009 copy: 90 x 48 x 1.18
        "overpayment": 500.0,                    # INV-2003
        "price_above_po": 280.0,                 # PO-1004: (92 - 85) x 40
    }
    assert result["summary"]["exposure"] == pytest.approx(44561.6)


def test_three_way_match_and_vendor_summary(demo):
    result, _before, _report = demo
    match = result["summary"]["match"]
    assert (match["lines"], match["matched"], match["exceptions"], match["open"]) == (24, 14, 6, 4)
    row = next(m for m in result["matches"] if m["po"] == "PO-1007")
    assert (row["ordered"], row["received"], row["invoiced"], row["status"]) == (50, 45, 50, "exception")
    vendors = {v["vendor"]: v for v in result["vendors"]}
    assert vendors["Kaveri Steel"]["on_time_pct"] == pytest.approx(16.7)
    assert vendors["Kaveri Steel"]["late_deliveries"] == 5
    assert vendors["Shadow Enterprises"]["in_vendor_list"] is False
    assert vendors["Orbit Logistics"]["status"] == "blocked"


def test_findings_point_to_original_rows(demo):
    result, _before, _report = demo
    duplicate = next(f for f in result["findings"] if f["check"] == "duplicate_invoice")
    assert duplicate["rows"] == [{"file": "invoices.csv", "row": 10}, {"file": "invoices.csv", "row": 11}]
    assert [f["id"] for f in result["findings"][:3]] == ["F0001", "F0002", "F0003"]
    assert all(f["status"] == "open" for f in result["findings"])


def test_report_has_every_sheet_and_originals_are_unchanged(demo):
    result, before, report = demo
    sheets = load_workbook(report, read_only=True).sheetnames
    assert sheets == ["Summary", "Findings", "Three-way match", "Payments", "Vendors", "Benford", "Files & coverage", "Charts"]
    assert result["report_file"]["size"] > 5000
    assert {name: sha256(os.path.join(DEMO, name)) for name in DEMO_FILES} == before


# ---------------------------------------------------------------- options and coverage
def test_price_tolerance_changes_the_result():
    result = run_audit(demo_request(options={"price_tolerance_pct": 10}))
    assert "price_above_po" not in result["summary"]["by_check"]       # 92 vs 85 is +8.2 %


def test_options_are_validated():
    assert normalize_options(None)["price_tolerance_pct"] == 2
    with pytest.raises(ValueError, match="between 0 and 50"):
        normalize_options({"price_tolerance_pct": 80})
    with pytest.raises(ValueError, match="Unknown audit option"):
        normalize_options({"colour": 1})


def test_without_a_vendor_list_the_vendor_checks_are_skipped():
    result = run_audit(demo_request(vendors=[]))
    skipped = {c["check"]: c["reason"] for c in result["coverage"] if not c["ran"]}
    assert "unknown_vendor" in skipped and "vendor list" in skipped["unknown_vendor"]
    assert "unknown_vendor" not in result["summary"]["by_check"]
    assert all(v["in_vendor_list"] is None for v in result["vendors"])


def test_invoices_and_payments_only():
    result = run_audit(demo_request(["invoices.csv", "payments.csv"]))
    assert result["summary"]["match"]["lines"] == 0
    assert result["summary"]["by_check"]["duplicate_payment"] == 1
    assert not next(c for c in result["coverage"] if c["check"] == "price_above_po")["ran"]


# ---------------------------------------------------------------- matching rules on small files
def test_exposure_is_counted_once_when_price_and_quantity_are_both_wrong(tmp_path):
    files = [
        write_csv(tmp_path, "po.csv", "PO Number,Vendor,Item,Qty,Unit Price\nPO-1,Acme,Bolts,10,100"),
        write_csv(tmp_path, "grn.csv", "GRN No,PO Number,Material,Qty Received\nGRN-1,PO-1,Bolts,8"),
        write_csv(tmp_path, "invoices.csv", "Invoice No,Invoice Date,Vendor,PO Number,Item,Qty,Unit Price,Total\nINV-1,2026-01-05,Acme,PO-1,Bolts,10,110,1100"),
    ]
    result = run_audit({"files": files})
    by_check = {f["check"]: f["exposure"] for f in result["findings"] if f["exposure"]}
    assert by_check == {"billed_not_received": 220.0, "price_above_po": 80.0}      # 2 x 110  +  10 x 8
    assert result["summary"]["exposure"] == 1100 - 8 * 100                          # billed - accepted at PO price


def test_whole_po_matching_when_a_file_has_no_item_column(tmp_path):
    files = [
        write_csv(tmp_path, "po.csv", "PO Number,Vendor,Item,Qty,Unit Price\nPO-1,Acme,Bolts,10,5\nPO-1,Acme,Nuts,10,5"),
        write_csv(tmp_path, "grn.csv", "GRN No,PO Number,Qty Received\nGRN-1,PO-1,15"),
        write_csv(tmp_path, "invoices.csv", "Invoice No,Vendor,PO Number,Qty,Unit Price,Total\nINV-1,Acme,PO-1,20,5,100"),
    ]
    result = run_audit({"files": files})
    assert result["summary"]["match"]["level"] == "whole PO"
    assert result["summary"]["by_check"] == {"billed_not_received": 1}
    assert result["summary"]["exposure"] == 25.0


def test_duplicate_invoice_across_two_files(tmp_path):
    header = "Invoice No,Invoice Date,Vendor,PO Number,Item,Qty,Unit Price,Total"
    files = [
        write_csv(tmp_path, "po.csv", "PO Number,Vendor,Item,Qty,Unit Price\nPO-1,Acme,Bolts,10,5\nPO-2,Acme,Bolts,4,5"),
        write_csv(tmp_path, "invoices_jan.csv", f"{header}\nINV-1,2026-01-05,Acme,PO-1,Bolts,10,5,50"),
        write_csv(tmp_path, "invoices_feb.csv", f"{header}\ninv 1,2026-01-05,ACME,PO-1,Bolts,10,5,50\nINV-2,2026-02-05,Acme,PO-2,Bolts,4,5,20"),
    ]
    result = run_audit({"files": files})
    duplicate = next(f for f in result["findings"] if f["check"] == "duplicate_invoice")
    assert "across invoices_feb.csv, invoices_jan.csv" in duplicate["message"]
    assert duplicate["exposure"] == 50.0
    assert "billed_over_ordered" not in result["summary"]["by_check"]      # the copy is not counted twice


def test_clear_errors(tmp_path):
    po = write_csv(tmp_path, "po.csv", "PO Number,Vendor,Item,Qty\nPO-1,Acme,Bolts,10")
    with pytest.raises(ValueError, match="at least one invoice file"):
        run_audit({"files": [po, dict(po)]})
    invoices = write_csv(tmp_path, "invoices.csv", "Invoice No,Vendor,Total\nINV-1,Acme,10")
    with pytest.raises(ValueError, match="nothing to be compared"):
        run_audit({"files": [invoices]})
    general = write_csv(tmp_path, "notes.csv", "Colour,Size\nred,4\nblue,5")
    with pytest.raises(ValueError, match="Could not tell what"):
        run_audit({"files": [invoices, general]})
    with pytest.raises(ValueError, match="no column mapped to Goods receipt|no column mapped to PO number"):
        run_audit({"files": [invoices, {**general, "role": "goods_receipt"}]})


def test_a_saved_column_mapping_is_used(tmp_path):
    po = write_csv(tmp_path, "po.csv", "Ref,Vendor,Item,Qty,Unit Price\nPO-1,Acme,Bolts,10,5")
    invoices = write_csv(tmp_path, "invoices.csv", "Invoice No,Vendor,Order,Item,Qty,Unit Price,Total\nINV-1,Acme,PO-1,Bolts,10,6,60")
    po["mapping"] = {"Ref": "po_number"}
    invoices["mapping"] = {"Order": "po_number"}
    result = run_audit({"files": [{**po, "role": "purchase_order"}, invoices]})
    assert result["summary"]["by_check"] == {"price_above_po": 1}


# ---------------------------------------------------------------- Benford's law
def test_benford_on_benford_like_and_uniform_data():
    rng = random.Random(7)
    natural = [10 ** rng.uniform(1, 6) for _ in range(3000)]
    result = benford_test(natural)
    assert result["status"] == "ok" and result["conformity"] in ("close conformity", "acceptable conformity")
    observed = [result["observed"][d - 1] / result["n"] for d in range(1, 10)]
    assert result["mad"] == pytest.approx(sum(abs(o - e) for o, e in zip(observed, EXPECTED)) / 9, abs=1e-5)

    uniform = [rng.randint(1, 9) * 100 + rng.random() for _ in range(900)]
    assert benford_test(uniform)["conformity"] == "nonconformity"
    assert benford_test([120, 340])["status"] == "too_few"
    assert math.isclose(sum(benford_test(natural)["expected_pct"]), 100, abs_tol=0.05)
