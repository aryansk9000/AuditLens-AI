"""
pattern_report.py - the Excel training report of the "Unusual patterns" engine (Phase 7).

Sheets: Summary, Network, Settings tried, Test results, Feature importance, Learning curves,
Test examples, Charts. It is for the people who build and examine the engine; the website never shows it.
"""
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from openpyxl import Workbook
from openpyxl.drawing.image import Image
from openpyxl.styles import Font

from app.analytics.report import BOLD, TITLE, _png, _table, _widths
from app.ml.report import COLORS, _confusion_chart, _curves_chart, _importance_chart, _r

COLORS.setdefault("autoencoder", "#0f766e")


def _summary(sheet, meta):
    data, split, network, t = meta["data"], meta["data"]["split"], meta["network"], meta["test"]
    sheet["A1"] = f"AuditLens AI · Model training report · {meta['task_label']}"
    sheet["A1"].font = TITLE
    label = data["label"]
    rows = [
        ("File", data["name"]),
        ("Label column", f"{label['column']} (irregular = \"{label['positive']}\"), used to leave irregular lines out, choose settings and test" if label else "none"),
        ("Invoice lines", data["labelled"]), ("Known irregular", data["positives"]),
        ("Learnt from", f"{split['train_normal']:,} normal lines for the tested engine"), ("Test data", split["description"]),
        ("Engine", f"{network['copies']} autoencoders averaged, {network['parameters']:,} weights each (TensorFlow {meta['versions']['tensorflow']})"),
        ("Setting", meta["setting"]["description"]), ("Profile", meta["profile"]),
        ("Alert level", f"{meta['alert_ratio']:.2f} × the distance 99 % of normal lines stay below · {meta['threshold_rule']}"),
        ("Engine quality", f"{meta['quality']['grade']}: {meta['quality']['text']}"),
    ]
    if t:
        rows += [("Test precision / recall / F1", f"{t['precision']:.1%} / {t['recall']:.1%} / {t['f1']:.3f}"),
                 ("Test ROC-AUC / PR-AUC", f"{_r(t['roc_auc'])} / {_r(t['pr_auc'])} (chance PR-AUC {_r(meta['baseline_pr_auc'])})")]
    rows += [("Website copy vs TensorFlow", f"largest difference {meta['network']['numpy_difference']:.2g}"),
             ("Engine file", f"{meta['engine']['name']} · SHA-256 {meta['engine']['sha256']}"),
             ("Libraries", ", ".join(f"{key} {value}" for key, value in meta["versions"].items()))]
    for index, (name, value) in enumerate(rows, start=3):
        sheet.cell(row=index, column=1, value=name).font = BOLD
        sheet.cell(row=index, column=2, value=value)
    row = len(rows) + 5
    sheet.cell(row=row, column=1, value="What the training found").font = Font(bold=True, size=12, color="126B40")
    for offset, text in enumerate(meta["insights"] + [f"Note: {note}" for note in meta["notes"]], start=1):
        sheet.cell(row=row + offset, column=1, value=f"• {text}")
    sheet.column_dimensions["A"].width = 30
    sheet.column_dimensions["B"].width = 110


