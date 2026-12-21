"""
schema.py - automatic schema detection (Phase 4).

The file is read with every cell as TEXT, so nothing is guessed by the reader.
Here each column is tested against several types and gets the type that at least
80% of its filled cells agree with. The cells that disagree are counted as
"invalid" (they feed the Validity score), never silently dropped.

Detected types
    integer, decimal, percentage      -> numeric
    date, datetime                    -> temporal
    boolean                           -> boolean
    category                          -> categorical (few distinct labels)
    identifier, email, phone, url, text
    empty                             -> no filled cells at all

Output: one dict per column + a "typed" DataFrame in which numbers are floats,
dates are datetimes and disguised blanks ("N/A", "-") are real blanks.
"""
import re
from collections import Counter

import numpy as np
import pandas as pd

from app.analytics.common import SOURCE_ROW, data_columns, missing_mask, normalize_name, to_py

TYPE_THRESHOLD = 0.8

KIND = {
    "integer": "numeric", "decimal": "numeric", "percentage": "numeric",
    "date": "temporal", "datetime": "temporal", "boolean": "boolean", "category": "categorical",
    "identifier": "text", "email": "text", "phone": "text", "url": "text", "text": "text", "empty": "empty",
}

CURRENCY = re.compile(r"(?:₹|rs\.?|inr|usd|us\$|\$|€|eur|£|gbp|¥)", re.IGNORECASE)
EMAIL = re.compile(r"^[\w.+'-]+@[\w-]+(\.[\w-]+)+$")
PHONE = re.compile(r"^\+?[\d\s().-]{7,20}$")
URL = re.compile(r"^(https?://|www\.)\S+$", re.IGNORECASE)
ID_PATTERN = re.compile(r"^[A-Za-z]{0,8}[-/_ ]?\d[\w\-/.]*$")
ID_NAME = re.compile(r"(^| )(id|no|number|code|ref|reference|sku|key)( |$)")
PLAIN_NUMBER = re.compile(r"^-?\d+(\.\d+)?([eE][-+]?\d+)?$")
TRUE_WORDS = {"true", "yes", "y", "t"}
FALSE_WORDS = {"false", "no", "n", "f"}

# (label, regex, strptime format). "D/M" formats are swapped to month-first when the data says so.
DATE_PATTERNS = [
    ("YYYY-MM-DD", re.compile(r"^\d{4}-\d{1,2}-\d{1,2}$"), "%Y-%m-%d"),
    ("YYYY-MM-DD hh:mm", re.compile(r"^\d{4}-\d{1,2}-\d{1,2}[ T]\d{1,2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$"), "ISO8601"),
    ("YYYY/MM/DD", re.compile(r"^\d{4}/\d{1,2}/\d{1,2}$"), "%Y/%m/%d"),
    ("DD/MM/YYYY", re.compile(r"^\d{1,2}/\d{1,2}/\d{4}$"), "%d/%m/%Y"),
    ("DD-MM-YYYY", re.compile(r"^\d{1,2}-\d{1,2}-\d{4}$"), "%d-%m-%Y"),
    ("DD.MM.YYYY", re.compile(r"^\d{1,2}\.\d{1,2}\.\d{4}$"), "%d.%m.%Y"),
    ("DD/MM/YY", re.compile(r"^\d{1,2}/\d{1,2}/\d{2}$"), "%d/%m/%y"),
    ("DD Mon YYYY", re.compile(r"^\d{1,2}[ -][A-Za-z]{3,9}[ ,-]+\d{4}$"), "mixed"),
    ("Mon DD, YYYY", re.compile(r"^[A-Za-z]{3,9} \d{1,2},? \d{4}$"), "mixed"),
]
DAY_MONTH = {"DD/MM/YYYY", "DD-MM-YYYY", "DD.MM.YYYY", "DD/MM/YY"}


def _is_number_object(value):
    return isinstance(value, (int, float, np.integer, np.floating)) and not isinstance(value, (bool, np.bool_))


def _is_date_object(value):
    return isinstance(value, (pd.Timestamp, np.datetime64)) or hasattr(value, "isoformat") and not isinstance(value, str)


