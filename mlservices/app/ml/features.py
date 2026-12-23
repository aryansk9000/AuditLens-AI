"""
features.py - turns invoice lines into the numbers the models learn from (feature engineering).

Transaction features (one row per invoice line) compare each line with its peers in the SAME file:
the usual price of the item, the vendor's usual amount, other lines of the vendor, round amounts,
weekend dates, amounts just below an approval limit... A feature whose source column is missing
(e.g. no due date) is left out and listed as unavailable; the models are trained on what exists.

Vendor features (one row per vendor and period) summarise the vendor's lines in a quarter or
month: how much, how regular, how often prices deviate, round amounts, weekend invoices, short
payment terms, possible duplicates. The label is "did the vendor have at least one irregular line
in the NEXT period" - so the model predicts the future from the past, never the period it sees.
"""
import numpy as np
import pandas as pd

from app.ml.common import APPROVAL_LIMITS

# key -> (label, needs [frame columns that must have values], description)
TRANSACTION_FEATURES = {
    "log_amount": ("Amount (log)", ["total"], "Size of the line total, on a log scale."),
    "log_qty": ("Quantity (log)", ["qty"], "Quantity billed, on a log scale."),
    "log_unit_price": ("Unit price (log)", ["price"], "Unit price, on a log scale."),
    "price_vs_item": ("Price vs usual item price", ["price", "item_key"], "Unit price compared with the median price of the same item in the file."),
    "qty_vs_item": ("Quantity vs usual for item", ["qty", "item_key"], "Quantity compared with the median quantity of the same item."),
    "amount_vs_vendor": ("Amount vs vendor's usual", ["total"], "Line total compared with the vendor's median line total."),
    "vendor_z": ("Robust z-score within vendor", ["total"], "How many robust standard deviations (median/MAD) the amount is from the vendor's median."),
    "round_100": ("Round to 100", ["total"], "1 when the line amount (before tax) is a whole multiple of 100."),
    "round_1000": ("Round to 1,000", ["total"], "1 when the line amount (before tax) is a whole multiple of 1,000."),
    "below_limit": ("Just below an approval limit", ["total"], "1 when the line amount (before tax) is 0-10 % below a common approval limit (5k, 10k, 25k, 50k, 100k, 500k)."),
    "dup_vendor_amount": ("Same vendor + same amount", ["total"], "Other lines from the same vendor with exactly the same amount."),
    "dup_invoice_amount": ("Same invoice no. + amount", ["invoice_key"], "Other lines with the same vendor, invoice number and amount (exact copies)."),
    "weekend": ("Weekend date", ["date"], "1 when the invoice date is a Saturday or Sunday."),
    "month_end": ("Last days of month", ["date"], "1 for the last 3 days of a month."),
    "days_to_due": ("Days until due", ["date", "due_date"], "Due date minus invoice date (payment terms)."),
    "same_day_vendor": ("Other invoices same vendor, same day", ["date"], "Other invoices from the vendor on the same day."),
    "split_near_limit": ("Nearby just-below-limit invoices", ["date"], "Other just-below-limit invoices from the vendor within 7 days (split invoices)."),
    "days_since_prev": ("Days since vendor's previous line", ["date"], "Gap to the vendor's previous invoice line (log scale)."),
    "vendor_lines": ("Vendor's number of lines (log)", ["total"], "How often the vendor appears in the file."),
    "rare_vendor": ("Rare vendor", ["total"], "1 when the vendor has 3 lines or fewer in the file."),
    "tax_rate_dev": ("Tax rate vs vendor's usual", ["tax", "base"], "Difference between the line's tax rate and the vendor's median tax rate."),
}

VENDOR_FEATURES = {
    "v_lines": ("Lines in period (log)", "Number of invoice lines in the period."),
    "v_spend": ("Spend in period (log)", "Total billed in the period."),
    "v_mean_amount": ("Average line amount (log)", "Average line total."),
    "v_amount_cv": ("Amount variability", "Coefficient of variation (std ÷ mean) of line totals."),
    "v_items": ("Different items", "Number of different items billed."),
    "v_price_dev_mean": ("Average price deviation", "Average |price vs usual item price| (log ratio)."),
    "v_price_dev_max": ("Largest price deviation", "Largest |price vs usual item price| (log ratio)."),
    "v_qty_dev_mean": ("Average quantity deviation", "Average |quantity vs usual for item| (log ratio)."),
    "v_share_round": ("Share of round amounts", "Share of lines that are whole multiples of 1,000."),
    "v_share_weekend": ("Share of weekend invoices", "Share of lines dated on a weekend."),
    "v_share_short_due": ("Share with short terms", "Share of lines due within 7 days."),
    "v_share_below_limit": ("Share just below a limit", "Share of lines just below an approval limit."),
    "v_dup_rate": ("Share of repeated amounts", "Share of lines whose amount repeats another line of the vendor."),
    "v_spend_growth": ("Spend change vs previous period", "log(spend this period ÷ spend previous period)."),
    "v_periods_active": ("Periods active so far", "Number of periods with invoices up to this one."),
}


