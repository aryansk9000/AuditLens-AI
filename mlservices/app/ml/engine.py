"""
engine.py - the Phase 6 actions (and the entry for Phase 7 and 8 scoring, see patterns.py and hybrid.py).

  train  : run in the IDE by train_models.py or the notebook (never by the website). Builds features,
           splits, tunes, combines, calibrates and tests the models, saves the engine + metadata + report
           in mlservices/models/<task>/<run>/ and (by default) publishes it as the active engine.
  score  : run by the website's backend (ml_models.py). Uses the ACTIVE engine on a new file: a calibrated
           risk score, a risk band and plain-English reasons for every row.

What the website receives from score never names a model or an algorithm. (The website reads whether an
engine is ready straight from mlservices/models/<task>/active.json and metadata.json.)
"""
import csv
import os
import time
from datetime import datetime, timezone

import numpy as np
import pandas as pd

from app.ml.common import LIMITS, ML_VERSION, TASKS, quality_of, task_or_error, training_options
from app.ml.data import load_lines
from app.ml.explain import contributions, reasons
from app.ml.features import feature_description, feature_label, transaction_features, vendor_table
from app.ml.registry import load_active, new_run_dir, publish_new, save_engine, versions, write_json
from app.ml.training import run_training, split_rows


# ----------------------------------------------------------------------------- training (IDE only)

def _dataset(task, frame, options):
    if task == "transaction":
        X, features, unavailable = transaction_features(frame)
        return pd.concat([frame, X], axis=1), features, unavailable, {}
    table, features, unavailable = vendor_table(frame, options["period"], options["min_vendor_lines"], with_label=True)
    return table, features, unavailable, {"vendor_periods": int(len(table)),
                                          "without_next_period": int(table["label"].isna().sum())}


def _check_size(task, labelled):
    limits = LIMITS[task]
    positives = int(labelled["label"].sum())
    negatives = int(len(labelled) - positives)
    unit = TASKS[task]["unit"] + "s"
    if len(labelled) < limits["min_rows"]:
        raise ValueError(f"Only {len(labelled)} labelled {unit}: at least {limits['min_rows']} are needed to train "
                         f"and test a model reliably.")
    if positives < limits["min_positives"] or negatives < limits["min_negatives"]:
        raise ValueError(f"{positives} irregular and {negatives} normal {unit}: at least {limits['min_positives']} "
                         f"irregular and {limits['min_negatives']} normal ones are needed.")


def _span(values):
    values = pd.Series(values).dropna()
    if values.empty:
        return None
    return [str(values.min())[:10], str(values.max())[:10]]


def _describe_row(task, source):
    if task == "transaction":
        return {"row": int(source["row"]), "invoice": source["invoice"], "vendor": source["vendor"], "item": source["item"],
                "date": None if pd.isna(source["date"]) else str(source["date"])[:10], "amount": round(float(source["total"]), 2)}
    return {"vendor": source["vendor"], "vendor_key": source["vendor_key"], "period": source["period_label"],
            "lines": int(source["n_lines"]), "spend": round(float(source["spend"]), 2)}


def _fmt(value, digits=2):
    return "–" if value is None else f"{value:.{digits}f}"


def _insights(task, models, best_key, split, perm, prevalence):
    best = next(item for item in models if item["key"] == best_key)
    unit = "invoice lines" if task == "transaction" else "vendors"
    t = best["test"]
    top, share = ("top5", 5) if task == "transaction" else ("top10", 10)
    out = [
        f"{best['label']} is the final engine: in {best['cv']['folds']}-fold cross-validation repeated {best['cv']['repeats']}× it "
        f"ranked irregular {unit} best (PR-AUC {_fmt(best['cv']['ap_mean'], 3)} ± {_fmt(best['cv']['ap_sd'], 3)}; chance {_fmt(prevalence, 3)}).",
        f"On the unseen test data ({split['description']}) it caught {t['recall']:.0%} of irregular {unit} (recall) and "
        f"{t['precision']:.0%} of its alerts were right (precision); ROC-AUC {_fmt(t['roc_auc'], 3)}, PR-AUC {_fmt(t['pr_auc'], 3)}.",
        f"Reviewing only the riskiest {share} % of {unit} ({t['capture'][top]['rows']}) would catch "
        f"{t['capture'][top]['recall']:.0%} of the irregular ones.",
    ]
    if t["brier"] is not None:
        out.append(f"Its scores are calibrated probabilities ({best['calibration_method']}); Brier score {_fmt(t['brier'], 4)} "
                   "(0 = perfect).")
    top_features = [feature_label(task, item["key"]) for item in perm[:3] if item["value"] > 0]
    if top_features:
        out.append(f"It relies most on: {', '.join(top_features)} (permutation importance on the test data).")
    others = sorted([item for item in models if item["supervised"] and item["key"] != best_key], key=lambda item: -item["cv"]["ap_mean"])
    if others:
        out.append("Other candidates (cross-validated PR-AUC): " + ", ".join(f"{item['label']} {_fmt(item['cv']['ap_mean'], 3)}" for item in others) + ".")
    iso = next((item for item in models if item["key"] == "isolation_forest"), None)
    if iso:
        out.append(f"Isolation Forest, which never sees the labels, reaches PR-AUC {_fmt(iso['test']['pr_auc'], 3)} on the test data: "
                   "learning from audited examples is what makes the supervised engine stronger.")
    return out


