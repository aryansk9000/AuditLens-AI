"""
report.py - the downloadable Excel model training report (OpenPyXL + Matplotlib).

Sheets: Summary, Model comparison, Tuning, Best model, Feature importance, Features,
Test examples, Charts (ROC curves, precision-recall curves, confusion matrix, importance).
"""
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
from openpyxl import Workbook
from openpyxl.drawing.image import Image
from openpyxl.styles import Font

from app.analytics.report import BOLD, TITLE, _png, _table, _widths

COLORS = {"logistic_regression": "#3b82f6", "random_forest": "#16a34a", "xgboost": "#ea580c", "isolation_forest": "#7c3aed",
          "ensemble": "#111827"}


def _r(value, digits=3):
    return None if value is None else round(float(value), digits)


def _summary(sheet, result):
    best = next(item for item in result["models"] if item["key"] == result["best"])
    data, split = result["data"], result["data"]["split"]
    sheet["A1"] = f"AuditLens AI · Model training report · {result['task_label']}"
    sheet["A1"].font = TITLE
    rows = [
        ("File", data["name"]), ("Label column", f"{data['label']['column']} (irregular = \"{data['label']['positive']}\")"),
        ("Training examples", data["labelled"]), ("Irregular", data["positives"]), ("Normal", data["negatives"]),
        ("Irregular share", f"{data['positive_rate']:.1%}"),
        ("Split", f"{split['method']} · train {split['train_rows']} ({split['train_positives']} irregular) · "
                  f"test {split['test_rows']} ({split['test_positives']} irregular)"),
        ("Test data", split["description"]),
        ("Final engine", f"{best['label']} ({best['family']}) · {best['calibration_method']}"),
        ("Engine quality", f"{result['quality']['grade']}: {result['quality']['text']}"),
        ("Profile", f"{result['profile']} · {best['cv']['folds']}-fold cross-validation × {best['cv']['repeats']}"),
        ("Engine file", f"{result['engine']['name']} · SHA-256 {result['engine']['sha256']}"),
        ("Alert threshold", f"{best['threshold']:.3f} · {best['threshold_rule']}"),
        ("Test precision / recall / F1", f"{best['test']['precision']:.1%} / {best['test']['recall']:.1%} / {best['test']['f1']:.3f}"),
        ("Test ROC-AUC / PR-AUC", f"{_r(best['test']['roc_auc'])} / {_r(best['test']['pr_auc'])} (chance PR-AUC {_r(result['baseline_pr_auc'])})"),
        ("Libraries", ", ".join(f"{k} {v}" for k, v in result["versions"].items())),
    ]
    for index, (label, value) in enumerate(rows, start=3):
        sheet.cell(row=index, column=1, value=label).font = BOLD
        sheet.cell(row=index, column=2, value=value)
    row = len(rows) + 5
    sheet.cell(row=row, column=1, value="What the training found").font = Font(bold=True, size=12, color="126B40")
    for offset, text in enumerate(result["insights"] + [f"Note: {note}" for note in result["notes"]], start=1):
        sheet.cell(row=row + offset, column=1, value=f"• {text}")
    sheet.column_dimensions["A"].width = 30
    sheet.column_dimensions["B"].width = 110


