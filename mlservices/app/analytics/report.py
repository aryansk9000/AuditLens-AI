"""
report.py - the downloadable Excel data quality report (OpenPyXL + Matplotlib/Seaborn).

Sheets: Summary, Quality issues, Columns, Statistics, Missing values, Duplicates,
Cleaning log, Charts (quality dimensions, missing-value map, correlation heatmap).
"""
import io

import matplotlib
matplotlib.use("Agg")     # draw to files, no window
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd
import seaborn as sns
from openpyxl import Workbook
from openpyxl.drawing.image import Image
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter

GREEN = "126B40"
HEADER = PatternFill("solid", fgColor=GREEN)
SOFT = PatternFill("solid", fgColor="E8F5EE")
WHITE_BOLD = Font(bold=True, color="FFFFFF")
TITLE = Font(bold=True, size=16, color="13253F")
BOLD = Font(bold=True)


def _table(sheet, rows, columns, start_row=1, title=None):
    """Write a header + rows; returns the next free row."""
    row = start_row
    if title:
        sheet.cell(row=row, column=1, value=title).font = Font(bold=True, size=12, color=GREEN)
        row += 1
    for col, name in enumerate(columns, start=1):
        cell = sheet.cell(row=row, column=col, value=name)
        cell.fill, cell.font = HEADER, WHITE_BOLD
        cell.alignment = Alignment(vertical="center", wrap_text=True)
    for values in rows:
        row += 1
        for col, value in enumerate(values, start=1):
            if isinstance(value, (list, dict)):
                value = ", ".join(str(item) for item in value) if isinstance(value, list) else str(value)
            cell = sheet.cell(row=row, column=col, value=value)
            if cell.data_type == "f":           # text from a file that starts with "=" stays text, never a live formula
                cell.data_type = "s"
    if not rows:
        row += 1
        sheet.cell(row=row, column=1, value="None").font = Font(italic=True, color="888888")
    return row + 2


def _widths(sheet, maximum=60):
    for column_cells in sheet.columns:
        length = max((len(str(cell.value)) for cell in column_cells if cell.value is not None), default=8)
        sheet.column_dimensions[get_column_letter(column_cells[0].column)].width = min(maximum, max(10, length + 2))


def _png(figure):
    buffer = io.BytesIO()
    figure.savefig(buffer, format="png", dpi=110, bbox_inches="tight")
    plt.close(figure)
    buffer.seek(0)
    return buffer


def _charts(result, raw_missing_matrix, typed_df):
    images = []
    before, after = result["quality"]["before"]["dimensions"], result["quality"]["after"]["dimensions"]
    names = list(before)
    figure, axis = plt.subplots(figsize=(7, 3.4))
    x = np.arange(len(names))
    axis.bar(x - 0.2, [before[n] for n in names], 0.4, label="Before cleaning", color="#9fb3c8")
    axis.bar(x + 0.2, [after[n] for n in names], 0.4, label="After cleaning", color="#1fa35f")
    axis.set_xticks(x, [n.capitalize() for n in names])
    axis.set_ylim(0, 105)
    axis.set_ylabel("Score (0-100)")
    axis.set_title("Data quality dimensions")
    axis.legend(loc="lower right")
    sns.despine(ax=axis)
    images.append(("Quality dimensions", _png(figure)))

    if raw_missing_matrix is not None and raw_missing_matrix.to_numpy().any():
        sample = raw_missing_matrix.head(300).astype(int)
        figure, axis = plt.subplots(figsize=(min(12, 1 + 0.6 * sample.shape[1]), 4))
        sns.heatmap(sample.T, cbar=False, cmap=["#e8f5ee", "#d93a3a"], ax=axis, yticklabels=True, xticklabels=False)
        axis.set_xlabel(f"Rows (first {len(sample)}) - red = missing")
        axis.set_title("Missing-value map")
        images.append(("Missing-value map", _png(figure)))

    correlation = result["statistics"]["correlation"]
    if len(correlation["columns"]) >= 2:
        matrix = pd.DataFrame(correlation["pearson"], index=correlation["columns"], columns=correlation["columns"]).astype(float)
        size = min(10, 2 + 0.7 * len(matrix))
        figure, axis = plt.subplots(figsize=(size, size * 0.8))
        sns.heatmap(matrix, annot=len(matrix) <= 10, fmt=".2f", cmap="RdYlGn", vmin=-1, vmax=1, square=True, ax=axis)
        axis.set_title("Correlation (Pearson r)")
        images.append(("Correlation heatmap", _png(figure)))
    return images


