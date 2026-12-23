"""
Phase 7 tests WITHOUT any training: features per quarter, the engine's arithmetic, scoring, explanations,
and the whole training program with the learning step replaced by a stand-in.

    python -m pytest test_autoencoder.py -v

The test that really trains (a small network, about a minute) is in test_autoencoder_training.py.
"""
import csv
import json
import os
import shutil

import numpy as np
import pandas as pd
import pytest
from openpyxl import load_workbook

from app.ml import autoencoder as nets
from app.ml import patterns
from app.ml.common import MODELS, pattern_quality_of, training_options
from app.ml.data import load_lines
from app.ml.engine import run, score
from app.ml.novelty import Network, NoveltyEngine, Preprocessor
from app.ml.patterns import (explain, forward_folds, pattern_features, pattern_options, planned_fits, quarter_windows, train_patterns)
from app.ml.registry import ENGINE_FILE, active_info, load_active, sha256_of
from app.ml.training import curves, evaluate
from test_support import DEMO, HISTORY, TO_SCORE, bell_curve, hand_made_engine, save_hand_made_run

LABEL = {"column": "Irregular", "positive": "1"}
METHOD_NAMES = [model["label"] for model in MODELS.values()] + ["tensorflow", "keras", "neural", "bottleneck", "deep learning"]


@pytest.fixture(scope="module")
def hand_made(tmp_path_factory):
    folder = tmp_path_factory.mktemp("models")
    return folder, save_hand_made_run(str(folder))


@pytest.fixture(scope="module")
def history():
    frame, _meta = load_lines(HISTORY, "pattern", LABEL)
    table, features, unavailable = pattern_features(frame)
    return frame, table, features, unavailable


# ----------------------------------------------------------------------------- features and plan

def test_features_are_computed_inside_each_quarter(history):
    frame, table, features, unavailable = history
    assert len(quarter_windows(frame)) == 10 and len(table) == len(frame)          # Jan 2024 - Jun 2026
    assert "vendor_lines" not in features and "rare_vendor" not in features         # they only tell how big the file is
    # A quarter on its own gives the same numbers as that quarter inside the long history.
    inside = (frame["date"] >= "2025-04-01") & (frame["date"] < "2025-07-01")
    alone, _keys, _missing = pattern_features(frame[inside].reset_index(drop=True))
    pd.testing.assert_frame_equal(alone.reset_index(drop=True), table[inside].reset_index(drop=True))


def test_small_quarters_and_missing_dates():
    dates = pd.to_datetime(["2026-01-10"] * 400 + ["2026-04-10"] * 20 + ["2026-07-10"] * 350 + ["2026-10-10"] * 5)
    windows = quarter_windows(pd.DataFrame({"date": dates}))
    assert [len(item) for item in windows] == [400, 375] and sorted(np.concatenate(windows)) == list(range(775))
    assert [len(item) for item in quarter_windows(pd.DataFrame({"date": [pd.NaT] * 30}))] == [30]


def test_training_plan():
    thorough, quick = pattern_options("thorough"), pattern_options("quick")
    assert planned_fits(thorough) == 3 * (36 + 5 * 2) + 14 and planned_fits(quick) == 2 + 4
    assert planned_fits(thorough, labelled=False) == 7
    settings = nets.candidates(36, 42)
    assert settings[0] == nets.DEFAULT and settings == nets.candidates(36, 42)
    assert len({json.dumps(item, sort_keys=True) for item in settings}) == 36
    assert all(item["latent"] < item["hidden"][-1] for item in settings)            # the middle is always the narrowest
    for learn, check in forward_folds(1000, 3):
        assert learn.max() < check.min() and len(check) == 150                         # always learn from the past
    assert forward_folds(1000, 3)[-1][1].max() == 999
    with pytest.raises(ValueError, match="profile"):
        pattern_options("slow")
    with pytest.raises(ValueError, match="test share"):
        pattern_options("quick", test_share=0.9)
    with pytest.raises(ValueError, match="PHASE7"):
        training_options("pattern")                                                   # not a Phase 6 training


# ----------------------------------------------------------------------------- the engine's arithmetic

def test_preprocessing():
    X = np.array([[1.0, 5.0], [3.0, 5.0], [np.nan, 5.0]])
    prepared = Preprocessor().fit(X)
    Z = prepared.transform(np.array([[2.0, 5.0], [np.nan, 5.0], [1e6, 5.2]]))
    assert np.allclose(Z[:2], 0)                          # missing -> median -> typical
    assert Z[2].tolist() == [8.0, 8.0]                    # limited; a value that never changes stands out as soon as it does


def test_the_numpy_copy_equals_keras_for_every_activation():
    Z = np.random.default_rng(0).normal(size=(300, 7)).astype(np.float32)
    for activation in nets.CHOICES["activation"]:
        model = nets.build(7, {**nets.DEFAULT, "hidden": [12, 6], "latent": 3, "activation": activation, "dropout": 0.1})   # untrained
        copy = nets.to_network(model)
        middle, rebuilt = copy.run(Z)
        assert middle.shape == (300, 3) and np.allclose(rebuilt, model(Z, training=False).numpy(), atol=1e-5)
    assert copy.bottleneck == 2