# ------------------------------------------------------------------ numbers
def parse_numbers(series, missing):
    """'₹1,200.50' -> 1200.5, '(300)' -> -300, '12%' -> 12. Returns (floats, details)."""
    values = series[~missing]
    out = pd.Series(np.nan, index=series.index, dtype="float64")
    if values.empty:
        return out, {"formatted": 0, "currency": False, "percent": 0}
    numeric = values.map(_is_number_object)
    if numeric.any():
        out.loc[values.index[numeric]] = values[numeric].astype(float)
    text = values[~numeric].map(lambda value: str(value).strip())
    details = {"formatted": 0, "currency": False, "percent": 0}
    if len(text):
        negative = text.str.match(r"^\(.*\)$")
        cleaned = text.str.replace(CURRENCY, "", regex=True).str.replace(r"[,\s%()]", "", regex=True)
        numbers = pd.to_numeric(cleaned, errors="coerce")
        numbers[negative] = -numbers[negative]
        out.loc[text.index] = numbers.astype(float)
        parsed = numbers.notna()
        details = {
            # "1200.5" is a normal CSV number; "₹1,200.50" or "(300)" is a FORMATTED number stored as text.
            "formatted": int((parsed & ~text.str.match(PLAIN_NUMBER)).sum()),
            "currency": bool(text[parsed].str.contains(CURRENCY).any()),
            "percent": int(text[parsed].str.endswith("%").sum()),
        }
    return out, details


# ------------------------------------------------------------------ dates
def _date_label(value):
    for label, pattern, _fmt in DATE_PATTERNS:
        if pattern.match(value):
            return label
    return None


def parse_dates(series, missing):
    """Parse dates written in different styles. Returns (datetimes, details)."""
    values = series[~missing]
    out = pd.Series(pd.NaT, index=series.index, dtype="datetime64[ns]")
    details = {"formats": {}, "dayfirst": None, "ambiguous": False}
    if values.empty:
        return out, details

    objects = values.map(_is_date_object)
    if objects.any():
        out.loc[values.index[objects]] = pd.to_datetime(values[objects], errors="coerce").astype("datetime64[ns]")
        details["formats"]["date cell"] = int(objects.sum())

    text = values[~objects].map(lambda value: str(value).strip())
    if text.empty:
        return out, details
    labels = text.map(_date_label)

    # Day-first or month-first? Look for a part bigger than 12 (03/25/2026 can only be month-first).
    numeric_dates = text[labels.isin(DAY_MONTH)]
    dayfirst = True
    if len(numeric_dates):
        parts = numeric_dates.str.split(r"[/.-]", regex=True)
        first = parts.str[0].astype(int)
        second = parts.str[1].astype(int)
        if (second > 12).any() and not (first > 12).any():
            dayfirst = False
        details["ambiguous"] = bool(not (first > 12).any() and not (second > 12).any())
        details["dayfirst"] = dayfirst

    for label, _pattern, fmt in DATE_PATTERNS:
        chunk = text[labels == label]
        if chunk.empty:
            continue
        shown = label
        if label in DAY_MONTH and not dayfirst:
            fmt = fmt.replace("%d", "%X").replace("%m", "%d").replace("%X", "%m")
            shown = label.replace("DD", "XX").replace("MM", "DD").replace("XX", "MM")
        if fmt == "mixed":
            parsed = pd.to_datetime(chunk, format="mixed", dayfirst=True, errors="coerce")
        else:
            parsed = pd.to_datetime(chunk, format=fmt, errors="coerce")
        if getattr(parsed.dt, "tz", None) is not None:
            parsed = parsed.dt.tz_convert(None)
        out.loc[chunk.index] = parsed.astype("datetime64[ns]")
        details["formats"][shown] = int(parsed.notna().sum())
    return out, details


# ------------------------------------------------------------------ text
def parse_booleans(series, missing):
    values = series[~missing]
    out = pd.Series(np.nan, index=series.index, dtype="object")
    if values.empty:
        return out
    for index, value in values.items():
        if isinstance(value, (bool, np.bool_)):
            out.at[index] = bool(value)
            continue
        word = str(value).strip().lower()
        if word in TRUE_WORDS:
            out.at[index] = True
        elif word in FALSE_WORDS:
            out.at[index] = False
    return out


def _ratio(mask, total):
    return float(mask.sum()) / total if total else 0.0


def _examples(raw, mask, limit=5):
    """Up to `limit` failing cells as {row, value}."""
    rows = raw.loc[mask]
    return [{"row": int(row[SOURCE_ROW]) if SOURCE_ROW in raw.columns else int(index) + 2, "value": to_py(row["__value"])}
            for index, row in rows.head(limit).iterrows()]


