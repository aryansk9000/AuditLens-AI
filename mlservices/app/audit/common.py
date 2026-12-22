"""
common.py - settings and small helpers shared by the Phase 5 audit modules.

Keys are normalised before files are compared, so small spelling differences do not
break a match:
  doc_key("po-0501 ")             -> "PO501"           (case, spaces, dashes, leading zeros)
  vendor_key("Acme Traders Pvt. Ltd.") -> "acme traders"  (case, punctuation, legal suffixes)
  item_key("  Steel  Bolts M8")   -> "steel bolts m8"
"""
import json
import math
import os
import re

import pandas as pd

_CONFIG_PATH = os.path.join(os.path.dirname(__file__), "config.json")
with open(_CONFIG_PATH, encoding="utf-8") as _handle:
    CONFIG = json.load(_handle)

ROLES = {role["key"]: role for role in CONFIG["roles"]}
CHECKS = {check["key"]: check for check in CONFIG["checks"]}
GROUPS = {group["key"]: group for group in CONFIG["groups"]}
OPTIONS = CONFIG["options"]
LIMITS = CONFIG["limits"]
SEVERITY_ORDER = {"high": 0, "medium": 1, "low": 2}

LEGAL_SUFFIXES = {"pvt", "private", "ltd", "limited", "llp", "llc", "inc", "incorporated", "co", "company",
                  "corp", "corporation", "plc", "the", "and", "m s", "ms"}


def is_blank(value):
    if value is None:
        return True
    try:
        if pd.isna(value):
            return True
    except (TypeError, ValueError):
        return False
    return isinstance(value, str) and value.strip().lower() in {"", "na", "n/a", "null", "none", "nan", "-", "--", "?"}


def clean_text(value):
    """Trimmed text with single spaces, or None for a blank."""
    if is_blank(value):
        return None
    if isinstance(value, float) and value.is_integer():
        value = int(value)
    return re.sub(r"\s+", " ", str(value)).strip() or None


def doc_key(value):
    """Document number key: 'po-0501' and 'PO 501' both become 'PO501'."""
    text = clean_text(value)
    if text is None:
        return None
    # Leading zeros are dropped per part BEFORE the separators go, so "INV/2026/007" = "INV/2026/7".
    parts = re.findall(r"[A-Z0-9]+", text.upper())
    key = "".join(re.sub(r"\d+", lambda match: str(int(match.group())), part) for part in parts)
    return key or None


def vendor_key(value):
    """Vendor name key without case, punctuation or legal suffixes such as 'Pvt. Ltd.'."""
    text = clean_text(value)
    if text is None:
        return None
    text = re.sub(r"\bm/s\b", " ", text.lower())
    text = re.sub(r"&", " and ", text)
    words = [word for word in re.sub(r"[^a-z0-9]+", " ", text).split() if word not in LEGAL_SUFFIXES]
    return " ".join(words) or re.sub(r"[^a-z0-9]+", " ", text).strip() or None


def item_key(value):
    text = clean_text(value)
    if text is None:
        return None
    return re.sub(r"[^a-z0-9]+", " ", text.lower()).strip() or None


def money(value, digits=2):
    """Round a number for the report; NaN / None become None."""
    if value is None:
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(number):
        return None
    return round(number, digits)


def amt(value):
    """Money for messages: 18500 -> '18,500.00'."""
    number = money(value)
    return "—" if number is None else f"{number:,.2f}"


def qty(value):
    """Quantities: whole numbers as int, others rounded."""
    number = money(value, 4)
    if number is None:
        return None
    return int(number) if float(number).is_integer() else number


def iso(value):
    if value is None or value is pd.NaT:
        return None
    try:
        if pd.isna(value):
            return None
    except (TypeError, ValueError):
        pass
    return pd.Timestamp(value).date().isoformat()


def first(values):
    """First non-blank value of an iterable."""
    for value in values:
        if not is_blank(value):
            return value
    return None


def normalize_options(options):
    """Fill in defaults and keep every number inside its allowed range."""
    options = options or {}
    out = {}
    for key, spec in OPTIONS.items():
        value = options.get(key, spec["default"])
        try:
            value = float(value)
        except (TypeError, ValueError):
            raise ValueError(f"{spec['label']} must be a number.")
        if not math.isfinite(value) or value < spec["min"] or value > spec["max"]:
            raise ValueError(f"{spec['label']} must be between {spec['min']} and {spec['max']}.")
        out[key] = int(value) if value.is_integer() else value
    unknown = set(options) - set(OPTIONS)
    if unknown:
        raise ValueError(f"Unknown audit option: {sorted(unknown)[0]}.")
    return out


class Findings:
    """Collects audit findings in one consistent shape."""

    def __init__(self):
        self.items = []

    def add(self, check, message, *, vendor=None, po=None, grn=None, invoice=None, payment=None, item=None,
            amount=None, exposure=0.0, rows=None, details=None):
        spec = CHECKS[check]
        self.items.append({
            "check": check, "label": spec["label"], "group": spec["group"], "severity": spec["severity"],
            "message": message, "vendor": vendor, "po": po, "grn": grn, "invoice": invoice, "payment": payment,
            "item": item, "amount": money(amount),
            "exposure": money(max(0.0, float(exposure or 0))) if spec["exposure"] else 0.0,
            "rows": rows or [], "details": details or {},
        })

    def finish(self):
        """Sort (most serious first, biggest exposure first) and number the findings F0001, F0002 ..."""
        self.items.sort(key=lambda item: (SEVERITY_ORDER[item["severity"]], -(item["exposure"] or 0), -(item["amount"] or 0),
                                          item["check"], str(item["vendor"] or ""), str(item["invoice"] or item["po"] or "")))
        for number, item in enumerate(self.items, 1):
            item["id"] = f"F{number:04d}"
            item["status"] = "open"
        return self.items


def rows_of(frame):
    """[{'file': 'invoices.csv', 'row': 14}, ...] for the report: where to look in the original files."""
    return [{"file": str(file), "row": int(row)} for file, row in zip(frame["file"], frame["row"])][:50]
