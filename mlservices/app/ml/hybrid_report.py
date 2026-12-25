"""
hybrid_report.py - the Excel report of Phase 8: the hybrid engine and the comparison of all detectors.

Sheets: Summary, Model comparison, Kinds of problems, New kinds, Combination, Agreement, Audit rules, Settings,
Test examples, Charts. It is for the people who build and examine the engine; the website never shows it.
"""
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
from openpyxl import Workbook
from openpyxl.drawing.image import Image
from openpyxl.styles import Font

from app.analytics.report import BOLD, TITLE, _png, _table, _widths
from app.ml.report import COLORS, _calibration_chart, _confusion_chart, _curves_chart, _r

COLORS.update({"autoencoder": "#0f766e", "rules": "#a16207", "hybrid": "#dc2626"})


def _summary(sheet, meta):
    data, split, t, b = meta["data"], meta["data"]["split"], meta["test"], meta["bootstrap"]
    single = next(item for item in meta["models"] if item["key"] == meta["best_single"])
    sheet["A1"] = "AuditLens AI · Hybrid detection and model comparison"
    sheet["A1"].font = TITLE
    rows = [
        ("File", data["name"]), ("Label column", f"{data['label']['column']} (irregular = \"{data['label']['positive']}\")"),
        ("Invoice lines", data["labelled"]), ("Irregular", f"{data['positives']} ({data['positive_rate']:.1%})"),
        ("Test data", f"{split['description']} ({split['test_positives']} irregular)"),
        ("Hybrid", " + ".join(item["label"] for item in meta["combination"]["inputs"])),
        ("Alert threshold", f"{meta['threshold']:.3f} · {meta['threshold_rule']}"),
        ("Hybrid precision / recall / F1", f"{t['precision']:.1%} / {t['recall']:.1%} / {t['f1']:.3f}"),
        ("Hybrid ROC-AUC / PR-AUC", f"{_r(t['roc_auc'])} / {_r(t['pr_auc'])} (chance PR-AUC {_r(meta['baseline_pr_auc'])})"),
        ("Best single detector", f"{single['label']}, PR-AUC {_r(single['test']['pr_auc'])} (chosen on the training months)"),
        ("Hybrid minus best single", f"{b['difference']:+.3f} PR-AUC, 95 % range {b['low']:+.3f} to {b['high']:+.3f} ({b['repeats']} re-draws of the test lines)"),
        ("Engine quality", f"{meta['quality']['grade']}: {meta['quality']['text']}"), ("Profile", meta["profile"]),
        ("Engine file", f"{meta['engine']['name']} · SHA-256 {meta['engine']['sha256']}"),
        ("Libraries", ", ".join(f"{key} {value}" for key, value in meta["versions"].items())),
    ]
    for index, (name, value) in enumerate(rows, start=3):
        sheet.cell(row=index, column=1, value=name).font = BOLD
        sheet.cell(row=index, column=2, value=value)
    row = len(rows) + 5
    sheet.cell(row=row, column=1, value="What the comparison found").font = Font(bold=True, size=12, color="126B40")
    for offset, text in enumerate(meta["insights"] + [f"Note: {note}" for note in meta["notes"]], start=1):
        sheet.cell(row=row + offset, column=1, value=f"• {text}")
    sheet.column_dimensions["A"].width = 32
    sheet.column_dimensions["B"].width = 110


def _shown(params):
    return ", ".join(f"{key}={value}" for key, value in params.items())


