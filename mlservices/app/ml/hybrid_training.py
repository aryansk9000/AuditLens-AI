"""
hybrid_training.py - trains the "Overall risk" engine and compares every detector (Phase 8, IDE only).

Used by train_hybrid.py and notebooks/phase8_hybrid.ipynb, never by the website.

  1. split      : the most recent 20 % of invoice lines is the test part (the same lines as in Phases 6 and 7)
  2. past only  : the rest is walked through in time. For each period, every detector learns from the months BEFORE
                  it and scores it. So the combination is learnt from honest scores, never from lines a detector
                  had already seen. (The engines saved in Phases 6 and 7 learnt from all history, so their scores
                  on it would look far too good; only their best SETTINGS are used again.)
  3. combine    : several sets of detectors and strengths are compared, again learning from earlier periods and
                  checking on the next one. The simplest set within 0.002 of the best PR-AUC wins.
  4. levels     : every detector's alert level (best F1) is chosen on those periods, never on the test part
  5. test       : detectors learn from the whole training part; ALL of them and the hybrid are tested once on the
                  same lines. A paired bootstrap says whether the hybrid's lead is larger than chance.
  6. new kinds  : one kind of problem at a time is hidden from training. Which approach still catches it?
  7. refit      : the detectors the hybrid needs learn from all lines; that engine is saved and published
"""
import os
import time
from datetime import datetime, timezone

import numpy as np
from scipy.optimize import minimize
from sklearn.metrics import average_precision_score

from app.analytics.common import SOURCE_ROW
from app.ml.common import DEFAULTS, HYBRID_PROFILES, LIMITS, ML_VERSION, MODELS, PROFILES, TASKS, quality_of
from app.ml.data import load_lines, read_mapped
from app.ml.features import TRANSACTION_FEATURES, VENDOR_FEATURES, feature_description, feature_label
from app.ml.hybrid import (RULE_LEVEL, SOURCE_OF, SOURCES, SUPERVISED, TASK, Combiner, HybridEngine, VendorHistory, line_tables, link_vendors, quarters,
                           to_inputs, vendor_periods, verdict)
from app.ml.patterns import _line, _span, forward_folds
from app.ml.registry import active_info, list_runs, new_run_dir, publish_new, save_engine, versions, write_json
from app.ml.rules import RULES, rule_scores, severe
from app.ml.training import (WORKERS, Calibrator, _default, _fit, build_estimator, calibration_table, choose_threshold, curves, evaluate, score_of, split_rows)

DETECTORS = ["rules", "logistic_regression", "random_forest", "xgboost", "isolation_forest", "autoencoder"]
# Which detectors the combination may use, simplest first. All contain a supervised model, the autoencoder and the rules.
INPUT_SETS = [
    ["xgboost", "autoencoder", "rules"],
    ["xgboost", "autoencoder", "rules", "vendor"],
    ["random_forest", "xgboost", "autoencoder", "rules"],
    ["random_forest", "xgboost", "autoencoder", "rules", "vendor"],
    ["logistic_regression", "random_forest", "xgboost", "autoencoder", "rules", "vendor"],
    ["logistic_regression", "random_forest", "xgboost", "isolation_forest", "autoencoder", "rules", "vendor"],
]
CLOSE_ENOUGH = 0.002
MIN_VENDOR_PERIODS, MIN_VENDOR_POSITIVES = 60, 10


# ----------------------------------------------------------------------------- options and saved settings

def hybrid_options(profile="thorough", seed=42, test_share=0.2, refit_on_all=True):
    if profile not in HYBRID_PROFILES:
        raise ValueError(f'Unknown profile "{profile}". Use one of: {", ".join(HYBRID_PROFILES)}.')
    if not 0.1 <= float(test_share) <= 0.4:
        raise ValueError("The test share must be between 0.1 and 0.4.")
    settings = {key: value for key, value in HYBRID_PROFILES[profile].items() if key != "label"}
    return {**settings, "profile": profile, "seed": int(seed), "test_share": float(test_share), "refit_on_all": bool(refit_on_all)}


def _best_run(task, models_dir):
    """The newest thorough run, else the active one: a quick look never decides the settings when there is better."""
    thorough = next((run for run in list_runs(task, models_dir) if run.get("profile") == "thorough"), None)
    return thorough or (active_info(task, models_dir) or {}).get("metadata")


