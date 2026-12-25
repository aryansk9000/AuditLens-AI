"""
hybrid.py - the "Overall risk" engine as the website runs it (Phase 8). Nothing is trained here.

Four kinds of evidence are combined into one probability per invoice line:
  known   : supervised models that learnt from audited examples of problems (the Phase 6 method)
  unusual : the autoencoder that learnt only what normal lines look like (the Phase 7 method)
  rules   : fixed audit rules (rules.py)
  vendor  : how the vendor behaved in its previous quarter (the Phase 6 vendor method)

How they are combined (stacking): every detector's score is put on a comparable scale, multiplied by a learnt
weight and added up; the logistic function turns the sum into a probability:
    p = sigmoid(intercept + w1 * z1 + w2 * z2 + ...)       with every w >= 0
The weights are never negative, so more evidence can only raise the risk. They are learnt in
hybrid_training.py from scores the detectors gave to months they had NOT learnt from.

Two extra answers matter for people:
  seen_by  : which kinds of evidence point at the line (agreement makes an alert more trustworthy)
  new_kind : the line is unusual although it resembles no known problem - the combined probability cannot know
             such cases, because it learnt from known ones. So they get their own list and are at least "medium".
"""
import csv
import hashlib
import os
import time

import numpy as np
import pandas as pd

from app.ml.common import LIMITS, ML_VERSION, TASKS
from app.ml.data import load_lines
from app.ml.explain import contributions, reasons, shap_values
from app.ml.features import REASON_TOPICS, feature_label, transaction_features, vendor_table
from app.ml.novelty import ALERT_SCORE
from app.ml.patterns import COMBINATION, _line, explain, pattern_features
from app.ml.registry import load_active
from app.ml.rules import RULES, check_rules, rule_reasons, rule_scores, severe
from app.ml.training import score_of

TASK = "overall"
SUPERVISED = ["logistic_regression", "random_forest", "xgboost"]
SOURCES = {"known": "Known problems", "unusual": "Unusual patterns", "rules": "Audit rules", "vendor": "Vendor history"}
SOURCE_OF = {**{key: "known" for key in SUPERVISED}, "autoencoder": "unusual", "isolation_forest": "unusual", "rules": "rules", "vendor": "vendor"}
RULE_LEVEL = 0.35                # one medium rule is enough to say "the audit rules point at this line"
VENDOR_MEMORY = 4                # a vendor's behaviour counts for up to 4 quarters
MAX_REASONS = 4
MAX_NEW = 100
RULE_TOPICS = {"exact_copy": {"dup_invoice_amount", "dup_vendor_amount"}, "possible_duplicate": {"dup_vendor_amount"}, "split_invoice": {"limit"},
               "price_above_usual": {"price"}, "quantity_above_usual": {"qty"}, "weekend_round": {"weekend", "round"},
               "tax_rate": {"tax_rate_dev"}, "due_before_invoice": {"days_to_due"}, "rush_payment": {"days_to_due"}}


# ----------------------------------------------------------------------------- putting scores on one scale

def _logit(p):
    p = np.clip(np.asarray(p, dtype=float), 1e-4, 1 - 1e-4)
    return np.log(p / (1 - p))


def to_inputs(signals, inputs):
    """signals: one raw score per detector and line. Probabilities -> log-odds; the autoencoder's ratio -> log(1 + ratio)."""
    columns = []
    for key in inputs:
        values = np.asarray(signals[key], dtype=float)
        columns.append(_logit(values) if key in SUPERVISED or key == "vendor" else np.log1p(np.maximum(values, 0)) if key == "autoencoder" else values)
    return np.column_stack(columns)


class Combiner:
    """The learnt weights: p = sigmoid(intercept + weights · (inputs - mean) / sd)."""

    def __init__(self, inputs, mean, sd, weights, intercept):
        self.inputs, self.intercept = list(inputs), float(intercept)
        self.mean, self.sd, self.weights = (np.asarray(item, dtype=float) for item in (mean, sd, weights))

    def parts(self, signals):
        """What each detector adds to the log-odds (a missing score counts as average: 0)."""
        z = (to_inputs(signals, self.inputs) - self.mean) / self.sd
        return np.where(np.isnan(z), 0.0, z) * self.weights

    def predict(self, signals):
        return 1 / (1 + np.exp(-(self.intercept + self.parts(signals).sum(axis=1))))


# ----------------------------------------------------------------------------- vendor history

def vendor_id(key):
    """Vendors are remembered by a fingerprint, so the engine file holds no vendor names."""
    return hashlib.sha256(str(key).encode("utf-8")).hexdigest()[:20]


