"""
Phase 4 tests: schema detection, column mapping, profiling, missing values, duplicates,
descriptive statistics, quality scoring, cleaning, and the analyze_dataset.py contract.

Run:  python -m pytest test_analytics.py -v
"""
import hashlib
import json
import math
import os
import subprocess
import sys

import numpy as np
import pandas as pd
import pytest
from openpyxl import load_workbook
from scipy import stats

from app.analytics.cleaning import clean, normalize_options
from app.analytics.common import SOURCE_ROW
from app.analytics.descriptive import describe
from app.analytics.mapping import map_columns
from app.analytics.pipeline import analyze_file
from app.analytics.profiling import analyze_duplicates, analyze_missing
from app.analytics.quality import score_quality
from app.analytics.schema import detect_schema

HERE = os.path.dirname(os.path.abspath(__file__))
MESSY = os.path.join(HERE, "datasets", "synthetic", "phase4_messy_invoices.csv")
TODAY = "2026-12-20"


def frame(columns):
    df = pd.DataFrame(columns)
    df.insert(0, SOURCE_ROW, range(2, len(df) + 2))
    return df


def analyse(df, name="data.csv"):
    schema, typed = detect_schema(df)
    mapping = map_columns(schema, file_name=name)
    missing = analyze_missing(df, schema)
    duplicates = analyze_duplicates(df, typed, schema, mapping)
    quality = score_quality(df, typed, schema, mapping, missing, duplicates, TODAY)
    return schema, typed, mapping, missing, duplicates, quality


def by_name(schema):
    return {column["name"]: column for column in schema}


# ------------------------------------------------------------------ schema
def test_schema_detects_types_and_counts_invalid_cells():
    df = frame({
        "invoice_no": ["INV-1", "INV-2", "INV-3", "INV-4", "INV-5"],
        "amount": ["₹1,200.50", "300", "(50)", "1,000", "abc"],
        "qty": ["1", "2", "3", "4", "5"],
        "paid": ["yes", "no", "Yes", "NO", "y"],
        "email": ["a@x.com", "b@y.in", "c@z.org", "d@w.com", "e@v.io"],
        "region": ["North", "South", "North", "North", "South"],
        "blank": ["", "N/A", "-", "", "null"],
    })
    schema, typed = detect_schema(df)
    columns = by_name(schema)
    assert columns["invoice_no"]["detected_type"] == "identifier"
    assert columns["amount"]["detected_type"] == "decimal"
    assert columns["amount"]["invalid_count"] == 1 and columns["amount"]["invalid_examples"][0] == {"row": 6, "value": "abc"}
    assert columns["amount"]["formatted_values"] == 3          # ₹1,200.50  (50)  1,000
    assert typed["amount"].tolist()[:4] == [1200.5, 300.0, -50.0, 1000.0]
    assert columns["qty"]["detected_type"] == "integer" and columns["qty"]["formatted_values"] == 0
    assert columns["paid"]["detected_type"] == "boolean"
    assert columns["email"]["detected_type"] == "email"
    assert columns["region"]["detected_type"] == "category"
    assert columns["blank"]["detected_type"] == "empty"


def test_dates_day_first_month_first_and_mixed_formats():
    day_first = by_name(detect_schema(frame({"d": ["25/01/2026", "03/02/2026", "2026-02-10", "4 Mar 2026"]}))[0])["d"]
    assert day_first["detected_type"] == "date" and day_first["dayfirst"] is True
    assert day_first["formats"] == {"YYYY-MM-DD": 1, "DD/MM/YYYY": 2, "DD Mon YYYY": 1}
    schema, typed = detect_schema(frame({"d": ["01/25/2026", "02/03/2026"]}))
    assert by_name(schema)["d"]["dayfirst"] is False
    assert typed["d"].dt.strftime("%Y-%m-%d").tolist() == ["2026-01-25", "2026-02-03"]
    ambiguous = by_name(detect_schema(frame({"d": ["01/02/2026", "03/04/2026"]}))[0])["d"]
    assert ambiguous["ambiguous_dates"] is True and ambiguous["dayfirst"] is True


def test_numeric_ids_are_identifiers_not_numbers():
    schema, _ = detect_schema(frame({"Invoice Number": ["10021", "10022", "10023", "10024"], "amount": ["5", "6", "7", "8"]}))
    assert by_name(schema)["Invoice Number"]["detected_type"] == "identifier"
    stats_result = describe(detect_schema(frame({"Invoice Number": ["10021", "10022", "10023"]}))[1], schema[:1])
    assert "Invoice Number" not in stats_result["numeric"]       # no "average invoice number"


