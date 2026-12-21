"""
mapping.py - column mapping (Phase 4).

Every company names its columns differently: "Inv No.", "invoice_number", "Bill #".
Column mapping links each column to ONE standard business field (config.json "fields"),
so later phases can compare files with each other (PO quantity vs GRN quantity vs invoice).

How a column is matched (scores 0..1, best wins, each field used once per file):
  1. Name matches a synonym exactly                 -> 1.00
  2. Same words in a different order                 -> 0.95
  3. Synonym words are all inside the column name    -> 0.75 .. 0.95
  4. Spelling is very close (difflib similarity)     -> up to 0.85
  + value hint: identifiers that start with INV / PO / GRN / PAY get a bonus
  x type check: a "quantity" column that holds text is penalised (x 0.5)
Columns scoring below 0.6 stay unmapped. A user's choice always wins over the automatic one.

The file's document type (purchase orders, invoices, goods receipts, ...) is then
guessed from which fields were found, plus words in the file name.
"""
import difflib
import re

from app.analytics.common import CONFIG, FIELDS, normalize_name
from app.profiling.semantic_classifier import classify_column

MIN_SCORE = 0.6
ABBREVIATIONS = CONFIG["abbreviations"]
COMPATIBLE = {
    "id": {"identifier", "text", "integer", "category"},
    "text": {"text", "category", "identifier"},
    "category": {"category", "text", "boolean", "identifier"},
    "number": {"integer", "decimal", "percentage"},
    "date": {"date", "datetime"},
}
VALUE_PREFIX = [
    (re.compile(r"^\s*inv", re.I), "invoice_number"),
    (re.compile(r"^\s*po\b|^\s*po[-/_ ]?\d", re.I), "po_number"),
    (re.compile(r"^\s*(grn|gr|mrn)[-/_ ]?\d", re.I), "grn_number"),
    (re.compile(r"^\s*(pay|pmt|utr|txn|chq)", re.I), "payment_reference"),
]
GENERIC_DATE = {"date", "dt", "day"}
DOC_DATE = {"purchase_order": "order_date", "invoice": "invoice_date", "goods_receipt": "receipt_date", "payment": "payment_date"}


def words(name):
    """'Inv. Qty' -> ['invoice', 'quantity'] (abbreviations expanded)."""
    return [ABBREVIATIONS.get(word, word) for word in normalize_name(name).split()]


_SYNONYMS = {key: [words(text) for text in [field["label"]] + field["synonyms"]] for key, field in FIELDS.items()}


def _name_score(column_words, field_key):
    """Best name score of a column against one field, with the reason."""
    joined = " ".join(column_words)
    best = (0.0, "")
    for synonym in _SYNONYMS[field_key]:
        text = " ".join(synonym)
        if not synonym:
            continue
        if joined == text:
            return 1.0, f'name matches "{text}"'
        if sorted(column_words) == sorted(synonym):
            best = max(best, (0.95, f'same words as "{text}"'))
        elif set(synonym) <= set(column_words):
            score = 0.75 + 0.2 * len(synonym) / len(column_words)
            best = max(best, (round(score, 3), f'contains "{text}"'))
        else:
            ratio = difflib.SequenceMatcher(None, joined, text).ratio()
            if ratio >= 0.82:
                best = max(best, (round(ratio * 0.85, 3), f'spelled like "{text}"'))
    return best


def _value_hint(column):
    """Identifier values such as INV-1001 point to invoice_number."""
    samples = [str(value) for value in column.get("samples", []) if value is not None]
    if not samples or column["detected_type"] not in {"identifier", "text"}:
        return None
    for pattern, field in VALUE_PREFIX:
        if sum(bool(pattern.match(value)) for value in samples) >= max(1, int(0.8 * len(samples))):
            return field
    return None


def score_column(column):
    """All candidate fields for one column, best first: [(score, field, reason), ...]."""
    column_words = words(column["name"])
    hint = _value_hint(column)
    candidates = []
    for key, field in FIELDS.items():
        score, reason = _name_score(column_words, key) if column_words else (0.0, "")
        if hint == key:
            if score:
                score, reason = min(1.0, score + 0.15), reason + f", values look like {column['samples'][0]}"
            elif set(column_words) & {"number", "id", "reference", "code", "document", "doc"}:
                score, reason = 0.7, f"values look like {column['samples'][0]}"
        if score <= 0:
            continue
        if column["detected_type"] != "empty" and column["detected_type"] not in COMPATIBLE[field["kind"]]:
            score, reason = round(score * 0.5, 3), reason + f" (but the values are {column['detected_type']}, expected {field['kind']})"
        candidates.append((round(score, 3), key, reason))
    candidates.sort(reverse=True)
    return candidates