def quarters(frame):
    """Quarter number per line (NaN without a date)."""
    ordinal = pd.Series(np.nan, index=frame.index)
    dated = frame["date"].notna()
    if dated.any():
        ordinal[dated] = frame.loc[dated, "date"].dt.to_period("Q").map(lambda period: period.ordinal).astype(float)
    return ordinal.values


def vendor_periods(frame, min_lines, with_label=False):
    """The Phase 6 table with one row per vendor and quarter, or None when the file has no dates."""
    dated = frame[frame["date"].notna()]
    if dated.empty:
        return None
    table, _available, _unavailable = vendor_table(dated.reset_index(drop=True), "quarter", min_lines, with_label=with_label)
    return None if table.empty else table.assign(ordinal=table["period"].map(lambda period: period.ordinal))


def link_vendors(frame, table):
    """For each line: the row of its vendor's latest EARLIER quarter in the table (-1 = none). Never the line's own quarter."""
    links = np.full(len(frame), -1)
    if table is None:
        return links
    known = {}
    for row, (vendor, ordinal) in enumerate(zip(table["vendor_key"], table["ordinal"])):
        known.setdefault(vendor, []).append((ordinal, row))
    found = {}
    for i, (vendor, quarter) in enumerate(zip(frame["vendor_key"], quarters(frame))):
        if np.isnan(quarter):
            continue
        key = (vendor, quarter)
        if key not in found:
            earlier = [item for item in known.get(vendor, []) if quarter - VENDOR_MEMORY <= item[0] < quarter]
            found[key] = max(earlier)[1] if earlier else -1
        links[i] = found[key]
    return links


class VendorHistory:
    """The vendor models plus what they said about each vendor's latest quarter in the training history."""

    def __init__(self, members, weights, features, min_lines):
        self.members, self.weights, self.features, self.min_lines = members, weights, features, min_lines
        self.remembered = {}                                      # vendor fingerprint -> (quarter number, risk)

    def predict(self, table):
        X = table.reindex(columns=self.features).astype(float).values
        return sum(weight * score_of(member, X) for member, weight in zip(self.members, self.weights))

    def remember(self, table):
        latest = table.assign(_risk=self.predict(table)).sort_values("ordinal").groupby("vendor_key").tail(1)
        self.remembered = {vendor_id(vendor): (int(ordinal), float(risk)) for vendor, ordinal, risk in zip(latest["vendor_key"], latest["ordinal"], latest["_risk"])}

    def risk(self, frame):
        """Per line: the vendor's risk after its previous quarter; NaN when nothing is known about the vendor."""
        table = vendor_periods(frame, self.min_lines)
        links, result = link_vendors(frame, table), np.full(len(frame), np.nan)
        if (links >= 0).any():
            result[links >= 0] = self.predict(table)[links[links >= 0]]
        cache = {}
        for i, (vendor, quarter) in enumerate(zip(frame["vendor_key"], quarters(frame))):
            if links[i] < 0 and not np.isnan(quarter):
                if vendor not in cache:
                    cache[vendor] = self.remembered.get(vendor_id(vendor))
                if cache[vendor] and quarter - VENDOR_MEMORY <= cache[vendor][0] < quarter:
                    result[i] = cache[vendor][1]
        return result


# ----------------------------------------------------------------------------- the engine

def line_tables(frame, features=None, pattern_keys=None):
    """Everything the detectors need about the lines of one file."""
    X, available, _unavailable = transaction_features(frame)
    P, pattern_available, _missing = pattern_features(frame)
    hits, checked = check_rules(frame, X)
    return {"frame": frame, "X": X.reindex(columns=features or available), "P": P[pattern_keys or pattern_available],
            "available": available, "hits": hits, "checked": checked}