# ------------------------------------------------------------------ mapping
def test_mapping_synonyms_abbreviations_and_document_type():
    df = frame({"Inv No.": ["INV-1", "INV-2"], "Supplier": ["A", "B"], "Qty": ["1", "2"], "Rate": ["5", "6"],
                "Total Amt": ["5", "12"], "Date": ["01/01/2026", "02/01/2026"]})
    mapping = map_columns(detect_schema(df)[0], file_name="march_invoices.csv")
    fields = {item["column"]: item["field"] for item in mapping["columns"]}
    assert fields == {"Inv No.": "invoice_number", "Supplier": "vendor_name", "Qty": "quantity", "Rate": "unit_price",
                      "Total Amt": "amount", "Date": "invoice_date"}
    assert mapping["document_type"]["type"] == "invoice"


def test_mapping_user_choice_wins_and_type_mismatch_is_penalised():
    df = frame({"code": ["A1", "B2"], "qty": ["many", "few"]})
    schema = detect_schema(df)[0]
    mapping = map_columns(schema, {"code": "item_code"})
    item = {i["column"]: i for i in mapping["columns"]}
    assert item["code"]["field"] == "item_code" and item["code"]["source"] == "user"
    assert item["qty"]["field"] is None                       # text values cannot be a quantity
    assert map_columns(schema, {"code": None})["columns"][0]["source"] == "user"


def test_document_types_from_fields():
    receipts = map_columns(detect_schema(frame({"grn_no": ["GRN-1"], "po_number": ["PO-1"], "received_qty": ["3"]}))[0], file_name="x.csv")
    assert receipts["document_type"]["type"] == "goods_receipt"
    payments = map_columns(detect_schema(frame({"utr": ["UTR1", "UTR2"], "amount": ["5", "6"], "date": ["2026-01-01", "2026-01-02"]}))[0], file_name="bank.csv")
    fields = {i["column"]: i["field"] for i in payments["columns"]}
    assert payments["document_type"]["type"] == "payment" and fields["amount"] == "payment_amount" and fields["date"] == "payment_date"
    assert map_columns(detect_schema(frame({"name": ["a"], "age": ["1"]}))[0])["document_type"]["type"] == "general"


# ------------------------------------------------------------------ missing values and duplicates
def test_missing_values_include_disguised_blanks_and_patterns():
    df = frame({"a": ["1", "", "N/A", "4"], "b": ["x", "", "-", "y"], "c": ["p", "q", "r", "s"]})
    missing = analyze_missing(df, detect_schema(df)[0])
    a = missing["columns"][0]
    assert (a["missing"], a["blank"], a["disguised"]) == (2, 1, 1)
    assert a["tokens"] == [{"token": "N/A", "count": 1}]
    assert missing["missing_cells"] == 4 and missing["total_cells"] == 12
    assert missing["patterns"][0] == {"columns": ["a", "b"], "rows": 2, "pct": 50.0, "examples": [3, 4]}
    assert missing["complete_rows"] == 2


def test_duplicates_exact_near_and_repeated_document_numbers():
    df = frame({
        "invoice_no": ["INV-1", "INV-1", "INV-2", "INV-2", "INV-3", "INV-3", "INV-4", "INV-5"],
        "item": ["Bolt", "Nut", "Bolt", "Bolt", "Nut", "Nut", "Washer", "washer "],
        "amount": ["100", "20", "200", "250", "50", "50", "10", "10"],
    })
    schema, typed, mapping, _missing, duplicates, _quality = analyse(df, "invoices.csv")
    assert duplicates["exact"]["extra_rows"] == 1 and duplicates["exact"]["groups"][0]["rows"] == [6, 7]
    kinds = {group["value"]: group["kind"] for group in duplicates["keys"][0]["groups"]}
    assert kinds == {"INV-1": "line_items", "INV-2": "conflict", "INV-3": "exact_copy"}
    assert duplicates["conflict_rows"] == 1


def test_near_duplicates_ignore_case_and_spaces():
    df = frame({"vendor": ["Acme", "acme ", "Zen"], "amount": ["10", "10.00", "5"]})
    duplicates = analyse(df)[4]
    assert duplicates["exact"]["extra_rows"] == 0
    assert duplicates["near"]["extra_rows"] == 1 and duplicates["near"]["groups"][0]["rows"] == [2, 3]