def saved_settings(models_dir=None, pos_weight=20.0):
    """The best settings found in Phases 6 and 7 (or sensible defaults), and where they come from."""
    from app.ml.autoencoder import DEFAULT, SCORINGS
    settings = {"supervised": {key: _default(key, pos_weight) for key in SUPERVISED + ["isolation_forest"]}, "forest_trees": PROFILES["thorough"]["forest_trees"],
                "pattern": dict(DEFAULT), "scoring": SCORINGS[0], "vendor": {"logistic_regression": _default("logistic_regression", 3.0),
                "random_forest": _default("random_forest", 3.0)}, "vendor_weights": [0.5, 0.5], "min_vendor_lines": DEFAULTS["min_vendor_lines"], "sources": {}}
    runs = {task: _best_run(task, models_dir) for task in ("transaction", "pattern", "vendor")}
    line, pattern, vendor = runs["transaction"], runs["pattern"], runs["vendor"]
    if line and line.get("models"):
        settings["supervised"].update({item["key"]: item["params"] for item in line["models"] if item["key"] in settings["supervised"]})
        settings["forest_trees"] = line["options"].get("forest_trees", settings["forest_trees"])
    if pattern and pattern.get("setting"):
        settings["pattern"] = {key: pattern["setting"][key] for key in DEFAULT}
        settings["scoring"] = (pattern["setting"]["measure"], pattern["setting"]["density"])
    if vendor and vendor.get("models") and vendor.get("options", {}).get("period") == "quarter":
        params = {item["key"]: item["params"] for item in vendor["models"]}
        chosen = params["ensemble"] if vendor["best"] == "ensemble" else {"members": [vendor["best"]], "weights": [1.0]}
        settings["vendor"] = {key: params[key] for key in chosen["members"]}
        settings["vendor_weights"] = [weight / sum(chosen["weights"]) for weight in chosen["weights"]]
        settings["min_vendor_lines"] = vendor["options"]["min_vendor_lines"]
    settings["runs"] = runs
    settings["sources"] = {task: f"run {run['run']} ({run['profile']})" if run and (run.get("models") or run.get("setting")) else "defaults" for task, run in runs.items()}
    return settings


def _settings_saw_the_test(settings, name, test_start):
    """Phase 6/7 runs on the same file whose test part began later: their settings were partly chosen on today's test lines."""
    seen = []
    for task in ("transaction", "pattern"):
        data = (settings["runs"][task] or {}).get("data", {})
        span = data.get("split", {}).get("test_span")
        if data.get("name") == name and span and str(span[0]) > test_start:
            seen.append(TASKS[task]["label"])
    return seen


# ----------------------------------------------------------------------------- everything that learns

def weight_loss(parameters, Z, y, strength):
    """Logistic loss + L2 penalty on the weights, and its gradient. parameters = [intercept, weights...]."""
    margin = parameters[0] + Z @ parameters[1:]
    p = 1 / (1 + np.exp(-np.clip(margin, -500, 500)))
    loss = np.sum(np.logaddexp(0, margin) - y * margin) + 0.5 / strength * np.sum(parameters[1:] ** 2)
    gradient = np.concatenate([[np.sum(p - y)], Z.T @ (p - y) + parameters[1:] / strength])
    return loss, gradient