def _has(frame, column):
    return column in frame and frame[column].notna().any()


def _log_ratio(values, reference):
    values, reference = values.astype(float), reference.astype(float)
    ok = (values > 0) & (reference > 0)
    return pd.Series(np.where(ok, np.log(values.where(ok, 1.0) / reference.where(ok, 1.0)), np.nan), index=values.index)


def _median_by(frame, key, column):
    return frame.groupby(key, dropna=True)[column].transform("median")


def _below_limit(total):
    flag = pd.Series(0.0, index=total.index)
    for limit in APPROVAL_LIMITS:
        flag[(total >= 0.9 * limit) & (total < limit)] = 1.0
    return flag


def _split_near_limit(frame, below):
    """For each just-below-limit line: other just-below-limit lines of the vendor within +/-7 days."""
    counts = pd.Series(0.0, index=frame.index)
    subset = frame[(below == 1) & frame["date"].notna()]
    for _vendor, group in subset.groupby("vendor_key"):
        days = group["date"].values.astype("datetime64[D]").astype(np.int64)
        order = np.argsort(days)
        sorted_days = days[order]
        left = np.searchsorted(sorted_days, sorted_days - 7, side="left")
        right = np.searchsorted(sorted_days, sorted_days + 7, side="right")
        counts.loc[group.index[order]] = (right - left - 1).astype(float)
    return counts


def transaction_features(frame):
    """frame from data.load_lines -> (X, available keys, unavailable [{key, label, reason}])"""
    total = frame["total"].astype(float)
    vendor = frame["vendor_key"]
    X = pd.DataFrame(index=frame.index)
    X["log_amount"] = np.log1p(total.clip(lower=0))
    X["log_qty"] = np.log1p(frame["qty"].astype(float).clip(lower=0))
    X["log_unit_price"] = np.log1p(frame["price"].astype(float).clip(lower=0))
    X["price_vs_item"] = _log_ratio(frame["price"], _median_by(frame, "item_key", "price"))
    X["qty_vs_item"] = _log_ratio(frame["qty"], _median_by(frame, "item_key", "qty"))
    vendor_median = frame.groupby("vendor_key")["total"].transform("median")
    X["amount_vs_vendor"] = _log_ratio(total, vendor_median)
    mad = frame.groupby("vendor_key")["total"].transform(lambda values: (values - values.median()).abs().median())
    scale = 1.4826 * mad
    X["vendor_z"] = ((total - vendor_median) / scale.where(scale > 0, np.nan)).clip(-20, 20).fillna(0.0)
    # Round amounts and approval limits are judged on the amount as written on the line (before tax).
    written = frame["base"].astype(float).where(frame["base"].notna(), total) if "base" in frame else total
    cents = (written * 100).round()
    X["round_100"] = ((cents % 10000) == 0).astype(float)
    X["round_1000"] = ((cents % 100000) == 0).astype(float)
    below = _below_limit(written)
    X["below_limit"] = below
    rounded = total.round(2)
    X["dup_vendor_amount"] = frame.assign(_t=rounded).groupby(["vendor_key", "_t"])["row"].transform("size").astype(float) - 1
    if _has(frame, "invoice_key"):
        X["dup_invoice_amount"] = frame.assign(_t=rounded, _i=frame["invoice_key"].fillna("")) \
            .groupby(["vendor_key", "_i", "_t"])["row"].transform("size").astype(float) - 1
    if _has(frame, "date"):
        date = frame["date"]
        X["weekend"] = (date.dt.day_of_week >= 5).astype(float).where(date.notna(), np.nan)
        X["month_end"] = (date.dt.day >= date.dt.days_in_month - 2).astype(float).where(date.notna(), np.nan)
        day = date.dt.normalize()
        ident = frame["invoice_key"].fillna(frame["row"].astype(str)) if "invoice_key" in frame else frame["row"].astype(str)
        X["same_day_vendor"] = frame.assign(_d=day, _id=ident).groupby(["vendor_key", "_d"])["_id"].transform("nunique").astype(float) - 1
        X.loc[date.isna(), "same_day_vendor"] = np.nan
        X["split_near_limit"] = _split_near_limit(frame, below)
        ordered = frame.assign(_d=day).sort_values(["vendor_key", "_d"])
        gaps = ordered.groupby("vendor_key")["_d"].diff().dt.days
        X["days_since_prev"] = np.log1p(gaps.reindex(frame.index).clip(lower=0))
        if _has(frame, "due_date"):
            X["days_to_due"] = (frame["due_date"] - date).dt.days.clip(-60, 365).astype(float)
    counts = vendor.map(vendor.value_counts()).astype(float)
    X["vendor_lines"] = np.log1p(counts)
    X["rare_vendor"] = (counts <= 3).astype(float)
    if _has(frame, "tax") and _has(frame, "base"):
        rate = (frame["tax"] / frame["base"].where(frame["base"] > 0)).astype(float)
        X["tax_rate_dev"] = (rate - rate.groupby(vendor).transform("median")).abs()

    available, unavailable = [], []
    for key, (label, needs, _desc) in TRANSACTION_FEATURES.items():
        missing = [column for column in needs if not _has(frame, column)]
        if key in X and not missing and X[key].notna().any():
            available.append(key)
        else:
            unavailable.append({"key": key, "label": label,
                                "reason": f"no {', '.join(missing)} column" if missing else "no usable values"})
    return X[available].astype(float), available, unavailable