def write_hybrid_report(meta, path):
    book = Workbook()
    _summary(book.active, meta)
    book.active.title = "Summary"
    models = meta["models"]

    sheet = book.create_sheet("Model comparison")
    row = _table(sheet, [[m["label"], m["family"], "yes" if m["supervised"] else "no", _r(m["validation_ap"]), _r(m["test"]["pr_auc"]), _r(m["test"]["roc_auc"]),
                          _r(m["test"]["precision"]), _r(m["test"]["recall"]), _r(m["test"]["f1"]), _r(m["test"]["mcc"]), _r(m["test"]["brier"], 4), m["test"]["alerts"],
                          _r(m["test"]["capture"]["top5"]["recall"])] for m in sorted(models, key=lambda item: -item["test"]["pr_auc"])],
                 ["Detector", "Method", "Uses labels", "Validation PR-AUC", "Test PR-AUC", "Test ROC-AUC", "Precision", "Recall", "F1", "MCC", "Brier", "Alerts", "Top-5 % recall"],
                 title="Every detector on the same unseen test lines, sorted by PR-AUC")
    _table(sheet, [[m["label"], m["test"]["confusion"]["tp"], m["test"]["confusion"]["fn"], m["test"]["confusion"]["fp"], m["test"]["confusion"]["tn"], _r(m["threshold"], 4)] for m in models],
           ["Detector", "Problems caught", "Problems missed", "False alarms", "Normal, no alert", "Alert level"], start_row=row, title="Confusion matrices (alert level = best F1 on the later training months)")
    _widths(sheet, 40)

    if meta["by_type"]:
        sheet = book.create_sheet("Kinds of problems")
        _table(sheet, [[item["type"], item["rows"], *[_r(item["caught"][m["key"]] / item["rows"]) for m in models]] for item in meta["by_type"]],
               ["Kind of problem", "In the test data", *[m["label"] for m in models]], title="Share of each kind of problem that every detector caught (test data)")
        _widths(sheet, 30)
    if meta["hidden_kinds"]:
        sheet = book.create_sheet("New kinds")
        row = _table(sheet, [[item["type"], item["rows"], *[_r(item[key] / item["rows"]) for key in ("known", "hybrid", "hybrid_and_list")], item["list_length"]] for item in meta["hidden_kinds"]],
                     ["Hidden kind of problem", "In the test data", "XGBoost", "Hybrid", "Hybrid + new-kind list", "Lines on that list"],
                     title="What if nobody had ever labelled this kind? (hidden from the supervised models, then tested)")
        sheet.cell(row=row, column=1, value="Only the supervised models forget the kind. The weights, the alert levels and the autoencoder's settings were chosen while it was known, "
                                            "and the audit rules were written with common problems in mind, so a truly new kind can be harder.")
        _widths(sheet, 30)

    sheet = book.create_sheet("Combination")
    c = meta["combination"]
    row = _table(sheet, [[item["label"], item["source"], _r(item["weight"])] for item in c["inputs"]], ["Detector", "Kind of evidence", "Weight (per standard deviation)"],
                 title=f"Learnt weights (intercept {c['intercept']:.3f}); never negative")
    row = _table(sheet, [[item["label"], item["value"], item["sd"]] for item in meta["permutation_importance"]], ["Evidence", "Drop in PR-AUC when shuffled", "± SD"], start_row=row,
                 title="How much the hybrid relies on each kind of evidence (test data)")
    _table(sheet, [[" + ".join(item["inputs"]), item["strength"], _r(item["ap_mean"], 4), _r(item["ap_sd"], 4), item["chosen"]] for item in meta["tried"]],
           ["Detectors combined", "Strength C", "Validation PR-AUC", "± SD", "Chosen"], start_row=row, title="Combinations tried (learnt on earlier periods, checked on the next one)")
    _widths(sheet, 60)

    sheet = book.create_sheet("Agreement")
    _table(sheet, [[item["checks"], item["rows"], item["irregular"], _r(item["share"])] for item in meta["agreement"]],
           ["Independent checks that point at the line", "Test lines", "Really irregular", "Share"], title="The more checks agree, the more often an alert is right")
    _widths(sheet, 40)

    sheet = book.create_sheet("Audit rules")
    _table(sheet, [[item["label"], item["severity"], item["checked"], item["lines"], item["irregular"], _r(item["irregular"] / item["lines"]) if item["lines"] else None] for item in meta["rules"]],
           ["Rule", "Severity", "Could be checked", "Test lines that break it", "Really irregular", "Share"], title="Audit rules on the test data")
    _widths(sheet, 40)

    sheet = book.create_sheet("Settings")
    s = meta["settings"]
    row = _table(sheet, [[key, value] for key, value in s["sources"].items()], ["Engine", "Settings taken from"], title="Where the settings come from")
    row = _table(sheet, [[_label(models, key), _shown(value)] for key, value in s["supervised"].items()] + [["Autoencoder", _shown(s["pattern"])]]
                 + [[f"Vendor history: {key}", _shown(value)] for key, value in s["vendor"].items()], ["Detector", "Settings"], start_row=row, title="Settings")
    _table(sheet, [[item["key"], item["label"], item["description"]] for item in meta["features"]["used"]], ["Key", "Input", "How it is computed"], start_row=row, title="Inputs")
    _widths(sheet)

    sheet = book.create_sheet("Test examples")
    _table(sheet, [[item["score"], item["alert"], item["actual"], ", ".join(item["seen_by"]), item["row"], item["invoice"], item["vendor"], item["item"], item["date"], item["amount"],
                    "; ".join(reason["text"] for reason in item["reasons"])] for item in meta["test_examples"]],
           ["Overall risk", "Alert", "Actually irregular", "Pointed out by", "File row", "Invoice", "Vendor", "Item", "Date", "Amount", "Reasons"], title="Riskiest test lines")
    _widths(sheet, 70)

    sheet = book.create_sheet("Charts")
    hybrid = next(item for item in models if item["key"] == "hybrid")
    pictures = [_bars(models), _curves_chart(models, "pr", meta["baseline_pr_auc"]), _curves_chart(models, "roc"), _confusion_chart(hybrid),
                _agreement_chart(meta["agreement"]), _calibration_chart(meta["calibration"])]
    if meta["by_type"]:
        pictures.append(_kinds_chart(meta["by_type"], models))
    if meta["hidden_kinds"]:
        pictures.append(_hidden_chart(meta["hidden_kinds"]))
    for n, picture in enumerate(pictures):
        sheet.add_image(Image(picture), f"{'AK'[n % 2]}{1 + 26 * (n // 2)}")
    book.save(path)