def test_distance_and_score_scale():
    rng = np.random.default_rng(3)
    normal = rng.normal(size=(4000, 6))
    engine = hand_made_engine(normal, bottleneck=3)
    assert np.mean(engine.ratios(normal) > 1) == pytest.approx(0.01, abs=0.002)           # 1 % of normal lines pass the reference level
    odd = np.zeros((3, 6))
    odd[1, 0], odd[2, 0] = 4, 8
    scores = engine.scores(odd)
    assert scores[0] < scores[1] < scores[2] < 1 and scores[0] < 0.1
    assert engine.to_score(1.0) == pytest.approx(0.5) and engine.to_score(2.0) == pytest.approx(0.75)
    engine.alert_ratio = 2.0
    assert engine.to_score(2.0) == pytest.approx(0.5) and 0 < engine.watch_score < 0.5
    assert engine.percentiles(odd)[0] < 0.1 and engine.percentiles(odd)[2] == 1.0
    assert np.argmax(engine.contributions(odd)[2]) == 0                                     # it names the feature that is odd


def test_reasons(history):
    frame, table, features, _unavailable = history
    y = frame["label"].values
    engine = hand_made_engine(table[features].values[y == 0])
    row = np.nanmedian(table[features].values[y == 0], axis=0)
    weekend = row.copy()
    weekend[features.index("weekend")], weekend[features.index("dup_invoice_amount")] = 1, 2
    X = np.array([row, weekend])
    found = explain(engine, X, features, engine.scores(X))
    assert found[0] == []                                                                   # a typical line needs no reason
    texts = " ".join(item["text"] for item in found[1])
    assert "weekend" in texts and "exact copy" in texts


# ----------------------------------------------------------------------------- scoring with a hand-made engine

def test_scoring_a_file(hand_made, tmp_path):
    folder, _meta = hand_made
    out = tmp_path / "scores.csv"
    result = score("pattern", TO_SCORE, out_csv=str(out), models_dir=str(folder))
    summary, rows = result["summary"], result["rows"]
    assert summary["rows"] == 2182 and sum(summary["bands"].values()) == 2182 and sum(summary["histogram"]) == 2182
    assert "expected_irregular" not in summary                                             # it is not a probability
    scores = [row["score"] for row in rows]
    assert scores == sorted(scores, reverse=True) and len(rows) == 1000 and rows[0]["band"] == "high"
    assert all(row["reasons"] for row in rows if row["band"] != "low") and not any(row["reasons"] for row in rows if row["band"] == "low")
    assert all((row["score"] >= 0.5) == (row["band"] == "high") for row in rows)
    key = pd.read_csv(os.path.join(DEMO, "invoices_to_score_answer_key.csv"))
    truth = dict(zip(key["Row"], key["Irregular"]))
    assert sum(truth[row["row"]] for row in rows[:50]) >= 15                                 # far more than the 2 expected by chance
    with open(out, encoding="utf-8-sig") as handle:
        lines = list(csv.reader(handle))
    assert len(lines) == 2183 and lines[1][9] == "Very unusual"
    text = json.dumps({**result, "rows": [{**row, "vendor": "", "item": ""} for row in rows]}).lower()
    assert not [name for name in METHOD_NAMES if name.lower() in text]


def test_files_with_missing_columns(hand_made, tmp_path):
    folder, _meta = hand_made
    lines = pd.read_csv(TO_SCORE["path"]).head(400)
    partial, tiny = tmp_path / "partial.csv", tmp_path / "tiny.csv"
    lines.drop(columns=["Due Date"]).to_csv(partial, index=False)
    lines[["Vendor", "Amount"]].to_csv(tiny, index=False)
    result = score("pattern", {"path": str(partial), "name": "partial.csv"}, models_dir=str(folder))
    assert any("Days until due" in note for note in result["notes"])
    with pytest.raises(ValueError, match="missing most"):
        score("pattern", {"path": str(tiny), "name": "tiny.csv"}, models_dir=str(folder))


def test_engine_file_checks(hand_made, tmp_path):
    folder, meta = hand_made
    copy = tmp_path / "copy"
    shutil.copytree(folder, copy)
    engine = copy / "pattern" / meta["run"] / ENGINE_FILE
    engine.write_bytes(engine.read_bytes() + b"x")
    with pytest.raises(ValueError, match="fingerprint"):
        load_active("pattern", str(copy))
    with pytest.raises(ValueError, match="PHASE7"):
        load_active("pattern", str(tmp_path / "empty"))
    with pytest.raises(ValueError, match="only score"):
        run({"action": "train", "task": "pattern"})


# ----------------------------------------------------------------------------- the training program, learning step replaced

