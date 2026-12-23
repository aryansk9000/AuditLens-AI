"""
test_support.py - a HAND-MADE unusual-pattern engine for tests (Phase 7). Nothing is trained here.

The "network" is a fixed projection (weights from a formula, not learnt) and the density is a plain
bell curve, so tests of scoring, the API and the website need no training and give the same numbers
on every computer. It is not a good engine and is never written to mlservices/models by itself.

    python test_support.py FOLDER      saves the hand-made engine in FOLDER (used by backend/tests)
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


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit("Usage: python test_support.py FOLDER")
    result = save_hand_made_run(os.path.abspath(sys.argv[1]))
    print(f"hand-made engine saved: run {result['run']}, ROC-AUC {result['test']['roc_auc']:.3f}, PR-AUC {result['test']['pr_auc']:.3f}, {result['test']['alerts']} alerts")
