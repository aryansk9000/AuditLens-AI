"""
quality.py - data quality scoring (Phase 4).

Five dimensions, each 0-100 = "share of checked cells/rows that pass":

  Completeness  30%  cells that are filled (real AND disguised blanks count as missing)
  Validity      25%  filled cells that obey their type and business rules
                     (a number is a number, quantity/price >= 0, no future invoice dates ...)
  Uniqueness    20%  rows that are not duplicates (exact copies + conflicting document numbers)
  Consistency   15%  cells written the same way as the rest of their column
                     (one date format, one spelling of "Acme", no stray spaces) and rows where
                     amount = quantity x unit price
  Plausibility  10%  numeric cells that are not extreme outliers (beyond Q1-3xIQR .. Q3+3xIQR)

Overall = weighted sum. Grade: A >= 95, B >= 85, C >= 70, D >= 50, E below.
A file with any unresolved HIGH-severity issue is capped at grade B.
Consistency = formats (cells) when there is nothing else to check; when amount, quantity and
price columns exist it is HALF formats and HALF business arithmetic (rows), so a few billing
errors are not hidden among hundreds of well-formatted cells.
"Row health" = share of rows with no problem at all (easier to explain than cell ratios).

Every lost point is backed by an "issue": which rule, which column, how many cells,
example row numbers, and whether cleaning can fix it automatically or a person must review it.
"""
from collections import Counter
from datetime import datetime

import numpy as np
import pandas as pd

from app.analytics.common import FIELDS, SOURCE_ROW, missing_mask, pct, rnd, source_rows
from app.analytics.mapping import columns_for, protected_columns
from app.analytics.schema import EMAIL, ID_PATTERN, PHONE, PLAIN_NUMBER, URL, _date_label

WEIGHTS = {"completeness": 0.30, "validity": 0.25, "uniqueness": 0.20, "consistency": 0.15, "plausibility": 0.10}
GRADES = [(95, "A", "Excellent"), (85, "B", "Good"), (70, "C", "Fair"), (50, "D", "Poor"), (0, "E", "Critical")]
DOCUMENT_DATES = {"order_date", "invoice_date", "receipt_date", "payment_date", "transaction_date"}
PATTERNS = {"email": EMAIL, "url": URL, "phone": PHONE, "identifier": ID_PATTERN}


def grade(score):
    for limit, letter, label in GRADES:
        if score >= limit:
            return letter, label
    return "E", "Critical"


# ------------------------------------------------------------------ cell-level checks (also used by cleaning)
def whitespace_mask(series):
    """Cells with leading/trailing or double spaces: ' Acme', 'Acme  Ltd'."""
    def untidy(value):
        return isinstance(value, str) and value.strip() != "" and " ".join(value.split()) != value
    return pd.Series([untidy(value) for value in series], index=series.index, dtype=bool)


def canonical_spellings(series):
    """{'acme': 'Acme', ...}: for each label, its most frequent spelling (case/space-insensitive)."""
    values = series.dropna().map(lambda value: " ".join(str(value).split()))
    values = values[values != ""]
    spellings = {}
    for key, group in values.groupby(values.str.lower()):
        counts = Counter(group)
        if len(counts) > 1:
            spellings[key] = sorted(counts.items(), key=lambda item: (-item[1], item[0]))[0][0]
    return spellings


def variant_mask(series):
    """Cells whose spelling differs from the most common spelling of the same label ('ACME' vs 'Acme')."""
    spellings = canonical_spellings(series)
    if not spellings:
        return pd.Series(False, index=series.index)
    def is_variant(value):
        if value is None or (not isinstance(value, str) and pd.isna(value)):
            return False
        text = " ".join(str(value).split())
        canonical = spellings.get(text.lower())
        return canonical is not None and text != canonical
    return series.map(is_variant).astype(bool)


def date_format_mask(series, missing):
    """Cells written in a different date style than most of the column."""
    labels = series[~missing].map(lambda value: _date_label(str(value).strip()) if isinstance(value, str) else None).dropna()
    mask = pd.Series(False, index=series.index)
    if labels.nunique() > 1:
        dominant = labels.value_counts().index[0]
        mask.loc[labels.index[labels != dominant]] = True
    return mask


def formatted_number_mask(series, typed, missing):
    """Numbers written with symbols/commas when most of the column is plain (or the reverse)."""
    text = series[~missing & typed.notna()].map(lambda value: str(value).strip() if isinstance(value, str) else None).dropna()
    mask = pd.Series(False, index=series.index)
    if text.empty:
        return mask
    formatted = ~text.str.match(PLAIN_NUMBER)
    minority = formatted if formatted.sum() <= len(text) / 2 else ~formatted
    if 0 < minority.sum() < len(text):
        mask.loc[text.index[minority]] = True
    return mask


