"""
patterns.py - the "Unusual patterns" engine: training run (IDE only) and scoring (website). Phase 7.

Training (train_autoencoder.py or notebooks/phase7_autoencoder.ipynb):
  1. features   : the Phase 6 invoice-line features, computed QUARTER BY QUARTER, so that "usual for this
                  vendor" means the same in 30 months of history and in a 3-month upload
  2. split      : the most recent 20 % is the test part (the same rows Phase 6 tests on)
  3. search     : many network settings are trained on NORMAL lines only and compared on later data
                  (forward validation: learn from the past, check on the months that follow)
  4. finalists  : the best settings are repeated with other random starts, to pick a stable winner
  5. final test : several networks with the winning setting are averaged and tested once
  6. refit      : the same recipe on all normal lines; this engine is saved and published
Labels are used to leave known irregular lines out of training, to choose settings and to measure. Without
labels (label=None) the engine still works: it uses the default setting and alerts on the most unusual 1 %.

Nothing the website receives names the method. TensorFlow is imported only by the training functions.
"""
import csv
import os
import time
from datetime import datetime, timezone
from types import SimpleNamespace

import numpy as np
import pandas as pd

from app.analytics.common import SOURCE_ROW
from app.ml.common import LIMITS, ML_VERSION, MODELS, PATTERN_PROFILES, TASKS, pattern_quality_of
from app.ml.data import load_lines, read_mapped
from app.ml.explain import reasons
from app.ml.features import TRANSACTION_FEATURES, feature_description, feature_label, transaction_features
from app.ml.novelty import ALERT_SCORE
from app.ml.registry import load_active, new_run_dir, publish_new, save_engine, sha256_of, versions, write_json

TASK = "pattern"
# These two only say how big the file is, not how unusual a line is.
LEFT_OUT = {"vendor_lines": "depends on the size of the file, not on the line", "rare_vendor": "depends on the size of the file, not on the line"}
BAND_NAMES = {"high": "Very unusual", "medium": "Unusual", "low": "Typical"}
COMBINATION = {"feature": "combination", "label": "Combination", "value": None,
               "text": "an unusual combination of otherwise ordinary values"}


# ----------------------------------------------------------------------------- features per quarter

def quarter_windows(frame):
    """Row positions of each calendar quarter; quarters with too few lines are joined with the next one."""
    everything = [np.arange(len(frame))]
    if "date" not in frame or frame["date"].notna().mean() < 0.8:
        return everything
    quarter = frame["date"].dt.to_period("Q")
    quarter = quarter.fillna(quarter.max())
    windows, waiting = [], np.array([], dtype=int)
    for key in sorted(quarter.unique()):
        waiting = np.concatenate([waiting, np.where((quarter == key).values)[0]])
        if len(waiting) >= LIMITS[TASK]["min_window_rows"]:
            windows.append(waiting)
            waiting = np.array([], dtype=int)
    if len(waiting):
        if windows:
            windows[-1] = np.concatenate([windows[-1], waiting])
        else:
            windows = [waiting]
    return windows


def pattern_features(frame):
    """(X with every pattern feature, available keys, unavailable [{key, label, reason}])"""
    keys = [key for key in TRANSACTION_FEATURES if key not in LEFT_OUT]
    parts = []
    for positions in quarter_windows(frame):
        part, _available, _unavailable = transaction_features(frame.iloc[positions])
        parts.append(part.reindex(columns=keys))
    X = pd.concat(parts).reindex(frame.index).astype(float)
    available = [key for key in keys if X[key].notna().any()]
    unavailable = [{"key": key, "label": feature_label(TASK, key), "reason": "the source column is missing or empty"}
                   for key in keys if key not in available]
    return X, available, unavailable


# ----------------------------------------------------------------------------- training (IDE only)

