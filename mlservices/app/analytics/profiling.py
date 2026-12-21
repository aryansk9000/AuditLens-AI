"""
profiling.py - data profiling, missing values and duplicates (Phase 4).

profile_columns()    what each column contains: filled/blank, distinct values, top values,
                     a histogram (numbers), a monthly count (dates), text lengths
analyze_missing()    real blanks AND disguised blanks ("N/A", "-", "null"), patterns of
                     columns that are blank together, the rows with the most gaps
analyze_duplicates() exact duplicate rows, near duplicates (same after trimming/case),
                     and repeated document numbers (e.g. the same invoice number twice)
"""
from collections import Counter

import numpy as np
import pandas as pd

from app.analytics.common import FIELDS, SOURCE_ROW, data_columns, missing_mask, pct, rnd, source_rows, to_py

GROUP_LIMIT = 50      # duplicate groups kept in the report
ROW_LIMIT = 25        # example row numbers kept per item


# ====================================================================== profiling
def _histogram(values):
    """Equal-width bins for a numeric column (NumPy picks a sensible bin count, max 12)."""
    values = values[np.isfinite(values)]
    if values.size == 0:
        return None
    if values.min() == values.max():
        return {"edges": [rnd(values.min()), rnd(values.max())], "counts": [int(values.size)]}
    edges = np.histogram_bin_edges(values, bins="auto")
    if len(edges) > 13:
        edges = np.linspace(values.min(), values.max(), 13)
    counts, edges = np.histogram(values, bins=edges)
    return {"edges": [rnd(edge) for edge in edges], "counts": [int(count) for count in counts]}


def _top_values(series, total, limit=8):
    counts = series.dropna().map(lambda value: to_py(value, 80)).value_counts().head(limit)
    return [{"value": value, "count": int(count), "pct": pct(count, total)} for value, count in counts.items()]


def profile_columns(raw_df, typed_df, schema):
    rows = len(raw_df)
    profiles = []
    for column in schema:
        name = column["name"]
        typed = typed_df[name]
        missing = missing_mask(raw_df[name])
        filled = int((~missing).sum())
        profile = {
            "name": name, "type": column["detected_type"], "kind": column["kind"],
            "filled": filled, "missing": int(missing.sum()), "missing_pct": pct(missing.sum(), rows),
            "unique": column["unique"], "unique_pct": pct(column["unique"], filled),
            "top_values": _top_values(typed if column["kind"] != "numeric" else typed.round(4), filled),
        }
        if column["kind"] == "numeric":
            values = typed.dropna().to_numpy(dtype=float)
            profile["histogram"] = _histogram(values)
            if values.size:
                profile.update({"min": rnd(values.min()), "max": rnd(values.max()), "mean": rnd(values.mean()),
                                "median": rnd(np.median(values))})
        elif column["kind"] == "temporal":
            dates = typed.dropna()
            if len(dates):
                months = dates.dt.to_period("M").astype(str).value_counts().sort_index()
                profile.update({"min": to_py(dates.min()), "max": to_py(dates.max()),
                                "by_month": [{"month": month, "count": int(count)} for month, count in months.tail(24).items()]})
        elif column["kind"] in {"text", "categorical"}:
            lengths = typed.dropna().astype(str).str.len()
            if len(lengths):
                profile["length"] = {"min": int(lengths.min()), "mean": rnd(lengths.mean(), 1), "max": int(lengths.max())}
        profiles.append(profile)
    return profiles