# ------------------------------------------------------------------ statistics
def test_descriptive_statistics_match_numpy_and_scipy():
    values = [12.0, 15.0, 11.0, 19.0, 14.0, 90.0, 13.0, 16.0, 15.0, 12.0]
    df = frame({"price": [str(v) for v in values], "qty": [str(v * 2 + 1) for v in values]})
    schema, typed = detect_schema(df)
    result = describe(typed, schema)
    price = result["numeric"]["price"]
    assert price["mean"] == pytest.approx(np.mean(values))
    assert price["median"] == pytest.approx(np.median(values))
    assert price["std"] == pytest.approx(np.std(values, ddof=1), rel=1e-4)
    assert price["skewness"] == pytest.approx(stats.skew(values, bias=False), rel=1e-3)
    assert price["kurtosis"] == pytest.approx(stats.kurtosis(values, bias=False), rel=1e-3)
    assert price["outliers_iqr"] == 1 and price["mode"] in (12.0, 15.0)
    assert price["normality"]["test"] == "Shapiro-Wilk" and price["normality"]["normal"] is False
    pair = result["correlation"]["pairs"][0]
    assert pair["pearson"] == pytest.approx(1.0) and pair["significant"] is True


# ------------------------------------------------------------------ quality
def test_quality_dimensions_are_exact_ratios():
    df = frame({"vendor": ["Acme", "Acme", "Zen", "Zen"], "qty": ["1", "2", "", "-4"]})
    schema, typed = detect_schema(df)
    mapping = map_columns(schema)
    quality = score_quality(df, typed, schema, mapping, analyze_missing(df, schema), analyze_duplicates(df, typed, schema, mapping), TODAY)
    assert quality["dimensions"]["completeness"] == pytest.approx(100 * 7 / 8, abs=0.01)
    assert quality["dimensions"]["validity"] == pytest.approx(100 * 6 / 7, abs=0.01)     # -4 is a negative quantity
    assert sum(quality["weights"].values()) == pytest.approx(1.0)
    expected = sum(quality["dimensions"][k] * w for k, w in quality["weights"].items())
    assert quality["overall_score"] == pytest.approx(expected, abs=0.01)
    assert {issue["rule"] for issue in quality["issues"]} >= {"negative", "missing"}


def test_billing_arithmetic_future_dates_and_grade_cap():
    df = frame({"qty": ["2", "3", "4", "5"], "unit price": ["10", "10", "10", "10"], "amount": ["20", "30", "45", "50"],
                "invoice date": ["2026-01-05", "2026-01-06", "2026-01-07", "2027-06-01"]})
    quality = analyse(df)[5]
    arithmetic = next(issue for issue in quality["issues"] if issue["rule"] == "arithmetic")
    assert arithmetic["rows"] == [4] and arithmetic["severity"] == "high"
    assert any(issue["rule"] == "future_date" and issue["rows"] == [5] for issue in quality["issues"])
    assert quality["grade"] != "A"                                  # serious issues: never "Excellent"
    assert quality["row_health"] == 50.0


# ------------------------------------------------------------------ cleaning
def test_cleaning_fixes_formats_and_logs_every_change():
    df = frame({
        "vendor": [" Acme ", "ACME", "Acme", "Acme", "Zen"],
        "date": ["03/01/2026", "2026-01-04", "N/A", "05/01/2026", "06/01/2026"],
        "rating": ["4", "", "5", "3", "4"],
        "amount": ["₹1,200", "300", "", "200", "100"],
    })
    schema, typed = detect_schema(df)
    mapping = map_columns(schema)
    cleaned, log = clean(df, typed, schema, mapping, {})
    assert cleaned["vendor"].tolist() == ["Acme", "Acme", "Acme", "Acme", "Zen"]
    assert [None if pd.isna(v) else v.strftime("%Y-%m-%d") for v in cleaned["date"]] == ["2026-01-03", "2026-01-04", None, "2026-01-05", "2026-01-06"]
    assert cleaned["rating"].tolist() == [4, 4, 5, 3, 4]               # median of 4,5,3,4 fills the gap
    assert cleaned["amount"].iloc[0] == 1200 and pd.isna(cleaned["amount"].iloc[2])   # money is never guessed
    assert {"column": "amount", "reason": "mapped to Line / total amount"} in log["protected_columns"]
    steps = {step["key"]: step for step in log["steps"]}
    assert steps["trim_whitespace"]["cells_changed"] == 1 and steps["standardize_categories"]["cells_changed"] == 1
    assert {"step": "standardize_missing", "row": 4, "column": "date", "old": "N/A", "new": None} in log["changes"]
    assert log["changes_total"] == len(log["changes"])


