"""
Phase 8 tests WITHOUT any training: audit rules, the combination, vendor history, scoring, the Analyze page, and the
whole training program with HandMadeLearner (test_support.py) in place of everything that learns.

    python -m pytest test_hybrid.py -v

The test that really trains (quick profile, about a minute) is in test_hybrid_training.py.
"""
import csv
import json
import os
import shutil

import numpy as np
import pandas as pd
import pytest
from openpyxl import load_workbook

from app.analytics import pipeline
from app.ml import hybrid, registry
from app.ml.common import CONFIG, MODELS, TASKS, training_options
from app.ml.data import load_lines
from app.ml.engine import run, score
from app.ml.features import transaction_features
from app.ml.hybrid import Combiner, VendorHistory, link_vendors, quarters, screen_lines, vendor_id, vendor_periods, verdict
from app.ml.hybrid_training import (INPUT_SETS, History, Learner, _settings_saw_the_test, bootstrap_difference, hybrid_options, saved_settings, train_overall, weight_loss)
from app.ml.registry import ENGINE_FILE, active_info, load_active, new_run_dir, publish_new, sha256_of, write_json
from app.ml.rules import RULES, check_rules, rule_reasons, rule_scores, severe
from test_support import DEMO, HISTORY, TO_SCORE, FormulaModel, save_hand_made_overall

LABEL = {"column": "Irregular", "positive": "1"}
METHOD_NAMES = [model["label"] for model in MODELS.values() if model["key"] != "rules"] + ["stacking", "tensorflow", "neural", "logistic"]


@pytest.fixture(scope="module")
def program(tmp_path_factory):
    folder, messages = str(tmp_path_factory.mktemp("models")), []
    meta, learner = save_hand_made_overall(folder, profile="thorough", progress=messages.append)
    return folder, meta, learner, messages


@pytest.fixture(scope="module")
def history():
    frame, _meta = load_lines(HISTORY, "overall", LABEL)
    return History(frame, 3)


# ----------------------------------------------------------------------------- audit rules

def lines(rows, tmp_path):
    """12 ordinary lines (one vendor, one item) plus the given ones, read like any upload."""
    usual = [{"Invoice No": f"A-{i}", "Invoice Date": f"2026-03-{2 + i:02d}", "Due Date": f"2026-04-{2 + i:02d}", "Vendor": "Acme", "Item": "Bolts", "Qty": 10 + i,
              "Unit Price": 100, "Amount": 100 * (10 + i), "Tax": 18 * (10 + i)} for i in range(12)]
    path = tmp_path / "lines.csv"
    pd.DataFrame(usual + [{**usual[0], "Invoice No": f"B-{n}", **row} for n, row in enumerate(rows)]).to_csv(path, index=False)
    frame, _meta = load_lines({"path": str(path), "name": "lines.csv"}, "overall")
    X, _available, _missing = transaction_features(frame)
    hits, checked = check_rules(frame, X)
    return frame, X, hits, checked


def test_every_rule_finds_its_problem_and_leaves_ordinary_lines_alone(tmp_path):
    planted = [
        ("exact_copy", {"Invoice No": "A-3", "Invoice Date": "2026-03-05", "Due Date": "2026-04-05", "Qty": 13, "Amount": 1300, "Tax": 234}),
        ("possible_duplicate", {"Invoice Date": "2026-03-10", "Due Date": "2026-04-10", "Qty": 15, "Amount": 1500, "Tax": 270}),
        ("amount_mismatch", {"Qty": 31, "Amount": 3500, "Tax": 630}),
        ("price_above_usual", {"Unit Price": 160, "Qty": 11, "Amount": 1760, "Tax": 316.8}),
        ("quantity_above_usual", {"Qty": 61, "Amount": 6100, "Tax": 1098}),
        ("weekend_round", {"Invoice Date": "2026-03-07", "Due Date": "2026-04-07", "Qty": 30, "Amount": 3000, "Tax": 540}),
        ("tax_rate", {"Qty": 23, "Amount": 2300, "Tax": 1242}),
        ("due_before_invoice", {"Due Date": "2026-02-01", "Qty": 24, "Amount": 2400, "Tax": 432}),
        ("rush_payment", {"Due Date": "2026-03-03", "Qty": 25, "Amount": 2500, "Tax": 450}),
        ("split_invoice", {"Invoice Date": "2026-03-17", "Due Date": "2026-04-17", "Qty": 48, "Amount": 4800, "Tax": 864}),
        ("split_invoice", {"Invoice Date": "2026-03-18", "Due Date": "2026-04-18", "Qty": 49, "Amount": 4900, "Tax": 882}),
        ("not_positive", {"Qty": 0, "Amount": 0, "Tax": 0}),
    ]
    _frame, X, hits, checked = lines([row for _key, row in planted], tmp_path)
    assert checked == list(RULES)
    for n, (key, _row) in enumerate(planted):
        assert hits[key].iloc[12 + n], key
    assert not hits.iloc[[0, 1, 2, 4, 6, 7, 8, 9, 10, 11]].any(axis=None)                    # lines 3 and 5 are the partners of the two duplicates
    assert {key for key in RULES if hits[key].sum() == 1} >= {"amount_mismatch", "price_above_usual", "tax_rate", "due_before_invoice", "rush_payment", "not_positive"}
    reasons = rule_reasons(hits.iloc[15].to_dict(), X.iloc[15].to_dict())
    assert reasons[0]["text"] == "unit price is 1.6× the usual price of this item" and reasons[0]["source"] == "rules"


