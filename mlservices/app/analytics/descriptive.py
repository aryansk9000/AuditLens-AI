"""
descriptive.py - descriptive statistics (Phase 4).

Numbers    count, sum, mean, median, mode, standard deviation, variance, min/max, range,
           quartiles + IQR, 5th/95th percentiles, skewness, kurtosis, coefficient of variation,
           outliers (IQR rule and z-score), and a normality test (SciPy)
Categories distinct values, most common value and its share, entropy (how evenly spread)
Dates      first/last date, span in days, future dates, busiest weekday
Pairs      Pearson and Spearman correlation between numeric columns, with p-values

Identifier columns (invoice numbers, IDs) are skipped: the average of invoice numbers means nothing.
"""
import warnings
from datetime import datetime

import numpy as np
import pandas as pd
from scipy import stats

from app.analytics.common import pct, rnd, to_py

MAX_CORRELATION_COLUMNS = 15


def _shape(skewness):
    if skewness is None:
        return "not enough data"
    if skewness > 1:
        return "strongly right-skewed (a few very large values)"
    if skewness > 0.5:
        return "moderately right-skewed"
    if skewness < -1:
        return "strongly left-skewed (a few very small values)"
    if skewness < -0.5:
        return "moderately left-skewed"
    return "roughly symmetric"


def _normality(values):
    """Shapiro-Wilk for small samples, D'Agostino-Pearson for larger ones. p > 0.05 = looks normal."""
    if values.size < 8 or np.ptp(values) == 0:
        return None
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        if values.size <= 5000:
            test, (statistic, p_value) = "Shapiro-Wilk", stats.shapiro(values)
        else:
            test, (statistic, p_value) = "D'Agostino-Pearson", stats.normaltest(values)
    return {"test": test, "statistic": rnd(statistic), "p_value": rnd(p_value, 6), "normal": bool(p_value > 0.05)}


def numeric_summary(series):
    values = series.dropna().to_numpy(dtype=float)
    n = values.size
    if n == 0:
        return None
    q1, median, q3 = np.percentile(values, [25, 50, 75])
    iqr = q3 - q1
    mean = values.mean()
    std = values.std(ddof=1) if n > 1 else 0.0
    lower, upper = q1 - 1.5 * iqr, q3 + 1.5 * iqr
    iqr_outliers = int(((values < lower) | (values > upper)).sum()) if iqr > 0 else 0
    z_outliers = int((np.abs((values - mean) / std) > 3).sum()) if std > 0 else 0
    skewness = float(stats.skew(values, bias=False)) if n > 2 and std > 0 else None
    kurtosis = float(stats.kurtosis(values, bias=False)) if n > 3 and std > 0 else None
    mode = pd.Series(values).mode()
    return {
        "count": int(n), "sum": rnd(values.sum()), "mean": rnd(mean), "median": rnd(median),
        "mode": rnd(mode.iloc[0]) if len(mode) and len(mode) < n else None,
        "std": rnd(std), "variance": rnd(std ** 2), "min": rnd(values.min()), "max": rnd(values.max()),
        "range": rnd(values.max() - values.min()), "q1": rnd(q1), "q3": rnd(q3), "iqr": rnd(iqr),
        "p5": rnd(np.percentile(values, 5)), "p95": rnd(np.percentile(values, 95)),
        "skewness": rnd(skewness), "kurtosis": rnd(kurtosis), "shape": _shape(skewness),
        "cv_pct": rnd(100 * std / abs(mean), 2) if mean else None,
        "zeros": int((values == 0).sum()), "negatives": int((values < 0).sum()),
        "outliers_iqr": iqr_outliers, "outliers_z": z_outliers,
        "iqr_bounds": [rnd(lower), rnd(upper)] if iqr > 0 else None,
        "normality": _normality(values),
    }


def category_summary(series):
    values = series.dropna().astype(str)
    if values.empty:
        return None
    counts = values.value_counts()
    probabilities = counts.to_numpy() / counts.sum()
    entropy = float(stats.entropy(probabilities, base=2))
    max_entropy = np.log2(len(counts)) if len(counts) > 1 else 0
    return {
        "count": int(len(values)), "unique": int(len(counts)), "top": to_py(counts.index[0]),
        "top_count": int(counts.iloc[0]), "top_pct": pct(counts.iloc[0], len(values)),
        "entropy": rnd(entropy, 3), "evenness": rnd(entropy / max_entropy, 3) if max_entropy else None,
    }


def date_summary(series, today=None):
    dates = series.dropna()
    if dates.empty:
        return None
    today = pd.Timestamp(today or datetime.now().date())
    weekdays = dates.dt.day_name().value_counts()
    return {
        "count": int(len(dates)), "min": to_py(dates.min()), "max": to_py(dates.max()),
        "span_days": int((dates.max() - dates.min()).days),
        "future": int((dates > today + pd.Timedelta(days=1)).sum()),
        "busiest_weekday": weekdays.index[0] if len(weekdays) else None,
        "weekend_pct": pct(dates.dt.day_of_week.isin([5, 6]).sum(), len(dates)),
    }


def _strength(r):
    size = abs(r)
    word = "very strong" if size >= 0.8 else "strong" if size >= 0.6 else "moderate" if size >= 0.4 else "weak" if size >= 0.2 else "no clear"
    direction = "positive" if r > 0 else "negative"
    return f"{word} {direction}" if word != "no clear" else "no clear relationship"


def correlations(typed_df, numeric_columns):
    columns = [name for name in numeric_columns if typed_df[name].notna().sum() >= 3 and typed_df[name].nunique() > 1]
    columns = columns[:MAX_CORRELATION_COLUMNS]
    if len(columns) < 2:
        return {"columns": columns, "pearson": [], "spearman": [], "pairs": []}
    frame = typed_df[columns].astype(float)
    pearson = frame.corr(method="pearson")
    spearman = frame.corr(method="spearman")
    pairs = []
    for i, first in enumerate(columns):
        for second in columns[i + 1:]:
            both = frame[[first, second]].dropna()
            if len(both) < 3 or both[first].nunique() < 2 or both[second].nunique() < 2:
                continue
            r, p_value = stats.pearsonr(both[first], both[second])
            rho = spearman.at[first, second]
            pairs.append({"a": first, "b": second, "pearson": rnd(r), "spearman": rnd(rho), "p_value": rnd(p_value, 6),
                          "n": int(len(both)), "significant": bool(p_value < 0.05), "strength": _strength(r)})
    pairs.sort(key=lambda pair: -abs(pair["pearson"] or 0))
    as_matrix = lambda matrix: [[rnd(matrix.at[a, b], 3) for b in columns] for a in columns]
    return {"columns": columns, "pearson": as_matrix(pearson), "spearman": as_matrix(spearman), "pairs": pairs[:20]}


def describe(typed_df, schema, today=None):
    numeric, categorical, temporal = {}, {}, {}
    for column in schema:
        name, kind = column["name"], column["kind"]
        if kind == "numeric":
            summary = numeric_summary(typed_df[name])
            if summary:
                numeric[name] = summary
        elif kind in {"categorical", "boolean"} or column["detected_type"] in {"text", "identifier", "email", "phone", "url"}:
            summary = category_summary(typed_df[name])
            if summary:
                categorical[name] = summary
        elif kind == "temporal":
            summary = date_summary(typed_df[name], today)
            if summary:
                temporal[name] = summary
    return {"numeric": numeric, "categorical": categorical, "dates": temporal,
            "correlation": correlations(typed_df, list(numeric))}
