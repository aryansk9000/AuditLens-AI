"""
export.py - writes the cleaned dataset as a NEW file (the original is never overwritten).

output_format: "same" (the uploaded format; old .xls becomes .xlsx), "csv" or "xlsx".
"""
import json
import os
import re

import pandas as pd

from app.analytics.common import to_py

SAME_AS = {".xls": ".xlsx", ".txt": ".txt", ".ndjson": ".jsonl"}


def output_extension(source_extension, output_format):
    if output_format == "csv":
        return ".csv"
    if output_format == "xlsx":
        return ".xlsx"
    return SAME_AS.get(source_extension, source_extension)


def _records(df):
    return [{str(key): to_py(value, 100000) for key, value in row.items()} for row in df.to_dict(orient="records")]


def write_dataset(df, base_path, source_extension, output_format="same"):
    """Write df to base_path + extension. Returns (path, extension, note)."""
    extension = output_extension(source_extension, output_format)
    path = base_path + extension
    note = None
    if extension in {".csv", ".tsv", ".txt"}:
        df.to_csv(path, index=False, sep="," if extension == ".csv" else "\t", date_format="%Y-%m-%d", encoding="utf-8-sig" if extension == ".csv" else "utf-8")
    elif extension == ".xlsx":
        df.to_excel(path, index=False, engine="openpyxl")
    elif extension == ".ods":
        df.to_excel(path, index=False, engine="odf")
    elif extension == ".json":
        with open(path, "w", encoding="utf-8") as handle:
            json.dump(_records(df), handle, ensure_ascii=False, indent=2)
    elif extension == ".jsonl":
        with open(path, "w", encoding="utf-8") as handle:
            for record in _records(df):
                handle.write(json.dumps(record, ensure_ascii=False) + "\n")
    elif extension == ".parquet":
        try:
            df.to_parquet(path, index=False)
        except Exception:
            # Columns that still mix numbers and text (unfixed invalid cells) are stored as text.
            mixed = {column: "string" for column in df.columns if df[column].dtype == object}
            df.astype(mixed).to_parquet(path, index=False)
            note = "Columns that still mix numbers and text were saved as text."
    elif extension == ".xml":
        safe = df.copy()
        safe.columns = [re.sub(r"[^A-Za-z0-9_.-]", "_", str(column)) or "column" for column in safe.columns]
        safe.columns = ["_" + column if not re.match(r"[A-Za-z_]", column) else column for column in safe.columns]
        safe.to_xml(path, index=False, root_name="dataset", row_name="row")
        if list(safe.columns) != [str(column) for column in df.columns]:
            note = "Column names were adjusted to be valid XML tags."
    else:
        raise ValueError(f"Cannot write {extension} files.")
    if not os.path.exists(path):
        raise ValueError("The cleaned file could not be written.")
    return path, extension, note