def pattern_options(profile="thorough", seed=42, test_share=0.2, refit_on_all=True):
    if profile not in PATTERN_PROFILES:
        raise ValueError(f'Unknown profile "{profile}". Use one of: {", ".join(PATTERN_PROFILES)}.')
    if not 0.1 <= float(test_share) <= 0.4:
        raise ValueError("The test share must be between 0.1 and 0.4.")
    settings = {key: value for key, value in PATTERN_PROFILES[profile].items() if key != "label"}
    return {**settings, "profile": profile, "seed": int(seed), "test_share": float(test_share), "refit_on_all": bool(refit_on_all)}


def planned_fits(options, labelled=True):
    """How many networks a run trains."""
    final = options["networks"] * (2 if labelled and options["refit_on_all"] else 1)
    if not labelled:
        return final
    return options["folds"] * (options["candidates"] + options["finalists"] * options["extra_seeds"]) + final


def forward_folds(n, folds, valid_share=0.15):
    """[(rows to learn from, the rows that follow)] on time-ordered rows; the last fold ends at the last row."""
    result = []
    for k in range(folds, 0, -1):
        start, end = int(round(n * (1 - valid_share * k))), int(round(n * (1 - valid_share * (k - 1))))
        result.append((np.arange(start), np.arange(start, end)))
    return result


def _progress_counter(say, total):
    state = {"done": 0, "started": time.time()}

    def tick(text, networks=1):
        state["done"] += networks
        spent = time.time() - state["started"]
        left = spent / state["done"] * max(total - state["done"], 0)
        say(f"  {state['done']}/{total} networks · {text} · about {left / 60:.0f} min left")
    return tick


def search(X, y, options, say, tick):
    """Compare settings by forward validation. X, y are in time order. Returns the winner and everything tried."""
    from sklearn.metrics import average_precision_score
    from app.ml import autoencoder as nets

    folds = [(learn, check) for learn, check in forward_folds(len(y), options["folds"])
             if y[check].sum() > 0 and (y[learn] == 0).sum() >= 200]
    if not folds:
        raise ValueError("The validation months contain no irregular line, so settings cannot be compared. Use more history "
                         "or train without labels (--label none).")
    settings = nets.candidates(options["candidates"], options["seed"])
    runs = {}              # (setting, scoring) -> [(average precision, y, ratios)]

    def evaluate_setting(c, seed):
        found = []
        for learn, check in folds:
            normal = X[learn][y[learn] == 0]
            engine, _models, histories = nets.fit_engine(normal, settings[c], options["epochs"], options["patience"], seed)
            for s, scoring in enumerate(nets.SCORINGS):
                ratios = nets.with_scoring(engine, scoring).ratios(X[check])
                value = float(average_precision_score(y[check], ratios))
                runs.setdefault((c, s), []).append((value, y[check], ratios))
                found.append(value)
            tick(f"setting {c + 1}/{len(settings)}: PR-AUC {max(found):.3f}, {len(histories[0]['loss'])} epochs")

    def average(c, s):
        return float(np.mean([item[0] for item in runs[(c, s)]]))

    def best_scoring(c):
        return max(range(len(nets.SCORINGS)), key=lambda s: average(c, s))

    for c in range(len(settings)):
        evaluate_setting(c, options["seed"])
    ranking = sorted(range(len(settings)), key=lambda c: -average(c, best_scoring(c)))
    finalists = ranking[:options["finalists"]] or ranking[:1]
    if options["finalists"] and options["extra_seeds"]:
        say(f"  repeating the best {len(finalists)} settings with {options['extra_seeds']} other random start(s) each…")
        for c in finalists:
            for extra in range(1, options["extra_seeds"] + 1):
                evaluate_setting(c, options["seed"] + 1000 * extra)
    winner = max(finalists, key=lambda c: average(c, best_scoring(c)))
    scoring = best_scoring(winner)
    chosen = runs[(winner, scoring)]
    tried = []
    for c in range(len(settings)):
        s = best_scoring(c)
        values = [item[0] for item in runs[(c, s)]]
        tried.append({"params": {**settings[c], "measure": nets.SCORINGS[s][0], "density": nets.SCORINGS[s][1]}, "ap_mean": float(np.mean(values)),
                      "ap_sd": float(np.std(values)), "runs": len(values), "finalist": c in finalists, "chosen": c == winner})
    values = [item[0] for item in chosen]
    return {"params": settings[winner], "scoring": nets.SCORINGS[scoring], "ap_mean": float(np.mean(values)), "ap_sd": float(np.std(values)),
            "folds": len(folds), "runs": len(values), "y": np.concatenate([item[1] for item in chosen]),
            "ratios": np.concatenate([item[2] for item in chosen]), "tried": sorted(tried, key=lambda item: -item["ap_mean"])}