class HybridEngine:
    kind = "hybrid"

    def __init__(self, members, pattern, vendor, combiner, features, pattern_keys, medians, threshold, known_level):
        self.members = members                # {model key: [fitted estimators, averaged]}
        self.pattern = pattern                # NoveltyEngine (its score is 0.5 at the alert level)
        self.vendor = vendor                  # VendorHistory or None
        self.combiner = combiner
        self.features, self.pattern_keys, self.medians = features, pattern_keys, medians
        self.threshold, self.known_level = float(threshold), float(known_level)

    def signals(self, tables):
        X, P = tables["X"].values.astype(float), tables["P"].values.astype(float)
        found = {key: np.mean([score_of(estimator, X) for estimator in estimators], axis=0) for key, estimators in self.members.items()}
        found["autoencoder"] = self.pattern.ratios(P)
        found["rules"] = rule_scores(tables["hits"])
        found["vendor"] = self.vendor.risk(tables["frame"]) if self.vendor else np.full(len(X), np.nan)
        return found

    def known(self, signals):
        return np.mean([signals[key] for key in SUPERVISED if key in self.members], axis=0)

    def assess(self, tables):
        """The verdict on every line, as arrays."""
        signals = self.signals(tables)
        score, known, unusual = self.combiner.predict(signals), self.known(signals), self.pattern.to_score(signals["autoencoder"])
        return {"signals": signals, "score": score, "known": known, "unusual": unusual,
                **verdict(score, known, unusual, signals["rules"], severe(tables["hits"]), self.threshold, self.known_level)}

    def why(self, tables, found, rows):
        """Reasons for the given rows: broken rules first, then known problems, then unusual values; one per topic."""
        X, P = tables["X"].values.astype(float)[rows], tables["P"].values.astype(float)[rows]
        known_parts = self._known_contributions(X)
        unusual_parts = explain(self.pattern, P, self.pattern_keys, found["unusual"][rows])
        values = tables["X"].iloc[rows].to_dict("records")
        hits = tables["hits"].iloc[rows].to_dict("records")
        result = []
        for n, i in enumerate(rows):
            items, topics = rule_reasons(hits[n], values[n]), set()
            for item in items:
                topics |= RULE_TOPICS.get(item["feature"], set())
            more = []
            if found["bands"][i] != "low":
                if "known" in found["seen_by"][i] or found["score"][i] >= self.threshold / 2:
                    more += [{**item, "source": "known"} for item in reasons(known_parts[n], X[n], self.features)]
                more += [{**item, "source": "unusual"} for item in unusual_parts[n]]
            for item in more:
                topic = REASON_TOPICS.get(item["feature"], item["feature"])
                if topic not in topics:
                    topics.add(topic)
                    items.append(item)
            if not items and found["bands"][i] != "low":
                items = [{**COMBINATION, "source": "known"}]
            result.append(items[:MAX_REASONS])
        return result

    def _known_contributions(self, X):
        boosted = [estimator for estimator in self.members.get("xgboost", []) if hasattr(estimator, "get_booster")]
        if boosted:
            return np.mean([shap_values(estimator, X, self.features) for estimator in boosted], axis=0)

        class Known:                                              # any other model: "what if this value were typical?"
            kind = "known"
            raw = staticmethod(lambda rows: np.mean([score_of(e, rows) for key in SUPERVISED for e in self.members.get(key, [])], axis=0))
        return contributions(Known, X, self.features, self.medians)[0]


def verdict(score, known, unusual, rules, severe_rule, threshold, known_level):
    """Bands, who points at the line, and the new-kind flag."""
    by = {"known": known >= known_level, "unusual": unusual >= ALERT_SCORE, "rules": rules >= RULE_LEVEL - 1e-9}
    high = score >= threshold
    new_kind = by["unusual"] & (known < known_level / 2) & ~high
    medium = (score >= threshold / 2) | new_kind | severe_rule
    seen_by = [[source for source in by if by[source][i]] for i in range(len(score))]
    return {"bands": np.where(high, "high", np.where(medium, "medium", "low")), "new_kind": new_kind, "seen_by": seen_by}


# ----------------------------------------------------------------------------- scoring (website backend)