def detect_document_type(fields_found, file_name=""):
    """Guess what kind of business document the file holds."""
    name_words = set(normalize_name(re.sub(r"\.[A-Za-z0-9]+$", "", file_name or "")).split())
    results = []
    for doc in CONFIG["document_types"]:
        strong = [field for field in doc["strong"] if field in fields_found]
        support = [field for field in doc["support"] if field in fields_found]
        against = [field for field in doc["against"] if field in fields_found]
        named = sorted(name_words & set(doc["words"]))
        score = 3 * len(strong) + len(support) - 2 * len(against) + (2 if named else 0)
        best_possible = 3 * len(doc["strong"]) + len(doc["support"]) + 2
        evidence = [FIELDS[field]["label"] for field in strong + support]
        if named:
            evidence.append(f'file name ("{named[0]}")')
        results.append({"type": doc["key"], "label": doc["label"], "score": score,
                        "confidence": round(max(0.0, min(1.0, score / best_possible)), 2), "evidence": evidence})
    results.sort(key=lambda item: item["score"], reverse=True)
    best = results[0]
    if best["score"] < 3:
        return {"type": "general", "label": "General dataset", "confidence": 0.0,
                "evidence": ["no clear purchase-order, invoice, receipt, inventory, sales or payment fields"],
                "alternatives": results[:3]}
    return {**best, "alternatives": [item for item in results[1:3] if item["score"] > 0]}


def map_columns(schema_columns, overrides=None, file_name=""):
    """Map every column. overrides = {"column name": "field_key" or None} chosen by a user."""
    overrides = {str(key): value for key, value in (overrides or {}).items()}
    by_name = {column["name"]: column for column in schema_columns}
    assigned, used = {}, set()

    # 1. A user's choices first.
    for name, field in overrides.items():
        if name not in by_name:
            continue
        if field and field in FIELDS and field not in used:
            assigned[name] = (field, 1.0, "user", "chosen by a user")
            used.add(field)
        elif not field:
            assigned[name] = (None, 0.0, "user", "marked as not used by a user")

    # 2. Automatic: best (score, column, field) pairs first, each field once.
    candidates = {column["name"]: score_column(column) for column in schema_columns}
    pairs = sorted(((score, name, field, reason) for name, items in candidates.items() if name not in assigned
                    for score, field, reason in items if score >= MIN_SCORE), reverse=True)
    for score, name, field, reason in pairs:
        if name in assigned or field in used:
            continue
        assigned[name] = (field, score, "auto", reason)
        used.add(field)

    document = detect_document_type(used, file_name)

    # 3. A plain "date" / "amount" / "qty" column means the document's own date/amount/stock.
    def remap(from_field, to_field, why):
        for name, (field, score, source, reason) in list(assigned.items()):
            if field == from_field and source == "auto" and to_field not in used:
                assigned[name] = (to_field, score, "auto", f"{reason}; {why}")
                used.discard(from_field)
                used.add(to_field)

    doc_type = document["type"]
    if doc_type in DOC_DATE:
        for name, (field, score, source, reason) in list(assigned.items()):
            if field == "transaction_date" and set(words(name)) <= GENERIC_DATE:
                remap("transaction_date", DOC_DATE[doc_type], f"in this file it means the {FIELDS[DOC_DATE[doc_type]]['label'].lower()}")
    if doc_type == "payment":
        remap("amount", "payment_amount", "in a payments file it means the amount paid")
    if doc_type == "inventory":
        remap("quantity", "stock_quantity", "in an inventory file it means stock on hand")

    mapping = []
    for column in schema_columns:
        name = column["name"]
        field, score, source, reason = assigned.get(name, (None, 0.0, "none", "no business field matched"))
        alternatives = [{"field": key, "label": FIELDS[key]["label"], "score": value}
                        for value, key, _reason in candidates[name] if key != field][:3]
        mapping.append({
            "column": name, "field": field, "label": FIELDS[field]["label"] if field else None,
            "group": FIELDS[field]["group"] if field else None,
            "confidence": round(score, 2), "source": source, "reason": reason, "alternatives": alternatives,
        })
    return {"columns": mapping, "document_type": document,
            "mapped": sum(1 for item in mapping if item["field"]), "total": len(mapping)}


def field_of(mapping, column):
    for item in mapping["columns"]:
        if item["column"] == column:
            return item["field"]
    return None


def columns_for(mapping, *fields):
    """{field: column} for the given business fields that were mapped."""
    found = {item["field"]: item["column"] for item in mapping["columns"] if item["field"]}
    return {field: found[field] for field in fields if field in found}


def protected_columns(schema, mapping, protect):
    """Columns cleaning must never fill in or cap, with the reason."""
    if not protect:
        return {}
    field_of = {item["column"]: item["field"] for item in mapping["columns"]}
    protected = {}
    for column in schema:
        name = column["name"]
        field = field_of.get(name)
        if field and FIELDS[field].get("protected"):
            protected[name] = f"mapped to {FIELDS[field]['label']}"
        elif column["detected_type"] == "identifier" or (field and FIELDS[field]["kind"] == "id"):
            protected[name] = "identifier"
        elif classify_column(name) in {"financial", "identifier"}:
            protected[name] = "money or ID column (by its name)"
    return protected
