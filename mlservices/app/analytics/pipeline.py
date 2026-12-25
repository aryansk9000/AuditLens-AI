"""
pipeline.py - the Phase 4 analysis, start to finish.

  read (every cell as text) -> detect schema -> map columns -> profile -> missing values
  -> duplicates -> descriptive statistics -> quality score (before)
  -> anomaly screening (rules + statistics from Phase 1, overall risk engine from Phase 8 for invoice files)
  -> cleaning (logged) -> quality score again on the cleaned data (after)
  -> insights -> cleaned file + Excel report
"""
import os
import time
from datetime import datetime

import pandas as pd

from app.analytics.cleaning import clean, normalize_options
from app.analytics.common import FIELDS, SOURCE_ROW, data_columns, missing_mask, pct, to_py
from app.analytics.descriptive import describe
from app.analytics.export import write_dataset
from app.analytics.mapping import map_columns
from app.analytics.profiling import analyze_duplicates, analyze_missing, profile_columns
from app.analytics.quality import score_quality
from app.analytics.report import write_report
from app.analytics.schema import detect_schema, type_summary
from app.ingestion.inspector import FORMATS, FileProblem, read_table

ANALYTICS_VERSION = 4


class Timer:
    def __init__(self):
        self.steps, self.last, self.start = [], time.perf_counter(), time.perf_counter()

    def lap(self, name):
        now = time.perf_counter()
        self.steps.append({"step": name, "ms": round((now - self.last) * 1000)})
        self.last = now

    def total(self):
        return round((time.perf_counter() - self.start) * 1000)


def load(path, name):
    extension = os.path.splitext(name or path)[1].lower()
    if extension not in FORMATS:
        raise ValueError(f"Unsupported format \"{extension}\".")
    info = {"issues": []}
    try:
        frame = read_table(path, extension, info, as_text=True)
    except FileProblem as problem:
        raise ValueError(str(problem)) from problem
    frame.columns = [str(column).strip() or f"column_{i + 1}" for i, column in enumerate(frame.columns)]
    if SOURCE_ROW in frame.columns:
        raise ValueError(f"The column name \"{SOURCE_ROW}\" is reserved by AuditLens AI. Rename it and upload again.")
    if frame.empty or not len(frame.columns):
        raise ValueError("The dataset has no data rows.")
    frame = frame.reset_index(drop=True)
    frame.insert(0, SOURCE_ROW, range(2, len(frame) + 2))     # row 1 is the header
    return frame, extension, info


def _overall_risk(file):
    """Row-level results of the Phase 8 overall risk engine, or None (not trained, not an invoice file, too small)."""
    if not file:
        return None
    try:
        from app.ml.hybrid import screen_lines
        return screen_lines(file)
    except Exception:               # the simple screening below still works
        return None


def _anomalies(typed_df, file=None):
    """Rules and statistics per cell, plus one row-level check: the overall risk engine (Phase 8) for invoice files,
    else the simple Phase 1 screening, which works on any table."""
    try:
        from app.anomaly.anomaly_engine import analyze_anomalies
        from app.remidiation.suggestions import generate_suggestions
        engine_df = typed_df.copy()
        analysis = analyze_anomalies(engine_df, statistical_method="iqr", contamination=0.05, ml_analysis=_overall_risk(file))
        suggestions = generate_suggestions(engine_df, analysis.get("findings", []))
        return {"status": "completed", **analysis}, suggestions
    except Exception as error:      # never lose the analytics because the screening failed
        return {"status": "failed", "reason": str(error), "findings": [], "summary": {}}, []


def build_insights(result):
    """Short plain-English observations, most important first."""
    notes = []
    before, after = result["quality"]["before"], result["quality"]["after"]
    notes.append(f"Data quality is {before['overall_score']}/100 (grade {before['grade']}: {before['interpretation'][0].lower() + before['interpretation'][1:]})"
                 + (f"; after cleaning it is {after['overall_score']} (grade {after['grade']})." if after["overall_score"] != before["overall_score"] else "."))
    notes.append(f"{before['metrics']['rows'] - before['metrics']['rows_with_problems']} of {before['metrics']['rows']} rows "
                 f"({before['row_health']}%) have no problem at all.")
    document = result["mapping"]["document_type"]
    if document["type"] != "general":
        notes.append(f"Detected document type: {document['label']} (found {', '.join(document['evidence'][:4])}).")
    for issue in [i for i in before["issues"] if i["severity"] == "high"][:3]:
        notes.append(issue["message"])
    worst = max(result["missing"]["columns"], key=lambda item: item["missing_pct"], default=None)
    if worst and worst["missing_pct"] >= 5:
        notes.append(f"\"{worst['column']}\" is the most incomplete column: {worst['missing_pct']}% blank.")
    if result["missing"]["disguised_cells"]:
        notes.append(f"{result['missing']['disguised_cells']} cell(s) only look filled: they hold placeholders such as N/A or '-'.")
    for name, summary in result["statistics"]["numeric"].items():
        if summary["skewness"] is not None and abs(summary["skewness"]) > 1 and summary["count"] >= 8:
            notes.append(f"\"{name}\" is {summary['shape']}: the median ({summary['median']}) describes a typical value better than the mean ({summary['mean']}).")
            break
    pairs = [pair for pair in result["statistics"]["correlation"]["pairs"] if pair["significant"] and abs(pair["pearson"]) >= 0.6]
    if pairs:
        pair = pairs[0]
        notes.append(f"\"{pair['a']}\" and \"{pair['b']}\" move together ({pair['strength']}, r = {pair['pearson']}).")
    for name, summary in result["statistics"]["categorical"].items():
        if summary["unique"] >= 3 and summary["top_pct"] >= 40 and summary["count"] >= 10:
            notes.append(f"\"{summary['top']}\" makes up {summary['top_pct']}% of \"{name}\".")
            break
    for name, summary in result["statistics"]["dates"].items():
        notes.append(f"\"{name}\" runs from {summary['min']} to {summary['max']} ({summary['span_days']} days).")
        break
    cleaning = result["cleaning"]
    if cleaning["changes_total"] or cleaning["rows_removed"]:
        notes.append(f"Cleaning changed {cleaning['changes_total']} cell(s) and removed {cleaning['rows_removed']} row(s); every change is in the cleaning log.")
    return notes[:10]


