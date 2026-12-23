"""
explain.py - why did a row get its risk score? (per-row explanations)

  a single XGBoost engine        : exact SHAP values computed by XGBoost itself (TreeSHAP, pred_contribs=True).
  a single Logistic Regression   : coefficient × standardised value - the model's own linear contributions.
  an ensemble / Random Forest    : "what if this feature were typical?" - the drop in the engine's score when
                                   one feature is replaced by its training median (model-agnostic occlusion).

Only features that RAISED the score AND are unusual in context become reasons, strongest first (one per topic:
"quantity" and "quantity vs usual" are one reason). The website shows the reasons in
plain business language (features.reason_text) and never the method or model behind them.
"""
import numpy as np
import xgboost as xgb

from app.ml.features import REASON_TOPICS, feature_label, reason_text, unremarkable


def shap_values(estimator, X, features):
    matrix = xgb.DMatrix(X, feature_names=features, missing=np.nan)
    return estimator.get_booster().predict(matrix, pred_contribs=True)[:, :-1]


def contributions(engine, X, features, medians):
    if engine.kind == "xgboost":
        return shap_values(engine.members[0][1], X, features), "SHAP values (log-odds)"
    if engine.kind == "logistic_regression":
        steps = dict(engine.members[0][1].steps)
        z = steps["scale"].transform(steps["impute"].transform(X))
        return z * steps["model"].coef_[0], "coefficient × standardised value (log-odds)"
    typical = np.array([medians.get(feature, np.nan) for feature in features], dtype=float)
    base = engine.raw(X)
    result = np.zeros_like(X, dtype=float)
    for j in range(X.shape[1]):
        changed = X.copy()
        changed[:, j] = typical[j]
        result[:, j] = base - engine.raw(changed)
    return result, "score change when the feature is set to its typical value"


def reasons(contrib_row, value_row, features, top=3):
    order = np.argsort(-contrib_row)
    strongest = float(contrib_row[order[0]]) if len(order) else 0.0
    row = {feature: (None if value is None else float(value)) for feature, value in zip(features, value_row)}
    items, topics = [], set()
    for j in order:
        # Stop at features that barely moved the score (under 5 % of the strongest reason).
        if len(items) == top or contrib_row[j] <= 1e-6 or contrib_row[j] < 0.05 * strongest:
            break
        topic = REASON_TOPICS.get(features[j], features[j])
        if topic in topics or unremarkable(features[j], row[features[j]], row):                 # e.g. "quantity" and "quantity vs usual" say the same thing
            continue
        topics.add(topic)
        value = row[features[j]]
        value = None if value is None or np.isnan(value) else value
        items.append({"feature": features[j], "label": feature_label("", features[j]),
                      "value": None if value is None else round(value, 4), "text": reason_text(features[j], value, row)})
    return items