def _baseline(X_normal, X_test, y_test, alerts, seed):
    """Isolation Forest on the same normal lines: the classic method the network has to beat. Same number of alerts."""
    from sklearn.ensemble import IsolationForest
    from app.ml.novelty import Preprocessor
    from app.ml.training import curves, evaluate
    preprocessor = Preprocessor().fit(X_normal)
    forest = IsolationForest(n_estimators=300, random_state=seed, n_jobs=-1).fit(preprocessor.transform(X_normal))
    scores = -forest.score_samples(preprocessor.transform(X_test))
    threshold = float(np.sort(scores)[::-1][max(1, alerts) - 1])
    return {"key": "isolation_forest", "label": MODELS["isolation_forest"]["label"], "family": MODELS["isolation_forest"]["family"],
            "supervised": False, "test": evaluate(y_test, scores, threshold, probability=False), "curves": curves(y_test, scores)}


def _by_type(file, frame, column, y, alerts):
    """Which kinds of problems were caught? The type column is read only here, after everything is decided."""
    raw, _typed, _mapping = read_mapped(file)
    if not column or column not in raw.columns:
        return []
    names = dict(zip(raw[SOURCE_ROW].astype(int), raw[column]))
    found = {}
    for row, actual, alert in zip(frame["row"], y, alerts):
        if actual:
            name = names.get(int(row))
            name = str(name).strip().replace("_", " ") if isinstance(name, str) and name.strip() else "not stated"
            item = found.setdefault(name, {"type": name, "rows": 0, "caught": 0})
            item["rows"] += 1
            item["caught"] += int(alert)
    return sorted([{**item, "recall": item["caught"] / item["rows"]} for item in found.values()], key=lambda item: -item["recall"])


def _save_networks(models, engine, X, run_dir):
    """Save the Keras networks and prove that the NumPy copy used by the website gives the same rebuilt values."""
    Z = engine.preprocessor.transform(X[:2000])
    files, largest = [], 0.0
    for n, (model, copy) in enumerate(zip(models, engine.networks), start=1):
        largest = max(largest, float(np.abs(model(Z, training=False).numpy() - copy.run(Z)[1]).max()))
        name = f"network_{n}.keras"
        model.save(os.path.join(run_dir, name))
        files.append({"name": name, "size": os.path.getsize(os.path.join(run_dir, name)), "sha256": sha256_of(os.path.join(run_dir, name))})
    if largest > 1e-3:
        raise RuntimeError(f"The saved engine does not repeat the trained networks (difference {largest:.2g}).")
    return files, largest


def _line(source):
    return {"row": int(source["row"]), "invoice": source["invoice"], "vendor": source["vendor"], "item": source["item"],
            "date": None if pd.isna(source["date"]) else str(source["date"])[:10], "amount": round(float(source["total"]), 2)}


def explain(engine, X, features, scores):
    """Reasons for each unusual row; one without a single odd value stands out by its combination of values."""
    result = [[] for _ in range(len(X))]
    unusual = np.where(np.asarray(scores) >= engine.watch_score)[0]
    if len(unusual):
        contributions = engine.contributions(X[unusual])
        for n, i in enumerate(unusual):
            result[i] = reasons(contributions[n], X[i], features) or [dict(COMBINATION)]
    return result


def _span(dates):
    dates = pd.Series(dates).dropna()
    return None if dates.empty else [str(dates.min())[:10], str(dates.max())[:10]]


