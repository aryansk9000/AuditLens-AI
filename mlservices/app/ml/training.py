"""
training.py - trains, tunes, combines, calibrates and tests the Phase 6 models.

The method, step by step (every step is reported, so it can be checked):
  1. Split     : a TEST part is put aside first - by default the most recent rows (time split), so the
                 models are tested on "the future". It is used once, at the very end.
  2. Tune      : on the TRAINING part, repeated stratified k-fold cross-validation scores many randomly
                 drawn settings per model (random search) and keeps the best by average precision
                 (PR-AUC), the right measure when irregular rows are rare.
  3. Combine   : an ENSEMBLE averages the tuned supervised models (each first put on the same probability
                 scale with Platt scaling), weighted by how much better than chance each one is.
  4. Select    : the final engine is the candidate (a single model or the ensemble) with the highest
                 cross-validated PR-AUC.
  5. Calibrate : its scores are turned into honest probabilities with isotonic regression (Platt scaling
                 when there are few irregular rows), fitted on the out-of-fold predictions.
  6. Threshold : the alert threshold is chosen on the calibrated out-of-fold predictions - best F1, or the
                 highest threshold that reaches a recall target - never on the test data.
  7. Test      : every model is refitted on the whole training part and scored ONCE on the test part.
  8. Refit     : the final engine is refitted on ALL labelled rows (training + test), so the deployed
                 engine learns from every example; its calibration and threshold stay the ones chosen above.
Class imbalance is handled with class weights / scale_pos_weight (searched). Filling-in of missing values
and scaling happen INSIDE each pipeline, so they are learnt from the training folds only.
"""
import inspect
import math
import os
import time

import numpy as np
from joblib import Parallel, delayed
from sklearn.ensemble import IsolationForest, RandomForestClassifier
from sklearn.impute import SimpleImputer
from sklearn.isotonic import IsotonicRegression
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import (accuracy_score, average_precision_score, balanced_accuracy_score, brier_score_loss,
                             confusion_matrix, f1_score, matthews_corrcoef, precision_recall_curve, precision_score,
                             recall_score, roc_auc_score, roc_curve)
from sklearn.model_selection import RepeatedStratifiedKFold
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import StandardScaler
from xgboost import XGBClassifier

from app.ml.common import LIMITS, MODELS

WORKERS = max(1, min(8, (os.cpu_count() or 2) - 1))     # cross-validation fits run side by side
# scikit-learn 1.10 renamed the regularisation setting C to alpha (= 1 / C); older versions only know C.
_LR_ALPHA = "alpha" in inspect.signature(LogisticRegression).parameters


def _logistic_regression(C, class_weight=None, max_iter=5000):
    strength = {"alpha": 1.0 / C} if _LR_ALPHA else {"C": C}
    return LogisticRegression(max_iter=max_iter, class_weight=class_weight, **strength)


# ----------------------------------------------------------------------------- search spaces

def _default(key, pos_weight):
    return {
        "logistic_regression": {"C": 1.0, "class_weight": "balanced"},
        "random_forest": {"max_depth": None, "min_samples_leaf": 2, "max_features": "sqrt", "class_weight": "balanced_subsample"},
        "xgboost": {"n_estimators": 300, "max_depth": 4, "learning_rate": 0.05, "subsample": 0.9, "colsample_bytree": 0.9,
                    "min_child_weight": 1.0, "gamma": 0.0, "reg_lambda": 1.0, "scale_pos_weight": round(pos_weight, 2)},
        "isolation_forest": {"n_estimators": 300, "max_samples": "auto", "max_features": 1.0},
    }[key]


