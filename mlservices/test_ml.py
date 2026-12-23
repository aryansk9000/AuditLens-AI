"""
Phase 6 tests: training the risk engines, publishing them, scoring and explaining.

    python -m pytest test_ml.py -v

Uses the clearly labelled synthetic files in datasets/synthetic/phase6_ml (rebuilt with
make_phase6_ml.py) and the QUICK training profile, so the whole file runs in a few minutes.
Engines are written to a temporary folder that pytest deletes (never to mlservices/models).
"""
import csv
import json
import os

import numpy as np
import pandas as pd
import pytest
from openpyxl import load_workbook
from xgboost import XGBClassifier

from app.ml.common import MODELS, binary_labels, guess_positive, label_candidates, quality_of, training_options
from app.ml.data import inspect_file, load_lines
from app.ml.engine import run, score, train
from app.ml.explain import shap_values
from app.ml.features import transaction_features, vendor_table
from app.ml.registry import ENGINE_FILE, active_info, list_runs, load_active, publish, sha256_of
from app.ml.training import Calibrator, candidates_for, choose_threshold, evaluate, split_rows

HERE = os.path.dirname(os.path.abspath(__file__))
DEMO = os.path.join(HERE, "datasets", "synthetic", "phase6_ml")
HISTORY = {"path": os.path.join(DEMO, "invoice_history_labelled.csv"), "name": "invoice_history_labelled.csv"}
TO_SCORE = {"path": os.path.join(DEMO, "invoices_to_score.csv"), "name": "invoices_to_score.csv"}
LABEL = {"column": "Irregular", "positive": "1"}
MODEL_NAMES = [model["label"] for model in MODELS.values()]


@pytest.fixture(scope="module")
def models_dir(tmp_path_factory):
    folder = tmp_path_factory.mktemp("models")
    trained = {task: train(task, HISTORY, LABEL, profile="quick", models_dir=str(folder), write_report=(task == "transaction"))
               for task in ("transaction", "vendor")}
    return folder, trained


def _write(tmp_path, name, rows):
    path = tmp_path / name
    pd.DataFrame(rows).to_csv(path, index=False)
    return {"path": str(path), "name": name}


# ----------------------------------------------------------------------------- options and labels

def test_training_options():
    thorough = training_options("transaction")
    assert thorough["profile"] == "thorough" and thorough["cv_folds"] == 5 and thorough["cv_repeats"] == 3
    assert thorough["models"] == ["logistic_regression", "random_forest", "xgboost", "isolation_forest"]
    assert "period" not in thorough and training_options("vendor")["period"] == "quarter"
    assert training_options("vendor", "quick", period="month")["period"] == "month"
    for bad in ({"test_share": 0.9}, {"split": "sideways"}, {"colour": 1}, {"models": ["isolation_forest"]},
                {"threshold_strategy": "magic"}, {"recall_target": 1.5}):
        with pytest.raises(ValueError):
            training_options("transaction", "quick", **bad)
    with pytest.raises(ValueError):
        training_options("vendor", "quick", models=["isolation_forest", "xgboost"])   # not offered for vendors
    with pytest.raises(ValueError, match="profile"):
        training_options("transaction", "slow")


def test_search_plan_is_reproducible_and_larger_when_thorough():
    quick, thorough = training_options("transaction", "quick"), training_options("transaction", "thorough")
    first = candidates_for("xgboost", thorough, 20.0)
    assert len(first) == thorough["candidates"]["xgboost"] and first == candidates_for("xgboost", thorough, 20.0)
    assert len({json.dumps(c, sort_keys=True) for c in first}) == len(first)          # no setting tried twice
    assert len(candidates_for("random_forest", quick, 20.0)) < len(candidates_for("random_forest", thorough, 20.0))


def test_label_helpers():
    assert guess_positive(["No", "Yes"]) == "Yes"
    assert guess_positive(["normal", "fraud"]) == "fraud"
    assert guess_positive(["A", "B"]) is None
    labels = binary_labels(pd.Series(["1", "0", "", "1", None]), "1")
    assert labels.tolist()[:2] == [1.0, 0.0] and np.isnan(labels.iloc[2]) and np.isnan(labels.iloc[4])
    with pytest.raises(ValueError, match="exactly two"):
        binary_labels(pd.Series(["yes", "no", "maybe"]), "yes")
    with pytest.raises(ValueError, match="no value"):
        binary_labels(pd.Series(["yes", "no"]), "1")
    raw = pd.DataFrame({"is_fraud": ["Y", "N"] * 10, "Amount": range(20), "Code": list("ABCDEFGHIJKLMNOPQRST")})
    candidates = label_candidates(raw)
    assert [item["column"] for item in candidates] == ["is_fraud"] and candidates[0]["positive"] == "Y"


