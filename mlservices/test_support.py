"""
test_support.py - HAND-MADE engines for tests (Phases 7 and 8). Nothing is trained here.

The "network" is a fixed projection (weights from a formula, not learnt) and the density is a plain
bell curve, so tests of scoring, the API and the website need no training and give the same numbers
on every computer. It is not a good engine and is never written to mlservices/models by itself.

    python test_support.py FOLDER            saves the unusual-pattern engine in FOLDER (used by backend/tests)
    python test_support.py FOLDER overall    runs the whole Phase 8 program with HandMadeLearner, which learns nothing
"""
import os
import sys
from datetime import datetime, timezone

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
DEMO = os.path.join(HERE, "datasets", "synthetic", "phase6_ml")
HISTORY = {"path": os.path.join(DEMO, "invoice_history_labelled.csv"), "name": "invoice_history_labelled.csv"}
TO_SCORE = {"path": os.path.join(DEMO, "invoices_to_score.csv"), "name": "invoices_to_score.csv"}


def bell_curve(size, parts=1):
    """A Gaussian mixture with fixed parameters: centre 0, spread 1."""
    from sklearn.mixture import GaussianMixture
    mixture = GaussianMixture(n_components=parts)
    mixture.weights_ = np.full(parts, 1 / parts)
    mixture.means_ = np.zeros((parts, size))
    mixture.covariances_ = np.repeat(np.eye(size)[None], parts, axis=0)
    mixture.precisions_cholesky_ = mixture.covariances_.copy()
    return mixture


def hand_made_engine(X_normal, bottleneck=5, copies=2):
    from app.ml.novelty import Network, NoveltyEngine, Preprocessor
    size, networks = X_normal.shape[1], []
    for n in range(copies):
        basis = np.linalg.qr(np.random.default_rng(n).normal(size=(size, bottleneck)))[0]
        networks.append(Network([(basis, np.zeros(bottleneck), "linear"), (basis.T, np.zeros(size), "linear")]))
    return NoveltyEngine(Preprocessor().fit(X_normal), networks, [bell_curve(bottleneck)] * copies).calibrate(X_normal)


def save_hand_made_run(models_dir):
    """Write a complete run (engine.joblib, metadata.json, active.json). Returns its metadata."""
    from app.ml.common import ML_VERSION, pattern_quality_of
    from app.ml.data import load_lines
    from app.ml.features import feature_label
    from app.ml.novelty import ALERT_SCORE
    from app.ml.patterns import pattern_features
    from app.ml.registry import new_run_dir, publish, save_engine, write_json
    from app.ml.training import evaluate
    frame, meta = load_lines(HISTORY, "pattern", {"column": "Irregular", "positive": "1"})
    table, features, _missing = pattern_features(frame)
    X, y = table[features].values, frame["label"].values.astype(int)
    engine = hand_made_engine(X[y == 0])
    test = evaluate(y, engine.scores(X), ALERT_SCORE, probability=False)
    run, run_dir = new_run_dir("pattern", models_dir)
    saved = save_engine({"ml_version": ML_VERSION, "task": "pattern", "engine": engine, "features": features, "threshold": ALERT_SCORE}, run_dir)
    metadata = {"ml_version": ML_VERSION, "task": "pattern", "run": run, "trained_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
                "profile": "hand-made", "best_label": "Hand-made (tests only)", "data": {"name": meta["name"], "labelled": len(y), "positives": int(y.sum())},
                "threshold": ALERT_SCORE, "watch": engine.watch_score, "test": test, "quality": pattern_quality_of(test["pr_auc"]), "engine": saved,
                "permutation_importance": [{"key": key, "label": feature_label("pattern", key), "value": 0.1} for key in features[:6]]}
    write_json(os.path.join(run_dir, "metadata.json"), metadata)
    publish("pattern", run, models_dir)
    return metadata