def _draw(key, rng, options, pos_weight):
    pick = lambda values: values[int(rng.integers(len(values)))]
    log = lambda low, high: float(np.exp(rng.uniform(np.log(low), np.log(high))))
    if key == "logistic_regression":
        return {"C": round(log(1e-3, 100), 4), "class_weight": pick(["balanced", None])}
    if key == "random_forest":
        return {"max_depth": pick([None, 6, 8, 12, 16, 24]), "min_samples_leaf": pick([1, 2, 3, 5, 8, 12]),
                "max_features": pick(["sqrt", 0.3, 0.5, 0.8]), "class_weight": pick(["balanced_subsample", "balanced", None])}
    if key == "xgboost":
        return {"n_estimators": int(rng.integers(150, options["boost_rounds_max"] + 1)), "max_depth": int(rng.integers(2, 9)),
                "learning_rate": round(log(0.01, 0.3), 4), "subsample": round(float(rng.uniform(0.6, 1.0)), 2),
                "colsample_bytree": round(float(rng.uniform(0.5, 1.0)), 2), "min_child_weight": round(log(1, 10), 2),
                "gamma": pick([0.0, 0.5, 1.0, 2.0, 5.0]), "reg_lambda": round(log(0.1, 10), 3),
                "scale_pos_weight": pick([1.0, round(math.sqrt(pos_weight), 2), round(pos_weight, 2)])}
    return {"n_estimators": pick([200, 300, 500]), "max_samples": pick(["auto", 0.5, 1.0]), "max_features": pick([1.0, 0.7, 0.5])}


def candidates_for(key, options, pos_weight):
    """The default setting first, then random draws (reproducible with the seed), without repeats."""
    count = options["candidates"][key]
    rng = np.random.default_rng([options["seed"], list(MODELS).index(key)])
    found = [_default(key, pos_weight)]
    tries = 0
    while len(found) < count and tries < 50 * count:
        tries += 1
        draw = _draw(key, rng, options, pos_weight)
        if draw not in found:
            found.append(draw)
    return found


def build_estimator(key, params, options, n_jobs=4):
    seed = options["seed"]
    if key == "logistic_regression":
        return Pipeline([("impute", SimpleImputer(strategy="median")), ("scale", StandardScaler()),
                         ("model", _logistic_regression(params["C"], params["class_weight"]))])
    if key == "random_forest":
        return Pipeline([("impute", SimpleImputer(strategy="median")),
                         ("model", RandomForestClassifier(n_estimators=options["forest_trees"], max_depth=params["max_depth"],
                                                          min_samples_leaf=params["min_samples_leaf"],
                                                          max_features=params["max_features"], class_weight=params["class_weight"],
                                                          n_jobs=n_jobs, random_state=seed))])
    if key == "xgboost":
        return XGBClassifier(tree_method="hist", eval_metric="aucpr", n_jobs=n_jobs, random_state=seed, verbosity=0, **params)
    if key == "isolation_forest":
        return Pipeline([("impute", SimpleImputer(strategy="median")),
                         ("model", IsolationForest(contamination="auto", random_state=seed, n_jobs=n_jobs, **params))])
    raise ValueError(f"Unknown model {key}")


def _is_isolation(estimator):
    final = estimator.steps[-1][1] if isinstance(estimator, Pipeline) else estimator
    return isinstance(final, IsolationForest)


def score_of(estimator, X):
    """Raw risk score: probability of 'irregular' (supervised) or the Isolation Forest anomaly score."""
    if _is_isolation(estimator):
        return -estimator.score_samples(X)
    return estimator.predict_proba(X)[:, 1]


def _fit(estimator, X, y):
    if _is_isolation(estimator):
        estimator.fit(X)            # unsupervised: never sees the labels
    else:
        estimator.fit(X, y)
    return estimator


def _fold_scores(key, params, options, X, y, train_idx, valid_idx):
    """One cross-validation fit (runs in a worker process): scores for the validation fold."""
    estimator = _fit(build_estimator(key, params, options, n_jobs=1), X[train_idx], y[train_idx])
    return score_of(estimator, X[valid_idx])


# ----------------------------------------------------------------------------- calibration and the engine

class Platt:
    """Platt scaling: a 2-parameter logistic curve on the log-odds of a score."""

    def fit(self, scores, y):
        self.model = _logistic_regression(1e6, max_iter=1000).fit(self._x(scores), y)
        return self

    @staticmethod
    def _x(scores):
        scores = np.clip(np.asarray(scores, dtype=float), 1e-6, 1 - 1e-6)
        return np.log(scores / (1 - scores)).reshape(-1, 1)

    def transform(self, scores):
        return self.model.predict_proba(self._x(scores))[:, 1]


