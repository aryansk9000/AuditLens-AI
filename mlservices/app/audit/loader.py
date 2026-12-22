"""
loader.py - turns one uploaded file into a STANDARD table the audit can compare (Phase 5).

It reuses Phase 4 completely: read every cell as text -> detect the real type of each column
(₹1,200 -> 1200, 05/03/2026 -> 2026-03-05) -> map columns to business fields (a user's saved
corrections win). Then the mapped columns are copied into fixed names:

  file, row, po, po_key, grn, invoice, invoice_key, payment_ref, vendor, vendor_key, vendor_code,
  item, item_name_key, item_code_key, qty, price, amount, tax, total, paid, stock, date, due_date

so a PO file called "PO Ref / Qty / Rate" and one called "purchase_order / units / price"
are handled the same way.
"""
import os

import numpy as np
import pandas as pd

from app.analytics.common import FIELDS, SOURCE_ROW
from app.analytics.mapping import map_columns
from app.analytics.pipeline import load
from app.analytics.schema import detect_schema
from app.audit.common import ROLES, clean_text, doc_key, item_key, vendor_key

DATE_FIELDS = {
    "purchase_order": ["order_date", "transaction_date"],
    "goods_receipt": ["receipt_date", "transaction_date"],
    "invoice": ["invoice_date", "transaction_date"],
    "payment": ["payment_date", "transaction_date"],
    "sales": ["transaction_date", "invoice_date", "order_date"],
    "inventory": [],
}
# In some files a general field stands in for a more specific one.
FALLBACKS = {"payment": {"payment_amount": ["amount"]}, "inventory": {"stock_quantity": ["quantity"]}}


def _numbers(series):
    if series is None:
        return None
    if series.dtype == object:
        return pd.to_numeric(series.map(lambda value: str(value).replace(",", "").replace("₹", "").strip()
                                        if isinstance(value, str) else value), errors="coerce")
    return pd.to_numeric(series, errors="coerce")


def _dates(series):
    if series is None:
        return None
    if pd.api.types.is_datetime64_any_dtype(series):
        return series
    return pd.to_datetime(series, errors="coerce", dayfirst=True)


def _line_total(qty, price, amount, tax, discount, notes):
    """What the vendor billed for the line, tax included."""
    zero = pd.Series(0.0, index=(amount if amount is not None else qty).index)
    tax_ = tax.fillna(0) if tax is not None else zero
    disc_ = discount.fillna(0) if discount is not None else zero
    if amount is not None:
        if qty is not None and price is not None and tax is not None:
            base = qty * price - disc_
            tolerance = np.maximum(1.0, 0.01 * amount.abs())
            includes = ((amount - (base + tax_)).abs() <= tolerance).sum()
            excludes = ((amount - base).abs() <= tolerance).sum()
            if excludes > includes and (tax_ != 0).any():
                notes.append("the amount column is before tax, so tax was added to get the invoice total")
                return amount + tax_
        return amount
    if qty is not None and price is not None:
        notes.append("no amount column: the total is quantity × unit price (+ tax − discount)")
        return qty * price + tax_ - disc_
    return pd.Series(np.nan, index=zero.index)