def train(task, file, label, profile="thorough", models_dir=None, publish_run=True, progress=None, write_report=True, **overrides):
    """Train one task. file = {"path", "name", "mapping"}; label = {"column", "positive"}. Returns the metadata."""
    started = time.time()
    say = progress or (lambda message: None)
    task_or_error(task)
    options = training_options(task, profile, **overrides)
    if not label or not label.get("column"):
        raise ValueError("Choose the label column: the yes/no column that says which rows were irregular.")
    say(f"[{TASKS[task]['label']}] reading {file.get('name') or file['path']} …")
    frame, meta = load_lines(file, task, label)
    table, features, unavailable, extra = _dataset(task, frame, options)
    if len(features) < 3:
        raise ValueError("Too few features could be built from this file. Map at least vendor, amount and date columns.")
    labelled = table[table["label"].notna().values].reset_index(drop=True)
    _check_size(task, labelled)
    y = labelled["label"].astype(int).values
    X = labelled[features].astype(float).values
    say(f"  {len(labelled):,} labelled {TASKS[task]['unit']}s ({int(y.sum()):,} irregular), {len(features)} features")

    if task == "transaction":
        dates = labelled["date"]
        usable = dates.notna().mean() >= 0.8
        order_key = dates.fillna(dates.min()).values.astype("datetime64[ns]").astype(np.int64) if usable else None
        train_idx, test_idx, method, note = split_rows(order_key, y, options["test_share"], options["split"], options["seed"])
        train_span, test_span = _span(dates.iloc[train_idx]), _span(dates.iloc[test_idx])
    else:
        periods = labelled["period"].map(lambda value: value.ordinal).values
        train_idx, test_idx, method, note = split_rows(periods, y, options["test_share"], options["split"], options["seed"], groups_order=periods)
        train_span = _span(labelled["period_label"].iloc[train_idx].sort_values())
        test_span = _span(labelled["period_label"].iloc[test_idx].sort_values())
    X_train, y_train, X_test, y_test = X[train_idx], y[train_idx], X[test_idx], y[test_idx]
    medians = {feature: (None if np.isnan(value) else float(value)) for feature, value in zip(features, np.nanmedian(X, axis=0))}
    description = (f"most recent {len(test_idx):,} {TASKS[task]['unit']}s, {test_span[0]} to {test_span[1]}"
                   if method == "time" and test_span else f"a random {options['test_share']:.0%} of the data")
    split = {"method": method, "note": note, "description": description, "train_rows": int(len(train_idx)), "test_rows": int(len(test_idx)),
             "train_positives": int(y_train.sum()), "test_positives": int(y_test.sum()), "train_span": train_span, "test_span": test_span}
    say(f"  split: {split['description']} for testing; {len(train_idx):,} rows for training")

    models, best_key, engine, perm, calibration, train_notes, pos_weight = run_training(
        X_train, y_train, X_test, y_test, features, options, progress=say, X_all=X, y_all=y)
    best = next(item for item in models if item["key"] == best_key)

    # Reasons for the riskiest test rows.
    order = np.argsort(-best["test_scores"])[:15]
    contrib, method_text = contributions(engine, X_test[order], features, medians)
    examples = []
    for i, position in enumerate(order):
        examples.append({"score": round(float(best["test_scores"][position]), 4), "alert": bool(best["test_scores"][position] >= best["threshold"]),
                         "actual": int(y_test[position]), "reasons": reasons(contrib[i], X_test[position], features),
                         **_describe_row(task, labelled.iloc[test_idx[position]])})
    for item in models:
        for entry in item["importance"]:
            entry["label"] = feature_label(task, entry["key"])
    for entry in perm:
        entry["label"] = feature_label(task, entry["key"])

    run, run_dir = new_run_dir(task, models_dir)
    bundle = {"ml_version": ML_VERSION, "task": task, "engine": engine, "features": features, "medians": medians,
              "threshold": best["threshold"], "period": options.get("period"), "min_vendor_lines": options.get("min_vendor_lines")}
    engine_file = save_engine(bundle, run_dir)
    public_models = [{key: value for key, value in item.items()
                      if key not in ("estimator", "test_scores", "oof", "raw_test", "calibrator")} for item in models]
    prevalence = float(y_test.mean())
    metadata = {
        "ml_version": ML_VERSION, "task": task, "task_label": TASKS[task]["label"], "run": run,
        "trained_at": datetime.now(timezone.utc).isoformat(timespec="seconds"), "profile": profile,
        "options": {key: value for key, value in options.items() if key != "candidates"},
        "candidates": options["candidates"],
        "data": {**{key: meta[key] for key in ("name", "rows", "rows_used", "fields", "ignored_columns", "label")}, **extra,
                 "labelled": int(len(labelled)), "positives": int(y.sum()), "negatives": int(len(y) - y.sum()),
                 "positive_rate": float(y.mean()), "split": split, "class_weight": round(pos_weight, 2)},
        "features": {"used": [{"key": key, "label": feature_label(task, key), "description": feature_description(task, key),
                               "median": medians[key]} for key in features], "unavailable": unavailable},
        "models": public_models, "best": best_key, "best_label": best["label"],
        "threshold": best["threshold"], "calibration_method": best["calibration_method"],
        "test": best["test"], "quality": quality_of(best["test"]["roc_auc"]), "calibration": calibration,
        "permutation_importance": perm, "test_examples": examples, "explanation_method": method_text,
        "baseline_pr_auc": prevalence, "notes": [n for n in [note] + train_notes + meta["notes"] if n],
        "engine": engine_file, "versions": versions(),
    }
    metadata["insights"] = _insights(task, public_models, best_key, split, perm, prevalence)
    if write_report:
        from app.ml.report import write_training_report
        report_path = os.path.join(run_dir, "training_report.xlsx")
        write_training_report(metadata, report_path)
        metadata["report"] = "training_report.xlsx"
    metadata["seconds"] = round(time.time() - started, 1)
    write_json(os.path.join(run_dir, "metadata.json"), metadata)
    kept = publish_new(task, run, profile, models_dir) if publish_run else "not published"
    metadata["published"] = kept is None
    say(f"  saved {run_dir}" + (" and published it as the active engine" if kept is None else f"; {kept}"))
    return metadata