class Learner:
    """The only place where anything is fitted. Tests replace it with a stand-in, so they need no training."""

    def __init__(self, settings, options):
        self.settings, self.options = settings, options

    def supervised(self, key, X, y, repeats):
        """Models of one kind that differ only in their random start (their scores are averaged)."""
        params, trees = dict(self.settings["supervised"][key]), self.settings["forest_trees"]
        cap = self.options["max_trees"]
        if cap:                                                   # quick look: fewer trees, larger steps
            trees = min(trees, cap)
            if key == "xgboost" and params["n_estimators"] > 3 * cap:
                params["learning_rate"] = min(0.3, params["learning_rate"] * params["n_estimators"] / (3 * cap))
                params["n_estimators"] = 3 * cap
        copies = 1 if key in ("logistic_regression", "isolation_forest") else repeats
        return [_fit(build_estimator(key, params, {"seed": self.options["seed"] + 1000 * n, "forest_trees": trees}, n_jobs=WORKERS), X, y) for n in range(copies)]

    def pattern(self, normal, networks):
        from app.ml import autoencoder as nets
        engine, _models, _histories = nets.fit_engine(normal, self.settings["pattern"], self.options["epochs"], self.options["patience"], self.options["seed"],
                                                      networks=networks, scoring=self.settings["scoring"])
        del engine.reference_rows                                 # the engine file holds no invoice data
        return engine

    def vendor(self, X, y, features):
        members = [_fit(build_estimator(key, params, {"seed": self.options["seed"], "forest_trees": 200}, n_jobs=WORKERS), X, y)
                   for key, params in self.settings["vendor"].items()]
        return VendorHistory(members, self.settings["vendor_weights"], features, self.settings["min_vendor_lines"])

    def combine(self, signals, y, inputs, strength):
        """Logistic regression with weights that are never negative: more evidence can only raise the risk."""
        values = to_inputs(signals, inputs)
        mean = np.nan_to_num(np.nanmean(values, axis=0)) if len(values) else np.zeros(len(inputs))
        sd = np.nan_to_num(np.nanstd(values, axis=0), nan=1.0)
        sd = np.where(sd > 1e-9, sd, 1.0)
        z = (values - mean) / sd
        z = np.where(np.isnan(z), 0.0, z)
        start = np.concatenate([[np.log(max(y.mean(), 1e-6) / max(1 - y.mean(), 1e-6))], np.full(len(inputs), 0.1)])
        found = minimize(weight_loss, start, args=(z, y.astype(float), strength), jac=True, method="L-BFGS-B", bounds=[(None, None)] + [(0, None)] * len(inputs),
                         options={"maxiter": 500})
        return Combiner(inputs, mean, sd, found.x[1:], found.x[0])

    def calibrate(self, scores, y):
        return Calibrator().fit(scores, y)


# ----------------------------------------------------------------------------- one walk through time

class History:
    """The labelled lines in time order, with every table the detectors need."""

    def __init__(self, frame, min_vendor_lines):
        self.frame, self.y = frame, frame["label"].values.astype(int)
        self.tables = line_tables(frame)
        self.features, self.pattern_keys = self.tables["available"], list(self.tables["P"].columns)
        self.X, self.P = self.tables["X"].values.astype(float), self.tables["P"].values.astype(float)
        self.rules = rule_scores(self.tables["hits"])
        self.quarter = quarters(frame)
        self.vendors = vendor_periods(frame, min_vendor_lines, with_label=True)
        self.links = link_vendors(frame, self.vendors)
        self.vendor_features = [] if self.vendors is None else [key for key in VENDOR_FEATURES if self.vendors[key].notna().any()]

    def vendor_model(self, learner, before):
        """Learns only from vendor-quarters whose FOLLOWING quarter was over before the given quarter (None = all of them)."""
        if self.vendors is None:
            return None
        ready = self.vendors["label"].notna().values
        if before is not None:
            ready = ready & (self.vendors["ordinal"] + 1 < before).values
        y = self.vendors["label"].values[ready]
        if ready.sum() < MIN_VENDOR_PERIODS or y.sum() < MIN_VENDOR_POSITIVES or (1 - y).sum() < MIN_VENDOR_POSITIVES:
            return None
        return learner.vendor(self.vendors[self.vendor_features].values.astype(float)[ready], y.astype(int), self.vendor_features)

    def vendor_risk(self, model, rows):
        result, links = np.full(len(rows), np.nan), self.links[rows]
        if model is not None and (links >= 0).any():
            result[links >= 0] = model.predict(self.vendors)[links[links >= 0]]
        return result


def learn_detectors(learner, history, learn, keys, networks, repeats, say, before=None):
    """Every detector in `keys` learns from the given lines. Labels are used by the supervised ones only."""
    parts = {"members": {}, "pattern": None, "vendor": None}
    X, y = history.X[learn], history.y[learn]
    for key in keys:
        started = time.time()
        if key in SUPERVISED or key == "isolation_forest":
            parts["members"][key] = learner.supervised(key, X, y, repeats)
        elif key == "autoencoder":
            parts["pattern"] = learner.pattern(history.P[learn][y == 0], networks)
        elif key == "vendor":
            parts["vendor"] = history.vendor_model(learner, before)
        else:
            continue
        say(f"    {MODELS[key]['label'] if key in MODELS else SOURCES['vendor']}: {time.time() - started:.0f} s")
    return parts


def detector_scores(parts, history, rows):
    signals = {key: np.mean([score_of(estimator, history.X[rows]) for estimator in estimators], axis=0) for key, estimators in parts["members"].items()}
    if parts["pattern"] is not None:
        signals["autoencoder"] = parts["pattern"].ratios(history.P[rows])
    signals["rules"] = history.rules[rows]
    signals["vendor"] = history.vendor_risk(parts["vendor"], rows)
    return signals


