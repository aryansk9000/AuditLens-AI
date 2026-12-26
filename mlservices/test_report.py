"""
Phase 9 tests: the management report (PDF and Excel). Nothing is trained or scored here.

Run:  python -m pytest test_report.py -v
"""
import copy
import json
import os
import re
import subprocess
import sys

import pytest
from openpyxl import load_workbook

from app.reporting.management import build, cut, pct, short_cash

HERE = os.path.dirname(os.path.abspath(__file__))
NAMES = re.compile(r"random forest|xgboost|isolation forest|autoencoder|logistic regression|tensorflow|neural", re.I)


def overview():
    vendors = ["Acme Traders", "श्री गणेश ट्रेडर्स", "=HYPERLINK(\"http://x\")", "$pecial $upplies", "A very long vendor name that does not fit in one line of the table at all"]
    check = {"key": "k", "label": "Price above PO", "severity": "high", "count": 7, "closed": 1, "exposure": 900.0}
    finding = {"id": "F0001", "label": "Price above PO", "severity": "high", "status": "open", "message": "Unit price 120 is 20% above the PO price. " * 8,
               "vendor": vendors[2], "reference": "INV-1", "exposure": 900.0}
    line = {"rank": 1, "score": 0.999, "vendor": vendors[1], "invoice": "INV-9", "item": "Paper", "date": "2026-06-01", "amount": 1234.5, "row": 10,
            "reasons": ["The price is far above this vendor's usual price.", "The invoice number was used before."]}
    file = {"id": "1", "name": "=cmd.csv", "at": "2026-12-01T00:00:00.000Z", "before": 71.5, "after": 98.0, "grade": "Good", "rowHealth": 88.0, "rows": 100, "serious": 1, "analyses": 1}
    return {
        "generatedAt": "2026-12-25T10:00:00.000Z", "period": {"key": "90d", "label": "Last 90 days", "from": "2026-09-26T10:00:00.000Z", "to": "2026-12-25T10:00:00.000Z"},
        "company": {"name": "Demo & Sons", "currency": "INR"}, "library": {"files": 3, "rows": 300, "added": 3, "invalid": 0}, "hasData": True,
        "quality": {"files": 1, "analyses": 1, "averageBefore": 71.5, "averageAfter": 98.0, "serious": 1, "list": [file]},
        "audit": {"count": 1, "id": "1", "at": "2026-12-20T00:00:00.000Z", "by": "Asha", "asOf": None, "files": ["a.csv", "b.csv"], "findings": {"total": 7, "high": 7, "medium": 0, "low": 0},
                  "matchRate": 50.0, "invoiced": 5000.0, "review": {"open": 6, "confirmed": 0, "dismissed": 1, "resolved": 0}, "exposure": 1000.0, "openExposure": 900.0, "openHigh": 6,
                  "byCheck": [check], "largest": [dict(finding, id=f"F{n:04d}") for n in range(1, 26)], "history": [{"id": "1", "at": "2026-12-20T00:00:00.000Z", "findings": 7, "exposure": 1000.0, "saved": None}]},
        "savings": {"amount": 0, "audits": 0},
        "risk": {"id": "1", "at": "2026-12-21T00:00:00.000Z", "by": "Asha", "task": "overall", "label": "Overall risk", "file": "june.csv", "span": None, "rows": 100, "bands": {"high": 30, "medium": 5, "low": 65},
                 "amount": 2290000.0, "expected": 28.4, "allAgree": 3, "newKinds": 0, "engineTrainedAt": None, "complete": True,
                 "vendors": [{"vendor": name, "lines": 5 - n, "amount": 10.0} for n, name in enumerate(vendors)], "top": [dict(line, rank=n) for n in range(1, 26)]},
        "vendors": {"registered": 1, "onHold": 0, "flagged": 5, "scoredAt": None, "list": [{"vendor": name, "code": None, "status": None, "highLines": 5 - n, "amount": 10.0, "highFindings": 1,
                    "exposure": 5.0, "risk": 0.5 if n else None, "band": "medium" if n else None, "checks": 2} for n, name in enumerate(vendors)]},
        "messages": [{"level": "high", "text": "6 findings are open. " * 12, "href": None}, {"level": "low", "text": "Fine.", "href": None}],
    }