def period_of(dates, period):
    return dates.dt.to_period("Q" if period == "quarter" else "M")


def vendor_table(frame, period="quarter", min_lines=3, with_label=False):
    """One row per vendor and period. Label (if asked) = irregular line in the vendor's NEXT period."""
    X, _available, _unavailable = transaction_features(frame)
    lines = frame[["vendor", "vendor_key", "total", "item_key"]].copy()
    lines["period"] = period_of(frame["date"], period)
    lines["price_dev"] = X["price_vs_item"].abs() if "price_vs_item" in X else np.nan
    lines["qty_dev"] = X["qty_vs_item"].abs() if "qty_vs_item" in X else np.nan
    lines["round"] = X["round_1000"]
    lines["weekend"] = X["weekend"] if "weekend" in X else np.nan
    lines["short_due"] = (X["days_to_due"] <= 7).astype(float).where(X["days_to_due"].notna()) if "days_to_due" in X else np.nan
    lines["below"] = X["below_limit"]
    lines["dup"] = (X["dup_vendor_amount"] > 0).astype(float)
    if with_label:
        lines["label"] = frame["label"]

    grouped = lines.groupby(["vendor_key", "period"], sort=True)
    table = pd.DataFrame({
        "vendor": grouped["vendor"].agg(lambda values: values.mode().iat[0] if not values.mode().empty else values.iat[0]),
        "n_lines": grouped.size(),
        "spend": grouped["total"].sum(),
        "v_lines": np.log1p(grouped.size()),
        "v_spend": np.log1p(grouped["total"].sum().clip(lower=0)),
        "v_mean_amount": np.log1p(grouped["total"].mean().clip(lower=0)),
        "v_amount_cv": (grouped["total"].std(ddof=0) / grouped["total"].mean().where(lambda v: v > 0)).fillna(0.0),
        "v_items": grouped["item_key"].nunique().astype(float),
        "v_price_dev_mean": grouped["price_dev"].mean(),
        "v_price_dev_max": grouped["price_dev"].max(),
        "v_qty_dev_mean": grouped["qty_dev"].mean(),
        "v_share_round": grouped["round"].mean(),
        "v_share_weekend": grouped["weekend"].mean(),
        "v_share_short_due": grouped["short_due"].mean(),
        "v_share_below_limit": grouped["below"].mean(),
        "v_dup_rate": grouped["dup"].mean(),
    }).reset_index()
    if with_label:
        table["irregular_now"] = grouped["label"].max().values
        table["labelled_now"] = grouped["label"].count().values

    table = table.sort_values(["vendor_key", "period"]).reset_index(drop=True)
    previous = table.groupby("vendor_key")["period"].shift(1)
    consecutive = previous.notna() & (table["period"] - 1 == previous)
    previous_spend = table.groupby("vendor_key")["spend"].shift(1)
    table["v_spend_growth"] = np.where(consecutive & (previous_spend > 0) & (table["spend"] > 0),
                                       np.log(table["spend"].clip(lower=1e-9) / previous_spend.clip(lower=1e-9)), 0.0)
    table["v_periods_active"] = table.groupby("vendor_key").cumcount().astype(float) + 1
    if with_label:
        following = table.groupby("vendor_key")["period"].shift(-1)
        next_label = table.groupby("vendor_key")["irregular_now"].shift(-1)
        next_count = table.groupby("vendor_key")["labelled_now"].shift(-1)
        has_next = following.notna() & (following == table["period"] + 1) & (next_count > 0)
        table["label"] = np.where(has_next, next_label, np.nan)
        table = table.drop(columns=["irregular_now", "labelled_now"])

    table["period_label"] = table["period"].astype(str)
    table = table[table["n_lines"] >= min_lines].reset_index(drop=True)
    available = [key for key in VENDOR_FEATURES if table[key].notna().any()]
    unavailable = [{"key": key, "label": VENDOR_FEATURES[key][0], "reason": "the source column is missing"}
                   for key in VENDOR_FEATURES if key not in available]
    return table, available, unavailable