def _pick(signals, mask):
    return {key: values[mask] for key, values in signals.items()}


def choose_combination(learner, signals, y, period, options, say):
    """Compare detector sets and strengths: learn the weights on earlier periods, check on the next one."""
    checks = [k for k in range(1, int(period.max()) + 1) if y[period == k].sum() > 0 and y[period < k].sum() > 0]
    if not checks:
        raise ValueError("The validation periods hold too few irregular lines to learn how to combine the detectors. Use more history.")
    tried = []
    for inputs in INPUT_SETS:
        if "vendor" in inputs and np.isnan(signals["vendor"]).all():
            continue
        for strength in options["combine_strengths"]:
            scores, found = np.full(len(y), np.nan), []
            for k in checks:
                combiner = learner.combine(_pick(signals, period < k), y[period < k], inputs, strength)
                scores[period == k] = combiner.predict(_pick(signals, period == k))
                found.append(average_precision_score(y[period == k], scores[period == k]))
            tried.append({"inputs": inputs, "strength": strength, "ap_mean": float(np.mean(found)), "ap_sd": float(np.std(found)), "scores": scores})
    top = max(item["ap_mean"] for item in tried)
    size = min(len(item["inputs"]) for item in tried if item["ap_mean"] >= top - CLOSE_ENOUGH)
    winner = max((item for item in tried if len(item["inputs"]) == size and item["ap_mean"] >= top - CLOSE_ENOUGH), key=lambda item: item["ap_mean"])
    checked = np.isin(period, checks)
    singles = {key: float(np.mean([average_precision_score(y[period == k], signals[key][period == k]) for k in checks])) for key in DETECTORS}
    say(f"  best combination: {', '.join(winner['inputs'])} (PR-AUC {winner['ap_mean']:.3f}; best single detector {max(singles.values()):.3f})")
    public = [{"inputs": item["inputs"], "strength": item["strength"], "ap_mean": item["ap_mean"], "ap_sd": item["ap_sd"], "chosen": item is winner} for item in tried]
    return winner, checked, singles, sorted(public, key=lambda item: -item["ap_mean"]), len(checks)


# ----------------------------------------------------------------------------- comparison

def bootstrap_difference(y, first, second, repeats, seed):
    """PR-AUC(first) - PR-AUC(second) on many random re-draws of the same test lines: how sure is the difference?"""
    rng, differences = np.random.default_rng(seed), []
    for _ in range(repeats):
        rows = rng.integers(0, len(y), len(y))
        if 0 < y[rows].sum() < len(rows):
            differences.append(average_precision_score(y[rows], first[rows]) - average_precision_score(y[rows], second[rows]))
    low, high = np.quantile(differences, [0.025, 0.975])
    return {"difference": float(average_precision_score(y, first) - average_precision_score(y, second)), "low": float(low), "high": float(high),
            "share_better": float(np.mean(np.array(differences) > 0)), "repeats": len(differences)}


def problem_kinds(file, frame, column):
    """The kind of problem per irregular line. Read only for the comparison, never for the hybrid's weights."""
    raw, _typed, _mapping = read_mapped(file)
    if not column or column not in raw.columns:
        return None
    names = dict(zip(raw[SOURCE_ROW].astype(int), raw[column]))
    clean = lambda value: str(value).strip().replace("_", " ") if isinstance(value, str) and value.strip() else "not stated"
    return np.array([clean(names.get(int(row))) if label else "" for row, label in zip(frame["row"], frame["label"])], dtype=object)


def caught_by_kind(kinds, y, alerts):
    """[{type, rows, caught: {detector: n}}] on the test lines."""
    if kinds is None:
        return []
    items = [{"type": kind, "rows": int((kinds == kind).sum()), "caught": {key: int(alert[kinds == kind].sum()) for key, alert in alerts.items()}}
             for kind in sorted(set(kinds[y == 1]))]
    return sorted(items, key=lambda item: -item["rows"])