def run(tmp_path, data, **extra):
    paths = {"pdf_path": str(tmp_path / "r.pdf"), "xlsx_path": str(tmp_path / "r.xlsx")}
    return build({"overview": data, "title": "Board pack", "author": "Asha", **paths, **extra}), paths


def test_full_report(tmp_path):
    result, paths = run(tmp_path, overview())
    pdf = open(paths["pdf_path"], "rb").read()
    assert pdf.startswith(b"%PDF") and pdf.rstrip().endswith(b"%%EOF")
    assert 3 <= result["pages"] <= 7 and len(re.findall(rb"/Type /Page\b", pdf)) == result["pages"]
    assert result["sheets"] == ["Summary", "Audit findings", "Audit history", "Risky invoice lines", "Vendors to watch", "Data quality"]
    book = load_workbook(paths["xlsx_path"])
    values = {row[0].value: row[1].value for row in book["Summary"].iter_rows(min_row=5, max_row=17)}
    assert values["Audit findings (latest audit)"] == 7 and values["Potential exposure still open (INR)"] == 900
    assert values["High-risk lines"] == 30 and values["Verified savings (INR)"] == 0
    assert book["Risky invoice lines"].max_row == 27 and len(book["Vendors to watch"]._charts) == 1


def test_text_from_files_never_becomes_a_formula(tmp_path):
    _, paths = run(tmp_path, overview())
    book = load_workbook(paths["xlsx_path"])
    cells = [cell for sheet in book for row in sheet.iter_rows() for cell in row]
    assert any(str(cell.value).startswith("=HYPERLINK") for cell in cells)
    assert not [cell.coordinate for cell in cells if cell.data_type == "f"]


def test_no_model_names(tmp_path):
    _, paths = run(tmp_path, overview())
    text = " ".join(str(cell.value) for sheet in load_workbook(paths["xlsx_path"]) for row in sheet.iter_rows() for cell in row)
    assert not NAMES.search(text)
    assert not NAMES.search(open(os.path.join(HERE, "app", "reporting", "management.py"), encoding="utf-8").read())


@pytest.mark.parametrize("missing", ["quality", "audit", "risk"])
def test_missing_parts_are_left_out(tmp_path, missing):
    data = overview()
    data[missing] = None
    result, _ = run(tmp_path, data)
    assert result["pages"] >= 2
    assert {"quality": "Data quality", "audit": "Audit findings", "risk": "Risky invoice lines"}[missing] not in result["sheets"]


def test_audit_without_findings_and_risk_without_high_lines(tmp_path):
    data = overview()
    data["audit"].update(byCheck=[], largest=[], findings={"total": 0, "high": 0, "medium": 0, "low": 0})
    data["risk"].update(vendors=[], top=[])
    data["vendors"].update(flagged=0, list=[])
    data["messages"] = []
    result, _ = run(tmp_path, data)
    assert "Vendors to watch" not in result["sheets"]


def test_nothing_to_report_and_the_program_node_calls(tmp_path):
    data = overview()
    empty = copy.deepcopy(data)
    empty["hasData"] = False
    with pytest.raises(ValueError, match="nothing to report"):
        run(tmp_path, empty)
    request = {"overview": data, "title": "Año", "author": "Asha", "pdf_path": str(tmp_path / "n.pdf"), "xlsx_path": str(tmp_path / "n.xlsx")}
    done = subprocess.run([sys.executable, "build_report.py"], input=json.dumps(request, ensure_ascii=False).encode("utf-8"), capture_output=True, cwd=HERE)
    assert done.returncode == 0, done.stderr.decode()
    assert json.loads(done.stdout.decode("utf-8").strip().splitlines()[-1])["ok"] is True
    bad = subprocess.run([sys.executable, "build_report.py"], input=json.dumps({"overview": empty, "pdf_path": "x", "xlsx_path": "y"}).encode(), capture_output=True, cwd=HERE)
    assert bad.returncode == 1 and json.loads(bad.stdout)["ok"] is False


def test_number_formats():
    assert [pct(0.9999), pct(0.5), pct(0)] == ["99%+", "50.0%", "0.0%"]
    assert [short_cash(v, "INR") for v in (None, 0, 9999, 44561.6, 2290000, 3.2e9)] == ["–", "INR 0", "INR 9,999", "INR 44.6K", "INR 2.29M", "INR 3.20B"]
    assert cut("a  b", 9) == "a b" and cut("abcdefgh", 5) == "abcd…"