def analyze_file(path, name=None, options=None, mapping_overrides=None, cleaned_base=None, report_path=None, today=None):
    """Run the full analysis. Writes the cleaned file / report only when paths are given."""
    timer = Timer()
    name = name or os.path.basename(path)
    options = normalize_options(options)
    raw, extension, read_info = load(path, name)
    timer.lap("read")

    schema, typed = detect_schema(raw)
    timer.lap("schema")
    mapping = map_columns(schema, mapping_overrides, name)
    timer.lap("mapping")
    profile = profile_columns(raw, typed, schema)
    missing = analyze_missing(raw, schema)
    duplicates = analyze_duplicates(raw, typed, schema, mapping)
    timer.lap("profiling")
    statistics = describe(typed, schema, today)
    timer.lap("statistics")
    quality_before = score_quality(raw, typed, schema, mapping, missing, duplicates, today)
    timer.lap("quality")
    anomalies, suggestions = _anomalies(typed, {"path": path, "name": name, "mapping": mapping_overrides or {}})
    timer.lap("anomalies")

    cleaned, cleaning = clean(raw, typed, schema, mapping, options)
    timer.lap("cleaning")

    # Score the cleaned data the same way, keeping the same column mapping.
    keep = {item["column"]: item["field"] for item in mapping["columns"] if item["column"] in cleaned.columns}
    schema_after, typed_after = detect_schema(cleaned)
    mapping_after = map_columns(schema_after, keep, name)
    missing_after = analyze_missing(cleaned, schema_after)
    duplicates_after = analyze_duplicates(cleaned, typed_after, schema_after, mapping_after)
    quality_after = score_quality(cleaned, typed_after, schema_after, mapping_after, missing_after, duplicates_after, today)
    timer.lap("quality after")

    output = cleaned[data_columns(cleaned)]
    result = {
        "ok": True,
        "analytics_version": ANALYTICS_VERSION,
        "analysed_at": datetime.now().isoformat(timespec="seconds"),
        "dataset": {
            "name": name, "format": FORMATS[extension], "extension": extension,
            "rows": int(len(raw)), "columns": len(schema), "cells": len(raw) * len(schema),
            "cleaned_rows": int(len(output)), "cleaned_columns": int(len(output.columns)),
            "encoding": read_info.get("encoding"), "delimiter": read_info.get("delimiter"), "sheet": read_info.get("sheet"),
            "types": type_summary(schema),
        },
        "schema": schema,
        "mapping": mapping,
        "profile": profile,
        "missing": missing,
        "duplicates": duplicates,
        "statistics": statistics,
        "quality": {"before": quality_before, "after": quality_after},
        "cleaning": cleaning,
        "anomalies": anomalies,
        "suggestions": suggestions,
        "preview": {
            "columns": [str(column) for column in output.columns],
            "rows": [[to_py(value, 80) for value in row] for row in output.head(20).itertuples(index=False)],
        },
    }
    result["insights"] = build_insights(result)

    if cleaned_base:
        cleaned_path, cleaned_extension, note = write_dataset(output, cleaned_base, extension, options["output_format"])
        result["cleaned_file"] = {"path": cleaned_path, "extension": cleaned_extension, "format": cleaned_extension.lstrip("."),
                                  "size": os.path.getsize(cleaned_path), "note": note}
    timer.lap("export")
    if report_path:
        matrix = pd.DataFrame({column["name"]: missing_mask(raw[column["name"]]) for column in schema}) if schema else None
        write_report(report_path, result, matrix, typed)
        result["report_file"] = {"path": report_path, "size": os.path.getsize(report_path)}
    timer.lap("report")
    result["timing"] = {"total_ms": timer.total(), "steps": timer.steps}
    return result
