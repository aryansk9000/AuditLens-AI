"""
inspector.py - validates ONE uploaded file and builds its preview (Phase 3).

What it answers for every file:
  1. Can it be read at all?   (format, encoding, separator, Excel sheet)
  2. How big is it?           (rows, columns)
  3. What do the columns look like?  (type, blanks, unique values, samples)
  4. Is anything wrong?       (issues with a level: error / warning / info)
  5. What does it look like?  (the first rows, as a preview table)

The original file is only READ, never changed.
Deeper work (schema mapping, cleaning, statistics) happens in Phase 4.
"""
import csv
import io
import json
import math
import os
import time
from datetime import date, datetime

import numpy as np
import pandas as pd

FORMATS = {
    ".csv": "CSV", ".tsv": "TSV", ".txt": "TXT",
    ".xlsx": "Excel", ".xls": "Excel", ".ods": "OpenDocument",
    ".json": "JSON", ".jsonl": "JSON Lines", ".ndjson": "JSON Lines",
    ".xml": "XML", ".parquet": "Parquet",
}
TEXT_FORMATS = {".csv", ".tsv", ".txt", ".json", ".jsonl", ".ndjson", ".xml"}
DELIMITERS = {",": "comma", "\t": "tab", ";": "semicolon", "|": "pipe"}
RESERVED_COLUMN = "_auditlens_source_row"   # used internally by the analysis pipeline
PREVIEW_ROWS = 20
SAMPLE_VALUES = 3


class FileProblem(Exception):
    """A problem that makes the file unreadable (status: invalid)."""


# ---------------------------------------------------------------- reading
def _decode(raw):
    """Return (text, encoding). UTF-8 first, then Windows-1252 (Excel's usual CSV export)."""
    if b"\x00" in raw[:4096]:
        raise FileProblem("This looks like a binary file, not text. Check that the file extension is correct.")
    for encoding in ("utf-8-sig", "cp1252"):
        try:
            return raw.decode(encoding), encoding
        except UnicodeDecodeError:
            continue
    return raw.decode("latin-1"), "latin-1"


def _sniff_delimiter(text, extension):
    """Find the separator from the first lines. TSV is always tab."""
    if extension == ".tsv":
        return "\t"
    sample = "\n".join(text.splitlines()[:20])
    try:
        return csv.Sniffer().sniff(sample, delimiters="".join(DELIMITERS)).delimiter
    except csv.Error:
        first = sample.splitlines()[0] if sample else ""
        counts = {d: first.count(d) for d in DELIMITERS}
        best = max(counts, key=counts.get)
        if counts[best]:
            return best
        return "," if extension == ".csv" else "\t"


def _read_delimited(path, extension, info, as_text=False):
    with open(path, "rb") as handle:
        raw = handle.read()
    text, encoding = _decode(raw)
    if not text.strip():
        raise FileProblem("The file is empty.")
    delimiter = _sniff_delimiter(text, extension)
    info["encoding"] = "UTF-8" if encoding == "utf-8-sig" else encoding.upper()
    info["delimiter"] = DELIMITERS.get(delimiter, repr(delimiter))
    if encoding != "utf-8-sig":
        info["issues"].append(_issue("info", "ENCODING", f"Read with {info['encoding']} encoding (not UTF-8). Special characters may need checking."))

    # Duplicate header names: pandas silently renames them (amount, amount.1), so check the raw header.
    header = next(csv.reader(io.StringIO(text.lstrip("\ufeff")), delimiter=delimiter), [])
    seen, duplicates = set(), []
    for name in (h.strip() for h in header):
        if name and name in seen and name not in duplicates:
            duplicates.append(name)
        seen.add(name)
    if duplicates:
        info["issues"].append(_issue("warning", "DUPLICATE_HEADERS", f"Repeated column name(s): {', '.join(duplicates[:5])}. They were renamed with .1, .2 for the preview."))

    try:
        if as_text:
            # Phase 4 analysis: every cell as typed in the file ("N/A" stays "N/A", "007" stays "007").
            return pd.read_csv(io.StringIO(text.lstrip("\ufeff")), sep=delimiter, skip_blank_lines=True,
                               dtype=str, keep_default_na=False)
        return pd.read_csv(io.StringIO(text.lstrip("\ufeff")), sep=delimiter, skip_blank_lines=True)
    except pd.errors.ParserError as error:
        raise FileProblem(f"Rows have different numbers of cells ({str(error).splitlines()[-1].strip()}). Check for an unquoted separator inside a value.")
    except pd.errors.EmptyDataError:
        raise FileProblem("The file has no columns.")


def _read_excel(path, info):
    try:
        workbook = pd.ExcelFile(path)
    except Exception as error:
        raise FileProblem(f"This workbook could not be opened: {error}")
    sheets = workbook.sheet_names
    info["sheets"] = sheets
    for name in sheets:
        frame = pd.read_excel(workbook, sheet_name=name)
        if not frame.dropna(how="all").empty:
            info["sheet"] = name
            if len(sheets) > 1:
                info["issues"].append(_issue("info", "SHEETS", f"The workbook has {len(sheets)} sheets. The first sheet with data, \"{name}\", is used."))
            return frame
    raise FileProblem("Every sheet in this workbook is empty.")