def invalid_type_mask(raw, typed, column, missing):
    """Filled cells that do not match the column's detected type."""
    kind, kind_type = column["kind"], column["detected_type"]
    if kind in {"numeric", "temporal", "boolean"}:
        return (~missing) & typed.isna()
    pattern = PATTERNS.get(kind_type)
    if pattern is None:
        return pd.Series(False, index=raw.index)
    text = raw[~missing].map(lambda value: str(value).strip())
    mask = pd.Series(False, index=raw.index)
    mask.loc[text.index] = ~text.str.match(pattern)
    return mask


# ------------------------------------------------------------------ scoring
def score_quality(raw_df, typed_df, schema, mapping, missing_report, duplicates, today=None):
    rows = len(raw_df)
    today = pd.Timestamp(today or datetime.now().date())
    field_of = {item["column"]: item["field"] for item in mapping["columns"]}
    issues = []
    problem_rows = pd.Series(False, index=raw_df.index)

    def add(dimension, severity, rule, column, mask_or_rows, message, fix, count=None):
        if isinstance(mask_or_rows, pd.Series) and severity != "info":
            problem_rows.loc[mask_or_rows.index[mask_or_rows.fillna(False).astype(bool)]] = True
        rows_list = source_rows(raw_df, mask_or_rows, 25) if isinstance(mask_or_rows, pd.Series) else mask_or_rows
        total = int(mask_or_rows.sum()) if isinstance(mask_or_rows, pd.Series) and count is None else count
        if total:
            issues.append({"dimension": dimension, "severity": severity, "rule": rule, "column": column,
                           "count": total, "message": message.format(n=total), "rows": rows_list, "fix": fix})

    filled_cells = invalid_cells = checked_consistency = inconsistent_cells = 0
    numeric_cells = extreme_cells = 0
    per_column = []

    for column in schema:
        name, kind = column["name"], column["kind"]
        raw, typed = raw_df[name], typed_df[name]
        field = field_of.get(name)
        missing = missing_mask(raw)
        problem_rows |= missing
        filled = int((~missing).sum())
        filled_cells += filled

        # ---- validity
        invalid = invalid_type_mask(raw, typed, column, missing)
        add("validity", "medium", "type", name, invalid,
            f"{{n}} value(s) in \"{name}\" are not valid {column['detected_type']} values.", "review")
        if kind == "numeric":
            if field and FIELDS[field].get("non_negative"):
                negative = typed < 0
                add("validity", "high", "negative", name, negative,
                    f"{{n}} negative {FIELDS[field]['label'].lower()} value(s) in \"{name}\".", "review")
                invalid |= negative.fillna(False)
            if column["detected_type"] == "percentage":
                outside = (typed < 0) | (typed > 100)
                add("validity", "medium", "percent_range", name, outside, f"{{n}} percentage(s) in \"{name}\" are outside 0-100%.", "review")
                invalid |= outside.fillna(False)
        if kind == "temporal":
            too_old = typed < pd.Timestamp("1990-01-01")
            add("validity", "medium", "old_date", name, too_old, f"{{n}} date(s) in \"{name}\" are before 1990, which is unlikely.", "review")
            invalid |= too_old.fillna(False)
            if field in DOCUMENT_DATES:
                future = typed > today + pd.Timedelta(days=1)
                add("validity", "high", "future_date", name, future,
                    f"{{n}} {FIELDS[field]['label'].lower()} value(s) in \"{name}\" are in the future.", "review")
                invalid |= future.fillna(False)
        column_invalid = int(invalid.sum())
        invalid_cells += column_invalid

        # ---- consistency
        inconsistent = pd.Series(False, index=raw.index)
        spaces = whitespace_mask(raw) & ~missing
        add("consistency", "low", "whitespace", name, spaces, f"{{n}} value(s) in \"{name}\" have extra spaces.", "trim_whitespace")
        inconsistent |= spaces
        if kind in {"categorical", "text"} and column["detected_type"] not in {"email", "url"}:
            variants = variant_mask(raw.where(~missing))
            add("consistency", "medium", "spelling", name, variants,
                f"{{n}} value(s) in \"{name}\" are spelled differently from the usual spelling (e.g. capital letters).", "standardize_categories")
            inconsistent |= variants
        if kind == "temporal":
            formats = date_format_mask(raw, missing)
            add("consistency", "medium", "date_format", name, formats,
                f"{{n}} date(s) in \"{name}\" use a different date format from the rest of the column.", "fix_types")
            inconsistent |= formats
        if kind == "numeric":
            formatted = formatted_number_mask(raw, typed, missing)
            add("consistency", "low", "number_format", name, formatted,
                f"{{n}} number(s) in \"{name}\" are written differently (currency symbols, commas or brackets).", "fix_types")
            inconsistent |= formatted
        column_inconsistent = int((inconsistent & ~missing).sum())
        checked_consistency += filled
        inconsistent_cells += column_inconsistent

        # ---- plausibility (extreme outliers, numbers only)
        column_extreme = 0
        if kind == "numeric" and column["detected_type"] != "identifier":
            values = typed.dropna()
            numeric_cells += len(values)
            if len(values) >= 8:
                q1, q3 = np.percentile(values, [25, 75])
                iqr = q3 - q1
                if iqr > 0:
                    extreme = (typed < q1 - 3 * iqr) | (typed > q3 + 3 * iqr)
                    column_extreme = int(extreme.sum())
                    extreme_cells += column_extreme
                    add("plausibility", "medium", "extreme_outlier", name, extreme,
                        f"{{n}} extreme value(s) in \"{name}\" (outside {rnd(q1 - 3 * iqr, 2)} to {rnd(q3 + 3 * iqr, 2)}). "
                        "They may be errors or genuine exceptions: review before changing.", "review")

        column_missing = int(missing.sum())
        scores = {
            "completeness": round(100 - pct(column_missing, rows), 2) if rows else 100.0,
            "validity": round(100 - pct(column_invalid, filled), 2) if filled else 100.0,
            "consistency": round(100 - pct(column_inconsistent, filled), 2) if filled else 100.0,
        }
        scores["overall"] = round(0.4 * scores["completeness"] + 0.35 * scores["validity"] + 0.25 * scores["consistency"], 2)
        per_column.append({"column": name, **scores, "missing": column_missing, "invalid": column_invalid,
                           "inconsistent": column_inconsistent, "extreme": column_extreme})

    # ---- completeness issues (per column)
    protected_names = protected_columns(schema, mapping, True)
    for item in missing_report["columns"]:
        if item["missing"]:
            protected = item["column"] in protected_names
            severity = "high" if item["missing_pct"] >= 20 else "medium" if item["missing_pct"] >= 5 else "low"
            tokens = f" (including {item['disguised']} written as {', '.join(repr(t['token']) for t in item['tokens'][:3])})" if item["disguised"] else ""
            issues.append({"dimension": "completeness", "severity": severity, "rule": "missing", "column": item["column"],
                           "count": item["missing"], "rows": item["rows"],
                           "message": f"{item['missing']} blank value(s) in \"{item['column']}\" ({item['missing_pct']}%){tokens}.",
                           "fix": "review" if protected else "missing_values"})

    # ---- arithmetic consistency: amount = quantity x unit price (+ tax - discount)
    money = columns_for(mapping, "quantity", "unit_price", "amount", "tax_amount", "discount")
    arithmetic_rows = arithmetic_wrong = 0
    if {"quantity", "unit_price", "amount"} <= set(money):
        q, p, a = (typed_df[money[key]] for key in ("quantity", "unit_price", "amount"))
        tax = typed_df[money["tax_amount"]].fillna(0) if "tax_amount" in money else 0
        discount = typed_df[money["discount"]].fillna(0) if "discount" in money else 0
        both = q.notna() & p.notna() & a.notna()
        if "tax_amount" in money:
            both &= typed_df[money["tax_amount"]].notna()      # blank tax: the row cannot be checked
        expected = q * p
        tolerance = np.maximum(1.0, 0.01 * a.abs())
        ok = ((a - expected).abs() <= tolerance) | ((a - (expected + tax - discount)).abs() <= tolerance)
        wrong = both & ~ok
        arithmetic_rows = int(both.sum())
        arithmetic_wrong = int(wrong.sum())
        add("consistency", "high", "arithmetic", money["amount"], wrong,
            f"{{n}} row(s) where {money['amount']} is not {money['quantity']} x {money['unit_price']}"
            + (f" (+ {money['tax_amount']})" if "tax_amount" in money else "") + ". Possible pricing or billing errors.", "review")

    # ---- uniqueness issues
    exact = duplicates["exact"]["extra_rows"]
    if exact:
        issues.append({"dimension": "uniqueness", "severity": "medium", "rule": "exact_duplicate", "column": None, "count": exact,
                       "rows": [row for group in duplicates["exact"]["groups"] for row in group["rows"][1:]][:25],
                       "message": f"{exact} row(s) are exact copies of an earlier row.", "fix": "remove_duplicates"})
    for key in duplicates["keys"]:
        if key["conflicts"]:
            rows_list = [row for group in key["groups"] if group["kind"] == "conflict" for row in group["rows"]][:25]
            issues.append({"dimension": "uniqueness", "severity": "high", "rule": "conflicting_key", "column": key["column"],
                           "count": key["conflict_rows"], "rows": rows_list,
                           "message": f"{key['conflicts']} {(key['label'] or key['column']).lower()} value(s) appear on rows with different details "
                                      "(possible duplicate documents).", "fix": "review"})
    if duplicates["near"]["extra_rows"]:
        issues.append({"dimension": "uniqueness", "severity": "info", "rule": "near_duplicate", "column": None,
                       "count": duplicates["near"]["extra_rows"],
                       "rows": [row for group in duplicates["near"]["groups"] for row in group["rows"]][:25],
                       "message": f"{duplicates['near']['extra_rows']} row(s) match another row once spaces and capital letters are ignored.",
                       "fix": "review"})
    for column in schema:
        if column.get("ambiguous_dates") and column["kind"] == "temporal":
            issues.append({"dimension": "consistency", "severity": "info", "rule": "ambiguous_dates", "column": column["name"],
                           "count": column["filled"], "rows": [],
                           "message": f"Dates in \"{column['name']}\" could be day-first or month-first (no day above 12). "
                                      "Read as day-first (DD/MM/YYYY).", "fix": "review"})

    duplicate_rows = exact + duplicates.get("conflict_rows", 0)
    if SOURCE_ROW in raw_df.columns:
        flagged = [row for group in duplicates["exact"]["groups"] for row in group["rows"][1:]]
        flagged += [row for key in duplicates["keys"] for group in key["groups"] if group["kind"] != "line_items" for row in group["rows"]]
        problem_rows |= raw_df[SOURCE_ROW].isin(flagged)
    format_consistency = 100 - pct(inconsistent_cells, checked_consistency) if checked_consistency else 100.0
    if arithmetic_rows:
        consistency = 0.5 * format_consistency + 0.5 * (100 - pct(arithmetic_wrong, arithmetic_rows))
    else:
        consistency = format_consistency
    dimensions = {
        "completeness": round(100 - missing_report["missing_pct"], 2),
        "validity": round(100 - pct(invalid_cells, filled_cells), 2) if filled_cells else 100.0,
        "uniqueness": round(100 - pct(duplicate_rows, rows), 2) if rows else 100.0,
        "consistency": round(consistency, 2),
        "plausibility": round(100 - pct(extreme_cells, numeric_cells), 2) if numeric_cells else 100.0,
    }
    dimensions = {key: max(0.0, min(100.0, value)) for key, value in dimensions.items()}
    overall = round(sum(dimensions[key] * weight for key, weight in WEIGHTS.items()), 2)
    letter, label = grade(overall)
    high_issues = sum(1 for issue in issues if issue["severity"] == "high")
    interpretation = f"{label} data quality"
    if letter == "A" and high_issues:
        # Rule: a file with unresolved serious issues (billing errors, duplicate invoices ...) is never "Excellent".
        letter, interpretation = "B", f"Good data quality, but {high_issues} serious issue(s) need review"
    severity_order = {"high": 0, "medium": 1, "low": 2, "info": 3}
    issues.sort(key=lambda issue: (severity_order[issue["severity"]], -issue["count"]))
    return {
        "overall_score": overall, "grade": letter, "interpretation": interpretation,
        "dimensions": dimensions, "weights": WEIGHTS,
        "row_health": round(100 - pct(int(problem_rows.sum()), rows), 2) if rows else 100.0,
        "metrics": {
            "rows": rows, "columns": len(schema), "total_cells": missing_report["total_cells"],
            "missing_cells": missing_report["missing_cells"], "filled_cells": filled_cells, "invalid_cells": invalid_cells,
            "checked_consistency": checked_consistency, "inconsistent_cells": inconsistent_cells,
            "arithmetic_rows_checked": arithmetic_rows, "arithmetic_errors": arithmetic_wrong, "duplicate_rows": duplicate_rows,
            "rows_with_problems": int(problem_rows.sum()), "high_issues": sum(1 for issue in issues if issue["severity"] == "high"),
            "numeric_cells": numeric_cells, "extreme_cells": extreme_cells,
        },
        "columns": per_column,
        "issues": issues,
    }