def test_inspect_demo_file():
    info = inspect_file(HISTORY)
    assert info["label_candidates"][0]["column"] == "Irregular" and info["label_candidates"][0]["positive"] == "1"
    assert info["tasks"]["transaction"]["ready"] and info["tasks"]["vendor"]["ready"]
    assert all(item["column"] != "Irregularity type" for item in info["label_candidates"])


# ----------------------------------------------------------------------------- features

def _lines(tmp_path):
    rows = []
    for i in range(12):
        rows.append({"Invoice No": f"INV-{i}", "Invoice Date": f"{5 + i:02d}/01/2026", "Due Date": f"{5 + i:02d}/02/2026",
                     "Vendor": "Acme Traders", "Item": "Bolts", "Qty": 100, "Unit Price": 10.0, "Amount": 1000.5 + i, "Label": "no"})
    rows[3].update({"Unit Price": 20.0, "Amount": 2000.5, "Label": "yes"})                   # double the usual price
    rows[5].update({"Amount": 49000.0, "Qty": 1, "Unit Price": 49000.0, "Item": "Consulting", "Label": "yes"})
    rows[6].update({"Amount": 48500.0, "Qty": 1, "Unit Price": 48500.0, "Item": "Consulting", "Label": "yes",
                    "Invoice Date": "12/01/2026"})                                                   # split near the 50k limit
    rows[8].update({"Invoice Date": "10/01/2026", "Label": "yes"})                                    # 10 Jan 2026 = Saturday
    rows.append(dict(rows[2], Label="yes"))                                                          # exact copy
    return _write(tmp_path, "lines.csv", rows)


def test_transaction_features(tmp_path):
    frame, meta = load_lines(_lines(tmp_path), "transaction", {"column": "Label", "positive": "yes"})
    X, available, unavailable = transaction_features(frame)
    assert [item["key"] for item in unavailable] == ["tax_rate_dev"] and len(available) >= 18   # no tax column
    assert X.loc[3, "price_vs_item"] == pytest.approx(np.log(2.0))
    assert X.loc[5, "below_limit"] == 1 and X.loc[6, "below_limit"] == 1 and X.loc[0, "below_limit"] == 0
    assert X.loc[5, "split_near_limit"] == 1 and X.loc[6, "split_near_limit"] == 1
    assert X.loc[5, "round_1000"] == 1 and X.loc[0, "round_100"] == 0
    assert X.loc[8, "weekend"] == 1 and X.loc[0, "weekend"] == 0
    assert X.loc[2, "dup_invoice_amount"] == 1 and X.loc[12, "dup_invoice_amount"] == 1
    assert X.loc[0, "days_to_due"] == 31
    assert "Label" not in X.columns and meta["ignored_columns"] == []


def test_missing_columns_drop_features(tmp_path):
    spec = _write(tmp_path, "nodates.csv", [{"Vendor": f"V{i % 3}", "Amount": 100 + i, "Label": i % 2} for i in range(30)])
    frame, _meta = load_lines(spec, "transaction", {"column": "Label", "positive": "1"})
    _X, available, unavailable = transaction_features(frame)
    missing = {item["key"] for item in unavailable}
    assert {"weekend", "days_to_due", "price_vs_item"} <= missing and "log_amount" in available
    with pytest.raises(ValueError, match="Date"):
        load_lines(spec, "vendor", {"column": "Label", "positive": "1"})       # vendor risk needs dates


def test_vendor_table_labels_the_next_period(tmp_path):
    rows = []
    for quarter, (month, irregular) in enumerate([(1, "0"), (4, "1"), (7, "0")]):
        for day in range(1, 5):
            rows.append({"Invoice No": f"I{quarter}{day}", "Invoice Date": f"{day:02d}/{month:02d}/2026", "Vendor": "Acme",
                         "Amount": 1000 + day, "Label": irregular if day == 1 else "0"})
    frame, _ = load_lines(_write(tmp_path, "v.csv", rows), "vendor", {"column": "Label", "positive": "1"})
    table, available, _ = vendor_table(frame, "quarter", 3, with_label=True)
    assert table["period_label"].tolist() == ["2026Q1", "2026Q2", "2026Q3"]
    assert table["label"].tolist()[:2] == [1.0, 0.0] and np.isnan(table["label"].iloc[2])   # Q1 -> Q2 had a problem
    assert "v_spend" in available and "label" not in available


def test_label_column_can_not_be_an_input():
    with pytest.raises(ValueError, match="model input"):
        load_lines(HISTORY, "transaction", {"column": "Amount", "positive": "1"})


# ----------------------------------------------------------------------------- method