class Calibrator:
    """Isotonic regression (monotone, flexible) with enough irregular rows, else Platt scaling."""

    def fit(self, scores, y):
        self.method = "isotonic regression" if int(np.sum(y)) >= 100 else "Platt scaling"
        if self.method == "isotonic regression":
            self.model = IsotonicRegression(y_min=0.0, y_max=1.0, out_of_bounds="clip").fit(scores, y)
        else:
            self.model = Platt().fit(scores, y)
        return self

    def transform(self, scores):
        if self.method == "isotonic regression":
            return self.model.predict(np.asarray(scores, dtype=float))
        return self.model.transform(scores)


class RiskEngine:
    """What is saved and used by the website's backend: one model or a weighted ensemble, plus calibration."""

    def __init__(self, kind, members, weights, platts, calibrator):
        self.kind = kind                    # "ensemble" or a model key
        self.members = members              # [(key, fitted estimator)]
        self.weights = weights              # one weight per member (ensemble only)
        self.platts = platts                # one Platt scaler per member (ensemble only)
        self.calibrator = calibrator

    def raw(self, X):
        if self.kind != "ensemble":
            return score_of(self.members[0][1], X)
        total = np.zeros(len(X))
        for (_key, estimator), weight, platt in zip(self.members, self.weights, self.platts):
            total += weight * platt.transform(score_of(estimator, X))
        return total

    def predict_proba(self, X):
        return np.clip(self.calibrator.transform(self.raw(X)), 0.0, 1.0)


# ----------------------------------------------------------------------------- metrics

def choose_threshold(y, scores, strategy, recall_target):
    precision, recall, thresholds = precision_recall_curve(y, scores)
    precision, recall = precision[:-1], recall[:-1]
    if not len(thresholds):
        return 0.5, "no threshold could be chosen (one class only); 0.5 used"
    if strategy == "recall":
        ok = np.where(recall >= recall_target)[0]
        index = ok[-1] if len(ok) else 0                     # highest threshold that still reaches the target
        return float(thresholds[index]), f"highest threshold with recall ≥ {recall_target:.0%} on cross-validation"
    f1 = np.where(precision + recall > 0, 2 * precision * recall / np.maximum(precision + recall, 1e-12), 0)
    index = int(np.argmax(f1))
    return float(thresholds[index]), "threshold with the best F1 on cross-validation"


def _safe(fn, *args, **kwargs):
    try:
        value = float(fn(*args, **kwargs))
        return value if math.isfinite(value) else None
    except ValueError:
        return None


def evaluate(y, scores, threshold, probability=True):
    y = np.asarray(y).astype(int)
    predicted = (scores >= threshold).astype(int)
    tn, fp, fn, tp = confusion_matrix(y, predicted, labels=[0, 1]).ravel()
    order = np.argsort(-scores, kind="stable")
    capture = {}
    for share in (0.05, 0.10):
        top = max(1, int(round(share * len(y))))
        hits = int(y[order[:top]].sum())
        capture[f"top{int(share * 100)}"] = {"rows": top, "irregular": hits,
                                             "recall": hits / max(1, int(y.sum())), "precision": hits / top}
    return {
        "rows": int(len(y)), "positives": int(y.sum()), "threshold": float(threshold),
        "accuracy": float(accuracy_score(y, predicted)),
        "balanced_accuracy": float(balanced_accuracy_score(y, predicted)),
        "precision": float(precision_score(y, predicted, zero_division=0)),
        "recall": float(recall_score(y, predicted, zero_division=0)),
        "f1": float(f1_score(y, predicted, zero_division=0)),
        "mcc": float(matthews_corrcoef(y, predicted)) if len(set(predicted)) > 1 else 0.0,
        "roc_auc": _safe(roc_auc_score, y, scores),
        "pr_auc": _safe(average_precision_score, y, scores),
        "brier": _safe(brier_score_loss, y, np.clip(scores, 0, 1)) if probability else None,
        "alerts": int(predicted.sum()),
        "confusion": {"tn": int(tn), "fp": int(fp), "fn": int(fn), "tp": int(tp)},
        "capture": capture,
    }