def load_document(spec):
    """spec = {"path", "name", "role" ("auto" or a role key), "mapping": {column: field|None}, "dataset_id"}"""
    path = spec["path"]
    name = spec.get("name") or os.path.basename(path)
    if not os.path.exists(path):
        raise ValueError(f'The file "{name}" is missing from storage.')
    raw, _extension, _info = load(path, name)
    schema, typed = detect_schema(raw)
    mapping = map_columns(schema, spec.get("mapping") or {}, name)
    detected = mapping["document_type"]

    role = spec.get("role") or "auto"
    if role == "auto":
        if detected["type"] not in ROLES:
            raise ValueError(f'Could not tell what "{name}" holds (no clear PO, GRN, invoice, payment, inventory or sales columns). '
                             "Choose its type in step 1, or correct its column mapping on the Analyze page.")
        role = detected["type"]
    if role not in ROLES:
        raise ValueError(f'Unknown file type "{role}" for "{name}".')

    columns = {item["field"]: item["column"] for item in mapping["columns"] if item["field"]}
    fallbacks = FALLBACKS.get(role, {})

    def column_for(*fields):
        for field in fields:
            for candidate in [field] + fallbacks.get(field, []):
                if candidate in columns:
                    return columns[candidate]
        return None

    # Does the file have what this role needs?
    missing = [group for group in ROLES[role]["needs"] if column_for(*group) is None]
    if missing:
        labels = " or ".join(FIELDS[field]["label"] for field in missing[0])
        raise ValueError(f'"{name}" was used as {ROLES[role]["label"].lower()} but has no column mapped to {labels} '
                         f'({ROLES[role]["hint"]}). Correct its column mapping on the Analyze page, or choose another type.')

    def get(*fields):
        column = column_for(*fields)
        return typed[column] if column is not None else None

    def text(*fields):
        series = get(*fields)
        if series is None:
            return pd.Series([None] * len(raw), index=raw.index, dtype=object)
        return series.map(clean_text).astype(object).where(lambda values: values.notna(), None)

    notes = []
    qty_, price, amount = _numbers(get("quantity")), _numbers(get("unit_price")), _numbers(get("amount"))
    tax, discount = _numbers(get("tax_amount")), _numbers(get("discount"))
    if role in ("payment", "inventory"):
        amount_for_total = None
    else:
        amount_for_total = amount

    frame = pd.DataFrame({"file": name, "row": raw[SOURCE_ROW].astype(int).values}, index=raw.index)
    frame["po"] = text("po_number")
    frame["grn"] = text("grn_number")
    frame["invoice"] = text("invoice_number")
    frame["payment_ref"] = text("payment_reference")
    frame["vendor"] = text("vendor_name")
    frame["vendor_code"] = text("vendor_id").map(lambda value: value.upper() if isinstance(value, str) else None)
    frame["vendor"] = frame["vendor"].where(frame["vendor"].notna(), frame["vendor_code"])
    frame["item"] = text("item_name")
    frame["item"] = frame["item"].where(frame["item"].notna(), text("item_code"))
    frame["item_name_key"] = text("item_name").map(item_key)
    frame["item_code_key"] = text("item_code").map(doc_key)
    frame["po_key"] = frame["po"].map(doc_key)
    frame["invoice_key"] = frame["invoice"].map(doc_key)
    frame["vendor_key"] = frame["vendor"].map(vendor_key)
    frame["qty"] = qty_ if qty_ is not None else np.nan
    frame["price"] = price if price is not None else np.nan
    frame["amount"] = amount if amount is not None else np.nan
    frame["tax"] = tax if tax is not None else np.nan
    if role not in ("payment", "inventory"):
        frame["total"] = _line_total(qty_, price, amount_for_total, tax, discount, notes)
        # A unit price can be worked out from amount / quantity when the file has no price column.
        if price is None and qty_ is not None and amount is not None:
            frame["price"] = (amount - (discount.fillna(0) if discount is not None else 0)) / qty_.replace(0, np.nan)
            notes.append("no unit price column: the price is amount ÷ quantity")
    else:
        frame["total"] = np.nan
    frame["paid"] = _numbers(get("payment_amount")) if role == "payment" else np.nan
    frame["stock"] = _numbers(get("stock_quantity")) if role == "inventory" else np.nan
    date_series = next((get(field) for field in DATE_FIELDS[role] if get(field) is not None), None)
    frame["date"] = _dates(date_series) if date_series is not None else pd.NaT
    due = get("due_date")
    frame["due_date"] = _dates(due) if due is not None else pd.NaT

    # Rows without any useful content (e.g. a totals line with only a label) are left out.
    useful = frame[["po", "invoice", "grn", "payment_ref", "item", "vendor"]].notna().any(axis=1)
    numbers = frame[["qty", "amount", "total", "paid", "stock"]].notna().any(axis=1)
    dropped = int((~(useful & numbers)).sum())
    frame = frame[useful & numbers].reset_index(drop=True)
    frame["role"] = role

    used = sorted({field for field in columns}, key=lambda key: list(FIELDS).index(key))
    return {
        "name": name, "dataset_id": spec.get("dataset_id"), "role": role, "role_label": ROLES[role]["label"],
        "chosen_role": spec.get("role") or "auto", "detected": {"type": detected["type"], "label": detected["label"],
                                                               "confidence": detected.get("confidence", 0)},
        "rows": int(len(raw)), "rows_used": int(len(frame)), "rows_skipped": dropped,
        "fields": used,
        "mapping": [{"column": item["column"], "field": item["field"], "label": item["label"], "source": item["source"]}
                    for item in mapping["columns"]],
        "notes": notes, "frame": frame,
    }