@pytest.fixture
def no_learning(monkeypatch):
    """fit_network returns an UNTRAINED network; the density and the comparison model are fixed stand-ins."""
    calls = []

    class FixedMixture:
        def __init__(self, parts, **_settings):
            self.parts = parts

        def fit(self, values):
            return bell_curve(values.shape[1])

    def untrained(Z_fit, Z_reference, params, epochs, patience, seed):
        calls.append(len(Z_fit))
        nets.tensorflow().keras.utils.set_random_seed(seed)
        return nets.build(Z_fit.shape[1], params), {"loss": [1.0, 0.8], "val_loss": [1.1, 0.9]}

    def fixed_baseline(_X_normal, X_test, y_test, alerts, seed):
        scores = np.random.default_rng(seed).uniform(size=len(y_test))
        return {"key": "isolation_forest", "label": "Isolation Forest", "family": "stand-in", "supervised": False,
                "test": evaluate(y_test, scores, float(np.sort(scores)[::-1][alerts - 1]), probability=False), "curves": curves(y_test, scores)}

    monkeypatch.setattr(nets, "GaussianMixture", FixedMixture)
    monkeypatch.setattr(nets, "fit_network", untrained)
    monkeypatch.setattr(patterns, "_baseline", fixed_baseline)
    return calls


def test_training_program_from_file_to_saved_engine(no_learning, tmp_path):
    messages = []
    meta = train_patterns(HISTORY, LABEL, profile="quick", models_dir=str(tmp_path), progress=messages.append)
    assert len(no_learning) == planned_fits(pattern_options("quick")) == 6
    split = meta["data"]["split"]
    assert split["method"] == "time" and split["train_span"][1] <= split["test_span"][0] and split["test_rows"] == 4425
    assert split["train_normal"] + split["train_positives"] == split["train_rows"]
    assert max(no_learning) == round(0.85 * (22124 - 968))                                 # the last fits use all normal lines, never an irregular one
    assert meta["test"]["positives"] == split["test_positives"] and meta["threshold"] == 0.5
    assert sum(item["rows"] for item in meta["by_type"]) == split["test_positives"] and len(meta["by_type"]) == 6
    assert "Irregularity type" in meta["data"]["ignored_columns"] and len(meta["tried"]) == 2
    assert any("about" in message and "min left" in message for message in messages)
    run_dir = tmp_path / "pattern" / meta["run"]
    assert sha256_of(run_dir / ENGINE_FILE) == meta["engine"]["sha256"]
    assert sorted(path.name for path in run_dir.iterdir()) == ["engine.joblib", "metadata.json", "network_1.keras", "network_2.keras", "training_report.xlsx"]
    assert load_workbook(run_dir / "training_report.xlsx", read_only=True).sheetnames == [
        "Summary", "Network", "Settings tried", "Test results", "Feature importance", "Learning curves", "Test examples", "Charts"]
    engine = load_active("pattern", str(tmp_path))[0]["engine"]
    assert not hasattr(engine, "reference_rows") and meta["network"]["numpy_difference"] < 1e-4
    assert score("pattern", TO_SCORE, models_dir=str(tmp_path))["summary"]["rows"] == 2182
    # The saved Keras network can be opened again and still equals the website's copy.
    reopened = nets.tensorflow().keras.models.load_model(run_dir / "network_1.keras")
    Z = np.random.default_rng(1).normal(size=(50, len(meta["features"]["used"]))).astype(np.float32)
    assert np.allclose(reopened(Z, training=False).numpy(), engine.networks[0].run(Z)[1], atol=1e-4)


def test_training_program_without_labels(no_learning, tmp_path):
    meta = train_patterns(TO_SCORE, None, profile="quick", models_dir=str(tmp_path), publish_run=False)
    assert meta["test"] is None and meta["quality"]["grade"] == "Not measured" and meta["alert_ratio"] == 1.0 and len(no_learning) == 2
    assert active_info("pattern", str(tmp_path)) is None


def test_finalists_are_repeated_with_other_random_starts(no_learning):
    rng = np.random.default_rng(0)
    X, y = rng.normal(size=(2000, 6)), (rng.uniform(size=2000) < 0.05).astype(int)
    X[y == 1] += 3
    options = {**pattern_options("quick"), "candidates": 4, "folds": 2, "finalists": 2, "extra_seeds": 1}
    found = patterns.search(X, y, options, lambda text: None, lambda *_args: None)
    assert len(no_learning) == 2 * (4 + 2) and found["runs"] == 4
    assert sum(item["finalist"] for item in found["tried"]) == 2 and sum(item["chosen"] for item in found["tried"]) == 1
    assert len(found["y"]) == len(found["ratios"]) == 4 * 300


def test_quality_grades():
    assert [pattern_quality_of(value)["grade"] for value in (0.8, 0.6, 0.4, 0.1, None)] == ["Excellent", "Very good", "Good", "Fair", "Fair"]


def test_clear_errors(tmp_path):
    small = tmp_path / "small.csv"
    pd.DataFrame({"Vendor": ["A", "B"] * 100, "Amount": range(200), "Qty": 1, "Unit Price": range(200), "Item": "X", "Bad": [0] * 190 + [1] * 10}).to_csv(small, index=False)
    with pytest.raises(ValueError, match="needed to learn what normal"):
        train_patterns({"path": str(small), "name": "small.csv"}, {"column": "Bad", "positive": "1"}, profile="quick", models_dir=str(tmp_path / "m"))
    assert not (tmp_path / "m").exists()