def _read_json(path, info):
    with open(path, "rb") as handle:
        text, _encoding = _decode(handle.read())
    try:
        payload = json.loads(text)
    except json.JSONDecodeError as error:
        raise FileProblem(f"Invalid JSON at line {error.lineno}, column {error.colno}: {error.msg}.")
    if isinstance(payload, dict) and isinstance(payload.get("data"), list):
        payload = payload["data"]
    if isinstance(payload, list):
        if not payload:
            raise FileProblem("The JSON array is empty.")
        if not all(isinstance(item, dict) for item in payload):
            raise FileProblem("The JSON array must contain objects (one object per record).")
        nested = any(isinstance(value, (dict, list)) for item in payload[:200] for value in item.values())
        if nested:
            info["issues"].append(_issue("info", "NESTED_JSON", "Nested fields were flattened into columns such as address.city."))
            return pd.json_normalize(payload)
        return pd.DataFrame(payload)
    if isinstance(payload, dict):
        try:
            return pd.DataFrame(payload)
        except ValueError:
            raise FileProblem("This JSON object is not a table. Use an array of records, or {\"data\": [...]}.")
    raise FileProblem("JSON must contain an array of records or an object of columns.")


def _read_json_lines(path):
    try:
        return pd.read_json(path, lines=True)
    except ValueError as error:
        raise FileProblem(f"Each line must be one JSON object: {error}")


def _read_xml(path):
    try:
        return pd.read_xml(path)
    except Exception as error:
        raise FileProblem(f"The XML could not be read as a table of repeated records: {error}")


def _read_parquet(path):
    try:
        return pd.read_parquet(path)
    except Exception as error:
        raise FileProblem(f"This Parquet file could not be opened: {error}")


def read_table(path, extension, info, as_text=False):
    if extension in {".csv", ".tsv", ".txt"}:
        return _read_delimited(path, extension, info, as_text)
    if extension in {".xlsx", ".xls", ".ods"}:
        return _read_excel(path, info)
    if extension == ".json":
        return _read_json(path, info)
    if extension in {".jsonl", ".ndjson"}:
        return _read_json_lines(path)
    if extension == ".xml":
        return _read_xml(path)
    if extension == ".parquet":
        return _read_parquet(path)
    raise FileProblem(f"Unsupported format \"{extension}\". Supported: {', '.join(sorted(FORMATS))}.")


# ---------------------------------------------------------------- describing
def _issue(level, code, message):
    return {"level": level, "code": code, "message": message}


def json_value(value):
    """Turn any pandas/numpy value into something JSON can hold."""
    if value is None or value is pd.NaT:
        return None
    if isinstance(value, (list, dict)):
        text = json.dumps(value, default=str)
        return text if len(text) <= 200 else text[:199] + "…"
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
        return number if math.isfinite(number) else str(number)
    if isinstance(value, (pd.Timestamp, datetime)):
        # 2026-01-03 00:00:00 -> "2026-01-03" (no time part when there is none)
        if (value.hour, value.minute, value.second, value.microsecond) == (0, 0, 0, 0):
            return value.date().isoformat()
        return value.isoformat()
    if isinstance(value, date):
        return value.isoformat()
    if isinstance(value, bytes):
        value = value.decode("utf-8", "replace")
    if isinstance(value, (int, str)):
        text = value if isinstance(value, str) else None
        if text is None:
            return value
        return text if len(text) <= 200 else text[:199] + "…"
    return json_value(str(value))


def _friendly_type(series):
    """A beginner-friendly type name. Phase 4 does full schema detection."""
    if pd.api.types.is_bool_dtype(series):
        return "boolean"
    if pd.api.types.is_integer_dtype(series):
        return "integer"
    if pd.api.types.is_float_dtype(series):
        values = series.dropna()
        if len(values) and (values % 1 == 0).all():
            return "integer"          # whole numbers with blanks are stored as float by pandas
        return "decimal"
    if pd.api.types.is_datetime64_any_dtype(series):
        return "date"
    values = series.dropna()
    if values.empty:
        return "empty"
    sample = values.astype(str).str.strip().head(200)
    numeric = pd.to_numeric(sample.str.replace(",", "", regex=False), errors="coerce")
    if numeric.notna().mean() >= 0.95:
        return "number (as text)"
    looks_like_date = sample.str.contains(r"\d{1,4}[-/.]\d{1,2}[-/.]\d{1,4}", regex=True)
    if looks_like_date.mean() >= 0.9:
        parsed = pd.to_datetime(sample, errors="coerce", format="mixed", dayfirst=False)
        if parsed.notna().mean() >= 0.9:
            return "date (as text)"
    return "text"


