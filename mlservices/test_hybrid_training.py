"""
Phase 8 training test: this one REALLY trains (quick profile, about a minute).

    python -m pytest test_hybrid_training.py -v

The engine goes to a temporary folder that pytest deletes, never to mlservices/models.
"""
import os

import numpy as np
import pandas as pd
import pytest

from app.ml.engine import score
from app.ml.hybrid_training import Learner, train_overall
from test_support import DEMO, HISTORY, TO_SCORE


@pytest.fixture(scope="module")
def trained(tmp_path_factory):
    folder = str(tmp_path_factory.mktemp("models"))
    return folder, train_overall(HISTORY, {"column": "Irregular", "positive": "1"}, profile="quick", models_dir=folder)


def test_the_weights_are_learnt_and_never_negative():
    rng = np.random.default_rng(0)
    y = (rng.uniform(size=4000) < 0.1).astype(int)
    signals = {"xgboost": np.clip(0.1 + 0.5 * y + rng.normal(scale=0.15, size=4000), 0.01, 0.99), "autoencoder": np.maximum(0.5 + y + rng.normal(scale=0.8, size=4000), 0),
               "rules": rng.uniform(size=4000) - 0.5 * y}                                          # this one points the wrong way
    combiner = Learner({}, {}).combine(signals, y, ["xgboost", "autoencoder", "rules"], 1.0)
    assert combiner.weights[0] > combiner.weights[1] > 0 and combiner.weights[2] == 0
    assert np.mean(combiner.predict(signals)) == pytest.approx(y.mean(), abs=0.01)                   # its answer is a probability


def test_the_hybrid_works(trained):
    _folder, meta = trained
    models = {item["key"]: item["test"] for item in meta["models"]}
    assert models["hybrid"]["pr_auc"] > 0.75 and models["hybrid"]["roc_auc"] > 0.95
    assert models["hybrid"]["pr_auc"] > models["rules"]["pr_auc"] and models["hybrid"]["pr_auc"] > models["autoencoder"]["pr_auc"]
    assert abs(meta["bootstrap"]["difference"]) < 0.1
    share = {item["checks"]: item["share"] for item in meta["agreement"]}
    assert share[3] > 0.5 > 0.05 > share[0]


def test_it_finds_planted_problems_in_a_new_file(trained):
    folder, _meta = trained
    result = score("overall", TO_SCORE, models_dir=folder)
    truth = pd.read_csv(os.path.join(DEMO, "invoices_to_score_answer_key.csv")).set_index("Row")["Irregular"]
    assert sum(truth[row["row"]] for row in result["rows"][:50]) >= 38
    assert 0 < result["summary"]["new_kinds"] < 200