# ====================================================================== missing values
def analyze_missing(raw_df, schema):
    columns = [column["name"] for column in schema]
    rows, total_cells = len(raw_df), len(raw_df) * len(columns)
    masks = {}
    per_column = []
    for name in columns:
        series = raw_df[name]
        blank = series.isna() | series.map(lambda value: isinstance(value, str) and value.strip() == "")
        mask = missing_mask(series)
        disguised = mask & ~blank
        tokens = Counter(str(value).strip() for value in series[disguised])
        masks[name] = mask
        per_column.append({
            "column": name, "missing": int(mask.sum()), "missing_pct": pct(mask.sum(), rows),
            "blank": int(blank.sum()), "disguised": int(disguised.sum()),
            "tokens": [{"token": token, "count": count} for token, count in tokens.most_common(5)],
            "rows": source_rows(raw_df, mask, ROW_LIMIT),
        })

    matrix = pd.DataFrame(masks, index=raw_df.index) if columns else pd.DataFrame(index=raw_df.index)
    row_counts = matrix.sum(axis=1) if columns else pd.Series(0, index=raw_df.index)
    any_missing = row_counts > 0

    # Which columns are blank TOGETHER? (e.g. email and phone missing in the same 12 rows)
    patterns = Counter()
    pattern_rows = {}
    for index in row_counts[any_missing].index:
        key = tuple(name for name in columns if matrix.at[index, name])
        patterns[key] += 1
        pattern_rows.setdefault(key, []).append(index)
    pattern_list = [{
        "columns": list(key), "rows": count, "pct": pct(count, rows),
        "examples": source_rows(raw_df, raw_df.index.isin(pattern_rows[key][:ROW_LIMIT])),
    } for key, count in patterns.most_common(8)]

    worst = row_counts[any_missing].sort_values(ascending=False, kind="stable").head(10)
    worst_rows = [{
        "row": int(raw_df.at[index, SOURCE_ROW]) if SOURCE_ROW in raw_df.columns else int(index) + 2,
        "missing": int(count), "columns": [name for name in columns if matrix.at[index, name]],
    } for index, count in worst.items()]

    missing_cells = int(matrix.to_numpy().sum()) if columns else 0
    return {
        "total_cells": total_cells, "missing_cells": missing_cells, "missing_pct": pct(missing_cells, total_cells),
        "disguised_cells": sum(item["disguised"] for item in per_column),
        "rows_with_missing": int(any_missing.sum()), "complete_rows": int(rows - any_missing.sum()),
        "complete_rows_pct": pct(rows - any_missing.sum(), rows),
        "empty_columns": [item["column"] for item in per_column if rows and item["missing"] == rows],
        "columns": per_column, "patterns": pattern_list, "worst_rows": worst_rows,
    }


# ====================================================================== duplicates
def _row_numbers(df, indices):
    if SOURCE_ROW in df.columns:
        return [int(df.at[index, SOURCE_ROW]) for index in indices]
    return [int(index) + 2 for index in indices]


def _groups(df, keys, limit=GROUP_LIMIT):
    """Rows that share the same key -> [{rows: [2, 9], first: 2, size: 2}, ...] (largest first)."""
    duplicated = keys.duplicated(keep=False)
    if not duplicated.any():
        return [], 0
    groups = []
    for _key, members in keys[duplicated].groupby(keys[duplicated], sort=False):
        rows = _row_numbers(df, members.index)
        groups.append({"rows": rows[:ROW_LIMIT], "size": len(rows), "first": rows[0]})
    groups.sort(key=lambda group: (-group["size"], group["first"]))
    extra = int(keys.duplicated(keep="first").sum())
    return groups[:limit], extra


def _row_key(frame, columns):
    """One string per row so whole rows can be compared."""
    if not columns:
        return pd.Series("", index=frame.index)
    text = frame[columns].map(lambda value: "" if value is None or (not isinstance(value, str) and pd.isna(value)) else str(value))
    return text.agg("\u241f".join, axis=1)