def describe(frame, info):
    """Column schema, quality counts, issues and the preview table."""
    frame.columns = [str(column).strip() if str(column).strip() else f"Unnamed: {i}" for i, column in enumerate(frame.columns)]
    if frame.columns.duplicated().any():
        repeated = sorted(set(frame.columns[frame.columns.duplicated()]))
        info["issues"].append(_issue("warning", "DUPLICATE_HEADERS", f"Repeated column name(s): {', '.join(repeated[:5])}."))
        counts = {}
        renamed = []
        for column in frame.columns:
            counts[column] = counts.get(column, -1) + 1
            renamed.append(column if counts[column] == 0 else f"{column}.{counts[column]}")
        frame.columns = renamed

    issues = info["issues"]
    if RESERVED_COLUMN in frame.columns:
        raise FileProblem(f"The column name \"{RESERVED_COLUMN}\" is reserved by AuditLens AI. Rename it and upload again.")

    empty_rows = int(frame.isna().all(axis=1).sum())
    if empty_rows:
        frame = frame[~frame.isna().all(axis=1)]
        issues.append(_issue("warning", "EMPTY_ROWS", f"{empty_rows} completely empty row(s)."))
    if frame.empty or len(frame.columns) == 0:
        raise FileProblem("The file has a header but no data rows.")

    rows, columns = int(len(frame)), int(len(frame.columns))
    unnamed = [c for c in frame.columns if c.startswith("Unnamed:")]
    if unnamed:
        issues.append(_issue("warning", "UNNAMED_COLUMNS", f"{len(unnamed)} column(s) have no header name."))
    empty_columns = [c for c in frame.columns if frame[c].isna().all()]
    if empty_columns:
        issues.append(_issue("warning", "EMPTY_COLUMNS", f"Completely empty column(s): {', '.join(empty_columns[:5])}."))
    if columns == 1 and info.get("delimiter"):
        issues.append(_issue("warning", "ONE_COLUMN", "Only one column was found. If the file should have more, check its separator."))

    missing_cells = int(frame.isna().sum().sum())
    total_cells = rows * columns
    missing_pct = round(100 * missing_cells / total_cells, 2) if total_cells else 0.0
    if missing_pct >= 20:
        issues.append(_issue("warning", "MANY_BLANKS", f"{missing_pct}% of all cells are blank."))
    elif missing_cells:
        issues.append(_issue("info", "BLANKS", f"{missing_cells} blank cell(s) ({missing_pct}%). Phase 4 cleaning handles these."))

    try:
        duplicate_rows = int(frame.astype(str).duplicated().sum())
    except Exception:
        duplicate_rows = 0
    if duplicate_rows:
        issues.append(_issue("warning", "DUPLICATE_ROWS", f"{duplicate_rows} row(s) are exact copies of an earlier row."))

    schema = []
    for column in frame.columns:
        series = frame[column]
        blanks = int(series.isna().sum())
        try:
            unique = int(series.nunique(dropna=True))
        except TypeError:
            unique = int(series.astype(str).nunique(dropna=True))
        schema.append({
            "name": column,
            "type": _friendly_type(series),
            "missing": blanks,
            "missing_pct": round(100 * blanks / rows, 2) if rows else 0.0,
            "unique": unique,
            "samples": [json_value(v) for v in series.dropna().head(SAMPLE_VALUES).tolist()],
        })

    head = frame.head(PREVIEW_ROWS)
    preview = {
        "columns": list(frame.columns),
        "rows": [[json_value(v) for v in row] for row in head.itertuples(index=False, name=None)],
    }
    return {
        "rows": rows, "columns": columns,
        "missing_cells": missing_cells, "missing_pct": missing_pct,
        "duplicate_rows": duplicate_rows, "empty_rows": empty_rows,
        "schema": schema, "preview": preview,
    }


def inspect_file(path, name=None):
    """Validate one file. Never raises: problems come back as issues."""
    started = time.perf_counter()
    name = name or os.path.basename(path)
    extension = os.path.splitext(name)[1].lower()
    info = {
        "name": name, "extension": extension, "format": FORMATS.get(extension, extension.upper().lstrip(".")),
        "encoding": None, "delimiter": None, "sheet": None, "sheets": None, "issues": [],
    }
    result = {"rows": 0, "columns": 0, "missing_cells": 0, "missing_pct": 0.0, "duplicate_rows": 0,
              "empty_rows": 0, "schema": [], "preview": {"columns": [], "rows": []}}
    try:
        if not os.path.isfile(path):
            raise FileProblem("The uploaded file could not be found on the server.")
        if os.path.getsize(path) == 0:
            raise FileProblem("The file is empty.")
        frame = read_table(path, extension, info)
        if not isinstance(frame, pd.DataFrame) or len(frame.columns) == 0:
            raise FileProblem("No table was found in this file.")
        if frame.empty:
            raise FileProblem("The file has a header but no data rows.")
        result = describe(frame, info)
    except FileProblem as problem:
        info["issues"].insert(0, _issue("error", "UNREADABLE", str(problem)))
    except Exception as error:  # an unexpected library error: report it, don't crash the batch
        info["issues"].insert(0, _issue("error", "READ_FAILED", f"The file could not be read: {error}"))

    levels = {issue["level"] for issue in info["issues"]}
    status = "invalid" if "error" in levels else "warning" if "warning" in levels else "valid"
    return {**info, **result, "status": status, "read_ms": round((time.perf_counter() - started) * 1000)}