def write_report(path, result, raw_missing_matrix=None, typed_df=None):
    workbook = Workbook()
    q_before, q_after = result["quality"]["before"], result["quality"]["after"]
    dataset = result["dataset"]

    # ---- Summary
    sheet = workbook.active
    sheet.title = "Summary"
    sheet["A1"] = "AuditLens AI - Data quality report"
    sheet["A1"].font = TITLE
    facts = [
        ("File", dataset["name"]), ("Analysed at", result["analysed_at"]),
        ("Document type", f"{result['mapping']['document_type']['label']} (confidence {result['mapping']['document_type']['confidence']})"),
        ("Rows / columns (original)", f"{dataset['rows']} / {dataset['columns']}"),
        ("Rows / columns (cleaned)", f"{dataset['cleaned_rows']} / {dataset['cleaned_columns']}"),
        ("Quality score before", f"{q_before['overall_score']} ({q_before['grade']}, {q_before['interpretation']})"),
        ("Quality score after", f"{q_after['overall_score']} ({q_after['grade']}, {q_after['interpretation']})"),
        ("Cells changed by cleaning", result["cleaning"]["changes_total"]),
        ("Rows removed by cleaning", result["cleaning"]["rows_removed"]),
    ]
    for offset, (label, value) in enumerate(facts, start=3):
        sheet.cell(row=offset, column=1, value=label).font = BOLD
        sheet.cell(row=offset, column=2, value=value)
    row = _table(sheet, [(name.capitalize(), q_before["dimensions"][name], q_after["dimensions"][name], f"{int(weight * 100)}%")
                         for name, weight in q_before["weights"].items()],
                 ["Dimension", "Before", "After", "Weight"], start_row=len(facts) + 4, title="Quality dimensions")
    sheet.cell(row=row, column=1, value="Key insights").font = Font(bold=True, size=12, color=GREEN)
    for offset, text in enumerate(result["insights"], start=1):
        sheet.cell(row=row + offset, column=1, value=f"• {text}")
    sheet.column_dimensions["A"].width = 32
    sheet.column_dimensions["B"].width = 70

    # ---- Quality issues
    sheet = workbook.create_sheet("Quality issues")
    _table(sheet, [(i["severity"], i["dimension"], i["column"] or "(rows)", i["count"], i["message"],
                    ", ".join(map(str, i["rows"][:15])), "cleaning: " + i["fix"] if i["fix"] != "review" else "needs review")
                   for i in q_before["issues"]],
           ["Severity", "Dimension", "Column", "Count", "What was found", "Example rows", "Fix"])
    _widths(sheet)
    sheet.freeze_panes = "A2"

    # ---- Columns
    sheet = workbook.create_sheet("Columns")
    mapped = {item["column"]: item for item in result["mapping"]["columns"]}
    quality_of = {item["column"]: item for item in q_before["columns"]}
    _table(sheet, [(c["name"], c["detected_type"], c["confidence"], mapped[c["name"]]["label"] or "-", mapped[c["name"]]["confidence"],
                    c["filled"], p["missing"], p["missing_pct"], c["unique"], c["invalid_count"], quality_of[c["name"]]["overall"])
                   for c, p in zip(result["schema"], result["profile"])],
           ["Column", "Detected type", "Type confidence", "Business field", "Mapping confidence", "Filled", "Missing", "Missing %",
            "Distinct", "Invalid", "Column quality"])
    _widths(sheet)
    sheet.freeze_panes = "B2"

    # ---- Statistics
    sheet = workbook.create_sheet("Statistics")
    keys = ["count", "sum", "mean", "median", "mode", "std", "variance", "min", "max", "range", "q1", "q3", "iqr",
            "p5", "p95", "skewness", "kurtosis", "cv_pct", "zeros", "negatives", "outliers_iqr", "outliers_z", "shape"]
    row = _table(sheet, [[name] + [summary.get(key) for key in keys] for name, summary in result["statistics"]["numeric"].items()],
                 ["Column"] + keys, title="Numeric columns")
    row = _table(sheet, [(name, s["count"], s["unique"], s["top"], s["top_count"], s["top_pct"], s["entropy"], s["evenness"])
                         for name, s in result["statistics"]["categorical"].items()],
                 ["Column", "Count", "Distinct", "Most common", "Its count", "Its %", "Entropy (bits)", "Evenness"], start_row=row, title="Text and category columns")
    row = _table(sheet, [(name, s["count"], s["min"], s["max"], s["span_days"], s["future"], s["busiest_weekday"], s["weekend_pct"])
                         for name, s in result["statistics"]["dates"].items()],
                 ["Column", "Count", "First", "Last", "Span (days)", "Future dates", "Busiest weekday", "Weekend %"], start_row=row, title="Date columns")
    _table(sheet, [(p["a"], p["b"], p["pearson"], p["spearman"], p["p_value"], p["n"], p["strength"])
                   for p in result["statistics"]["correlation"]["pairs"]],
           ["Column A", "Column B", "Pearson r", "Spearman rho", "p-value", "Rows", "Strength"], start_row=row, title="Correlations")
    _widths(sheet, 40)

    # ---- Missing values
    sheet = workbook.create_sheet("Missing values")
    missing = result["missing"]
    row = _table(sheet, [(c["column"], c["missing"], c["missing_pct"], c["blank"], c["disguised"],
                          ", ".join(f"{t['token']} x{t['count']}" for t in c["tokens"])) for c in missing["columns"]],
                 ["Column", "Missing", "Missing %", "Empty cells", "Disguised", "Disguised as"], title="By column")
    _table(sheet, [(", ".join(p["columns"]), p["rows"], p["pct"], ", ".join(map(str, p["examples"][:10]))) for p in missing["patterns"]],
           ["Blank together", "Rows", "% of rows", "Example rows"], start_row=row, title="Missing-value patterns")
    _widths(sheet)

    # ---- Duplicates
    sheet = workbook.create_sheet("Duplicates")
    duplicates = result["duplicates"]
    row = _table(sheet, [(", ".join(map(str, g["rows"])), g["size"]) for g in duplicates["exact"]["groups"]],
                 ["Rows that are identical", "Copies"], title="Exact duplicates")
    row = _table(sheet, [(", ".join(map(str, g["rows"])), g["size"]) for g in duplicates["near"]["groups"]],
                 ["Rows that match ignoring case/spaces", "Copies"], start_row=row, title="Near duplicates")
    _table(sheet, [(k["column"], g["value"], g["kind"].replace("_", " "), ", ".join(map(str, g["rows"])))
                   for k in duplicates["keys"] for g in k["groups"]],
           ["Column", "Repeated value", "Verdict", "Rows"], start_row=row, title="Repeated document numbers")
    _widths(sheet)

    # ---- Cleaning log
    sheet = workbook.create_sheet("Cleaning log")
    cleaning = result["cleaning"]
    row = _table(sheet, [(s["label"], "on" if s["enabled"] else "off", s["setting"] or "", s["cells_changed"], s["rows_removed"],
                          ", ".join(s["columns_removed"]), s["note"]) for s in cleaning["steps"]],
                 ["Step", "Status", "Setting", "Cells changed", "Rows removed", "Columns removed", "Note"], title="Steps")
    row = _table(sheet, [(r["row"], r["step"], r["reason"], r["duplicate_of"] or "") for r in cleaning["removed_rows"]],
                 ["Original row", "Step", "Reason", "Copy of row"], start_row=row, title="Removed rows")
    _table(sheet, [(c["row"], c["column"], c["step"], c["old"], c["new"]) for c in cleaning["changes"]],
           ["Original row", "Column", "Step", "Old value", "New value"], start_row=row,
           title="Changed cells" + (f" (first {len(cleaning['changes'])} of {cleaning['changes_total']})" if cleaning["changes_truncated"] else ""))
    _widths(sheet)

    # ---- Charts
    sheet = workbook.create_sheet("Charts")
    sheet["A1"] = "Charts"
    sheet["A1"].font = TITLE
    anchor_row = 3
    for title, image in _charts(result, raw_missing_matrix, typed_df):
        sheet.cell(row=anchor_row, column=1, value=title).font = Font(bold=True, size=12, color=GREEN)
        picture = Image(image)
        sheet.add_image(picture, f"A{anchor_row + 1}")
        anchor_row += int(picture.height / 20) + 4

    workbook.save(path)
    return path
