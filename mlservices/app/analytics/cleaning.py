"""
cleaning.py - configurable, logged data cleaning (Phase 4).

Rules that matter for an AUDIT tool:
  * The original file is never touched. Cleaning makes a NEW file.
  * Every change is logged: step, original row number, column, old value, new value.
  * Money and evidence are protected: with "protect_financial" on (default), amounts,
    prices, quantities, tax and identifiers are never filled in or capped, because a
    guessed invoice amount would hide exactly what an auditor must see.
  * Outliers are FLAGGED by default, not changed: an unusual payment may be fraud.
  * Only character-for-character duplicate rows are removed. "Near" duplicates are reported.

Steps, in order:
  1. drop_empty_rows        rows with no value at all
  2. remove_duplicates      exact copies of an earlier row (keeps the first)
  3. trim_whitespace        ' Acme  Ltd ' -> 'Acme Ltd'
  4. standardize_missing    'N/A', '-', 'null' -> real blank
  5. fix_types              '₹1,200.50' -> 1200.5, '03/01/2026' -> 2026-01-03, 'Yes' -> True
  6. standardize_categories 'ACME', 'acme' -> 'Acme' (the most common spelling)
  7. missing values         numbers: median / mean / zero; labels: most common / 'Unknown'
  8. outliers               'cap' pulls extreme values to the IQR fence; 'flag' changes nothing
  9. drop_empty_columns     columns with no value at all
"""
import numpy as np
import pandas as pd

from app.analytics.common import CONFIG, FIELDS, SOURCE_ROW, data_columns, missing_mask, to_py
from app.analytics.mapping import protected_columns
from app.analytics.quality import canonical_spellings, whitespace_mask
from app.analytics.schema import PLAIN_NUMBER

DEFAULTS = CONFIG["cleaning"]["defaults"]
CHOICES = CONFIG["cleaning"]["choices"]
CHANGE_LIMIT = 2000
REMOVED_LIMIT = 500

STEP_LABELS = {
    "drop_empty_rows": "Remove empty rows",
    "remove_duplicates": "Remove exact duplicate rows",
    "trim_whitespace": "Trim extra spaces",
    "standardize_missing": "Turn disguised blanks into real blanks",
    "fix_types": "Fix number, date and yes/no formats",
    "standardize_categories": "Use one spelling per label",
    "missing_values": "Fill missing values",
    "outliers": "Handle extreme values",
    "drop_empty_columns": "Remove empty columns",
}


def normalize_options(options):
    """Defaults + validation. Unknown keys and bad values are rejected with a clear message."""
    options = dict(options or {})
    unknown = sorted(set(options) - set(DEFAULTS))
    if unknown:
        raise ValueError(f"Unknown cleaning option(s): {', '.join(unknown)}.")
    result = {**DEFAULTS, **options}
    for key, value in result.items():
        if key in CHOICES:
            if value not in CHOICES[key]:
                raise ValueError(f"Cleaning option {key} must be one of: {', '.join(CHOICES[key])}.")
        elif not isinstance(value, bool):
            raise ValueError(f"Cleaning option {key} must be true or false.")
    return result


class Log:
    def __init__(self, df):
        self.df = df
        self.steps = []
        self.changes = []
        self.changes_total = 0
        self.removed = []

    def step(self, key, enabled, setting=None, note=""):
        entry = {"key": key, "label": STEP_LABELS[key], "enabled": bool(enabled), "setting": setting,
                 "cells_changed": 0, "rows_removed": 0, "columns_removed": [], "columns": {}, "note": note}
        self.steps.append(entry)
        return entry

    def cell(self, entry, index, column, old, new):
        entry["cells_changed"] += 1
        entry["columns"][column] = entry["columns"].get(column, 0) + 1
        self.changes_total += 1
        if len(self.changes) < CHANGE_LIMIT:
            self.changes.append({"step": entry["key"], "row": self.row(index), "column": column,
                                 "old": to_py(old, 120), "new": to_py(new, 120)})

    def removed_row(self, entry, index, reason, duplicate_of=None):
        entry["rows_removed"] += 1
        if len(self.removed) < REMOVED_LIMIT:
            self.removed.append({"step": entry["key"], "row": self.row(index), "reason": reason, "duplicate_of": duplicate_of})

    def row(self, index):
        return int(self.df.at[index, SOURCE_ROW]) if SOURCE_ROW in self.df.columns else int(index) + 2