def hidden_kinds(learner, history, train, test, kinds, inputs, parts, signals, combiner, levels, say):
    """Hide one kind of problem from the supervised models, train them again, and see who still catches it."""
    found, supervised = [], [key for key in SUPERVISED if key in inputs]
    test_kinds = kinds[test]
    for kind in sorted(set(test_kinds[history.y[test] == 1]) - {"not stated"}):
        mask = test_kinds == kind
        if mask.sum() < 5:
            continue
        rows = train[kinds[train] != kind]
        say(f"  hiding \"{kind}\" from training…")
        again = learn_detectors(learner, history, rows, supervised, 0, 1, lambda _text: None)
        blind = {**signals, **{key: value for key, value in detector_scores(again, history, test).items() if key in supervised}}
        score, known = combiner.predict(blind), np.mean([blind[key] for key in supervised], axis=0)
        unusual = parts["pattern"].to_score(signals["autoencoder"])
        result = verdict(score, known, unusual, signals["rules"], severe(history.tables["hits"])[test], levels["hybrid"], levels["known"])
        alert = result["bands"] == "high"
        found.append({"type": kind, "rows": int(mask.sum()), "known": int((blind["xgboost"] >= levels["xgboost"])[mask].sum()),
                      "hybrid": int(alert[mask].sum()), "hybrid_and_list": int((alert | result["new_kind"])[mask].sum()),
                      "list_length": int(result["new_kind"].sum())})
    return found


def source_importance(combiner, signals, y, seed, repeats=20):
    """Drop in the hybrid's PR-AUC when one kind of evidence is shuffled."""
    rng, base, items = np.random.default_rng(seed), average_precision_score(y, combiner.predict(signals)), []
    for source, label in SOURCES.items():
        keys = [key for key in combiner.inputs if SOURCE_OF[key] == source]
        if not keys:
            continue
        drops = []
        for _ in range(repeats):
            order = rng.permutation(len(y))
            drops.append(base - average_precision_score(y, combiner.predict({**signals, **{key: signals[key][order] for key in keys}})))
        items.append({"key": source, "label": label, "value": round(float(np.mean(drops)), 4), "sd": round(float(np.std(drops)), 4)})
    return sorted(items, key=lambda item: -item["value"])


# ----------------------------------------------------------------------------- the whole run

def _insights(meta):
    hybrid = next(item for item in meta["models"] if item["key"] == "hybrid")
    t, b, single = hybrid["test"], meta["bootstrap"], next(item for item in meta["models"] if item["key"] == meta["best_single"])
    sure = "a real lead" if b["low"] > 0 else "a real deficit" if b["high"] < 0 else "within the range of chance, so they are about equal"
    out = [f"On the unseen test data ({meta['data']['split']['description']}) the hybrid caught {t['recall']:.0%} of irregular lines and {t['precision']:.0%} of its "
           f"alerts were right; PR-AUC {t['pr_auc']:.3f} (chance {meta['baseline_pr_auc']:.3f}), ROC-AUC {t['roc_auc']:.3f}.",
           f"The best single detector is {single['label']} with PR-AUC {single['test']['pr_auc']:.3f}. The hybrid's difference is {b['difference']:+.3f} "
           f"(95 % range {b['low']:+.3f} to {b['high']:+.3f}): {sure}."]
    if b["low"] <= 0:
        out.append("So on these KNOWN kinds of problems the hybrid is no proven improvement in ranking. What it adds is one score, agreement between independent checks, "
                   "rule-based reasons and the list of new kinds of problems.")
    others = sorted((item for item in meta["models"] if item["key"] not in ("hybrid", single["key"])), key=lambda item: -item["test"]["pr_auc"])
    out.append("Other detectors (test PR-AUC): " + ", ".join(f"{item['label']} {item['test']['pr_auc']:.3f}" for item in others) + ".")
    out.append("How much the hybrid relies on each kind of evidence (drop in PR-AUC when it is shuffled): " + ", ".join(f"{item['label'].lower()} {item['value']:.3f}" for item in meta["permutation_importance"]) + ".")
    if meta["hidden_kinds"]:
        rows = sum(item["rows"] for item in meta["hidden_kinds"])
        total = lambda key: sum(item[key] for item in meta["hidden_kinds"]) / rows
        out.append(f"When a kind of problem was hidden from the supervised models, XGBoost alone caught {total('known'):.0%} of it, "
                   f"the hybrid {total('hybrid'):.0%}, and the hybrid with its \"new kind of problem\" list {total('hybrid_and_list'):.0%}.")
    return out


