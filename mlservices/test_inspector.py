"""
Phase 3 tests for app/ingestion/inspector.py
Run from the mlservices folder (venv active):   python -m pytest test_inspector.py -v

Every test builds its own small file in a temporary folder, so no real data is used.
"""
import json
import subprocess
import sys

import pandas as pd
import pytest

from app.ingestion.inspector import inspect_file

ORDERS = pd.DataFrame({
    "po": ["PO-1", "PO-2", "PO-3"],
    "vendor": ["Acme", "Zenith", "Acme"],
    "qty": [10, 5, 8],
    "price": [2.5, 10.0, 2.75],
    "order_date": ["2026-01-05", "2026-01-06", "2026-01-07"],
})


def write(tmp_path, name, content, mode="w"):
    path = tmp_path / name
    if mode == "w":
        path.write_text(content, encoding="utf-8")
    else:
        path.write_bytes(content)
    return str(path)


# ------------------------------------------------------------ every format reads
@pytest.mark.parametrize("name, writer", [
    ("orders.csv", lambda df, p: df.to_csv(p, index=False)),
    ("orders.tsv", lambda df, p: df.to_csv(p, index=False, sep="\t")),
    ("orders.txt", lambda df, p: df.to_csv(p, index=False, sep="|")),
    ("orders.xlsx", lambda df, p: df.to_excel(p, index=False)),
    ("orders.json", lambda df, p: df.to_json(p, orient="records")),
    ("orders.jsonl", lambda df, p: df.to_json(p, orient="records", lines=True)),
    ("orders.xml", lambda df, p: df.to_xml(p, index=False)),
    ("orders.parquet", lambda df, p: df.to_parquet(p, index=False)),
])
def test_every_supported_format_is_read(tmp_path, name, writer):
    path = tmp_path / name
    writer(ORDERS, path)
    report = inspect_file(str(path), name)
    assert report["status"] == "valid", report["issues"]
    assert report["rows"] == 3
    assert report["columns"] == 5
    assert report["preview"]["columns"] == list(ORDERS.columns)
    assert report["preview"]["rows"][0][0] == "PO-1"
    types = {column["name"]: column["type"] for column in report["schema"]}
    assert types["qty"] == "integer"
    assert types["price"] == "decimal"
    assert types["vendor"] == "text"


def test_separator_and_encoding_are_detected(tmp_path):
    raw = "naam;bedrag\nCafé;12,50\nBäcker;3,10\n".encode("cp1252")
    report = inspect_file(write(tmp_path, "eu.csv", raw, "wb"))
    assert report["delimiter"] == "semicolon"
    assert report["encoding"] == "CP1252"
    assert report["preview"]["rows"][0][0] == "Café"
    assert any(issue["code"] == "ENCODING" for issue in report["issues"])


def test_excel_with_several_sheets_uses_the_first_with_data(tmp_path):
    path = tmp_path / "book.xlsx"
    with pd.ExcelWriter(path) as writer:
        pd.DataFrame().to_excel(writer, sheet_name="Cover", index=False)
        ORDERS.to_excel(writer, sheet_name="Orders", index=False)
    report = inspect_file(str(path))
    assert report["sheet"] == "Orders"
    assert report["sheets"] == ["Cover", "Orders"]
    assert report["rows"] == 3


def test_nested_json_is_flattened(tmp_path):
    data = [{"id": 1, "vendor": {"name": "Acme", "city": "Pune"}}, {"id": 2, "vendor": {"name": "Zen", "city": "Goa"}}]
    report = inspect_file(write(tmp_path, "nested.json", json.dumps(data)))
    assert "vendor.city" in report["preview"]["columns"]
    assert report["status"] == "valid"


# ------------------------------------------------------------ problems are explained
def test_quality_warnings(tmp_path):
    text = "id,amount,amount,notes\n1,10,10,\n1,10,10,\n,,,\n2,,5,\n"
    report = inspect_file(write(tmp_path, "messy.csv", text))
    codes = {issue["code"] for issue in report["issues"]}
    assert report["status"] == "warning"
    assert {"DUPLICATE_HEADERS", "DUPLICATE_ROWS", "EMPTY_ROWS", "EMPTY_COLUMNS"} <= codes
    assert report["empty_rows"] == 1
    assert report["duplicate_rows"] == 1


@pytest.mark.parametrize("name, content, words", [
    ("empty.csv", "", "empty"),
    ("header.csv", "a,b,c\n", "no data rows"),
    ("broken.json", "[{\"a\": 1},", "Invalid JSON"),
    ("binary.csv", b"\x00\x01\x02PK\x00", "binary"),
    ("ragged.csv", "a,b\n1,2\n3,4,5,6\n", "different numbers of cells"),
    ("reserved.csv", "_auditlens_source_row,b\n1,2\n", "reserved"),
])
def test_unreadable_files_are_invalid_with_a_reason(tmp_path, name, content, words):
    path = write(tmp_path, name, content, "wb" if isinstance(content, bytes) else "w")
    report = inspect_file(path)
    assert report["status"] == "invalid"
    assert report["issues"][0]["level"] == "error"
    assert words.lower() in report["issues"][0]["message"].lower()


def test_missing_values_are_reported_as_json_null(tmp_path):
    report = inspect_file(write(tmp_path, "gaps.csv", "a,b\n1,\n2,x\n"))
    assert report["preview"]["rows"][0] == [1, None]
    assert report["missing_cells"] == 1


# ------------------------------------------------------------ the child_process contract
def test_script_contract_json_in_json_out(tmp_path):
    path = tmp_path / "orders.csv"
    ORDERS.to_csv(path, index=False)
    completed = subprocess.run(
        [sys.executable, "inspect_files.py"],
        input=json.dumps({"files": [{"path": str(path), "name": "orders.csv"}]}),
        capture_output=True, text=True, timeout=120,
    )
    assert completed.returncode == 0, completed.stderr
    output = json.loads(completed.stdout.strip().splitlines()[-1])
    assert output["ok"] is True
    assert output["results"][0]["rows"] == 3

    bad = subprocess.run([sys.executable, "inspect_files.py"], input="{}", capture_output=True, text=True, timeout=120)
    assert bad.returncode == 1
    assert json.loads(bad.stdout.strip())["ok"] is False