def write_pattern_report(meta, path):
    book = Workbook()
    _summary(book.active, meta)
    book.active.title = "Summary"

    sheet = book.create_sheet("Network")
    row = _table(sheet, [[item["name"], item["type"], item["units"], item["activation"], item["parameters"]] for item in meta["network"]["layers"]],
                 ["Layer", "Type", "Units", "Activation", "Weights"], title="Layers of each autoencoder")
    row = _table(sheet, [[item["key"], item["label"], item["description"]] for item in meta["features"]["used"]],
                 ["Key", "Input", "How it is computed (within each quarter)"], start_row=row, title="Inputs")
    _table(sheet, [[item["label"], item["reason"]] for item in meta["features"]["unavailable"]], ["Feature", "Why not used"], start_row=row, title="Not used")
    _widths(sheet)

    if meta["tried"]:
        sheet = book.create_sheet("Settings tried")
        keys = list(meta["tried"][0]["params"])
        _table(sheet, [[_r(item["ap_mean"]), _r(item["ap_sd"]), item["runs"], item["finalist"], item["chosen"],
                        *[str(item["params"][key]) if isinstance(item["params"][key], list) else item["params"][key] for key in keys]] for item in meta["tried"]],
               ["Validation PR-AUC", "± SD", "Runs", "Finalist", "Chosen", *keys], title="Forward validation: learn from earlier months, check on the following ones")
        _widths(sheet)

    if meta["test"]:
        sheet = book.create_sheet("Test results")
        c = meta["test"]["confusion"]
        row = _table(sheet, [[item["label"], _r(item["test"]["roc_auc"]), _r(item["test"]["pr_auc"]), _r(item["test"]["precision"]), _r(item["test"]["recall"]),
                              _r(item["test"]["f1"]), item["test"]["alerts"], _r(item["test"]["capture"]["top5"]["recall"])] for item in meta["models"]],
                     ["Model", "ROC-AUC", "PR-AUC", "Precision", "Recall", "F1", "Alerts", "Top-5 % recall"],
                     title="Test data, same number of alerts for both models")
        row = _table(sheet, [["Actually irregular", c["tp"], c["fn"]], ["Actually normal", c["fp"], c["tn"]]], ["", "Alert", "No alert"],
                     start_row=row, title="Autoencoder: confusion matrix")
        if meta["by_type"]:
            _table(sheet, [[item["type"], item["rows"], item["caught"], _r(item["recall"])] for item in meta["by_type"]],
                   ["Kind of problem", "In the test data", "Caught", "Share caught"], start_row=row, title="Kinds of problems (the networks were never told about any of them)")
        _widths(sheet, 40)

        sheet = book.create_sheet("Feature importance")
        _table(sheet, [[item["label"], item["value"], item["sd"]] for item in meta["permutation_importance"]],
               ["Feature", "Drop in PR-AUC when shuffled", "± SD"], title="Permutation importance (test data)")
        _widths(sheet)

    sheet = book.create_sheet("Learning curves")
    _table(sheet, [[n, epoch, loss, check] for n, history in enumerate(meta["learning_curves"], start=1)
                   for epoch, (loss, check) in enumerate(zip(history["loss"], history["val_loss"]), start=1)],
           ["Network", "Epoch", "Error on training lines", "Error on held-out normal lines"], title="Rebuilding error during training")
    _widths(sheet)

    if meta["test_examples"]:
        sheet = book.create_sheet("Test examples")
        _table(sheet, [[item["score"], item["alert"], item["actual"], item["row"], item["invoice"], item["vendor"], item["item"], item["date"], item["amount"],
                        "; ".join(reason["text"] for reason in item["reasons"])] for item in meta["test_examples"]],
               ["Score", "Alert", "Actually irregular", "File row", "Invoice", "Vendor", "Item", "Date", "Amount", "Reasons"], title="Most unusual test lines")
        _widths(sheet, 70)

    sheet = book.create_sheet("Charts")
    sheet.add_image(Image(_learning_chart(meta["learning_curves"])), "A1")
    if meta["test"]:
        sheet.add_image(Image(_curves_chart(meta["models"], "pr", meta["baseline_pr_auc"])), "J1")
        sheet.add_image(Image(_curves_chart(meta["models"], "roc")), "A26")
        sheet.add_image(Image(_confusion_chart(meta["models"][0])), "J26")
        sheet.add_image(Image(_importance_chart(meta["permutation_importance"], "Autoencoder")), "A51")
        if meta["by_type"]:
            sheet.add_image(Image(_type_chart(meta["by_type"])), "J51")
    book.save(path)


def _learning_chart(histories):
    figure, axis = plt.subplots(figsize=(5.6, 4.4))
    for n, history in enumerate(histories):
        epochs = range(1, len(history["loss"]) + 1)
        axis.plot(epochs, history["loss"], color="#9ca3af", linewidth=1, label="Training lines" if n == 0 else None)
        axis.plot(epochs, history["val_loss"], color="#0f766e", linewidth=1.5, label="Held-out normal lines" if n == 0 else None)
    axis.set(xlabel="Epoch", ylabel="Rebuilding error", title="Learning curves (one pair per network)")
    axis.legend(fontsize=8)
    axis.grid(alpha=0.25)
    return _png(figure)


def _type_chart(items):
    items = items[::-1]
    figure, axis = plt.subplots(figsize=(5.6, 4.0))
    axis.barh([item["type"] for item in items], [100 * item["recall"] for item in items], color="#0f766e")
    for i, item in enumerate(items):
        axis.text(100 * item["recall"] + 1, i, f"{item['caught']}/{item['rows']}", va="center", fontsize=8)
    axis.set(xlabel="Caught (%)", xlim=(0, 112), title="Kinds of problems caught (test data)")
    axis.tick_params(axis="y", labelsize=8)
    return _png(figure)