def train_overall(file, label, profile="thorough", models_dir=None, publish_run=True, progress=None, write_report=True, type_column="Irregularity type",
                  learner=None, **overrides):
    """Train and compare. file = {"path", "name", "mapping"}; label = {"column", "positive"}. Returns the metadata."""
    started, say = time.time(), progress or (lambda message: None)
    options = hybrid_options(profile, **{key: value for key, value in overrides.items() if value is not None})
    seed, limits = options["seed"], LIMITS[TASK]
    if not label or not label.get("column"):
        raise ValueError("The hybrid needs audited labels: the yes/no column that says which rows were irregular.")
    say(f"[{TASKS[TASK]['label']}] reading {file.get('name') or file['path']} …")
    frame, meta = load_lines(file, TASK, label)
    frame = frame[frame["label"].notna().values].reset_index(drop=True)
    positives = int(frame["label"].sum())
    if len(frame) < limits["min_rows"] or positives < limits["min_positives"] or len(frame) - positives < limits["min_negatives"]:
        raise ValueError(f"{positives} irregular and {len(frame) - positives} normal invoice lines: at least {limits['min_positives']} irregular, "
                         f"{limits['min_negatives']} normal and {limits['min_rows']} lines in all are needed to train the hybrid.")
    if frame["date"].notna().mean() < 0.8:
        raise ValueError("The hybrid learns from earlier months and checks on later ones, so at least 80 % of the lines need a readable invoice date.")
    settings = saved_settings(models_dir, (len(frame) - positives) / positives)
    learner = learner or Learner(settings, options)
    history = History(frame, settings["min_vendor_lines"])
    if len(history.features) < 5:
        raise ValueError("Too few features could be built from this file. Map at least vendor, amount and date columns.")
    y, dates = history.y, frame["date"].fillna(frame["date"].min())
    order_key = dates.values.astype("datetime64[ns]").astype(np.int64)
    train, test, method, note = split_rows(order_key, y, options["test_share"], "time", seed)
    if method != "time":
        raise ValueError("The most recent lines hold too few irregular examples to test on. Use more history or a larger --test-share.")
    train = train[np.argsort(order_key[train], kind="stable")]
    test_span = _span(frame["date"].iloc[test])
    split = {"method": method, "description": f"most recent {len(test):,} invoice lines, {test_span[0]} to {test_span[1]}", "train_rows": int(len(train)),
             "test_rows": int(len(test)), "train_positives": int(y[train].sum()), "test_positives": int(y[test].sum()),
             "train_span": _span(frame["date"].iloc[train]), "test_span": test_span}
    notes = [item for item in [note, *meta["notes"]] if item]
    seen = _settings_saw_the_test(settings, meta["name"], test_span[0])
    if seen:
        notes.append(f"the settings of {' and '.join(seen)} were chosen with a smaller test part, so they saw some of today's test lines; use the same --test-share for all phases")
    say(f"  {len(y):,} invoice lines ({positives:,} irregular); testing on the {split['description']}")
    for task, source in settings["sources"].items():
        say(f"  settings for {TASKS[task]['label'].lower()}: {source}")

    kinds = problem_kinds(file, frame, type_column)
    folds = forward_folds(len(train), options["folds"], options["valid_share"])
    stages = len(folds) + 1 + int(options["refit_on_all"])
    clock = {"done": 0, "start": time.time()}

    def finished(text):
        clock["done"] += 1
        left = (time.time() - clock["start"]) / clock["done"] * (stages - clock["done"])
        say(f"  step {clock['done']}/{stages} done: {text} · about {max(1, round(left / 60))} min left" if clock["done"] < stages else f"  step {stages}/{stages} done: {text}")

    # ---- 2. walk through time: honest scores for the later training months
    keys, collected, periods, rows_checked = DETECTORS[1:] + ["vendor"], [], [], []
    for k, (learn, check) in enumerate(folds):
        learn, check = train[learn], train[check]
        span = _span(frame["date"].iloc[check])
        say(f"  period {k + 1}/{len(folds)}: learning from {len(learn):,} lines, checking on {span[0]} to {span[1]}")
        before = np.nanmin(history.quarter[check])
        parts = learn_detectors(learner, history, learn, keys, options["networks"], options["repeats"], say, before)
        collected.append(detector_scores(parts, history, check))
        periods.append(np.full(len(check), k))
        rows_checked.append(check)
        finished(f"period {k + 1}")
    signals = {key: np.concatenate([item[key] for item in collected]) for key in collected[0]}
    period, checked_rows = np.concatenate(periods), np.concatenate(rows_checked)
    y_valid = y[checked_rows]

    # ---- 3. and 4. the combination and every alert level
    winner, compared, singles, tried, checks = choose_combination(learner, signals, y_valid, period, options, say)
    inputs = winner["inputs"]
    combiner = learner.combine(signals, y_valid, inputs, winner["strength"])
    supervised_used = [key for key in SUPERVISED if key in inputs]
    levels, calibrators = {}, {}
    for key in DETECTORS:
        levels[key] = RULE_LEVEL if key == "rules" else choose_threshold(y_valid, signals[key], "f1", 0.8)[0]
        if key in SUPERVISED:
            calibrators[key] = learner.calibrate(signals[key], y_valid)
    levels["autoencoder"] = max(levels["autoencoder"], 0.05)
    levels["hybrid"], rule = choose_threshold(y_valid[compared], winner["scores"][compared], "f1", 0.8)
    levels["known"] = choose_threshold(y_valid, np.mean([signals[key] for key in supervised_used], axis=0), "f1", 0.8)[0]

    # ---- 5. the one test
    say(f"  final test: learning from all {len(train):,} training lines")
    parts = learn_detectors(learner, history, train, keys, options["final_networks"], options["repeats"], say, np.nanmin(history.quarter[test]))
    parts["pattern"].alert_ratio = levels["autoencoder"]
    found = detector_scores(parts, history, test)
    found["hybrid"] = combiner.predict(found)
    y_test, models, alerts = y[test], [], {}
    for key in DETECTORS + ["hybrid"]:
        probability = key in SUPERVISED or key == "hybrid"
        result = evaluate(y_test, found[key], levels[key], probability=False)
        if probability:
            honest = calibrators[key].transform(found[key]) if key in calibrators else found[key]
            result["brier"] = float(np.mean((np.clip(honest, 0, 1) - y_test) ** 2))
        alerts[key] = found[key] >= levels[key]
        models.append({"key": key, "label": MODELS[key]["label"], "family": MODELS[key]["family"], "supervised": MODELS[key]["supervised"],
                       "validation_ap": winner["ap_mean"] if key == "hybrid" else singles[key], "threshold": float(levels[key]), "test": result, "curves": curves(y_test, found[key])})
    best_single = max(DETECTORS, key=lambda key: singles[key])     # chosen on the validation periods, not on the test
    bootstrap = bootstrap_difference(y_test, found["hybrid"], found[best_single], options["bootstrap"], seed)
    unusual = parts["pattern"].to_score(found["autoencoder"])
    known = np.mean([found[key] for key in supervised_used], axis=0)
    result = verdict(found["hybrid"], known, unusual, found["rules"], severe(history.tables["hits"])[test], levels["hybrid"], levels["known"])
    agreement = []
    counts = np.array([len(item) for item in result["seen_by"]])
    for n in (0, 1, 2, 3):
        mask = counts == n
        agreement.append({"checks": n, "rows": int(mask.sum()), "irregular": int(y_test[mask].sum()), "share": float(y_test[mask].mean()) if mask.any() else None})
    finished("final test")
    test_result = next(item for item in models if item["key"] == "hybrid")["test"]
    by_kind = caught_by_kind(None if kinds is None else kinds[test], y_test, alerts)

    # ---- 6. kinds of problems nobody has labelled
    hidden = []
    if options["new_kinds"] and kinds is not None:
        hidden = hidden_kinds(learner, history, train, test, kinds, inputs, parts, found, combiner, levels, say)

    medians = {key: (None if np.isnan(value) else float(value)) for key, value in zip(history.features, np.nanmedian(history.X, axis=0))}

    def build_engine(pieces):
        members = {key: value for key, value in pieces["members"].items() if key in inputs}
        pieces["pattern"].alert_ratio = levels["autoencoder"]
        vendor = pieces["vendor"] if "vendor" in inputs else None
        if vendor is not None:
            vendor.remember(history.vendors)
        return HybridEngine(members, pieces["pattern"], vendor, combiner, history.features, history.pattern_keys, medians, levels["hybrid"], levels["known"])

    engine = build_engine(parts)
    order = test[np.argsort(-found["hybrid"], kind="stable")[:15]]
    top_tables = {"frame": frame.iloc[order], "X": history.tables["X"].iloc[order], "P": history.tables["P"].iloc[order], "hits": history.tables["hits"].iloc[order]}
    position = {row: n for n, row in enumerate(test)}
    at = [position[row] for row in order]
    top_found = {"score": found["hybrid"][at], "bands": result["bands"][at], "unusual": unusual[at], "seen_by": [result["seen_by"][i] for i in at]}
    why = engine.why(top_tables, top_found, np.arange(len(order)))
    examples = [{"score": round(float(found["hybrid"][at[n]]), 4), "alert": bool(result["bands"][at[n]] == "high"), "actual": int(y[row]), "seen_by": result["seen_by"][at[n]],
                 "reasons": why[n], **_line(frame.iloc[row])} for n, row in enumerate(order)]
    if options["refit_on_all"]:
        say(f"  tested; now the engine for the website learns from all {len(y):,} lines…")
        needed = [key for key in keys if key in inputs]
        everything = np.concatenate([train, test])
        engine = build_engine(learn_detectors(learner, history, everything, needed, options["final_networks"], options["repeats"], say, None))
        finished("engine for the website")
        notes.append(f"after testing, the detectors were trained again on all {len(y):,} lines; the weights and alert levels are the ones chosen before the test")

    run, run_dir = new_run_dir(TASK, models_dir)
    engine_file = save_engine({"ml_version": ML_VERSION, "task": TASK, "engine": engine, "features": history.features, "threshold": levels["hybrid"]}, run_dir)
    metadata = {
        "ml_version": ML_VERSION, "task": TASK, "task_label": TASKS[TASK]["label"], "run": run, "trained_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "profile": profile, "options": options,
        "data": {**{key: meta[key] for key in ("name", "rows", "rows_used", "fields", "ignored_columns", "label")}, "labelled": int(len(y)), "positives": positives,
                 "negatives": int(len(y) - positives), "positive_rate": float(y.mean()), "split": split},
        "features": {"used": [{"key": key, "label": feature_label(TASK, key), "description": feature_description(TASK, key), "median": medians[key]} for key in history.features],
                     "unavailable": [{"key": key, "label": feature_label(TASK, key), "reason": "the source column is missing or empty"} for key in TRANSACTION_FEATURES if key not in history.features]},
        "rules": [{"key": key, "label": item["label"], "severity": item["severity"], "checked": key in history.tables["checked"],
                   "lines": int(history.tables["hits"][key].iloc[test].sum()), "irregular": int(y_test[history.tables["hits"][key].iloc[test].values].sum())} for key, item in RULES.items()],
        "settings": {"sources": settings["sources"], "supervised": settings["supervised"], "pattern": settings["pattern"], "scoring": list(settings["scoring"]), "vendor": settings["vendor"]},
        "best": "hybrid", "best_label": MODELS["hybrid"]["label"], "best_single": best_single, "models": models,
        "combination": {"inputs": [{"key": key, "label": MODELS[key]["label"] if key in MODELS else SOURCES["vendor"], "source": SOURCES[SOURCE_OF[key]], "weight": float(weight)}
                                   for key, weight in zip(inputs, combiner.weights)], "intercept": combiner.intercept, "strength": winner["strength"], "periods_compared": checks,
                        "learnt_from": int(len(y_valid))},
        "tried": tried, "threshold": levels["hybrid"], "threshold_rule": rule.replace("cross-validation", "later training months"), "known_level": levels["known"], "test": test_result,
        "quality": quality_of(test_result["roc_auc"]), "bootstrap": bootstrap, "by_type": by_kind, "hidden_kinds": hidden, "agreement": agreement,
        "new_kind_list": {"rows": int(result["new_kind"].sum()), "irregular": int(y_test[result["new_kind"]].sum())}, "calibration": calibration_table(y_test, found["hybrid"]),
        "permutation_importance": source_importance(combiner, found, y_test, seed), "test_examples": examples, "baseline_pr_auc": float(y_test.mean()), "notes": notes,
        "engine": engine_file, "versions": versions(),
    }
    metadata["insights"] = _insights(metadata)
    if write_report:
        from app.ml.hybrid_report import write_hybrid_report
        write_hybrid_report(metadata, os.path.join(run_dir, "comparison_report.xlsx"))
        metadata["report"] = "comparison_report.xlsx"
    metadata["seconds"] = round(time.time() - started, 1)
    write_json(os.path.join(run_dir, "metadata.json"), metadata)
    kept = publish_new(TASK, run, profile, models_dir) if publish_run else "not published"
    metadata["published"] = kept is None
    say(f"  saved {run_dir}" + (" and published it as the active engine" if kept is None else f"; {kept}"))
    return metadata