def test_rule_score_and_missing_columns(tmp_path):
    hits = pd.DataFrame(False, index=range(3), columns=list(RULES))
    hits.loc[1, "tax_rate"] = hits.loc[2, "tax_rate"] = hits.loc[2, "exact_copy"] = True
    assert rule_scores(hits).tolist() == pytest.approx([0, 0.35, 1 - 0.65 * 0.4])
    assert severe(hits).tolist() == [False, False, True]
    path = tmp_path / "short.csv"
    pd.DataFrame({"Vendor": ["A", "B"] * 40, "Amount": np.arange(80) + 1.5}).to_csv(path, index=False)
    frame, _meta = load_lines({"path": str(path), "name": "short.csv"}, "overall")
    hits, checked = check_rules(frame, transaction_features(frame)[0])
    assert checked == ["not_positive"] and not hits.any(axis=None)


# ----------------------------------------------------------------------------- the combination

def test_more_evidence_never_lowers_the_risk():
    combiner = Combiner(["xgboost", "autoencoder", "rules", "vendor"], [0, 0, 0, 0], [1, 1, 1, 1], [0.8, 0.5, 1.0, 0.3], -2)
    base = {"xgboost": [0.2], "autoencoder": [0.5], "rules": [0.0], "vendor": [0.3]}
    for key, more in (("xgboost", 0.9), ("autoencoder", 3.0), ("rules", 0.6), ("vendor", 0.8)):
        assert combiner.predict({**base, key: [more]})[0] > combiner.predict(base)[0]
    assert combiner.predict({**base, "vendor": [np.nan]})[0] == pytest.approx(combiner.predict({**base, "vendor": [0.5]})[0])   # unknown vendor = average
    assert all({"xgboost", "autoencoder", "rules"} <= set(inputs) for inputs in INPUT_SETS)


def test_the_gradient_of_the_loss_is_right():
    """Checks the formula with finite differences at a random point. No weights are learnt here."""
    rng = np.random.default_rng(0)
    Z, y, point = rng.normal(size=(200, 3)), (rng.uniform(size=200) < 0.2).astype(float), rng.normal(size=4)
    _loss, gradient = weight_loss(point, Z, y, 0.5)
    for j in range(4):
        step = np.eye(4)[j] * 1e-6
        assert gradient[j] == pytest.approx((weight_loss(point + step, Z, y, 0.5)[0] - weight_loss(point - step, Z, y, 0.5)[0]) / 2e-6, rel=1e-4)


def test_verdict():
    score, known, unusual = np.array([0.9, 0.3, 0.01, 0.01, 0.01, 0.01]), np.array([0.9, 0.5, 0.1, 0.3, 0.0, 0.0]), np.array([0.8, 0.1, 0.7, 0.7, 0.1, 0.1])
    found = verdict(score, known, unusual, np.array([0.6, 0, 0, 0, 0.6, 0]), np.array([1, 0, 0, 0, 1, 0], dtype=bool), 0.5, 0.4)
    assert found["bands"].tolist() == ["high", "medium", "medium", "low", "medium", "low"]
    assert found["new_kind"].tolist() == [False, False, True, False, False, False]              # unusual, and the known-problem check is calm
    assert found["seen_by"] == [["known", "unusual", "rules"], ["known"], ["unusual"], ["unusual"], ["rules"], []]