# ----------------------------------------------------------------------------- scoring (website backend)

def _band(score, threshold):
    if score >= threshold:
        return "high"
    return "medium" if score >= threshold / 2 else "low"


def transaction_summary(table, scores, bands):
    """Vendors, amount and dates behind the rows in the high band (invoice-line engines)."""
    flagged = table.assign(_band=bands, _score=scores)
    flagged = flagged[flagged["_band"] == "high"]
    top = flagged.groupby("vendor").agg(lines=("row", "size"), amount=("total", "sum"), max_score=("_score", "max")) \
        .sort_values(["lines", "amount"], ascending=False).head(10).reset_index()
    return {"top_vendors": [{"vendor": r.vendor, "lines": int(r.lines), "amount": round(float(r.amount), 2),
                             "max_score": round(float(r.max_score), 4)} for r in top.itertuples()],
            "flagged_amount": round(float(flagged["total"].sum()), 2), "span": _span(table["date"])}


def score(task, file, out_csv=None, models_dir=None, limit=None):
    started = time.time()
    task_or_error(task)
    if task == "pattern":
        from app.ml.patterns import score_patterns
        return score_patterns(file, out_csv=out_csv, models_dir=models_dir, limit=limit)
    if task == "overall":
        from app.ml.hybrid import score_overall
        return score_overall(file, out_csv=out_csv, models_dir=models_dir, limit=limit)
    bundle, info = load_active(task, models_dir)
    engine, features, threshold = bundle["engine"], bundle["features"], float(bundle["threshold"])
    frame, meta = load_lines(file, task, None)
    notes = list(meta["notes"])
    if task == "transaction":
        X_all, available, _unavailable = transaction_features(frame)
        table = pd.concat([frame, X_all], axis=1)
    else:
        table, available, _unavailable = vendor_table(frame, bundle["period"], bundle["min_vendor_lines"] or 1, with_label=False)
        if table.empty:
            raise ValueError(f"No vendor has at least {bundle['min_vendor_lines']} invoice lines in one {bundle['period']}, so there "
                             "is nothing to score.")
        table = table.sort_values("period").groupby("vendor_key", as_index=False).tail(1).reset_index(drop=True)
    missing = [key for key in features if key not in available]
    if len(missing) > len(features) / 2:
        raise ValueError("This file is missing most of the columns the risk engine learnt from (e.g. dates, unit prices, items).")
    for key in missing:
        table[key] = np.nan
    if missing:
        notes.append(f"this file cannot provide {', '.join(feature_label(task, key) for key in missing)}; typical values were used, "
                     "so these scores are a little less reliable")
    X = table[features].astype(float).values
    scores = engine.predict_proba(X)
    order = np.argsort(-scores, kind="stable")
    bands = np.array([_band(value, threshold) for value in scores])
    listed = order[:limit or LIMITS["max_listed"]]
    contrib, _method = contributions(engine, X[listed], features, bundle["medians"]) if len(listed) else (np.zeros((0, len(features))), "")
    reason_map = {index: reasons(contrib[i], X[index], features) for i, index in enumerate(listed)}
    rows = [{"rank": rank, "score": round(float(scores[index]), 4), "band": str(bands[index]), "reasons": reason_map[index],
             **_describe_row(task, table.iloc[index])} for rank, index in enumerate(listed, start=1)]

    counts = {band: int((bands == band).sum()) for band in ("high", "medium", "low")}
    summary = {"rows": int(len(table)), "threshold": threshold, "bands": counts, "mean_score": float(np.mean(scores)),
               "expected_irregular": round(float(np.sum(scores)), 1),
               "histogram": np.histogram(np.clip(scores, 0, 1), bins=10, range=(0, 1))[0].tolist(), "listed": len(rows)}
    if task == "transaction":
        summary.update(transaction_summary(table, scores, bands))
    else:
        summary["latest_period"] = str(table["period_label"].max())
        summary["period"] = bundle["period"]
        notes.append(f"each vendor is scored on its latest {bundle['period']} in the file; the score is the chance of at least one "
                     f"irregular invoice line in the FOLLOWING {bundle['period']}")
    if out_csv:
        _write_csv(out_csv, task, table, scores, bands, order, reason_map)
    trained = info["metadata"]
    return {"ok": True, "ml_version": ML_VERSION, "task": task, "task_label": TASKS[task]["label"],
            "engine": {"trained_at": trained["trained_at"], "quality": trained["quality"], "threshold": threshold},
            "file": {key: meta[key] for key in ("name", "rows", "rows_used")},
            "summary": summary, "rows": rows, "notes": notes, "timing_ms": int((time.time() - started) * 1000)}


