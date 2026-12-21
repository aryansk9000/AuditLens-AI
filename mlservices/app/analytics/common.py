"""
common.py - small helpers shared by every Phase 4 analytics module.
"""
import json
import math
import os
import re
from datetime import date, datetime

import numpy as np
import pandas as pd

SOURCE_ROW = "_auditlens_source_row"   # original row number in the file (header = row 1)

# Values that MEAN "nothing here" even though the cell is not empty ("disguised missing values").
MISSING_TOKENS = {
    "", "na", "n/a", "n.a.", "nan", "null", "none", "nil", "-", "--", "---", "?", "??",
    "missing", "not available", "not applicable", "#n/a", "#na", "undefined", "tbd", "blank",
}

_CONFIG_PATH = os.path.join(os.path.dirname(__file__), "config.json")
with open(_CONFIG_PATH, encoding="utf-8") as _handle:
    CONFIG = json.load(_handle)

FIELDS = {field["key"]: field for field in CONFIG["fields"]}


def data_columns(df):
    """Every column except AuditLens AI's internal row-number column."""
    return [column for column in df.columns if column != SOURCE_ROW]


def source_rows(df, mask, limit=None):
    """Original file row numbers where mask is True (header is row 1, so data starts at row 2)."""
    if SOURCE_ROW in df.columns:
        rows = df.loc[mask, SOURCE_ROW]
    else:
        rows = pd.Series(np.flatnonzero(np.asarray(mask)) + 2)
    rows = [int(row) for row in rows]
    return rows[:limit] if limit else rows


def is_missing_value(value):
    """True for real blanks (None/NaN) and for disguised blanks such as "N/A" or "-"."""
    if value is None:
        return True
    try:
        if pd.isna(value):
            return True
    except (TypeError, ValueError):
        return False
    if isinstance(value, str):
        return value.strip().lower() in MISSING_TOKENS
    return False


def missing_mask(series):
    """Vectorised is_missing_value for a whole column."""
    mask = series.isna()
    text = series[~mask]
    text = text[text.map(lambda value: isinstance(value, str))]
    if len(text):
        mask.loc[text.index] = text.str.strip().str.lower().isin(MISSING_TOKENS)
    return mask


def to_py(value, max_len=200):
    """Turn any pandas/numpy value into something JSON can hold."""
    if value is None or value is pd.NaT:
        return None
    if isinstance(value, (list, tuple)):
        return [to_py(item, max_len) for item in value]
    if isinstance(value, dict):
        return {str(key): to_py(item, max_len) for key, item in value.items()}
    try:
        if pd.isna(value):
            return None
    except (TypeError, ValueError):
        pass
    if isinstance(value, (np.bool_, bool)):
        return bool(value)
    if isinstance(value, np.integer):
        return int(value)
    if isinstance(value, (np.floating, float)):
        number = float(value)
        if not math.isfinite(number):
            return None
        return int(number) if number.is_integer() and abs(number) < 1e15 else round(number, 6)
    if isinstance(value, (pd.Timestamp, datetime)):
        if (value.hour, value.minute, value.second, value.microsecond) == (0, 0, 0, 0):
            return value.date().isoformat()
        return value.isoformat(timespec="seconds")
    if isinstance(value, date):
        return value.isoformat()
    if isinstance(value, bytes):
        value = value.decode("utf-8", "replace")
    if isinstance(value, int):
        return value
    text = str(value)
    return text if len(text) <= max_len else text[: max_len - 1] + "…"


def rnd(value, digits=4):
    """Round a number for the report; None stays None."""
    if value is None:
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(number):
        return None
    return round(number, digits)


def pct(part, whole, digits=2):
    return round(100.0 * part / whole, digits) if whole else 0.0


def normalize_name(name):
    """'Invoice No.' -> 'invoice no', 'unitPrice' -> 'unit price', 'PO_Number' -> 'po number'."""
    text = re.sub(r"([a-z0-9])([A-Z])", r"\1 \2", str(name))
    text = text.replace("#", " number ")
    text = re.sub(r"[^A-Za-z0-9]+", " ", text).strip().lower()
    return re.sub(r"\s+", " ", text)