def test_time_split_tests_on_the_most_recent_rows():
    y = np.array([0, 1] * 50)
    order = np.arange(100)[::-1]              # row 0 is the newest
    _train, test_idx, method, note = split_rows(order, y, 0.2, "time", 1)
    assert method == "time" and note is None and set(test_idx) == set(range(20))
    _train, test_random, method, _ = split_rows(order, y, 0.2, "random", 1)
    assert method == "random" and y[test_random].sum() == 10


def test_threshold_and_metrics():
    y = np.array([0, 0, 0, 0, 1, 1, 0, 1])
    scores = np.array([0.1, 0.2, 0.3, 0.4, 0.8, 0.9, 0.85, 0.35])
    assert choose_threshold(y, scores, "f1", 0.8)[0] == pytest.approx(0.35)          # F1 0.75 beats 0.67 at 0.8
    assert choose_threshold(y, scores, "recall", 0.6)[0] == pytest.approx(0.8)        # highest with recall ≥ 60 %
    metrics = evaluate(y, scores, 0.8)
    assert metrics["confusion"] == {"tn": 4, "fp": 1, "fn": 1, "tp": 2}
    assert metrics["precision"] == pytest.approx(2 / 3) and metrics["recall"] == pytest.approx(2 / 3)
    assert metrics["capture"]["top10"]["rows"] == 1


def test_calibration_makes_honest_probabilities():
    rng = np.random.default_rng(0)
    raw = rng.uniform(0, 1, 5000)
    y = (rng.uniform(0, 1, 5000) < raw ** 3).astype(int)          # true chance = raw³, so raw scores are over-confident
    probabilities = Calibrator().fit(raw, y).transform(raw)
    assert abs(probabilities.mean() - y.mean()) < 0.01
    high = raw > 0.9
    assert abs(probabilities[high].mean() - y[high].mean()) < 0.05


def test_quality_grades():
    assert quality_of(0.97)["grade"] == "Excellent" and quality_of(0.88)["grade"] == "Very good"
    assert quality_of(0.6)["grade"] == "Fair"


# ----------------------------------------------------------------------------- full training (quick profile)

def test_transaction_training(models_dir):
    folder, trained = models_dir
    meta = trained["transaction"]
    assert meta["best"] in ("random_forest", "xgboost", "ensemble")
    t = meta["test"]
    assert t["pr_auc"] > 0.75 and t["roc_auc"] > 0.95 and t["pr_auc"] > 8 * meta["baseline_pr_auc"]
    assert meta["quality"]["grade"] in ("Excellent", "Very good")
    split = meta["data"]["split"]
    assert split["method"] == "time" and split["train_span"][1] <= split["test_span"][0]
    keys = [m["key"] for m in meta["models"]]
    assert keys[:4] == ["logistic_regression", "random_forest", "xgboost", "isolation_forest"] and "ensemble" in keys
    iso = next(m for m in meta["models"] if m["key"] == "isolation_forest")
    assert iso["test"]["pr_auc"] < t["pr_auc"] and iso["test"]["brier"] is None
    assert "Irregularity type" in meta["data"]["ignored_columns"]
    assert t["brier"] < 0.04 and meta["calibration_method"] == "isotonic regression"
    assert meta["permutation_importance"][0]["value"] > 0 and meta["test_examples"][0]["reasons"]
    assert any("refitted on all" in note for note in meta["notes"])
    run_dir = folder / "transaction" / meta["run"]
    assert sha256_of(run_dir / ENGINE_FILE) == meta["engine"]["sha256"]
    assert json.loads((run_dir / "metadata.json").read_text(encoding="utf-8"))["run"] == meta["run"]
    sheets = load_workbook(run_dir / "training_report.xlsx", read_only=True).sheetnames
    assert sheets == ["Summary", "Model comparison", "Tuning", "Best model", "Feature importance", "Features", "Test examples", "Charts"]


def test_vendor_training(models_dir):
    _folder, trained = models_dir
    meta = trained["vendor"]
    assert {m["key"] for m in meta["models"]} <= {"logistic_regression", "random_forest", "xgboost", "ensemble"}
    assert meta["test"]["roc_auc"] > 0.8 and meta["data"]["split"]["method"] == "time"
    assert meta["data"]["without_next_period"] > 0 and "report" not in meta


def test_publish_and_list(models_dir):
    folder, trained = models_dir
    for task in ("transaction", "vendor"):
        info = active_info(task, str(folder))
        assert info["active"]["run"] == trained[task]["run"] and info["active"]["sha256"] == trained[task]["engine"]["sha256"]
        assert [meta["run"] for meta in list_runs(task, str(folder))] == [trained[task]["run"]]
    with pytest.raises(ValueError, match="no training run"):
        publish("vendor", "20990101-000000", str(folder))
    with pytest.raises(ValueError, match="no training run"):
        publish("vendor", "../transaction", str(folder))