# ----------------------------------------------------------------------------- vendor history

def test_vendor_risk_comes_from_an_earlier_quarter(history):
    linked = history.links >= 0
    assert linked.mean() > 0.6
    gap = history.quarter[linked] - history.vendors["ordinal"].values[history.links[linked]]
    assert gap.min() == 1 and gap.max() <= hybrid.VENDOR_MEMORY                               # never the line's own quarter
    assert (history.vendors["vendor_key"].values[history.links[linked]] == history.frame["vendor_key"].values[linked]).all()

    class Spy:
        seen = None

        def vendor(self, X, y, features):
            Spy.seen = len(X)
            return "model"
    before = pd.Period("2025Q3").ordinal
    ready = history.vendors["label"].notna() & (history.vendors["ordinal"] + 1 < before)
    assert history.vendor_model(Spy(), before) == "model" and Spy.seen == ready.sum()            # its label quarter was over before the check began
    assert history.vendor_model(Spy(), history.vendors["ordinal"].min() + 1) is None              # too little history


def test_vendor_memory_holds_no_names(history):
    model = VendorHistory([FormulaModel({0: 0.5}, -2.0)], [1.0], history.vendor_features, 3)
    model.remember(history.vendors)
    assert not any("apex" in key for key in model.remembered) and len(model.remembered) > 100
    frame, _meta = load_lines(TO_SCORE, "overall")                                                  # the next quarter only: nothing earlier inside the file
    assert (link_vendors(frame, vendor_periods(frame, 3)) == -1).all()
    risk = model.risk(frame)
    assert 0.8 < np.mean(~np.isnan(risk)) <= 1
    i = int(np.where(~np.isnan(risk))[0][0])
    assert risk[i] == model.remembered[vendor_id(frame["vendor_key"].iloc[i])][1]
    late = frame.assign(date=frame["date"] + pd.DateOffset(years=3))
    assert np.isnan(model.risk(late)).all()                                                       # three years later that memory is stale
    assert np.isnan(quarters(frame.assign(date=pd.NaT))).all()


# ----------------------------------------------------------------------------- plan and settings

def test_options():
    assert hybrid_options("thorough")["folds"] == 5 and hybrid_options("quick")["new_kinds"] is False
    with pytest.raises(ValueError, match="profile"):
        hybrid_options("slow")
    with pytest.raises(ValueError, match="test share"):
        hybrid_options("quick", test_share=0.9)
    with pytest.raises(ValueError, match="PHASE8"):
        training_options("overall")
    assert list(TASKS)[0] == "overall" and set(CONFIG["rule_weights"]) == {"high", "medium", "low"}


def fake_run(folder, task, profile, name, **meta):
    run_id, path = new_run_dir(task, folder)
    write_json(os.path.join(path, "metadata.json"), {"run": run_id, "profile": profile, "engine": {"sha256": name}, **meta})
    return run_id


def test_settings_come_from_the_best_saved_runs(tmp_path):
    folder = str(tmp_path)
    assert set(saved_settings(folder)["sources"].values()) == {"defaults"}
    model = lambda trees: {"models": [{"key": "xgboost", "params": {"n_estimators": trees}}], "options": {"forest_trees": 77}, "data": {"name": "h.csv", "split": {"test_span": ["2026-03-01", "2026-06-30"]}}}
    good = fake_run(folder, "transaction", "thorough", "a", **model(900))
    quick = fake_run(folder, "transaction", "quick", "b", **model(100))
    registry.publish("transaction", quick, folder)
    settings = saved_settings(folder)
    assert settings["supervised"]["xgboost"] == {"n_estimators": 900} and settings["forest_trees"] == 77 and good in settings["sources"]["transaction"]
    assert _settings_saw_the_test(settings, "h.csv", "2026-01-05") == ["Invoice line risk"]          # that run learnt from January and February
    assert _settings_saw_the_test(settings, "h.csv", "2026-03-01") == [] == _settings_saw_the_test(settings, "other.csv", "2026-01-05")


