"""
Phase 7 training test: this one REALLY trains (quick profile, 6 small networks, about a minute).

    python -m pytest test_autoencoder_training.py -v

The engine goes to a temporary folder that pytest deletes, never to mlservices/models.
"""
import os

import numpy as np
import pandas as pd
import pytest

from app.ml.engine import score
from app.ml.patterns import train_patterns
from test_support import DEMO, HISTORY, TO_SCORE


@pytest.fixture(scope="module")
def trained(tmp_path_factory):
    folder = str(tmp_path_factory.mktemp("models"))
    return folder, train_patterns(HISTORY, {"column": "Irregular", "positive": "1"}, profile="quick", models_dir=folder)


def test_the_networks_learn(trained):
    _folder, meta = trained
    for history in meta["learning_curves"]:
        assert min(history["val_loss"]) < 0.7 * history["val_loss"][0]           # the rebuilding error falls
    assert meta["test"]["roc_auc"] > 0.75 and meta["test"]["pr_auc"] > 5 * meta["baseline_pr_auc"]
    assert meta["network"]["numpy_difference"] < 1e-3


def test_it_finds_planted_problems_in_a_new_file(trained):
    folder, _meta = trained
    result = score("pattern", TO_SCORE, models_dir=folder)
    key = pd.read_csv(os.path.join(DEMO, "invoices_to_score_answer_key.csv"))
    truth = dict(zip(key["Row"], key["Irregular"]))
    assert sum(truth[row["row"]] for row in result["rows"][:50]) >= 20
    assert np.mean([row["band"] == "high" for row in result["rows"]]) < 0.3
