"""
common.py - settings and small helpers shared by the Phase 6, 7 and 8 machine-learning modules.

The settings live in config.json, which Node also reads (backend/config/risk.js), so the screen,
the API and Python always agree on the tasks, models and options.
"""
import json
import os
import re

import numpy as np
import pandas as pd

_CONFIG_PATH = os.path.join(os.path.dirname(__file__), "config.json")
with open(_CONFIG_PATH, encoding="utf-8") as _handle:
    CONFIG = json.load(_handle)

ML_VERSION = CONFIG["version"]
TASKS = {task["key"]: task for task in CONFIG["tasks"]}
MODELS = {model["key"]: model for model in CONFIG["models"]}
PROFILES = CONFIG["profiles"]
PATTERN_PROFILES = CONFIG["pattern_profiles"]
HYBRID_PROFILES = CONFIG["hybrid_profiles"]
DEFAULTS = CONFIG["defaults"]
LIMITS = CONFIG["limits"]
APPROVAL_LIMITS = CONFIG["approval_limits"]
QUALITY = CONFIG["quality"]

# Trained engines live here (one folder per task). The backend tests point it elsewhere.
MODELS_DIR = os.environ.get("AUDITLENS_MODELS_DIR") or os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(
    os.path.abspath(__file__)))), "models")

POSITIVE_WORDS = {"1", "1.0", "yes", "y", "true", "t", "irregular", "fraud", "fraudulent", "anomaly", "anomalous",
                  "suspicious", "flagged", "flag", "bad", "risky", "high risk", "confirmed", "positive", "issue"}
NEGATIVE_WORDS = {"0", "0.0", "no", "n", "false", "f", "normal", "ok", "okay", "clean", "genuine", "legit",
                  "legitimate", "good", "negative", "low risk", "dismissed", "not fraud", "none"}
LABEL_NAME = re.compile(r"(label|target|class|fraud|irregular|anomal|suspicious|flag|is_|risk|outcome|confirmed)", re.I)
BLANKS = {"", "na", "n/a", "nan", "null", "none", "-", "--", "?"}


def task_or_error(task):
    if task not in TASKS:
        raise ValueError(f'Unknown task "{task}". Use one of: {", ".join(TASKS)}.')
    return TASKS[task]


def training_options(task, profile="thorough", **overrides):
    """Defaults + the chosen profile + any overrides from the command line. Raises ValueError for bad values."""
    if task == "pattern":
        raise ValueError("The unusual-pattern engine is trained with train_autoencoder.py (see PHASE7.md).")
    if task == "overall":
        raise ValueError("The overall risk engine is trained with train_hybrid.py (see PHASE8.md).")
    if profile not in PROFILES:
        raise ValueError(f'Unknown profile "{profile}". Use one of: {", ".join(PROFILES)}.')
    options = {**DEFAULTS, **{key: value for key, value in overrides.items() if value is not None}, "profile": profile}
    unknown = set(options) - set(DEFAULTS) - {"profile", "models"}
    if unknown:
        raise ValueError(f'Unknown option(s): {", ".join(sorted(unknown))}.')
    if not 0.1 <= float(options["test_share"]) <= 0.4:
        raise ValueError("The test share must be between 0.1 and 0.4.")
    if options["split"] not in ("time", "random"):
        raise ValueError('The split must be "time" or "random".')
    if options["threshold_strategy"] not in ("f1", "recall"):
        raise ValueError('The threshold strategy must be "f1" or "recall".')
    if not 0.5 <= float(options["recall_target"]) <= 0.99:
        raise ValueError("The recall target must be between 0.5 and 0.99.")
    if options["period"] not in ("quarter", "month"):
        raise ValueError('The vendor period must be "quarter" or "month".')
    if not 1 <= int(options["min_vendor_lines"]) <= 50:
        raise ValueError("The minimum lines per vendor-period must be between 1 and 50.")
    allowed = TASKS[task]["models"]
    models = options.get("models") or list(allowed)
    if any(model not in allowed for model in models) or not any(MODELS[model]["supervised"] for model in models):
        raise ValueError(f'Choose models from {", ".join(allowed)}, including at least one supervised model.')
    options["models"] = [model for model in allowed if model in models]
    options["seed"] = int(options["seed"])
    options["min_vendor_lines"] = int(options["min_vendor_lines"])
    options.update({key: PROFILES[profile][key] for key in ("cv_folds", "cv_repeats", "forest_trees", "boost_rounds_max")})
    options["candidates"] = PROFILES[profile]["candidates"]
    if task == "transaction":
        options.pop("period")
        options.pop("min_vendor_lines")
    return options