def detect_column(raw_df, column):
    """Detect the type of one column. Returns (schema dict, typed Series)."""
    series = raw_df[column]
    missing = missing_mask(series)
    filled = series[~missing]
    n = int(len(filled))
    name = normalize_name(column)
    info = {
        "name": str(column), "detected_type": "empty", "kind": "empty", "confidence": 1.0,
        "filled": n, "invalid_count": 0, "invalid_examples": [], "formatted_values": 0,
        "formats": {}, "dayfirst": None, "ambiguous_dates": False, "currency": False,
        "unique": int(filled.astype(str).str.strip().nunique()) if n else 0,
        "samples": [to_py(value) for value in filled.drop_duplicates().head(5)],
    }
    if n == 0:
        return info, pd.Series(np.nan, index=series.index, dtype="object")

    unique_ratio = info["unique"] / n
    probe = pd.DataFrame({"__value": series})
    if SOURCE_ROW in raw_df.columns:
        probe[SOURCE_ROW] = raw_df[SOURCE_ROW]

    def finish(kind_type, typed, valid_mask, confidence, **extra):
        invalid = (~missing) & (~valid_mask)
        info.update(extra)
        info["detected_type"] = kind_type
        info["kind"] = KIND[kind_type]
        info["confidence"] = round(confidence, 4)
        info["invalid_count"] = int(invalid.sum())
        info["invalid_examples"] = _examples(probe, invalid)
        return info, typed

    # 1. Booleans (true/false, yes/no)
    booleans = parse_booleans(series, missing)
    bool_ok = booleans.notna()
    if _ratio(bool_ok, n) >= TYPE_THRESHOLD and filled.astype(str).str.strip().str.lower().nunique() <= 4:
        return finish("boolean", booleans, bool_ok, _ratio(bool_ok, n))

    # 2. Dates
    dates, date_info = parse_dates(series, missing)
    date_ok = dates.notna()
    numbers, number_info = parse_numbers(series, missing)
    number_ok = numbers.notna()
    if _ratio(date_ok, n) >= TYPE_THRESHOLD and _ratio(date_ok, n) >= _ratio(number_ok, n):
        valid = dates[date_ok]
        has_time = bool(((valid.dt.hour != 0) | (valid.dt.minute != 0) | (valid.dt.second != 0)).any())
        return finish("datetime" if has_time else "date", dates, date_ok, _ratio(date_ok, n),
                      formats=date_info["formats"], dayfirst=date_info["dayfirst"],
                      ambiguous_dates=date_info["ambiguous"])

    # 3. Numbers
    if _ratio(number_ok, n) >= TYPE_THRESHOLD:
        valid = numbers[number_ok]
        integral = bool(np.all(np.isclose(valid, np.round(valid))))
        if number_info["percent"] >= 0.5 * n:
            kind_type = "percentage"
        elif integral and ID_NAME.search(name) and unique_ratio >= 0.95:
            # Invoice numbers like 10023: a number in form, an identifier in meaning (no averages of IDs).
            typed = filled.map(lambda v: str(int(v)) if _is_number_object(v) and float(v).is_integer() else str(v).strip())
            out = pd.Series(np.nan, index=series.index, dtype="object")
            out.loc[typed.index] = typed
            return finish("identifier", out, ~missing, 1.0)
        else:
            kind_type = "integer" if integral else "decimal"
        return finish(kind_type, numbers, number_ok, _ratio(number_ok, n),
                      formatted_values=number_info["formatted"], currency=number_info["currency"])

    # 4. Text-like types
    text = filled.map(lambda value: str(value).strip())
    typed = pd.Series(np.nan, index=series.index, dtype="object")
    typed.loc[text.index] = text

    def text_mask(pattern):
        mask = pd.Series(False, index=series.index)
        mask.loc[text.index] = text.str.match(pattern)
        return mask

    for kind_type, pattern in (("email", EMAIL), ("url", URL)):
        ok = text_mask(pattern)
        if _ratio(ok, n) >= TYPE_THRESHOLD:
            return finish(kind_type, typed, ok, _ratio(ok, n))
    phone_ok = text_mask(PHONE) & text_mask(r".*\d{6,}|.*\d+[\s-]\d+")
    if _ratio(phone_ok, n) >= TYPE_THRESHOLD and re.search(r"phone|mobile|tel|contact", name):
        return finish("phone", typed, phone_ok, _ratio(phone_ok, n))

    id_ok = text_mask(ID_PATTERN)
    if _ratio(id_ok, n) >= TYPE_THRESHOLD and (ID_NAME.search(name) or unique_ratio >= 0.9):
        return finish("identifier", typed, id_ok, _ratio(id_ok, n))

    if info["unique"] <= 50 and unique_ratio <= 0.5:
        return finish("category", typed, ~missing, 1.0)
    return finish("text", typed, ~missing, 1.0)


def detect_schema(raw_df):
    """Detect every column. Returns (list of column dicts, typed DataFrame)."""
    columns, typed = [], {}
    for column in data_columns(raw_df):
        info, series = detect_column(raw_df, column)
        columns.append(info)
        typed[column] = series
    typed_df = pd.DataFrame(typed, index=raw_df.index)
    if SOURCE_ROW in raw_df.columns:
        typed_df.insert(0, SOURCE_ROW, raw_df[SOURCE_ROW].values)
    return columns, typed_df


def type_summary(columns):
    """{'numeric': 3, 'temporal': 1, ...} for the overview."""
    return dict(Counter(column["kind"] for column in columns))
