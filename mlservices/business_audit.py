"""One purchasing period, one currency. Monetary arithmetic uses integer cents."""
import csv
import io
import json
import re
import sys
from collections import Counter, defaultdict
from statistics import mean

FIELDS = {
    "orders": "vendor po product qty price",
    "invoices": "vendor invoice po product qty price",
    "sales": "product qty",
    "inventory": "product opening received closing",
    "history": "vendor product price late",
}


def parse(files):
    tables = defaultdict(list)
    for name, content in files.items():
        kind = name.lower().removesuffix(".csv")
        if kind not in FIELDS:
            raise ValueError(f"Unexpected file: {name}")
        reader = csv.reader(io.StringIO(content.lstrip("\ufeff")), strict=True)
        header = [s.strip().lower() for s in next(reader, [])]
        if sorted(header) != sorted(FIELDS[kind].split()):
            raise ValueError(f"{name} needs columns: {FIELDS[kind]}")
        for cells in reader:
            if not cells:
                continue
            row = dict(zip(header, (s.strip() for s in cells)))
            if len(cells) != len(header) or not all(row.values()):
                raise ValueError(f"{name} line {reader.line_num}: missing or extra cells")
            for key, value in row.items():
                if key in ("qty", "opening", "received", "closing", "late"):
                    if not re.fullmatch(r"[0-9]{1,8}", value):
                        raise ValueError(f"Invalid {key} in {name} line {reader.line_num}")
                    row[key] = int(value)
                if key == "price":
                    if not re.fullmatch(r"[0-9]{1,8}(\.[0-9]{1,2})?", value):
                        raise ValueError(f"Invalid price on {name} line {reader.line_num}")
                    whole, _, fraction = value.partition(".")
                    row[key] = int(whole) * 100 + int(fraction.ljust(2, "0"))
            if row.get("late", 0) > 1 or row.get("qty", 1) == 0:
                raise ValueError(f"Check late (0/1) or qty (>0) on line {reader.line_num}")
            tables[kind].append(row)
    if not tables["orders"] or not tables["invoices"]:
        raise ValueError("Include orders.csv and invoices.csv with data.")
    if bool(tables["sales"]) != bool(tables["inventory"]):
        raise ValueError("Include both sales.csv and inventory.csv for stock reconciliation.")
    return tables


def audit(files):
    data = parse(files)
    prices = defaultdict(list)
    delays = defaultdict(list)
    errors = []
    for row in data["history"]:
        prior = delays[row["vendor"]]
        if len(prior) >= 5:
            probability = (sum(prior) + 1) / (len(prior) + 2)
            errors.append((probability - row["late"]) ** 2)
        prior.append(row["late"])
        prices[row["product"]].append(row["price"])

    def key(row):
        return row["vendor"], row["po"], row["product"]

    orders = {key(row): row for row in data["orders"]}
    if len(orders) != len(data["orders"]):
        raise ValueError("Use one order line per vendor, PO and product.")
    findings = []
    totals = Counter()
    charges = Counter()
    seen = set()
    for row in data["invoices"]:
        item = key(row)
        vendor, po, product = item
        invoice = row["invoice"]
        reasons = []
        order = orders.get(item)
        if (item, invoice) in seen:
            reasons.append("Repeated invoice line")
        seen.add((item, invoice))
        if not order:
            reasons.append("No matching order")
        else:
            if row["price"] != order["price"]:
                reasons.append(f"Unit price {row['price']/100:.2f} vs agreed {order['price']/100:.2f}")
            totals[item] += row["qty"]
            charges[item] += row["qty"] * row["price"]
            if totals[item] > order["qty"]:
                reasons.append(f"Cumulative billed units {totals[item]} exceed {order['qty']}")
        samples = prices[product]
        if len(samples) >= 10:
            # Three-nearest-neighbour distance against prior product prices.
            nearest = sorted(abs(p - row["price"]) for p in samples)[:3]
            if mean(nearest) > 0.25 * max(mean(samples), 1):
                reasons.append("Mean distance to 3 closest historical prices exceeds 25% of historical mean")
        if reasons:
            findings.append(dict(vendor=vendor, po=po, product=product, invoice=invoice,
                                 reason=" | ".join(reasons)))

    exposure = 0
    for item, qty in totals.items():
        order = orders[item]
        billed = charges[item]
        exposure += max(0, billed - min(qty, order["qty"]) * order["price"])

    sold = Counter()
    for row in data["sales"]:
        sold[row["product"]] += row["qty"]
    stock = set()
    for row in data["inventory"]:
        product = row["product"]
        if product in stock:
            raise ValueError("Use one inventory row per product.")
        stock.add(product)
        expected = row["opening"] + row["received"] - sold[product]
        if expected != row["closing"]:
            findings.append(dict(product=product, reason=f"Expected closing {expected}, found {row['closing']}"))
    for product in sold.keys() - stock:
        findings.append(dict(product=product, reason="Missing inventory record"))
    risks = []
    for vendor, outcomes in delays.items():
        count = len(outcomes)
        risks.append(dict(vendor=vendor, orders=count, late=sum(outcomes),
                          probability=round((sum(outcomes)+1)/(count+2), 4) if count >= 5 else None))
    return dict(findings=findings, exposure=exposure/100, risks=risks,
                brier=round(mean(errors), 4) if errors else None, evaluated=len(errors),
                stockChecked=bool(stock), lines=len(data["invoices"]))


if __name__ == "__main__":
    try:
        print(json.dumps(audit(json.load(sys.stdin.buffer))))
    except (ValueError, csv.Error) as error:
        print(json.dumps({"error": str(error)}))