def test_scoring_finds_the_planted_problems(models_dir, tmp_path):
    folder, _ = models_dir
    out = tmp_path / "scores.csv"
    scored = score("transaction", TO_SCORE, out_csv=str(out), models_dir=str(folder))
    key = pd.read_csv(os.path.join(DEMO, "invoices_to_score_answer_key.csv"))
    truth = dict(zip(key["Row"], key["Irregular"]))
    high = [row["row"] for row in scored["rows"] if row["band"] == "high"]
    assert sum(truth[row] for row in high) >= 0.65 * key["Irregular"].sum()
    assert sum(truth[row["row"]] for row in scored["rows"][:50]) >= 35        # at least 70 % precision in the top 50
    assert abs(scored["summary"]["expected_irregular"] - key["Irregular"].sum()) < 0.5 * key["Irregular"].sum()
    assert scored["rows"][0]["reasons"] and scored["summary"]["rows"] == len(key)
    with open(out, encoding="utf-8-sig") as handle:
        assert len(list(csv.reader(handle))) == len(key) + 1


def test_scores_never_name_a_model(models_dir):
    folder, _ = models_dir
    for task in ("transaction", "vendor"):
        scored = score(task, TO_SCORE, models_dir=str(folder))
        text = json.dumps({key: value for key, value in scored.items() if key != "rows"})
        text += json.dumps([{key: value for key, value in row.items() if key not in ("vendor", "vendor_key", "item")} for row in scored["rows"]])
        assert not [name for name in MODEL_NAMES if name.lower() in text.lower()]


def test_vendor_scoring_one_row_per_vendor(models_dir):
    folder, _ = models_dir
    scored = score("vendor", TO_SCORE, models_dir=str(folder))
    vendors = [row["vendor"] for row in scored["rows"]]
    assert len(vendors) == len(set(vendors)) and scored["summary"]["latest_period"] == "2026Q3"
    assert scored["rows"][0]["score"] >= scored["rows"][-1]["score"]


def test_changed_engine_file_is_refused(models_dir, tmp_path):
    folder, trained = models_dir
    copy = tmp_path / "copy"
    import shutil
    shutil.copytree(folder, copy)
    engine = copy / "vendor" / trained["vendor"]["run"] / ENGINE_FILE
    engine.write_bytes(engine.read_bytes() + b"tampered")
    with pytest.raises(ValueError, match="fingerprint"):
        load_active("vendor", str(copy))
    empty = tmp_path / "empty"
    with pytest.raises(ValueError, match="not been trained"):
        load_active("vendor", str(empty))


def test_shap_contributions_add_up_to_the_model_output():
    rng = np.random.default_rng(1)
    X = rng.normal(size=(400, 4))
    y = (X[:, 0] + X[:, 1] ** 2 + rng.normal(0, .5, 400) > 1).astype(int)
    model = XGBClassifier(n_estimators=50, max_depth=3, verbosity=0).fit(X, y)
    contrib = shap_values(model, X[:20], ["a", "b", "c", "d"])
    bias = model.predict(X[:20], output_margin=True) - contrib.sum(axis=1)
    assert np.allclose(bias, bias[0], atol=1e-3)                  # contributions + one bias = the model output


def test_same_seed_same_engine(tmp_path):
    kwargs = dict(profile="quick", publish_run=False, write_report=False, models=["logistic_regression"])
    first = train("transaction", HISTORY, LABEL, models_dir=str(tmp_path / "a"), **kwargs)
    second = train("transaction", HISTORY, LABEL, models_dir=str(tmp_path / "b"), **kwargs)
    assert first["test"] == second["test"] and active_info("transaction", str(tmp_path / "a")) is None


def test_clear_errors(tmp_path):
    small = _write(tmp_path, "small.csv", [{"Vendor": "A", "Amount": i, "Label": i % 2} for i in range(50)])
    with pytest.raises(ValueError, match="at least 200"):
        train("transaction", small, {"column": "Label", "positive": "1"}, profile="quick", models_dir=str(tmp_path / "m"))
    novendor = _write(tmp_path, "novendor.csv", [{"Amount": i, "Label": i % 2} for i in range(50)])
    with pytest.raises(ValueError, match="Vendor"):
        load_lines(novendor, "transaction", {"column": "Label", "positive": "1"})
    with pytest.raises(ValueError, match="label column"):
        train("transaction", HISTORY, None, profile="quick", models_dir=str(tmp_path / "m"))
    with pytest.raises(ValueError, match="Unknown task"):
        train("weather", HISTORY, LABEL)
    with pytest.raises(ValueError, match="only score"):
        run({"action": "train"})                                    # the website can never train