def test_cleaning_options_duplicates_outliers_and_validation():
    df = frame({"x": ["1", "2", "2", "3", "4", "5", "6", "7", "8", "500"], "label": ["a", "b", "b", "c", "d", "e", "f", "g", "h", "i"]})
    schema, typed = detect_schema(df)
    mapping = map_columns(schema)
    cleaned, log = clean(df, typed, schema, mapping, {"outliers": "cap"})
    assert len(cleaned) == 9 and log["removed_rows"][0] == {"step": "remove_duplicates", "row": 4, "reason": "Exact copy of an earlier row.", "duplicate_of": 3}
    assert cleaned["x"].max() < 500
    kept, _ = clean(df, typed, schema, mapping, {"outliers": "flag", "remove_duplicates": "none"})
    assert len(kept) == 10 and kept["x"].max() == 500
    with pytest.raises(ValueError):
        normalize_options({"outliers": "delete"})
    with pytest.raises(ValueError):
        normalize_options({"shred": True})


# ------------------------------------------------------------------ full pipeline + script contract
def test_full_analysis_of_the_messy_invoices(tmp_path):
    original = hashlib.sha256(open(MESSY, "rb").read()).hexdigest()
    result = analyze_file(MESSY, "phase4_messy_invoices.csv", {"output_format": "xlsx"}, None,
                          str(tmp_path / "clean"), str(tmp_path / "report.xlsx"), TODAY)
    assert hashlib.sha256(open(MESSY, "rb").read()).hexdigest() == original          # original untouched
    assert result["mapping"]["document_type"]["type"] == "invoice"
    rules = {issue["rule"] for issue in result["quality"]["before"]["issues"]}
    assert rules >= {"arithmetic", "future_date", "negative", "conflicting_key", "date_format", "spelling",
                     "exact_duplicate", "missing", "type", "extreme_outlier", "number_format", "whitespace"}
    arithmetic = next(i for i in result["quality"]["before"]["issues"] if i["rule"] == "arithmetic")
    assert arithmetic["rows"] == [10, 19, 25, 32, 43]
    assert result["dataset"]["cleaned_rows"] == result["dataset"]["rows"] - 1
    assert result["quality"]["after"]["overall_score"] >= result["quality"]["before"]["overall_score"]
    cleaned = pd.read_excel(result["cleaned_file"]["path"])
    assert len(cleaned) == 41 and "Acme Traders" in set(cleaned["Supplier"]) and "ACME TRADERS" not in set(cleaned["Supplier"])
    workbook = load_workbook(result["report_file"]["path"])
    assert workbook.sheetnames == ["Summary", "Quality issues", "Columns", "Statistics", "Missing values", "Duplicates", "Cleaning log", "Charts"]
    assert len(workbook["Charts"]._images) >= 2
    json.dumps(result, default=str)


def run_script(payload):
    process = subprocess.run([sys.executable, "analyze_dataset.py"], input=json.dumps(payload), capture_output=True,
                             text=True, cwd=HERE, encoding="utf-8", env={**os.environ, "PYTHONIOENCODING": "utf-8"})
    return process.returncode, json.loads(process.stdout.strip().splitlines()[-1])


def test_script_contract(tmp_path):
    code, output = run_script({"path": MESSY, "name": "invoices.csv", "cleaned_base": str(tmp_path / "c"), "report_path": str(tmp_path / "r.xlsx")})
    assert code == 0 and output["ok"] is True and os.path.exists(output["cleaned_file"]["path"])
    assert output["cleaned_file"]["extension"] == ".csv" and output["timing"]["total_ms"] > 0
    code, output = run_script({"path": MESSY, "name": "invoices.csv", "options": {"outliers": "delete"}})
    assert code == 1 and output == {"ok": False, "error": "Cleaning option outliers must be one of: flag, cap."}
    code, output = run_script({"path": str(tmp_path / "missing.csv")})
    assert code == 1 and output["ok"] is False