def _label(models, key):
    return next((item["label"] for item in models if item["key"] == key), key)


def _bars(models):
    items = sorted(models, key=lambda item: item["test"]["pr_auc"])
    figure, axis = plt.subplots(figsize=(6.0, 4.2))
    axis.barh([item["label"] for item in items], [item["test"]["pr_auc"] for item in items], color=[COLORS.get(item["key"]) for item in items])
    for i, item in enumerate(items):
        axis.text(item["test"]["pr_auc"] + 0.01, i, f"{item['test']['pr_auc']:.3f}", va="center", fontsize=8)
    axis.set(xlabel="PR-AUC on the test data", xlim=(0, 1.1), title="Model comparison")
    return _png(figure)


def _agreement_chart(items):
    figure, axis = plt.subplots(figsize=(5.6, 4.0))
    axis.bar([str(item["checks"]) for item in items], [100 * (item["share"] or 0) for item in items], color="#16a34a")
    for i, item in enumerate(items):
        axis.text(i, 100 * (item["share"] or 0) + 1.5, f"{item['irregular']}/{item['rows']}", ha="center", fontsize=8)
    axis.set(xlabel="Checks that point at the line", ylabel="Really irregular (%)", ylim=(0, 110), title="Agreement (test data)")
    return _png(figure)


def _kinds_chart(items, models):
    grid = np.array([[item["caught"][m["key"]] / item["rows"] for m in models] for item in items])
    figure, axis = plt.subplots(figsize=(7.4, 4.4))
    axis.imshow(grid, cmap="Greens", vmin=0, vmax=1, aspect="auto")
    for i in range(grid.shape[0]):
        for j in range(grid.shape[1]):
            axis.text(j, i, f"{100 * grid[i, j]:.0f}", ha="center", va="center", fontsize=8, color="white" if grid[i, j] > 0.6 else "black")
    axis.set_xticks(range(len(models)), [m["label"] for m in models], rotation=30, ha="right", fontsize=8)
    axis.set_yticks(range(len(items)), [item["type"] for item in items], fontsize=8)
    axis.set_title("Share caught (%) by kind of problem")
    return _png(figure)


def _hidden_chart(items):
    figure, axis = plt.subplots(figsize=(7.4, 4.4))
    at = np.arange(len(items))
    for n, (key, label, color) in enumerate((("known", "XGBoost", COLORS["xgboost"]), ("hybrid", "Hybrid", COLORS["hybrid"]), ("hybrid_and_list", "Hybrid + new-kind list", "#111827"))):
        axis.barh(at + 0.27 * (n - 1), [100 * item[key] / item["rows"] for item in items], height=0.25, color=color, label=label)
    axis.set_yticks(at, [item["type"] for item in items], fontsize=8)
    axis.invert_yaxis()
    axis.set(xlabel="Caught (%)", xlim=(0, 105), title="Kinds of problems hidden from training")
    axis.legend(fontsize=8)
    return _png(figure)