def score_overall(file, out_csv=None, models_dir=None, limit=None):
    from app.ml.engine import transaction_summary

    started = time.time()
    bundle, info = load_active(TASK, models_dir)
    engine = bundle["engine"]
    frame, meta = load_lines(file, TASK, None)
    notes = list(meta["notes"])
    tables = line_tables(frame, engine.features, engine.pattern_keys)
    missing = [key for key in engine.features if key not in tables["available"]]
    if len(missing) > len(engine.features) / 2:
        raise ValueError("This file is missing most of the columns the engine learnt from (e.g. dates, unit prices, items).")
    if missing:
        notes.append(f"this file cannot provide {', '.join(feature_label(TASK, key) for key in missing)}; typical values were used, "
                     "so these scores are a little less reliable")
    skipped = [RULES[key]["label"] for key in RULES if key not in tables["checked"]]
    if skipped:
        notes.append(f"audit rules that need other columns were skipped: {', '.join(skipped)}")
    found = engine.assess(tables)
    score, bands = found["score"], found["bands"]
    order = np.argsort(-score, kind="stable")
    listed = order[:limit or LIMITS["max_listed"]]
    fresh = np.where(found["new_kind"])[0]
    fresh = fresh[np.argsort(-found["unusual"][fresh], kind="stable")][:MAX_NEW]
    explained = np.unique(np.concatenate([listed, fresh]))
    why = dict(zip(explained.tolist(), engine.why(tables, found, explained))) if len(explained) else {}
    rank = np.empty(len(order), dtype=int)
    rank[order] = np.arange(1, len(order) + 1)
    broken = tables["hits"].sum(axis=1).values

    def row(i):
        return {"rank": int(rank[i]), "score": round(float(score[i]), 4), "band": str(bands[i]), "seen_by": found["seen_by"][i],
                "known": round(float(found["known"][i]), 4), "unusual": round(float(found["unusual"][i]), 4), "rules": int(broken[i]),
                "new_kind": bool(found["new_kind"][i]), "reasons": why[i], **_line(frame.iloc[i])}

    agreement = np.array([len(item) for item in found["seen_by"]])
    summary = {"rows": int(len(frame)), "threshold": engine.threshold, "bands": {band: int((bands == band).sum()) for band in ("high", "medium", "low")},
               "mean_score": float(np.mean(score)), "expected_irregular": round(float(np.sum(score)), 1),
               "histogram": np.histogram(np.clip(score, 0, 1), bins=10, range=(0, 1))[0].tolist(), "listed": len(listed),
               "agreement": {str(n): int((agreement == n).sum()) for n in (3, 2, 1)}, "new_kinds": int(found["new_kind"].sum()),
               "rules": sorted([{"key": key, "label": RULES[key]["label"], "severity": RULES[key]["severity"], "lines": int(tables["hits"][key].sum())}
                                for key in tables["checked"] if tables["hits"][key].any()], key=lambda item: -item["lines"]),
               **transaction_summary(frame, score, bands)}
    if out_csv:
        _write_csv(out_csv, frame, found, broken, order, why)
    trained = info["metadata"]
    return {"ok": True, "ml_version": ML_VERSION, "task": TASK, "task_label": TASKS[TASK]["label"],
            "engine": {"trained_at": trained["trained_at"], "quality": trained["quality"], "threshold": engine.threshold},
            "file": {key: meta[key] for key in ("name", "rows", "rows_used")}, "summary": summary, "rows": [row(i) for i in listed.tolist()],
            "new_rows": [row(i) for i in fresh.tolist()], "notes": notes, "timing_ms": int((time.time() - started) * 1000)}


def _write_csv(path, frame, found, broken, order, why):
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    with open(path, "w", newline="", encoding="utf-8-sig") as handle:
        writer = csv.writer(handle)
        writer.writerow(["Rank", "File row", "Invoice", "Vendor", "Item", "Date", "Amount", "Overall risk (probability)", "Risk band", "Pointed out by",
                         "New kind of problem", "Unusualness (0-100)", "Audit rules broken", "Reasons"])
        for rank, i in enumerate(order.tolist(), start=1):
            line = _line(frame.iloc[i])
            writer.writerow([rank, line["row"], line["invoice"] or "", line["vendor"], line["item"] or "", line["date"] or "", line["amount"],
                             round(float(found["score"][i]), 4), found["bands"][i], ", ".join(SOURCES[key] for key in found["seen_by"][i]),
                             "yes" if found["new_kind"][i] else "", round(100 * float(found["unusual"][i]), 1), int(broken[i]),
                             "; ".join(item["text"] for item in why.get(i, []))])


# ----------------------------------------------------------------------------- the Analyze data page

def screen_lines(file, models_dir=None):
    """Risky lines for the Analyze page's findings, or None when the engine or the needed columns are missing."""
    try:
        engine = load_active(TASK, models_dir)[0]["engine"]
        frame, _meta = load_lines(file, TASK, None)
    except ValueError:
        return None
    if len(frame) < 50:                                           # too small to know what is usual for an item or a vendor
        return None
    tables = line_tables(frame, engine.features, engine.pattern_keys)
    if sum(key in tables["available"] for key in engine.features) < len(engine.features) / 2:
        return None
    found = engine.assess(tables)
    rows = np.where(found["bands"] != "low")[0]
    rows = rows[np.argsort(-found["score"][rows], kind="stable")][:LIMITS["max_listed"]]
    issues = []
    for i, items in zip(rows.tolist(), engine.why(tables, found, rows) if len(rows) else []):
        what = "; ".join(item["text"] for item in items) or "an unusual combination of otherwise ordinary values"
        score = float(found["score"][i])
        issues.append({"row_index": int(frame["row"].iloc[i]) - 2, "source_row": int(frame["row"].iloc[i]), "column": None, "value": None,
                       "issue_type": "overall_risk", "detection_method": "overall_risk", "severity": str(found["bands"][i]),
                       "confidence": round(min(max(score, 0.05), 0.99), 2),
                       "message": f"{'A new kind of unusual line' if found['new_kind'][i] else f'Overall risk {score:.0%}'}: {what}."})
    return {"status": "completed", "reason": None, "actual_rows": int(len(frame)), "features_used": [], "features_skipped": [], "model": "overall_risk", "issues": issues}