class FormulaModel:
    """Looks like a trained classifier, but its answer is a fixed formula of a few input columns."""

    def __init__(self, weights, start):
        self.weights, self.start = weights, start                 # {column position: weight}

    def predict_proba(self, X):
        total = self.start + sum(weight * np.nan_to_num(X[:, column]) for column, weight in self.weights.items())
        p = 1 / (1 + np.exp(-total))
        return np.column_stack([1 - p, p])


class SameScore:
    method = "none (hand-made)"

    def transform(self, scores):
        return np.asarray(scores, dtype=float)


class HandMadeLearner:
    """Stands in for hybrid_training.Learner: every "model" is a fixed formula, so nothing is fitted."""
    FORMULAS = {"logistic_regression": {"round_1000": 2, "below_limit": 2, "weekend": 1}, "random_forest": {"price_vs_item": 6, "qty_vs_item": 1.5, "weekend": 1, "split_near_limit": 1},
                "xgboost": {"price_vs_item": 8, "qty_vs_item": 2, "dup_vendor_amount": 1.5, "round_1000": 2, "split_near_limit": 1.5}, "isolation_forest": {"vendor_z": 0.3}}
    WEIGHTS = {"logistic_regression": 0.1, "random_forest": 0.3, "xgboost": 0.9, "isolation_forest": 0.1, "autoencoder": 0.7, "rules": 0.6, "vendor": 0.2}

    def __init__(self):
        self.calls = []

    def supervised(self, key, X, y, repeats):
        from app.ml.features import TRANSACTION_FEATURES
        self.calls.append((key, len(X), int(y.sum())))
        columns = list(TRANSACTION_FEATURES)
        return [FormulaModel({columns.index(name): weight for name, weight in self.FORMULAS[key].items()}, -4.0)]

    def pattern(self, normal, networks):
        self.calls.append(("autoencoder", len(normal), 0))
        return hand_made_engine(normal, copies=1)

    def vendor(self, X, y, features):
        from app.ml.hybrid import VendorHistory
        self.calls.append(("vendor", len(X), int(y.sum())))
        return VendorHistory([FormulaModel({features.index("v_share_round"): 4.0, features.index("v_price_dev_mean"): 6.0}, -1.5)], [1.0], features, 3)

    def combine(self, signals, y, inputs, strength):
        from app.ml.hybrid import Combiner, to_inputs
        values = to_inputs(signals, inputs)
        return Combiner(inputs, np.nan_to_num(np.nanmean(values, axis=0)), np.maximum(np.nan_to_num(np.nanstd(values, axis=0), nan=1.0), 1e-6),
                        [self.WEIGHTS[key] for key in inputs], -4.0)

    def calibrate(self, scores, y):
        return SameScore()


def save_hand_made_overall(models_dir, profile="quick", **options):
    """The real Phase 8 program from file to report, with the learning replaced. Returns (metadata, learner)."""
    from app.ml.hybrid_training import train_overall
    learner = HandMadeLearner()
    return train_overall(HISTORY, {"column": "Irregular", "positive": "1"}, profile=profile, models_dir=models_dir, learner=learner, **options), learner


if __name__ == "__main__":
    if len(sys.argv) == 3 and sys.argv[2] == "overall":
        import test_support                                       # not from __main__: the saved engine must load in other programs
        meta = test_support.save_hand_made_overall(os.path.abspath(sys.argv[1]), write_report=False)[0]
        sys.exit(print(f"hand-made overall engine saved: run {meta['run']}, PR-AUC {meta['test']['pr_auc']:.3f}, {meta['test']['alerts']} alerts"))
    if len(sys.argv) != 2:
        sys.exit("Usage: python test_support.py FOLDER [overall]")
    result = save_hand_made_run(os.path.abspath(sys.argv[1]))
    print(f"hand-made engine saved: run {result['run']}, ROC-AUC {result['test']['roc_auc']:.3f}, PR-AUC {result['test']['pr_auc']:.3f}, {result['test']['alerts']} alerts")