def _write_csv(path, task, table, scores, bands, order, reason_map):
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    with open(path, "w", newline="", encoding="utf-8-sig") as handle:
        writer = csv.writer(handle)
        if task == "transaction":
            writer.writerow(["Rank", "File row", "Invoice", "Vendor", "Item", "Date", "Amount", "Risk (probability)", "Risk band", "Reasons"])
        else:
            writer.writerow(["Rank", "Vendor", "Period", "Lines", "Spend", "Risk next period (probability)", "Risk band", "Reasons"])
        for rank, index in enumerate(order, start=1):
            source = table.iloc[index]
            why = "; ".join(item["text"] for item in reason_map.get(index, []))
            if task == "transaction":
                writer.writerow([rank, int(source["row"]), source["invoice"] or "", source["vendor"], source["item"] or "",
                                 "" if pd.isna(source["date"]) else str(source["date"])[:10], round(float(source["total"]), 2),
                                 round(float(scores[index]), 4), bands[index], why])
            else:
                writer.writerow([rank, source["vendor"], source["period_label"], int(source["n_lines"]),
                                 round(float(source["spend"]), 2), round(float(scores[index]), 4), bands[index], why])


def run(request):
    """Entry for the website's backend (ml_models.py): scoring only."""
    action = request.get("action")
    if action == "score":
        return score(request.get("task"), request["file"], out_csv=request.get("out_csv"), limit=request.get("limit"))
    raise ValueError(f'Unknown action "{action}". The website can only score; training runs in the IDE.')
