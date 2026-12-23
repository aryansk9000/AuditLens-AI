"""
data.py - reads one uploaded file into the standard invoice-line table the models use (Phase 6).

Exactly like the Phase 5 audit, it reuses Phase 4: every cell is read as text, column types are
detected and the columns are mapped to business fields (a user's saved corrections win). So the
models work with "Vendor / Qty / Rate" and "supplier_name / units / unit_price" alike.

Only MAPPED business fields are used to build features. Other columns - including the label
column and any free-text notes such as "Irregularity type" - never become model inputs, which
prevents the model from cheating with a column that already contains the answer (label leakage).
"""
import os

import numpy as np
import pandas as pd

from app.analytics.common import FIELDS, SOURCE_ROW
from app.analytics.mapping import map_columns
from app.analytics.pipeline import load
from app.analytics.schema import detect_schema
from app.audit.common import clean_text, doc_key, item_key, vendor_key
from app.audit.loader import _dates, _line_total, _numbers
from app.ml.common import LIMITS, TASKS, binary_labels, label_candidates

# The only business fields features are built from. Every other column is ignored.
USED_FIELDS = ["invoice_number", "vendor_name", "vendor_id", "item_name", "item_code", "quantity", "unit_price",
               "amount", "tax_amount", "discount", "invoice_date", "transaction_date", "due_date"]


def read_mapped(spec):
    """spec = {"path", "name", "mapping"} -> (raw, typed, mapping)"""
    path, name = spec["path"], spec.get("name") or os.path.basename(spec["path"])
    if not os.path.exists(path):
        raise ValueError(f'The file "{name}" is missing from storage.')
    raw, _extension, _info = load(path, name)
    if len(raw) > LIMITS["max_rows"]:
        raise ValueError(f'"{name}" has {len(raw):,} rows; the limit for model training is {LIMITS["max_rows"]:,}.')
    schema, typed = detect_schema(raw)
    mapping = map_columns(schema, spec.get("mapping") or {}, name)
    return raw, typed, mapping


def _columns(mapping):
    return {item["field"]: item["column"] for item in mapping["columns"] if item["field"]}


def task_readiness(columns):
    """Which tasks the mapped fields allow, and what is missing for the others."""
    ready = {}
    for key, task in TASKS.items():
        missing = [group for group in task["needs"] if not any(field in columns for field in group)]
        ready[key] = {
            "ready": not missing,
            "missing": [" or ".join(FIELDS[field]["label"] for field in group) for group in missing],
            "recommended_missing": [FIELDS[field]["label"] for field in task["recommended"] if field not in columns],
        }
    return ready


def inspect_file(spec):
    """What a file offers for training: mapped fields, label candidates, ready tasks."""
    raw, _typed, mapping = read_mapped(spec)
    columns = _columns(mapping)
    inputs = {columns[field] for field in USED_FIELDS if field in columns}
    # A column the models read (amount, vendor...) is never offered as a label.
    candidates = [item for item in label_candidates(raw, exclude={SOURCE_ROW}) if item["column"] not in inputs]
    return {
        "name": spec.get("name"), "rows": int(len(raw)),
        "columns": [str(column) for column in raw.columns if column != SOURCE_ROW],
        "mapping": [{"column": item["column"], "field": item["field"], "label": item["label"]} for item in mapping["columns"]],
        "document_type": {"type": mapping["document_type"]["type"], "label": mapping["document_type"]["label"]},
        "label_candidates": candidates,
        "tasks": task_readiness(columns),
    }