def write_training_report(result, path):
    book = Workbook()
    _summary(book.active, result)
    book.active.title = "Summary"
    models = result["models"]

    sheet = book.create_sheet("Model comparison")
    _table(sheet, [[m["label"], "yes" if m["supervised"] else "no (unsupervised)", m["key"] == result["best"],
                    _r(m["cv"]["ap_mean"]), _r(m["cv"]["ap_sd"]), _r(m["cv"]["auc_mean"]), _r(m["threshold"]),
                    _r(m["test"]["precision"]), _r(m["test"]["recall"]), _r(m["test"]["f1"]), _r(m["test"]["roc_auc"]),
                    _r(m["test"]["pr_auc"]), _r(m["test"]["mcc"]), _r(m["test"]["brier"]),
                    _r(m["test"]["capture"]["top5"]["recall"]), m["train_seconds"]] for m in models],
           ["Model", "Uses labels", "Best", "CV PR-AUC", "± SD", "CV ROC-AUC", "Threshold", "Test precision", "Test recall",
            "Test F1", "Test ROC-AUC", "Test PR-AUC", "MCC", "Brier", "Top-5 % recall", "Seconds"],
           title="Cross-validation (training part) and test results")
    _widths(sheet, 18)

    sheet = book.create_sheet("Tuning")
    rows = [[m["label"], ", ".join(f"{k}={v}" for k, v in t["params"].items()), _r(t["ap_mean"]), _r(t["ap_sd"]),
             _r(t["auc_mean"]), t["params"] == m["params"]] for m in models for t in m["tried"]]
    rows += [[m["label"], ", ".join(f"{k}={v}" for k, v in m["params"].items()), _r(m["cv"]["ap_mean"]), _r(m["cv"]["ap_sd"]),
              _r(m["cv"]["auc_mean"]), True] for m in models if m["key"] == "ensemble"]
    _table(sheet, rows, ["Model", "Settings", "CV PR-AUC", "± SD", "CV ROC-AUC", "Chosen"], title="Settings tried (hyper-parameter search)")
    _widths(sheet)

    best = next(m for m in models if m["key"] == result["best"])
    sheet = book.create_sheet("Best model")
    c = best["test"]["confusion"]
    row = _table(sheet, [["Actually irregular", c["tp"], c["fn"]], ["Actually normal", c["fp"], c["tn"]]],
                 ["", "Alert (predicted irregular)", "No alert"], title=f"{best['label']}: confusion matrix on the test data")
    metrics = [(k, _r(best["test"][k])) for k in ("accuracy", "balanced_accuracy", "precision", "recall", "f1", "mcc",
                                                 "roc_auc", "pr_auc", "brier")]
    row = _table(sheet, metrics, ["Metric", "Value"], start_row=row, title="Test metrics")
    capture = [[f"Top {k[3:]} %", v["rows"], v["irregular"], _r(v["recall"]), _r(v["precision"])]
               for k, v in best["test"]["capture"].items()]
    row = _table(sheet, capture, ["Review the riskiest", "Rows", "Irregular found", "Share of all irregular", "Precision"],
                 start_row=row, title="If auditors review only the riskiest rows")
    _table(sheet, [[c["rows"], _r(c["predicted"]), _r(c["actual"])] for c in result["calibration"]],
           ["Rows in group", "Average predicted probability", "Actual irregular share"], start_row=row,
           title="Calibration on the test data (predicted should be close to actual)")
    _widths(sheet, 30)

    sheet = book.create_sheet("Feature importance")
    row = _table(sheet, [[p["label"], p["value"], p["sd"]] for p in result["permutation_importance"]],
                 ["Feature", "Drop in PR-AUC when shuffled", "± SD"], title=f"Permutation importance ({best['label']}, test data)")
    for m in models:
        if m["importance"]:
            row = _table(sheet, [[i["label"], i["value"]] for i in m["importance"]], ["Feature", "Share"], start_row=row,
                         title=f"{m['label']}: own importance")
    _widths(sheet)

    sheet = book.create_sheet("Features")
    row = _table(sheet, [[f["key"], f["label"], f["description"], _r(f["median"], 4)] for f in result["features"]["used"]],
                 ["Key", "Feature", "How it is computed", "Typical value (median)"], title="Features the models learnt from")
    row = _table(sheet, [[f["label"], f["reason"]] for f in result["features"]["unavailable"]], ["Feature", "Why not used"],
                 start_row=row, title="Features that could not be built")
    _table(sheet, [[c] for c in result["data"]["ignored_columns"]], ["Column"], start_row=row,
           title="Columns never used as model inputs (label, notes, unmapped)")
    _widths(sheet)

    sheet = book.create_sheet("Test examples")
    transaction = result["task"] == "transaction"
    head = ["Score", "Alert", "Actually irregular"] + (["File row", "Invoice", "Vendor", "Item", "Date", "Amount"]
                                                      if transaction else ["Vendor", "Period", "Lines", "Spend"]) + ["Reasons"]
    rows = []
    for e in result["test_examples"]:
        cells = [e["score"], e["alert"], e["actual"]]
        cells += [e["row"], e["invoice"], e["vendor"], e["item"], e["date"], e["amount"]] if transaction \
            else [e["vendor"], e["period"], e["lines"], e["spend"]]
        rows.append(cells + ["; ".join(r["text"] for r in e["reasons"])])
    _table(sheet, rows, head, title=f"Riskiest test rows according to {best['label']}")
    _widths(sheet, 70)

    sheet = book.create_sheet("Charts")
    sheet.add_image(Image(_curves_chart(models, "roc")), "A1")
    sheet.add_image(Image(_curves_chart(models, "pr", result["baseline_pr_auc"])), "J1")
    sheet.add_image(Image(_confusion_chart(best)), "A26")
    sheet.add_image(Image(_importance_chart(result["permutation_importance"], best["label"])), "J26")
    sheet.add_image(Image(_calibration_chart(result["calibration"])), "A51")
    book.save(path)