def feature_label(task, key):
    return (TRANSACTION_FEATURES.get(key) or VENDOR_FEATURES.get(key) or (key,))[0]


def feature_description(task, key):
    if key in TRANSACTION_FEATURES:
        return TRANSACTION_FEATURES[key][2]
    return VENDOR_FEATURES.get(key, (key, key))[1]


def _times(value):
    ratio = float(np.exp(value))
    return f"{ratio:.1f}×" if ratio >= 1 else f"{ratio:.2f}×"


# Features that describe the same thing: only the strongest one becomes a reason.
REASON_TOPICS = {"log_qty": "qty", "qty_vs_item": "qty", "log_unit_price": "price", "price_vs_item": "price",
                 "log_amount": "amount", "amount_vs_vendor": "amount", "vendor_z": "amount",
                 "round_100": "round", "round_1000": "round", "below_limit": "limit", "split_near_limit": "limit"}


BINARY_FEATURES = {"round_100", "round_1000", "below_limit", "weekend", "month_end", "rare_vendor"}
CONTEXT_RATIO = {"log_qty": "qty_vs_item", "qty_vs_item": "qty_vs_item", "log_unit_price": "price_vs_item",
                 "price_vs_item": "price_vs_item", "log_amount": "amount_vs_vendor", "amount_vs_vendor": "amount_vs_vendor"}


def unremarkable(key, value, row=None):
    """True when a feature is ordinary in context, so telling a user about it would explain nothing
    (e.g. quantity 1 when this item is always bought one at a time, or 'not a weekend')."""
    if value is None or (isinstance(value, float) and np.isnan(value)):
        return False
    if key in BINARY_FEATURES or key in ("dup_vendor_amount", "dup_invoice_amount", "same_day_vendor", "split_near_limit"):
        return float(value) == 0
    ratio = (row or {}).get(CONTEXT_RATIO.get(key, ""))
    if ratio is not None and not np.isnan(ratio):
        return abs(ratio) < np.log(1.25)          # within 25 % of the usual value for this item / vendor
    return False


def _usual(row, value_key, ratio_key, log=True):
    """The usual value implied by a value and its log-ratio to the usual one (e.g. quantity vs the item's usual)."""
    value, ratio = (row or {}).get(value_key), (row or {}).get(ratio_key)
    if value is None or ratio is None or np.isnan(value) or np.isnan(ratio):
        return None
    return float((np.expm1(value) if log else value) / np.exp(ratio))