def load_lines(spec, task, label=None):
    """The standard table: one row per invoice line, with the label (0/1, NaN = blank) if asked."""
    raw, typed, mapping = read_mapped(spec)
    name = spec.get("name") or os.path.basename(spec["path"])
    columns = _columns(mapping)
    readiness = task_readiness(columns)[task]
    if not readiness["ready"]:
        raise ValueError(f'"{name}" has no column mapped to {readiness["missing"][0]}, which {TASKS[task]["label"].lower()} '
                         "needs. Correct its column mapping on the Analyze data page and try again.")

    def get(field):
        return typed[columns[field]] if field in columns else None

    def text(field):
        series = get(field)
        if series is None:
            return pd.Series([None] * len(raw), index=raw.index, dtype=object)
        return series.map(clean_text).astype(object).where(lambda values: values.notna(), None)

    notes = []
    qty, price, amount = _numbers(get("quantity")), _numbers(get("unit_price")), _numbers(get("amount"))
    tax, discount = _numbers(get("tax_amount")), _numbers(get("discount"))
    frame = pd.DataFrame({"row": raw[SOURCE_ROW].astype(int).values}, index=raw.index)
    frame["invoice"] = text("invoice_number")
    frame["vendor"] = text("vendor_name")
    frame["vendor"] = frame["vendor"].where(frame["vendor"].notna(), text("vendor_id"))
    frame["item"] = text("item_name")
    frame["item"] = frame["item"].where(frame["item"].notna(), text("item_code"))
    frame["invoice_key"] = frame["invoice"].map(doc_key)
    frame["vendor_key"] = frame["vendor"].map(vendor_key)
    frame["item_key"] = frame["item"].map(item_key)
    frame["qty"] = qty if qty is not None else np.nan
    frame["price"] = price if price is not None else np.nan
    frame["tax"] = tax if tax is not None else np.nan
    frame["base"] = amount if amount is not None else (qty * price if qty is not None and price is not None else np.nan)
    frame["total"] = _line_total(qty, price, amount, tax, discount, notes)
    if price is None and qty is not None and amount is not None:
        frame["price"] = amount / qty.replace(0, np.nan)
        notes.append("no unit price column: the price is amount ÷ quantity")
    date = get("invoice_date") if get("invoice_date") is not None else get("transaction_date")
    frame["date"] = _dates(date) if date is not None else pd.NaT
    due = get("due_date")
    frame["due_date"] = _dates(due) if due is not None else pd.NaT

    label_info = None
    if label is not None:
        column = label.get("column")
        if column not in raw.columns or column == SOURCE_ROW:
            raise ValueError(f'"{name}" has no column called "{column}".')
        field = next((field for field in USED_FIELDS if columns.get(field) == column), None)
        if field:
            raise ValueError(f'"{column}" is mapped to {FIELDS[field]["label"]}, so it is a model input, not a label. '
                             "Choose the yes/no column that says whether the row was irregular.")
        frame["label"] = binary_labels(raw[column], str(label.get("positive")))
        blank = int(frame["label"].isna().sum())
        label_info = {"column": column, "positive": str(label.get("positive")), "blank": blank}
        if blank:
            notes.append(f"{blank} row(s) with a blank label were left out of training")

    useful = frame["vendor"].notna() & frame["total"].notna()
    skipped = int((~useful).sum())
    if skipped:
        notes.append(f"{skipped} row(s) without a vendor or an amount were left out")
    frame = frame[useful].reset_index(drop=True)
    if task == "vendor":
        undated = int(frame["date"].isna().sum())
        if undated:
            notes.append(f"{undated} row(s) without a readable date were left out (vendor risk groups lines by period)")
            frame = frame[frame["date"].notna()].reset_index(drop=True)

    inputs = {columns[field] for field in USED_FIELDS if field in columns}
    ignored = [str(column) for column in raw.columns
               if column != SOURCE_ROW and column not in inputs and (label_info is None or column != label_info["column"])]
    return frame, {
        "name": name, "rows": int(len(raw)), "rows_used": int(len(frame)),
        "fields": [field for field in USED_FIELDS if field in columns],
        "mapping": [{"column": item["column"], "field": item["field"], "label": item["label"]} for item in mapping["columns"]],
        "ignored_columns": ignored, "label": label_info, "notes": notes,
    }