def _insights(meta, winner):
    out, t = [], meta["test"]
    if not t:
        return [f"Learnt from {meta['data']['labelled']:,} unlabelled invoice lines; it alerts on lines more unusual than 99 % of normal ones. "
                "Without labels its quality could not be measured."]
    base = next(item for item in meta["models"] if item["key"] == "isolation_forest")["test"]
    split = meta["data"]["split"]
    out.append(f"The networks learnt from {split['train_normal']:,} normal lines only; they never saw an irregular example.")
    out.append(f"On the unseen test data ({split['description']}) the engine caught {t['recall']:.0%} of irregular lines and "
               f"{t['precision']:.0%} of its alerts were right; ROC-AUC {t['roc_auc']:.3f}, PR-AUC {t['pr_auc']:.3f} (chance {meta['baseline_pr_auc']:.3f}).")
    gap = t["pr_auc"] - base["pr_auc"]
    out.append(f"Isolation Forest on the same normal lines reaches PR-AUC {base['pr_auc']:.3f}: the autoencoder is "
               f"{'better' if gap > 0.01 else 'worse' if gap < -0.01 else 'about equal'} ({gap:+.3f}).")
    out.append(f"Reviewing only the most unusual 5 % of lines ({t['capture']['top5']['rows']}) would catch {t['capture']['top5']['recall']:.0%} of the irregular ones.")
    if meta["by_type"]:
        out.append("Caught by kind of problem: " + ", ".join(f"{item['type']} {item['caught']}/{item['rows']}" for item in meta["by_type"]) + ".")
    top = [item["label"] for item in meta["permutation_importance"][:3] if item["value"] > 0]
    if top:
        out.append(f"It relies most on: {', '.join(top)}.")
    out.append(f"Winning setting: {winner['description']} (forward-validation PR-AUC {winner['ap_mean']:.3f} ± {winner['ap_sd']:.3f}).")
    return out


def describe_setting(n_features, params, scoring):
    sizes = [n_features, *params["hidden"], params["latent"], *reversed(params["hidden"]), n_features]
    return (f"{'-'.join(map(str, sizes))}, {params['activation']}, noise {params['noise']}, dropout {params['dropout']}, L2 {params['l2']:g}, "
            f"learning rate {params['learning_rate']:g}, batch {params['batch_size']}, {params['loss']} loss, {scoring[0]} error, density weight {scoring[1]:g}")