def _curves_chart(models, kind, baseline=None):
    figure, axis = plt.subplots(figsize=(5.6, 4.4))
    for m in models:
        points = np.array(m["curves"][kind])
        metric = m["test"]["roc_auc" if kind == "roc" else "pr_auc"]
        axis.plot(points[:, 0], points[:, 1], label=f"{m['label']} ({metric:.3f})" if metric is not None else m["label"],
                  color=COLORS.get(m["key"]), linewidth=2)
    if kind == "roc":
        axis.plot([0, 1], [0, 1], "--", color="#999999", linewidth=1, label="Chance")
        axis.set(xlabel="False positive rate", ylabel="True positive rate (recall)", title="ROC curves (test data)")
    else:
        axis.axhline(baseline, linestyle="--", color="#999999", linewidth=1, label=f"Chance ({baseline:.3f})")
        axis.set(xlabel="Recall", ylabel="Precision", title="Precision-recall curves (test data)")
    axis.set_xlim(0, 1)
    axis.set_ylim(0, 1.02)
    axis.legend(fontsize=8, loc="lower right" if kind == "roc" else "upper right")
    axis.grid(alpha=0.25)
    return _png(figure)


def _confusion_chart(model):
    c = model["test"]["confusion"]
    matrix = np.array([[c["tp"], c["fn"]], [c["fp"], c["tn"]]])
    figure, axis = plt.subplots(figsize=(4.6, 3.8))
    axis.imshow(matrix, cmap="Greens")
    for i in range(2):
        for j in range(2):
            axis.text(j, i, str(matrix[i, j]), ha="center", va="center", fontsize=14,
                      color="white" if matrix[i, j] > matrix.max() / 2 else "black")
    axis.set_xticks([0, 1], ["Alert", "No alert"])
    axis.set_yticks([0, 1], ["Irregular", "Normal"])
    axis.set_title(f"{model['label']}: confusion matrix (test)")
    return _png(figure)


def _calibration_chart(rows):
    figure, axis = plt.subplots(figsize=(4.6, 4.0))
    axis.plot([0, 1], [0, 1], "--", color="#999999", linewidth=1, label="Perfect calibration")
    axis.plot([r["predicted"] for r in rows], [r["actual"] for r in rows], "o-", color="#16a34a", label="Final engine")
    axis.set(xlabel="Predicted probability", ylabel="Actual irregular share", title="Calibration (test data)")
    axis.legend(fontsize=8)
    axis.grid(alpha=0.25)
    return _png(figure)


def _importance_chart(perm, label):
    top = [item for item in perm[:10]][::-1]
    figure, axis = plt.subplots(figsize=(5.6, 4.0))
    axis.barh([item["label"] for item in top], [item["value"] for item in top], xerr=[item["sd"] for item in top],
              color="#16a34a")
    axis.set(xlabel="Drop in PR-AUC when the feature is shuffled", title=f"Permutation importance ({label})")
    axis.tick_params(axis="y", labelsize=8)
    return _png(figure)