def analyze_duplicates(raw_df, typed_df, schema, mapping):
    columns = [column["name"] for column in schema]
    raw_text = raw_df[columns].map(lambda value: "" if value is None or (isinstance(value, float) and np.isnan(value)) else str(value))

    # 1. Exact: every cell identical, character for character.
    exact_key = _row_key(raw_text, columns)
    exact_groups, exact_extra = _groups(raw_df, exact_key)

    # 2. Near: identical after trimming spaces, ignoring case and reading numbers/dates as values.
    normal = pd.DataFrame(index=typed_df.index)
    for column in schema:
        series = typed_df[column["name"]]
        if column["kind"] == "numeric":
            normal[column["name"]] = series.round(2)
        elif column["kind"] == "temporal":
            normal[column["name"]] = series.dt.strftime("%Y-%m-%d %H:%M:%S").fillna("")
        else:
            normal[column["name"]] = series.map(lambda value: "" if pd.isna(value) else " ".join(str(value).lower().split()))
    near_key = _row_key(normal, columns)
    near_groups = []
    candidates = near_key[near_key.duplicated(keep=False)]
    for _key, members in candidates.groupby(candidates, sort=False):
        if exact_key.loc[members.index].nunique() < 2:
            continue      # every copy is character-for-character identical: already an exact duplicate
        rows = _row_numbers(raw_df, members.index)
        near_groups.append({"rows": rows[:ROW_LIMIT], "size": len(rows), "first": rows[0]})
    near_groups.sort(key=lambda group: (-group["size"], group["first"]))
    near_extra = int((near_key.duplicated(keep="first") & ~exact_key.duplicated(keep="first")).sum())

    # 3. Repeated keys: document numbers (and near-unique identifiers) used more than once.
    key_columns = []
    mapped = {item["column"]: item["field"] for item in mapping["columns"] if item["field"]}
    item_columns = [name for name, field in mapped.items() if field in ("item_code", "item_name")]
    for column in schema:
        name = column["name"]
        field = mapped.get(name)
        values = typed_df[name].dropna().astype(str).str.strip()
        if values.empty:
            continue
        unique_ratio = values.nunique() / len(values)
        is_document_key = bool(field and FIELDS[field].get("document_key"))
        if not (is_document_key or (column["detected_type"] == "identifier" and unique_ratio >= 0.9)):
            continue          # e.g. vendor_id in a transactions file repeats by design
        repeats = values[values.duplicated(keep=False)]
        if repeats.empty:
            continue
        groups = []
        for value, members in repeats.groupby(repeats, sort=False):
            rows = _row_numbers(raw_df, members.index)
            if exact_key.loc[members.index].nunique() == 1:
                kind = "exact_copy"           # the whole row was entered twice
            elif item_columns and normal.loc[members.index, item_columns].astype(str).agg("|".join, axis=1).is_unique:
                kind = "line_items"           # one document, several different items: normal
            else:
                kind = "conflict"             # same number, different details: needs review
            groups.append({"value": to_py(value), "rows": rows[:ROW_LIMIT], "size": len(rows), "kind": kind})
        order = {"conflict": 0, "exact_copy": 1, "line_items": 2}
        groups.sort(key=lambda group: (order[group["kind"]], -group["size"], str(group["value"])))
        risky = [group for group in groups if group["kind"] != "line_items"]
        key_columns.append({
            "column": name, "field": field, "label": FIELDS[field]["label"] if field else None,
            "repeated_values": len(groups), "unique_pct": pct(values.nunique(), len(values)),
            "conflicts": sum(group["kind"] == "conflict" for group in groups),
            "exact_copies": sum(group["kind"] == "exact_copy" for group in groups),
            "line_item_groups": sum(group["kind"] == "line_items" for group in groups),
            "suspicious_rows": sum(group["size"] - 1 for group in risky),
            "conflict_rows": sum(group["size"] - 1 for group in groups if group["kind"] == "conflict"),
            "groups": groups[:GROUP_LIMIT],
        })

    suspicious_extra = max([item["suspicious_rows"] for item in key_columns] or [0])
    return {
        "exact": {"extra_rows": exact_extra, "groups": exact_groups},
        "near": {"extra_rows": near_extra, "groups": near_groups[:GROUP_LIMIT]},
        "keys": key_columns,
        "suspicious_key_rows": suspicious_extra,
        "conflict_rows": max([item["conflict_rows"] for item in key_columns] or [0]),
    }