def train_patterns(file, label=None, profile="thorough", models_dir=None, publish_run=True, progress=None, write_report=True,
                   type_column="Irregularity type", **overrides):
    """Train the unusual-pattern engine. file = {"path", "name", "mapping"}; label = {"column", "positive"} or None."""
    from app.ml import autoencoder as nets
    from app.ml.training import choose_threshold, curves, evaluate, permutation_importance, split_rows

    started = time.time()
    say = progress or (lambda message: None)
    options = pattern_options(profile, **{key: value for key, value in overrides.items() if value is not None})
    say(f"[{TASKS[TASK]['label']}] reading {file.get('name') or file['path']} …")
    frame, meta = load_lines(file, TASK, label)
    labelled = label is not None
    if labelled:
        frame = frame[frame["label"].notna().values].reset_index(drop=True)
    dated = frame["date"].notna().mean() >= 0.8
    order_key = frame["date"].fillna(frame["date"].min()).values.astype("datetime64[ns]").astype(np.int64) if dated else None
    table, features, unavailable = pattern_features(frame)
    if len(features) < 5:
        raise ValueError("Too few features could be built from this file. Map at least vendor, amount and date columns.")
    X = table[features].values.astype(float)
    y = frame["label"].values.astype(int) if labelled else np.zeros(len(frame), dtype=int)
    limits, positives = LIMITS[TASK], int(y.sum())
    if len(y) < limits["min_rows"] or len(y) - positives < limits["min_negatives"]:
        raise ValueError(f"Only {len(y) - positives} normal invoice lines: at least {max(limits['min_rows'], limits['min_negatives'])} "
                         "lines are needed to learn what normal looks like.")
    if labelled and positives < limits["min_positives"]:
        raise ValueError(f"Only {positives} irregular lines: at least {limits['min_positives']} are needed to choose settings and test. "
                         "Use --label none to train without labels.")
    total = planned_fits(options, labelled)
    say(f"  {len(y):,} invoice lines ({positives:,} known irregular), {len(features)} features, {len(quarter_windows(frame))} quarter(s)")
    say(f"  plan: {total} networks" + (f" = {options['candidates']} settings × {options['folds']} validation period(s), "
        f"{options['finalists'] * options['extra_seeds'] * options['folds']} repeats, {total - options['folds'] * (options['candidates'] + options['finalists'] * options['extra_seeds'])} final" if labelled else " (no labels: default setting)"))
    say("  starting TensorFlow (this can take half a minute)…")
    tf = nets.tensorflow()
    tick = _progress_counter(say, total)
    notes, test, models, by_type, perm, tried, examples = list(meta["notes"]), None, [], [], [], [], []

    if labelled:
        train_idx, test_idx, method, note = split_rows(order_key, y, options["test_share"], "time", options["seed"])
        if note:
            notes.append(note)
        train_idx = train_idx[np.argsort(order_key[train_idx], kind="stable")] if dated else \
            np.random.default_rng(options["seed"]).permutation(train_idx)
        X_train, y_train, X_test, y_test = X[train_idx], y[train_idx], X[test_idx], y[test_idx]
        normal = X_train[y_train == 0]
        test_span = _span(frame["date"].iloc[test_idx])
        split = {"method": method, "description": f"most recent {len(test_idx):,} invoice lines, {test_span[0]} to {test_span[1]}" if method == "time" else
                 f"a random {options['test_share']:.0%} of the data", "train_rows": int(len(train_idx)), "test_rows": int(len(test_idx)),
                 "train_normal": int(len(normal)), "train_positives": int(y_train.sum()), "test_positives": int(y_test.sum()),
                 "train_span": _span(frame["date"].iloc[train_idx]), "test_span": test_span}
        say(f"  testing on the {split['description']}")
        winner = search(X_train, y_train, options, say, tick)
        ratio, rule = choose_threshold(winner["y"], winner["ratios"], "f1", 0.8)
        ratio = max(float(ratio), 0.05)
        tried = winner["tried"]
    else:
        normal, split = X, {"method": "none", "description": "no test: the file has no labels", "train_rows": int(len(X)), "test_rows": 0,
                            "train_normal": int(len(X)), "train_positives": 0, "test_positives": 0, "train_span": _span(frame["date"]), "test_span": None}
        winner = {"params": dict(nets.DEFAULT), "scoring": nets.SCORINGS[0], "ap_mean": None, "ap_sd": None, "folds": 0, "runs": 0}
        ratio, rule = 1.0, "more unusual than 99 % of normal lines (no labels to choose a better level)"
        notes.append("trained without labels: every line was treated as normal and the quality could not be measured")
    winner["description"] = describe_setting(len(features), winner["params"], winner["scoring"])
    say(f"  winning setting: {winner['description']}")

    def final_engine(rows, text):
        engine, keras_models, histories = nets.fit_engine(rows, winner["params"], options["epochs"], options["patience"], options["seed"],
                                                          networks=options["networks"], scoring=winner["scoring"], progress=say)
        engine.alert_ratio = ratio
        tick(text, options["networks"])
        return engine, keras_models, histories

    engine, keras_models, histories = final_engine(normal, "final engine for the test" if labelled else "final engine")
    if labelled:
        scores = engine.scores(X_test)
        test = evaluate(y_test, scores, ALERT_SCORE, probability=False)
        by_type = _by_type(file, frame.iloc[test_idx], type_column, y_test, scores >= ALERT_SCORE)
        models = [{"key": "autoencoder", "label": MODELS["autoencoder"]["label"], "family": MODELS["autoencoder"]["family"], "supervised": False,
                   "test": test, "curves": curves(y_test, scores)}, _baseline(normal, X_test, y_test, test["alerts"], options["seed"])]
        perm = permutation_importance(SimpleNamespace(predict_proba=engine.scores), X_test, y_test, features, options["seed"], repeats=3)
        for entry in perm:
            entry["label"] = feature_label(TASK, entry["key"])
        order = np.argsort(-scores)[:15]
        why = explain(engine, X_test[order], features, scores[order])
        examples = [{"score": round(float(scores[i]), 4), "alert": bool(scores[i] >= ALERT_SCORE), "actual": int(y_test[i]),
                     "reasons": why[n], **_line(frame.iloc[test_idx[i]])} for n, i in enumerate(order)]
        if options["refit_on_all"]:
            say("  tested; now the engine for the website learns from all normal lines, including the most recent…")
            engine, keras_models, histories = final_engine(X[y == 0], "engine for the website")
            notes.append(f"after testing, the final engine was trained again on all {int((y == 0).sum())} normal lines with the same setting and alert level")

    run, run_dir = new_run_dir(TASK, models_dir)
    keras_files, difference = _save_networks(keras_models, engine, X, run_dir)
    if hasattr(engine, "reference_rows"):
        del engine.reference_rows                                # the engine file holds no invoice data
    layers = [{"name": layer.name, "type": layer.__class__.__name__, "units": getattr(layer, "units", None),
               "activation": layer.activation.__name__ if hasattr(layer, "activation") else None, "parameters": int(layer.count_params())}
              for layer in keras_models[0].layers]
    engine_file = save_engine({"ml_version": ML_VERSION, "task": TASK, "engine": engine, "features": features, "threshold": ALERT_SCORE}, run_dir)
    metadata = {
        "ml_version": ML_VERSION, "task": TASK, "task_label": TASKS[TASK]["label"], "run": run,
        "trained_at": datetime.now(timezone.utc).isoformat(timespec="seconds"), "profile": profile, "options": options,
        "data": {**{key: meta[key] for key in ("name", "rows", "rows_used", "fields", "ignored_columns", "label")}, "labelled": int(len(y)),
                 "positives": positives, "negatives": int(len(y) - positives), "positive_rate": float(y.mean()), "split": split},
        "features": {"used": [{"key": key, "label": feature_label(TASK, key), "description": feature_description(TASK, key),
                               "median": float(np.nanmedian(X[:, j]))} for j, key in enumerate(features)],
                     "unavailable": unavailable + [{"key": key, "label": feature_label(TASK, key), "reason": reason} for key, reason in LEFT_OUT.items()]},
        "best": "autoencoder", "best_label": MODELS["autoencoder"]["label"], "models": models,
        "setting": {**winner["params"], "measure": winner["scoring"][0], "density": winner["scoring"][1], "description": winner["description"]},
        "validation": {"ap_mean": winner["ap_mean"], "ap_sd": winner["ap_sd"], "folds": winner["folds"], "runs": winner["runs"]},
        "tried": tried, "network": {"layers": layers, "parameters": int(keras_models[0].count_params()), "copies": len(keras_models),
                                    "keras_files": keras_files, "numpy_difference": difference},
        "learning_curves": histories, "threshold": ALERT_SCORE, "watch": engine.watch_score, "alert_ratio": ratio, "threshold_rule": rule,
        "test": test, "quality": pattern_quality_of(test["pr_auc"]) if test else {"grade": "Not measured", "text": "trained without audited labels"},
        "by_type": by_type, "permutation_importance": perm, "test_examples": examples,
        "baseline_pr_auc": float(np.mean(y_test)) if labelled else None, "notes": notes, "engine": engine_file,
        "versions": {**versions(), "tensorflow": tf.__version__, "keras": tf.keras.__version__},
    }
    metadata["insights"] = _insights(metadata, winner)
    if write_report:
        from app.ml.pattern_report import write_pattern_report
        write_pattern_report(metadata, os.path.join(run_dir, "training_report.xlsx"))
        metadata["report"] = "training_report.xlsx"
    metadata["seconds"] = round(time.time() - started, 1)
    write_json(os.path.join(run_dir, "metadata.json"), metadata)
    kept = publish_new(TASK, run, profile, models_dir) if publish_run else "not published"
    metadata["published"] = kept is None
    say(f"  saved {run_dir}" + (" and published it as the active engine" if kept is None else f"; {kept}"))
    return metadata