def _curve_points(xs, ys, limit=80):
    xs, ys = np.asarray(xs, dtype=float), np.asarray(ys, dtype=float)
    if len(xs) > limit:
        keep = np.unique(np.linspace(0, len(xs) - 1, limit).round().astype(int))
        xs, ys = xs[keep], ys[keep]
    return [[round(float(x), 4), round(float(y), 4)] for x, y in zip(xs, ys)]


def curves(y, scores):
    fpr, tpr, _ = roc_curve(y, scores)
    precision, recall, _ = precision_recall_curve(y, scores)
    return {"roc": _curve_points(fpr, tpr), "pr": _curve_points(recall[::-1], precision[::-1])}


def calibration_table(y, probabilities, bins=10):
    """Predicted vs actual irregular share, in groups of rows with similar predictions."""
    order = np.argsort(probabilities)
    rows = []
    for part in np.array_split(order, min(bins, max(1, len(order) // 20))):
        if len(part):
            rows.append({"rows": int(len(part)), "predicted": float(np.mean(probabilities[part])), "actual": float(np.mean(y[part]))})
    return rows


def native_importance(key, estimator, features):
    final = estimator.steps[-1][1] if isinstance(estimator, Pipeline) else estimator
    if key == "logistic_regression":
        values = np.abs(final.coef_[0])            # on standardised features, so sizes are comparable
    elif key in ("random_forest", "xgboost"):
        values = np.asarray(final.feature_importances_, dtype=float)
    else:
        return []
    total = values.sum() or 1.0
    items = [{"key": feature, "value": round(float(value / total), 4)} for feature, value in zip(features, values)]
    return sorted(items, key=lambda item: -item["value"])


def permutation_importance(engine, X, y, features, seed, repeats=5):
    """Drop in PR-AUC when one feature's values are shuffled (model-agnostic, on the test data)."""
    rng = np.random.default_rng(seed)
    base = average_precision_score(y, engine.predict_proba(X))
    items = []
    for j, feature in enumerate(features):
        drops = []
        for _ in range(repeats):
            shuffled = X.copy()
            shuffled[:, j] = rng.permutation(shuffled[:, j])
            drops.append(base - average_precision_score(y, engine.predict_proba(shuffled)))
        items.append({"key": feature, "value": round(float(np.mean(drops)), 4), "sd": round(float(np.std(drops)), 4)})
    return sorted(items, key=lambda item: -item["value"])


# ----------------------------------------------------------------------------- split

def split_rows(order_key, y, test_share, method, seed, groups_order=None):
    """Indices (train, test). Time split: the most recent rows go to the test part."""
    n = len(y)
    rng = np.random.default_rng(seed)
    note = None
    if method == "time" and order_key is not None:
        if groups_order is not None:      # vendor task: cut at a period boundary
            periods = sorted(set(groups_order))
            test_periods, count = [], 0
            for period in reversed(periods[1:]):
                test_periods.append(period)
                count += int(np.sum(np.asarray(groups_order) == period))
                if count >= test_share * n:
                    break
            is_test = np.isin(np.asarray(groups_order), test_periods)
        else:
            order = np.argsort(order_key, kind="stable")
            is_test = np.zeros(n, dtype=bool)
            is_test[order[n - int(math.ceil(test_share * n)):]] = True
        test, train = np.where(is_test)[0], np.where(~is_test)[0]
        if y[test].sum() >= LIMITS["min_test_positives"] and (len(y[test]) - y[test].sum()) >= LIMITS["min_test_positives"] \
                and y[train].sum() >= LIMITS["min_test_positives"]:
            return train, test, "time", None
        note = "the most recent rows had too few irregular examples to test on, so a random (stratified) split was used"
    elif method == "time":
        note = "the file has no usable dates, so a random (stratified) split was used"
    positives, negatives = np.where(y == 1)[0], np.where(y == 0)[0]
    test = np.concatenate([rng.choice(positives, max(1, int(round(test_share * len(positives)))), replace=False),
                           rng.choice(negatives, max(1, int(round(test_share * len(negatives)))), replace=False)])
    is_test = np.zeros(n, dtype=bool)
    is_test[test] = True
    return np.where(~is_test)[0], np.where(is_test)[0], "random", note


# ----------------------------------------------------------------------------- the whole run

def _say(progress, message):
    if progress:
        progress(message)


def _engine(best, members, weights, platts):
    if best["key"] == "ensemble":
        return RiskEngine("ensemble", [(item["key"], item["estimator"]) for item in members], list(map(float, weights)),
                          platts, best["calibrator"])
    return RiskEngine(best["key"], [(best["key"], best["estimator"])], [1.0], [None], best["calibrator"])


def run_training(X_train, y_train, X_test, y_test, features, options, progress=None, X_all=None, y_all=None):
    seed = options["seed"]
    positives = int(y_train.sum())
    folds = min(options["cv_folds"], positives, int(len(y_train) - positives))
    notes = []
    if folds < options["cv_folds"]:
        notes.append(f"cross-validation used {folds} folds (only {positives} irregular rows to share between folds)")
    if folds < 2:
        raise ValueError("Too few irregular rows in the training part to cross-validate.")
    pos_weight = (len(y_train) - positives) / max(positives, 1)
    splitter = RepeatedStratifiedKFold(n_splits=folds, n_repeats=options["cv_repeats"], random_state=seed)
    fold_indices = list(splitter.split(X_train, y_train))
    baseline = float(y_train.mean())

    results = []
    for key in options["models"]:
        started = time.time()
        candidates = candidates_for(key, options, pos_weight)
        jobs = [(c, train_idx, valid_idx) for c in range(len(candidates)) for train_idx, valid_idx in fold_indices]
        _say(progress, f"{MODELS[key]['label']}: {len(candidates)} setting(s) × {len(fold_indices)} folds "
                       f"= {len(jobs)} fits on {WORKERS} worker(s)…")
        outputs, done, step = [], 0, max(1, len(jobs) // 10)
        for scores in Parallel(n_jobs=WORKERS, return_as="generator", max_nbytes=None)(
                delayed(_fold_scores)(key, candidates[c], options, X_train, y_train, train_idx, valid_idx)
                for c, train_idx, valid_idx in jobs):
            outputs.append(scores)
            done += 1
            if done % step == 0 and done < len(jobs):
                _say(progress, f"  {done}/{len(jobs)} fits · {time.time() - started:.0f} s")
        tried = []
        for c, params in enumerate(candidates):
            oof_sum, oof_count = np.zeros(len(y_train)), np.zeros(len(y_train))
            fold_ap, fold_auc = [], []
            for f, (_train_idx, valid_idx) in enumerate(fold_indices):
                scores = outputs[c * len(fold_indices) + f]
                oof_sum[valid_idx] += scores
                oof_count[valid_idx] += 1
                fold_ap.append(average_precision_score(y_train[valid_idx], scores))
                fold_auc.append(_safe(roc_auc_score, y_train[valid_idx], scores) or 0.5)
            tried.append({"params": params, "ap_mean": float(np.mean(fold_ap)), "ap_sd": float(np.std(fold_ap)),
                          "auc_mean": float(np.mean(fold_auc)), "auc_sd": float(np.std(fold_auc)),
                          "oof": oof_sum / np.maximum(oof_count, 1)})
        best = max(tried, key=lambda item: item["ap_mean"])
        estimator = _fit(build_estimator(key, best["params"], options), X_train, y_train)
        results.append({
            "key": key, "label": MODELS[key]["label"], "family": MODELS[key]["family"],
            "supervised": MODELS[key]["supervised"], "params": best["params"],
            "tried": sorted([{"params": item["params"], "ap_mean": item["ap_mean"], "ap_sd": item["ap_sd"],
                              "auc_mean": item["auc_mean"]} for item in tried], key=lambda item: -item["ap_mean"]),
            "cv": {"folds": folds, "repeats": options["cv_repeats"], "ap_mean": best["ap_mean"], "ap_sd": best["ap_sd"],
                   "auc_mean": best["auc_mean"], "auc_sd": best["auc_sd"]},
            "oof": best["oof"], "estimator": estimator, "raw_test": score_of(estimator, X_test),
            "importance": native_importance(key, estimator, features),
            "train_seconds": round(time.time() - started, 1),
        })
        _say(progress, f"  best {MODELS[key]['label']}: CV PR-AUC {best['ap_mean']:.3f} ± {best['ap_sd']:.3f} "
                       f"({time.time() - started:.0f} s)")

    # ---- ensemble of the tuned supervised models
    supervised = [item for item in results if item["supervised"]]
    gains = np.array([max(item["cv"]["ap_mean"] - baseline, 0.0) for item in supervised])
    keep = gains >= 0.25 * gains.max() if gains.max() > 0 else np.ones(len(supervised), dtype=bool)
    members = [item for item, ok in zip(supervised, keep) if ok]
    weights = gains[keep] / gains[keep].sum() if gains[keep].sum() > 0 else np.full(len(members), 1 / len(members))
    platts = [Platt().fit(item["oof"], y_train) for item in members]
    if len(members) > 1:
        ensemble_oof = sum(w * p.transform(item["oof"]) for item, w, p in zip(members, weights, platts))
        ensemble_test = sum(w * p.transform(item["raw_test"]) for item, w, p in zip(members, weights, platts))
        fold_ap = [average_precision_score(y_train[v], ensemble_oof[v]) for _t, v in fold_indices]
        fold_auc = [_safe(roc_auc_score, y_train[v], ensemble_oof[v]) or 0.5 for _t, v in fold_indices]
        results.append({
            "key": "ensemble", "label": MODELS["ensemble"]["label"], "family": MODELS["ensemble"]["family"], "supervised": True,
            "params": {"members": [item["key"] for item in members], "weights": [round(float(w), 3) for w in weights]},
            "tried": [], "importance": [], "train_seconds": 0.0,
            "cv": {"folds": folds, "repeats": options["cv_repeats"], "ap_mean": float(np.mean(fold_ap)), "ap_sd": float(np.std(fold_ap)),
                   "auc_mean": float(np.mean(fold_auc)), "auc_sd": float(np.std(fold_auc))},
            "oof": ensemble_oof, "raw_test": ensemble_test,
        })
        _say(progress, f"Ensemble of {', '.join(MODELS[item['key']]['label'] for item in members)}: CV PR-AUC {np.mean(fold_ap):.3f}")

    # ---- calibrate, choose thresholds and test every model the same way
    for item in results:
        calibrator = Calibrator().fit(item["oof"], y_train) if item["supervised"] else None
        oof = calibrator.transform(item["oof"]) if calibrator else item["oof"]
        test = calibrator.transform(item["raw_test"]) if calibrator else item["raw_test"]
        threshold, rule = choose_threshold(y_train, oof, options["threshold_strategy"], options["recall_target"])
        item.update(calibrator=calibrator, threshold=threshold, threshold_rule=rule,
                    calibration_method=calibrator.method if calibrator else None,
                    test_scores=test, test=evaluate(y_test, test, threshold, probability=item["supervised"]),
                    curves=curves(y_test, test))
        item["cv"]["at_threshold"] = evaluate(y_train, oof, threshold, probability=item["supervised"])

    best = max((item for item in results if item["supervised"]), key=lambda item: item["cv"]["ap_mean"])
    test_engine = _engine(best, members, weights, platts)
    perm = permutation_importance(test_engine, X_test, y_test, features, seed)
    calibration = calibration_table(y_test, best["test_scores"])

    # ---- the engine the website uses: refitted on every labelled row
    engine, refit_note = test_engine, "the engine was fitted on the training part only"
    if options.get("refit_on_all") and X_all is not None:
        _say(progress, f"Refitting the final engine ({best['label']}) on all {len(y_all)} labelled rows…")
        keys = [item["key"] for item in members] if best["key"] == "ensemble" else [best["key"]]
        refit = {key: _fit(build_estimator(key, next(r for r in results if r["key"] == key)["params"], options), X_all, y_all)
                 for key in keys}
        if best["key"] == "ensemble":
            engine = RiskEngine("ensemble", [(key, refit[key]) for key in keys], list(map(float, weights)), platts, best["calibrator"])
        else:
            engine = RiskEngine(best["key"], [(best["key"], refit[best["key"]])], [1.0], [None], best["calibrator"])
        refit_note = (f"after testing, the final engine was refitted on all {len(y_all)} labelled rows; its calibration "
                      "and alert threshold are the ones chosen on cross-validation")
    notes.append(refit_note)
    return results, best["key"], engine, perm, calibration, notes, pos_weight