def test_a_quick_run_never_replaces_a_thorough_one_by_itself(tmp_path):
    folder = str(tmp_path)
    first = fake_run(folder, "pattern", "quick", "a")
    assert publish_new("pattern", first, "quick", folder) is None
    thorough = fake_run(folder, "pattern", "thorough", "b")
    assert publish_new("pattern", thorough, "thorough", folder) is None
    later = fake_run(folder, "pattern", "quick", "c")
    assert "stays active" in publish_new("pattern", later, "quick", folder)
    assert active_info("pattern", folder)["active"]["run"] == thorough
    registry.publish("pattern", later, folder)                                                    # asking for it by hand works
    assert active_info("pattern", folder)["active"]["run"] == later


def test_quick_profile_uses_smaller_models(monkeypatch):
    from app.ml import hybrid_training
    built = []
    monkeypatch.setattr(hybrid_training, "build_estimator", lambda key, params, options, n_jobs: built.append((key, params, options)) or key)
    monkeypatch.setattr(hybrid_training, "_fit", lambda estimator, X, y: estimator)                 # nothing is fitted
    settings = {"supervised": {"xgboost": {"n_estimators": 1200, "learning_rate": 0.02}, "random_forest": {}}, "forest_trees": 500}
    Learner(settings, {"max_trees": 100, "seed": 1}).supervised("xgboost", None, None, 1)
    assert built[0][1] == {"n_estimators": 300, "learning_rate": 0.08} and settings["supervised"]["xgboost"]["n_estimators"] == 1200
    assert len(Learner(settings, {"max_trees": None, "seed": 1}).supervised("random_forest", None, None, 3)) == 3
    assert [item[2]["seed"] for item in built[1:]] == [1, 1001, 2001] and built[-1][2]["forest_trees"] == 500


# ----------------------------------------------------------------------------- the whole program, nothing learnt

def test_the_program_only_learns_from_the_past(program):
    _folder, meta, learner, _messages = program
    split = meta["data"]["split"]
    assert split["test_rows"] == 4425 and split["test_span"] == ["2026-01-05", "2026-06-30"] and split["train_span"][1] <= split["test_span"][0]
    sizes = [rows for key, rows, _positives in learner.calls if key == "xgboost"]
    assert sizes[:6] == [7080, 9203, 11327, 13451, 15575, 17699] and sizes[-1] == 22124              # periods, final test, website engine
    assert all(size < 17699 for size in sizes[6:-1]) and len(sizes) == 6 + 6 + 1                       # six kinds of problems hidden once each
    vendor = [rows for key, rows, _positives in learner.calls if key == "vendor"]
    assert vendor == sorted(vendor) and vendor[-1] > vendor[-2]


def test_the_comparison(program):
    _folder, meta, _learner, messages = program
    assert [item["key"] for item in meta["models"]] == ["rules", "logistic_regression", "random_forest", "xgboost", "isolation_forest", "autoencoder", "hybrid"]
    assert all(item["test"]["rows"] == 4425 and item["test"]["positives"] == 206 for item in meta["models"])
    assert sum(item["chosen"] for item in meta["tried"]) == 1 and len(meta["tried"]) == len(INPUT_SETS) * 5
    assert sum(item["rows"] for item in meta["by_type"]) == 206 and all(set(item["caught"]) == {m["key"] for m in meta["models"]} for item in meta["by_type"])
    assert sum(item["rows"] for item in meta["agreement"]) == 4425 and len(meta["hidden_kinds"]) == 6
    assert all(item["hybrid"] <= item["hybrid_and_list"] <= item["rows"] for item in meta["hidden_kinds"])
    b = meta["bootstrap"]
    assert b["low"] <= b["difference"] <= b["high"] and b["repeats"] == 2000
    assert "Irregularity type" in meta["data"]["ignored_columns"] and any("min left" in text for text in messages)