# ----------------------------------------------------------------------------- scoring (website backend)

def score_patterns(file, out_csv=None, models_dir=None, limit=None):
    from app.ml.engine import transaction_summary

    started = time.time()
    bundle, info = load_active(TASK, models_dir)
    engine, features = bundle["engine"], bundle["features"]
    frame, meta = load_lines(file, TASK, None)
    notes = list(meta["notes"])
    table, available, _unavailable = pattern_features(frame)
    missing = [key for key in features if key not in available]
    if len(missing) > len(features) / 2:
        raise ValueError("This file is missing most of the columns the engine learnt from (e.g. dates, unit prices, items).")
    if missing:
        notes.append(f"this file cannot provide {', '.join(feature_label(TASK, key) for key in missing)}; typical values were used, "
                     "so unusual values there cannot be seen")
    if len(frame) < 50:
        notes.append(f"only {len(frame)} invoice lines: \"usual for this vendor or item\" is a rough guess in such a small file")
    X = table[features].values.astype(float)
    scores, percentiles, watch = engine.scores(X), engine.percentiles(X), engine.watch_score
    bands = np.where(scores >= ALERT_SCORE, "high", np.where(scores >= watch, "medium", "low"))
    order = np.argsort(-engine.ratios(X), kind="stable")
    listed = order[:limit or LIMITS["max_listed"]]
    why = dict(zip(listed.tolist(), explain(engine, X[listed], features, scores[listed])))
    rows = [{"rank": rank, "score": round(float(scores[i]), 4), "percentile": round(float(percentiles[i]), 4), "band": str(bands[i]),
             "reasons": why[i], **_line(frame.iloc[i])} for rank, i in enumerate(listed.tolist(), start=1)]
    summary = {"rows": int(len(frame)), "threshold": ALERT_SCORE, "watch": watch, "bands": {band: int((bands == band).sum()) for band in BAND_NAMES},
               "mean_score": float(np.mean(scores)), "histogram": np.histogram(np.clip(scores, 0, 1), bins=10, range=(0, 1))[0].tolist(),
               "listed": len(rows), **transaction_summary(frame, scores, bands)}
    notes.append("unusual does not mean wrong: the score says how different a line is from normal business, not how likely a problem is")
    if out_csv:
        _write_csv(out_csv, frame, scores, percentiles, bands, order, why)
    trained = info["metadata"]
    return {"ok": True, "ml_version": ML_VERSION, "task": TASK, "task_label": TASKS[TASK]["label"],
            "engine": {"trained_at": trained["trained_at"], "quality": trained["quality"], "threshold": ALERT_SCORE},
            "file": {key: meta[key] for key in ("name", "rows", "rows_used")},
            "summary": summary, "rows": rows, "notes": notes, "timing_ms": int((time.time() - started) * 1000)}


def _write_csv(path, frame, scores, percentiles, bands, order, why):
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    with open(path, "w", newline="", encoding="utf-8-sig") as handle:
        writer = csv.writer(handle)
        writer.writerow(["Rank", "File row", "Invoice", "Vendor", "Item", "Date", "Amount", "Unusualness (0-100)",
                         "More unusual than % of normal lines", "Band", "Reasons"])
        for rank, i in enumerate(order.tolist(), start=1):
            line = _line(frame.iloc[i])
            writer.writerow([rank, line["row"], line["invoice"] or "", line["vendor"], line["item"] or "", line["date"] or "", line["amount"],
                             round(100 * float(scores[i]), 1), round(100 * float(percentiles[i]), 1), BAND_NAMES[bands[i]],
                             "; ".join(item["text"] for item in why.get(i, []))])