def _same(old, new):
    if isinstance(old, float) and isinstance(new, float) and np.isnan(old) and np.isnan(new):
        return True
    try:
        return bool(old == new) and type(old) is type(new)
    except (TypeError, ValueError):
        return False


def clean(raw_df, typed_df, schema, mapping, options):
    """Returns (cleaned DataFrame with SOURCE_ROW still in it, log dict)."""
    options = normalize_options(options)
    df = raw_df.copy()
    log = Log(df)
    columns = [column["name"] for column in schema]
    by_name = {column["name"]: column for column in schema}
    protected = protected_columns(schema, mapping, options["protect_financial"])

    # 1. Empty rows
    entry = log.step("drop_empty_rows", options["drop_empty_rows"])
    if options["drop_empty_rows"] and columns:
        empty = pd.concat([missing_mask(df[name]) for name in columns], axis=1).all(axis=1)
        for index in df.index[empty]:
            log.removed_row(entry, index, "The row has no values.")
        df = df.loc[~empty]

    # 2. Exact duplicates (compared on the ORIGINAL text, so only true copies go)
    entry = log.step("remove_duplicates", options["remove_duplicates"] != "none", options["remove_duplicates"])
    if options["remove_duplicates"] == "exact" and columns and len(df):
        key = df[columns].map(lambda v: "" if v is None or (not isinstance(v, str) and pd.isna(v)) else str(v)).agg("\u241f".join, axis=1)
        first_row = {}
        drop = []
        for index, value in key.items():
            if value in first_row:
                drop.append(index)
                log.removed_row(entry, index, "Exact copy of an earlier row.", duplicate_of=log.row(first_row[value]))
            else:
                first_row[value] = index
        df = df.drop(index=drop)

    # 3. Whitespace
    entry = log.step("trim_whitespace", options["trim_whitespace"])
    if options["trim_whitespace"]:
        for name in columns:
            mask = whitespace_mask(df[name])
            for index in df.index[mask]:
                old = df.at[index, name]
                new = " ".join(old.split())
                df.at[index, name] = new
                log.cell(entry, index, name, old, new)

    # 4. Disguised blanks
    entry = log.step("standardize_missing", options["standardize_missing"])
    if options["standardize_missing"]:
        for name in columns:
            series = df[name]
            disguised = missing_mask(series) & series.map(lambda v: isinstance(v, str) and v.strip() != "")
            for index in df.index[disguised]:
                log.cell(entry, index, name, df.at[index, name], None)
            if disguised.any():
                df[name] = series.astype(object).where(~disguised, None)
            empty_text = series.map(lambda v: isinstance(v, str) and v.strip() == "")
            if empty_text.any():
                df[name] = df[name].astype(object).where(~empty_text, None)

    # 5. Types: write numbers as numbers, dates as YYYY-MM-DD, yes/no as True/False.
    entry = log.step("fix_types", options["fix_types"])
    if options["fix_types"]:
        for name in columns:
            column = by_name[name]
            if column["kind"] not in {"numeric", "temporal", "boolean"} or column["detected_type"] == "identifier":
                continue
            typed = typed_df.loc[df.index, name]
            series = df[name].astype(object)
            integer = column["detected_type"] == "integer"
            for index in df.index[typed.notna()]:
                old, value = series.at[index], typed.at[index]
                if column["kind"] == "numeric":
                    new = int(value) if integer and float(value).is_integer() else float(value)
                    logged = isinstance(old, str) and not PLAIN_NUMBER.match(old.strip())
                elif column["kind"] == "temporal":
                    new = pd.Timestamp(value)
                    shown = to_py(new)
                    logged = isinstance(old, str) and old.strip() != shown
                else:
                    new = bool(value)
                    logged = not isinstance(old, (bool, np.bool_)) and str(old).strip().lower() != str(new).lower()
                series.at[index] = new
                if logged:
                    log.cell(entry, index, name, old, new)
            df[name] = series

    # 6. One spelling per label
    entry = log.step("standardize_categories", options["standardize_categories"])
    if options["standardize_categories"]:
        for name in columns:
            column = by_name[name]
            if column["kind"] not in {"categorical", "text"} or column["detected_type"] in {"email", "url", "identifier", "phone"}:
                continue
            spellings = canonical_spellings(df[name])
            if not spellings:
                continue
            for index, old in df[name].items():
                if not isinstance(old, str):
                    continue
                text = " ".join(old.split())
                new = spellings.get(text.lower())
                if new is not None and new != old:
                    df.at[index, name] = new
                    log.cell(entry, index, name, old, new)

    # 7. Missing values
    numeric_rule, text_rule = options["missing_numeric"], options["missing_text"]
    entry = log.step("missing_values", numeric_rule != "leave" or text_rule != "leave",
                     f"numbers: {numeric_rule}, labels: {text_rule}",
                     note=(f"Protected (never filled): {', '.join(protected)}." if protected else ""))
    for name in columns:
        column = by_name[name]
        if name in protected:
            continue
        blank = missing_mask(df[name])
        if not blank.any():
            continue
        fill = None
        if column["kind"] == "numeric" and numeric_rule != "leave":
            values = pd.to_numeric(typed_df.loc[df.index, name], errors="coerce").dropna()
            if values.empty:
                continue
            fill = {"median": values.median(), "mean": values.mean(), "zero": 0.0}[numeric_rule]
            fill = int(fill) if column["detected_type"] == "integer" and float(fill).is_integer() else round(float(fill), 4)
        elif column["kind"] in {"categorical", "boolean"} and text_rule != "leave":
            values = df.loc[~blank, name]
            if text_rule == "mode" and len(values):
                fill = values.astype(str).value_counts().index[0] if column["kind"] == "categorical" else bool(values.mode().iloc[0])
            elif text_rule == "unknown" and column["kind"] == "categorical":
                fill = "Unknown"
        if fill is None:
            continue
        series = df[name].astype(object)
        for index in df.index[blank]:
            log.cell(entry, index, name, series.at[index], fill)
            series.at[index] = fill
        df[name] = series

    # 8. Outliers
    entry = log.step("outliers", options["outliers"] == "cap", options["outliers"],
                     note="Extreme values are listed under Quality issues and left unchanged." if options["outliers"] == "flag" else "")
    if options["outliers"] == "cap":
        for name in columns:
            column = by_name[name]
            if column["kind"] != "numeric" or column["detected_type"] == "identifier" or name in protected:
                continue
            values = pd.to_numeric(df[name], errors="coerce")
            valid = values.dropna()
            if len(valid) < 8:
                continue
            q1, q3 = np.percentile(valid, [25, 75])
            iqr = q3 - q1
            if iqr <= 0:
                continue
            low, high = q1 - 1.5 * iqr, q3 + 1.5 * iqr
            for index in df.index[(values < low) | (values > high)]:
                old = df.at[index, name]
                new = round(float(low if values.at[index] < low else high), 4)
                df.at[index, name] = new
                log.cell(entry, index, name, old, new)

    # 9. Empty columns
    entry = log.step("drop_empty_columns", options["drop_empty_columns"])
    if options["drop_empty_columns"]:
        for name in columns:
            if len(df) and missing_mask(df[name]).all():
                df = df.drop(columns=[name])
                entry["columns_removed"].append(name)

    # Integer columns without blanks/text: show 5 not 5.0 in CSV files.
    for name in [c for c in data_columns(df)]:
        if by_name[name]["detected_type"] == "integer":
            numbers = pd.to_numeric(df[name], errors="coerce")
            if numbers.notna().sum() == df[name].notna().sum() and np.all(np.isclose(numbers.dropna(), np.round(numbers.dropna()))):
                df[name] = numbers.round().astype("Int64")

    df = df.reset_index(drop=True)
    return df, {
        "options": options,
        "protected_columns": [{"column": name, "reason": reason} for name, reason in protected.items()],
        "steps": log.steps,
        "changes": log.changes,
        "changes_total": log.changes_total,
        "changes_truncated": log.changes_total > len(log.changes),
        "removed_rows": log.removed,
        "rows_removed": sum(step["rows_removed"] for step in log.steps),
        "columns_removed": [name for step in log.steps for name in step["columns_removed"]],
    }