def quality_of(roc_auc):
    for level in QUALITY:
        if (roc_auc or 0) >= level["min_roc_auc"]:
            return {"grade": level["grade"], "text": level["text"]}
    return {"grade": QUALITY[-1]["grade"], "text": QUALITY[-1]["text"]}


def pattern_quality_of(pr_auc):
    """Stricter scale for the unusual-pattern engine: it never saw a problem, so ranking quality (PR-AUC) decides."""
    level = next(level for level in CONFIG["pattern_quality"] if (pr_auc or 0) >= level["min_pr_auc"])
    return {"grade": level["grade"], "text": level["text"]}


def label_text(value):
    if value is None:
        return None
    try:
        if pd.isna(value):
            return None
    except (TypeError, ValueError):
        pass
    if isinstance(value, float) and value.is_integer():
        value = int(value)
    text = re.sub(r"\s+", " ", str(value)).strip()
    return None if text.lower() in BLANKS else text


def guess_positive(values):
    """values = distinct label texts. The 'irregular' one: a known positive word, else the rarer value."""
    for value in values:
        if value.lower() in POSITIVE_WORDS:
            return value
    others = [value for value in values if value.lower() not in NEGATIVE_WORDS]
    return others[0] if len(others) == 1 else None


def label_candidates(raw, exclude=()):
    """Columns that look like a yes/no label: exactly two distinct values."""
    candidates = []
    for column in raw.columns:
        if column in exclude:
            continue
        texts = pd.Series([text for text in (label_text(value) for value in raw[column]) if text is not None], dtype=object)
        counts = texts.value_counts()
        if len(counts) != 2 or len(texts) < 10:
            continue
        values = [{"value": str(value), "count": int(count)} for value, count in counts.items()]
        positive = guess_positive([item["value"] for item in values])
        score = (2 if LABEL_NAME.search(str(column)) else 0) + (1 if positive else 0) \
            + (1 if all(item["value"].lower() in POSITIVE_WORDS | NEGATIVE_WORDS for item in values) else 0)
        candidates.append({"column": str(column), "values": values, "positive": positive,
                           "filled": int(len(texts)), "blank": int(len(raw) - len(texts)), "score": score})
    return sorted(candidates, key=lambda item: -item["score"])


def binary_labels(series, positive):
    """1 for the positive value, 0 for the other value, NaN for blanks. Raises for a third value."""
    texts = [label_text(value) for value in series]          # plain list: blanks stay None (not "" or NA)
    values = sorted({text for text in texts if text is not None})
    if positive not in values:
        raise ValueError(f'The label column has no value "{positive}". Its values are: {", ".join(values[:6]) or "none"}.')
    if len(values) != 2:
        raise ValueError(f"The label column must have exactly two values (e.g. 1/0 or Yes/No); it has {len(values)}: "
                         f"{', '.join(values[:6])}.")
    return pd.Series([np.nan if text is None else (1.0 if text == positive else 0.0) for text in texts],
                     index=series.index, dtype=float)


def money(value, digits=2):
    if value is None or (isinstance(value, float) and not np.isfinite(value)):
        return None
    return round(float(value), digits)


def pct(value, digits=1):
    return None if value is None else round(100.0 * float(value), digits)