def test_the_report_and_the_files(program):
    folder, meta, _learner, _messages = program
    run_dir = os.path.join(folder, "overall", meta["run"])
    assert sorted(os.listdir(run_dir)) == ["comparison_report.xlsx", "engine.joblib", "metadata.json"] and meta["published"]
    assert sha256_of(os.path.join(run_dir, ENGINE_FILE)) == meta["engine"]["sha256"]
    assert load_workbook(os.path.join(run_dir, "comparison_report.xlsx"), read_only=True).sheetnames == [
        "Summary", "Model comparison", "Kinds of problems", "New kinds", "Combination", "Agreement", "Audit rules", "Settings", "Test examples", "Charts"]
    raw = open(os.path.join(run_dir, ENGINE_FILE), "rb").read()
    assert len(raw) < 3_000_000 and b"Apex Electricals" not in raw


def test_the_verdict_on_the_hybrid_is_honest():
    rng = np.random.default_rng(1)
    y = (rng.uniform(size=3000) < 0.05).astype(int)
    good, noise = y + rng.normal(scale=0.5, size=3000), rng.normal(size=3000)
    better, same = bootstrap_difference(y, good, noise, 200, 1), bootstrap_difference(y, good, good, 200, 1)
    assert better["low"] > 0 and better["share_better"] == 1 and same["difference"] == same["low"] == same["high"] == 0
    from app.ml.hybrid_training import _insights
    item = lambda key, ap: {"key": key, "label": key, "test": {"recall": .8, "precision": .8, "pr_auc": ap, "roc_auc": .9}}
    meta = {"models": [item("xgboost", .89), item("hybrid", .88)], "best_single": "xgboost", "bootstrap": {"difference": -.01, "low": -.03, "high": .01}, "baseline_pr_auc": .05,
            "data": {"split": {"description": "x"}}, "permutation_importance": [], "hidden_kinds": []}
    text = " ".join(_insights(meta))
    assert "about equal" in text and "no proven improvement" in text


def test_clear_errors(tmp_path):
    small = tmp_path / "small.csv"
    pd.DataFrame({"Vendor": ["A", "B"] * 100, "Amount": range(200), "Bad": [0] * 190 + [1] * 10}).to_csv(small, index=False)
    with pytest.raises(ValueError, match="needed to train the hybrid"):
        train_overall({"path": str(small), "name": "small.csv"}, {"column": "Bad", "positive": "1"}, models_dir=str(tmp_path / "m"))
    undated = tmp_path / "undated.csv"
    pd.read_csv(HISTORY["path"]).drop(columns=["Invoice Date", "Due Date"]).to_csv(undated, index=False)
    with pytest.raises(ValueError, match="readable invoice date"):
        train_overall({"path": str(undated), "name": "undated.csv"}, LABEL, models_dir=str(tmp_path / "m"))
    with pytest.raises(ValueError, match="audited labels"):
        train_overall(HISTORY, None, models_dir=str(tmp_path / "m"))
    with pytest.raises(ValueError, match="PHASE8"):
        load_active("overall", str(tmp_path / "m"))
    assert not (tmp_path / "m").exists()


# ----------------------------------------------------------------------------- scoring

def test_scoring_a_file(program, tmp_path):
    folder, _meta, _learner, _messages = program
    out = tmp_path / "scores.csv"
    result = score("overall", TO_SCORE, out_csv=str(out), models_dir=folder)
    summary, rows = result["summary"], result["rows"]
    assert summary["rows"] == 2182 == sum(summary["bands"].values()) and len(rows) == 1000
    assert [row["score"] for row in rows] == sorted((row["score"] for row in rows), reverse=True)
    assert all((row["score"] >= round(summary["threshold"], 4)) == (row["band"] == "high") for row in rows)
    assert all(1 <= len(row["reasons"]) <= 4 for row in rows if row["band"] != "low")
    assert all(len({reason["text"] for reason in row["reasons"]}) == len(row["reasons"]) for row in rows)
    assert summary["new_kinds"] >= len(result["new_rows"]) > 0 and all(row["new_kind"] and "unusual" in row["seen_by"] and row["band"] == "medium" for row in result["new_rows"])
    truth = pd.read_csv(os.path.join(DEMO, "invoices_to_score_answer_key.csv")).set_index("Row")["Irregular"]
    assert sum(truth[row["row"]] for row in rows[:50]) >= 20
    agree = {n: np.mean([truth[row["row"]] for row in rows if len(row["seen_by"]) == n]) for n in (0, 3)}
    assert agree[3] > 5 * max(agree[0], 0.01)                                                      # agreement means something
    with open(out, encoding="utf-8-sig") as handle:
        table = list(csv.reader(handle))
    assert len(table) == 2183 and table[0][7] == "Overall risk (probability)" and sum(line[10] == "yes" for line in table[1:]) == summary["new_kinds"]
    clean = [{**row, "vendor": "", "item": ""} for row in rows + result["new_rows"]]
    text = (json.dumps({**result, "rows": clean, "new_rows": [], "summary": {**summary, "top_vendors": []}}) + " ".join(table[0])).lower()
    assert not [name for name in METHOD_NAMES if name.lower() in text]


