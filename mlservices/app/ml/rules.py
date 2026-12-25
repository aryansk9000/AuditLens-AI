"""
rules.py - audit rules checked on every invoice line (Phase 8).

Rules an auditor would write down: no learning, the same answer every time. They work on ONE invoice file and
reuse the keys and checks of earlier phases (duplicates as in Phase 5, amounts and tax as in Phase 4, and the
"usual for this item / vendor" comparisons of Phase 6).

Every rule has a severity. A line's rule score combines the rules it breaks:
    score = 1 - (1 - w1)(1 - w2)...     w = weight of the severity (config.json: high 0.6, medium 0.35, low 0.15)
So one high rule gives 0.60, one high and one medium give 0.74, and nothing ever exceeds 1.
"""
import numpy as np
import pandas as pd

from app.ml.common import CONFIG

RULES = {rule["key"]: rule for rule in CONFIG["audit_rules"]}
WEIGHTS = CONFIG["rule_weights"]
DUPLICATE_DAYS = 15
MIN_PEERS = 5                     # "usual" needs at least this many lines of the item or vendor


def _peers(frame, key):
    return frame.groupby(key)["row"].transform("size").reindex(frame.index).fillna(0) if frame[key].notna().any() else pd.Series(0, index=frame.index)


def _repeated_soon(frame):
    """Another invoice number from the vendor for the same item, quantity and total within DUPLICATE_DAYS days."""
    found = pd.Series(False, index=frame.index)
    usable = frame[frame["date"].notna() & frame["invoice_key"].notna() & (frame["total"] > 0)]
    if usable.empty:
        return found
    keys = [usable["vendor_key"], usable["item_key"].fillna(""), usable["qty"].fillna(-1).round(4), usable["total"].round(2)]
    size = usable.groupby(keys)["row"].transform("size")
    for _key, group in usable[size > 1].groupby([key[size > 1] for key in keys], sort=False):
        group = group.sort_values("date", kind="stable")
        days = group["date"].diff().dt.days
        other = group["invoice_key"].ne(group["invoice_key"].shift())
        close = (days <= DUPLICATE_DAYS) & other
        close.iloc[0] = False
        found.loc[group.index] = (close | close.shift(-1, fill_value=False)).values       # both lines of the pair
    return found


def check_rules(frame, X):
    """frame from data.load_lines, X from features.transaction_features (same rows).

    Returns (hits, checked): hits = one True/False column per rule; checked = the rules this file has the columns for.
    """
    def value(key):
        return X[key] if key in X else pd.Series(np.nan, index=frame.index)

    expected = (frame["qty"] * frame["price"]).where((frame["qty"] > 0) & (frame["price"] > 0))
    repeated = X["dup_invoice_amount"] > 0 if "dup_invoice_amount" in X else pd.Series(False, index=frame.index)
    known_item, known_vendor = _peers(frame, "item_key") >= MIN_PEERS, _peers(frame, "vendor_key") >= MIN_PEERS
    has = lambda column: column in frame and frame[column].notna().any()
    # Exact copies: the invoice number must be there (a file without numbers repeats "blank").
    exact = repeated & frame["invoice_key"].notna()
    hits = {
        "exact_copy": (exact, has("invoice_key")),
        "possible_duplicate": (_repeated_soon(frame) & ~exact, has("invoice_key") and has("date")),
        "amount_mismatch": (frame["base"] > expected * 1.01 + 0.05, has("base") and has("qty") and has("price")),
        "split_invoice": (value("split_near_limit") >= 1, has("date")),
        "price_above_usual": ((value("price_vs_item") >= np.log(1.25)) & known_item, has("price") and has("item_key")),
        "quantity_above_usual": ((value("qty_vs_item") >= np.log(3)) & known_item, has("qty") and has("item_key")),
        "weekend_round": ((value("weekend") == 1) & (value("round_1000") == 1), has("date")),
        "tax_rate": ((value("tax_rate_dev") > 0.01) & known_vendor, has("tax") and has("base")),
        "due_before_invoice": (value("days_to_due") < 0, has("date") and has("due_date")),
        "rush_payment": (value("days_to_due").between(0, 2), has("date") and has("due_date")),
        "not_positive": (frame["total"] <= 0, True),
    }
    table = pd.DataFrame({key: (mask.fillna(False).astype(bool) if possible else False) for key, (mask, possible) in hits.items()}, index=frame.index)
    return table[list(RULES)], [key for key in RULES if hits[key][1]]


def rule_scores(hits):
    """0 = no rule broken; towards 1 = several serious ones."""
    kept = np.ones(len(hits))
    for key in RULES:
        kept *= np.where(hits[key].values, 1 - WEIGHTS[RULES[key]["severity"]], 1.0)
    return 1 - kept


def severe(hits):
    """Lines that break at least one high-severity rule."""
    return hits[[key for key, rule in RULES.items() if rule["severity"] == "high"]].any(axis=1).values


def rule_reasons(hit_row, values):
    """[{feature, label, value, text, source}] for the rules one line breaks, most serious first (RULES is in that order)."""
    texts = {
        "exact_copy": lambda v: f"{int(v['dup_invoice_amount'])} exact copy(ies): same invoice number and amount",
        "price_above_usual": lambda v: f"unit price is {np.exp(v['price_vs_item']):.1f}× the usual price of this item",
        "quantity_above_usual": lambda v: f"quantity is {np.exp(v['qty_vs_item']):.1f}× the usual quantity of this item",
        "split_invoice": lambda v: f"{int(v['split_near_limit'])} other just-below-limit invoice(s) from this vendor within 7 days",
        "tax_rate": lambda v: f"tax rate differs from the vendor's usual by {100 * v['tax_rate_dev']:.1f} points",
        "rush_payment": lambda v: f"due only {int(v['days_to_due'])} day(s) after the invoice date (rush payment)",
    }
    return [{"feature": key, "label": rule["label"], "value": None, "text": texts[key](values) if key in texts else rule["text"], "source": "rules"}
            for key, rule in RULES.items() if hit_row[key]]