def reason_text(key, value, row=None):
    """A short sentence explaining why a feature value raised the risk score. row = the line's other features."""
    if value is None or (isinstance(value, float) and np.isnan(value)):
        return {"tax_rate_dev": "tax rate is missing"}.get(key, f"{feature_label('', key)} is missing")
    usual = {"log_qty": _usual(row, "log_qty", "qty_vs_item"), "qty_vs_item": _usual(row, "log_qty", "qty_vs_item"),
             "log_unit_price": _usual(row, "log_unit_price", "price_vs_item"),
             "price_vs_item": _usual(row, "log_unit_price", "price_vs_item"),
             "log_amount": _usual(row, "log_amount", "amount_vs_vendor"),
             "amount_vs_vendor": _usual(row, "log_amount", "amount_vs_vendor")}.get(key)
    if key in ("log_qty", "qty_vs_item") and usual:
        qty = np.expm1(row["log_qty"])
        return f"quantity {qty:,.0f} (usual for this item: {usual:,.0f})"
    if key in ("log_unit_price", "price_vs_item") and usual:
        price = np.expm1(row["log_unit_price"])
        return f"unit price {price:,.2f} is {_times(np.log(price / usual))} the usual {usual:,.2f} for this item"
    if key in ("log_amount", "amount_vs_vendor") and usual:
        amount = np.expm1(row["log_amount"])
        return f"amount {amount:,.0f} is {_times(np.log(amount / usual))} this vendor's usual {usual:,.0f}"
    if key == "days_to_due" and float(value) <= 7:
        return f"due only {int(value)} day(s) after the invoice date (rush payment)"
        return {"tax_rate_dev": "tax rate is missing"}.get(key, f"{feature_label('', key)} is missing")
    texts = {
        "log_amount": lambda v: f"large amount ({np.expm1(v):,.0f})" if v > 9 else f"amount {np.expm1(v):,.0f}",
        "log_qty": lambda v: f"quantity {np.expm1(v):,.0f}",
        "log_unit_price": lambda v: f"unit price {np.expm1(v):,.2f}",
        "price_vs_item": lambda v: f"price is {_times(v)} the usual price of this item",
        "qty_vs_item": lambda v: f"quantity is {_times(v)} the usual quantity of this item",
        "amount_vs_vendor": lambda v: f"amount is {_times(v)} this vendor's usual line",
        "vendor_z": lambda v: f"amount is {v:+.1f} robust SDs from this vendor's median",
        "round_100": lambda v: "amount is a round hundred" if v else "amount is not round",
        "round_1000": lambda v: "amount is a round thousand" if v else "amount is not a round thousand",
        "below_limit": lambda v: "amount is just below an approval limit" if v else "amount is not near an approval limit",
        "dup_vendor_amount": lambda v: f"{int(v)} other line(s) from this vendor with the same amount" if v else "no other line with the same amount",
        "dup_invoice_amount": lambda v: f"{int(v)} exact copy(ies): same invoice number and amount" if v else "no exact copy",
        "weekend": lambda v: "dated on a weekend" if v else "dated on a weekday",
        "month_end": lambda v: "dated in the last days of the month" if v else "not at month end",
        "days_to_due": lambda v: f"due {int(v)} day(s) after the invoice date",
        "same_day_vendor": lambda v: f"{int(v)} other invoice(s) from this vendor on the same day" if v else "only invoice from the vendor that day",
        "split_near_limit": lambda v: f"{int(v)} other just-below-limit invoice(s) from this vendor within 7 days" if v else "no nearby just-below-limit invoices",
        "days_since_prev": lambda v: f"{np.expm1(v):,.0f} day(s) since the vendor's previous line",
        "vendor_lines": lambda v: f"vendor has {np.expm1(v):,.0f} line(s) in the file",
        "rare_vendor": lambda v: "vendor appears rarely (3 lines or fewer)" if v else "regular vendor",
        "tax_rate_dev": lambda v: f"tax rate differs from the vendor's usual by {100 * v:.1f} points",
        "v_lines": lambda v: f"{np.expm1(v):,.0f} line(s) in the period",
        "v_spend": lambda v: f"spend {np.expm1(v):,.0f} in the period",
        "v_mean_amount": lambda v: f"average line {np.expm1(v):,.0f}",
        "v_amount_cv": lambda v: f"amounts vary a lot (CV {v:.2f})" if v > 1 else f"amount variability {v:.2f}",
        "v_items": lambda v: f"{int(v)} different item(s)",
        "v_price_dev_mean": lambda v: f"prices deviate {100 * (np.exp(v) - 1):.0f} % from usual on average",
        "v_price_dev_max": lambda v: f"a price was up to {_times(v)} away from usual",
        "v_qty_dev_mean": lambda v: f"quantities deviate {100 * (np.exp(v) - 1):.0f} % from usual on average",
        "v_share_round": lambda v: f"{100 * v:.0f} % round-thousand amounts",
        "v_share_weekend": lambda v: f"{100 * v:.0f} % of invoices dated on weekends",
        "v_share_short_due": lambda v: f"{100 * v:.0f} % of invoices due within 7 days",
        "v_share_below_limit": lambda v: f"{100 * v:.0f} % of lines just below an approval limit",
        "v_dup_rate": lambda v: f"{100 * v:.0f} % of lines repeat an amount",
        "v_spend_growth": lambda v: f"spend changed {100 * (np.exp(v) - 1):+.0f} % vs previous period",
        "v_periods_active": lambda v: f"active for {int(v)} period(s)",
    }
    try:
        return texts[key](float(value))
    except (KeyError, ValueError, OverflowError):
        return f"{feature_label('', key)} = {value}"