def test_a_problem_nobody_labelled_is_not_lost(program, tmp_path):
    """Tax three times too high: in no training example, so the combined probability stays low - but the line is listed."""
    folder, _meta, _learner, _messages = program
    changed = pd.read_csv(TO_SCORE["path"])
    changed.loc[700, "Tax"] = round(changed.loc[700, "Tax"] * 3, 2)
    path = tmp_path / "tax.csv"
    changed.to_csv(path, index=False)
    result = score("overall", {"path": str(path), "name": "tax.csv"}, models_dir=folder)
    row = next(row for row in result["rows"] + result["new_rows"] if row["row"] == 702)
    assert row["band"] in ("medium", "high") and any("tax rate differs" in reason["text"] for reason in row["reasons"])


def test_files_with_missing_columns_and_a_changed_engine(program, tmp_path):
    folder, meta, _learner, _messages = program
    partial, tiny = tmp_path / "partial.csv", tmp_path / "tiny.csv"
    source = pd.read_csv(TO_SCORE["path"]).head(400)
    source.drop(columns=["Due Date", "Tax"]).to_csv(partial, index=False)
    source[["Vendor", "Amount"]].to_csv(tiny, index=False)
    notes = " ".join(score("overall", {"path": str(partial), "name": "partial.csv"}, models_dir=folder)["notes"])
    assert "Days until due" in notes and "Unusual tax rate" in notes and "Rush payment" in notes
    with pytest.raises(ValueError, match="missing most"):
        score("overall", {"path": str(tiny), "name": "tiny.csv"}, models_dir=folder)
    copy = tmp_path / "copy"
    shutil.copytree(folder, copy)
    engine = copy / "overall" / meta["run"] / ENGINE_FILE
    engine.write_bytes(engine.read_bytes() + b"x")
    with pytest.raises(ValueError, match="fingerprint"):
        score("overall", TO_SCORE, models_dir=str(copy))
    with pytest.raises(ValueError, match="only score"):
        run({"action": "train", "task": "overall"})


# ----------------------------------------------------------------------------- the Analyze data page

def test_analyze_page_uses_the_overall_engine_for_invoice_files(program, monkeypatch, tmp_path):
    from app.anomaly import anomaly_engine
    folder, _meta, _learner, _messages = program
    monkeypatch.setattr(registry, "MODELS_DIR", folder)
    monkeypatch.setattr(anomaly_engine, "detect_ml_anomalies", lambda *_args, **_kwargs: pytest.fail("the Phase 1 forest was fitted"))
    result = pipeline.analyze_file(TO_SCORE["path"], TO_SCORE["name"])
    summary = result["anomalies"]["summary"]
    risky = [item for item in result["anomalies"]["findings"] if "overall_risk" in item["detection_methods"]]
    assert result["anomalies"]["status"] == "completed" and summary["ml_status"] == "completed" and summary["ml_evidence"] == len(risky) > 20
    assert all(item["source_row"] == item["row_index"] + 2 and item["severity"] in ("high", "medium") for item in risky)
    assert any("Overall risk" in evidence["message"] for item in risky for evidence in item["evidence"])


def test_other_files_keep_the_simple_screening(program, tmp_path):
    folder, _meta, _learner, _messages = program
    people = tmp_path / "people.csv"
    pd.DataFrame({"Name": [f"P{i}" for i in range(80)], "Age": range(80)}).to_csv(people, index=False)
    assert screen_lines({"path": str(people), "name": "people.csv"}, folder) is None                # not invoices
    assert screen_lines(TO_SCORE, str(tmp_path / "empty")) is None                                    # not trained yet
