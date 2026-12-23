"""
make_phase6_ml.py - builds the CLEARLY LABELLED SYNTHETIC data used to train and test the
Phase 6 machine-learning models. No real company's data is used.

    python datasets/synthetic/make_phase6_ml.py

Writes datasets/synthetic/phase6_ml/:
  invoice_history_labelled.csv   30 months (Jan 2024 - Jun 2026) of invoice lines from 150 vendors.
                                 "Irregular" = 1 when a past audit confirmed a problem with the line.
                                 "Irregularity type" says which problem (for people only; the models
                                 never read it).
  invoices_to_score.csv          the next quarter (Jul - Sep 2026), WITHOUT labels: score it with a
                                 trained model.
  invoices_to_score_answer_key.csv  the hidden truth for that file, to check the model afterwards.

How the data behaves (so the results can be explained in the viva):
  * Every vendor has a hidden "risk level" that drifts a little each quarter. Risky vendors make
    more irregular invoices AND behave differently on normal ones (noisier prices, more round
    amounts, more weekend invoices, shorter payment terms). That is why next-quarter vendor risk
    can be predicted from this quarter's behaviour.
  * Irregular lines: inflated price, duplicate invoice, split invoices just below the 50,000
    approval limit, round amount billed on a weekend, unusual quantity, rush due date.
  * 3 % of irregular lines are labelled 0, as audits miss problems in real life, and normal lines
    sometimes look odd too, so no model can be perfect.
The generator is deterministic (fixed seed), so everyone gets the same files.
"""
import os

import numpy as np
import pandas as pd

SEED = 2026
VENDORS = 150
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "phase6_ml")
APPROVAL_LIMIT = 50000
TRAIN_START, TRAIN_END = "2024-01-01", "2026-06-30"
RISK_SHAPE = (0.6, 2.5)                 # Beta distribution of the vendors' hidden risk
IRREGULAR_P = (0.001, 0.50, 2.0)        # chance a line is irregular = base + scale * risk ** power
SCORE_START, SCORE_END = "2026-07-01", "2026-09-30"

FIRST = ["Apex", "Bharat", "Crescent", "Delta", "Everest", "Falcon", "Ganga", "Horizon", "Indus", "Jaguar",
         "Kiran", "Lotus", "Meridian", "Narmada", "Omega", "Pioneer", "Quantum", "Royal", "Sapphire", "Triveni"]
SECOND = ["Industrial", "Office", "Packaging", "Electricals", "Hardware", "Chemicals", "Logistics", "Textiles"]
THIRD = ["Supplies", "Traders", "Enterprises", "Solutions", "Agencies"]
ITEMS = [  # item, base unit price, typical quantity
    ("Steel bolts M8", 12.5, 400), ("Packing tape", 48, 120), ("Copper wire 2.5mm", 640, 40), ("Safety gloves", 85, 60),
    ("Corrugated boxes", 22, 500), ("Printer paper A4", 290, 30), ("LED tube light", 210, 50), ("Hydraulic oil 20L", 3150, 6),
    ("Welding rods", 480, 25), ("PVC pipe 2in", 175, 80), ("Ball bearings 6204", 95, 150), ("Cable ties", 6, 1000),
    ("Paint 10L", 2400, 8), ("Toner cartridge", 3800, 5), ("Hand sanitiser 5L", 650, 12), ("Pallet wrap", 520, 20),
    ("Lubricant spray", 240, 40), ("Fasteners kit", 1250, 10), ("Hard hats", 310, 30), ("Extension cords", 560, 15),
    ("Drill bits set", 1450, 6), ("Masking tape", 38, 150), ("Floor cleaner 5L", 420, 15), ("Air filters", 980, 12),
    ("Conveyor belt 1m", 7200, 3), ("Gear oil 5L", 1650, 8), ("Steel sheets 2mm", 2950, 12), ("Rubber gaskets", 18, 600),
    ("Shrink film", 3400, 4), ("Barcode labels", 2.4, 5000), ("Office chairs", 6500, 4), ("Laptop stands", 1850, 6),
    ("Fire extinguisher", 2750, 3), ("First aid kits", 1150, 5), ("Spare motor 1HP", 9800, 2), ("Valves 1in", 690, 20),
    ("Thermal paste", 450, 10), ("Network cable 305m", 8200, 2), ("Wooden pallets", 780, 25), ("Stretch straps", 160, 60)]
SERVICES = ["Consulting services", "Miscellaneous charges", "Maintenance services", "Handling charges"]


def _vendor_names(rng, count):
    names = set()
    while len(names) < count:
        names.add(f"{rng.choice(FIRST)} {rng.choice(SECOND)} {rng.choice(THIRD)}")
    return sorted(names)


def _vendors(rng):
    vendors = []
    for index, name in enumerate(_vendor_names(rng, VENDORS)):
        risk = float(np.clip(rng.beta(*RISK_SHAPE), 0.0, 0.95))
        catalog = rng.choice(len(ITEMS), size=int(rng.integers(3, 9)), replace=False)
        vendors.append({
            "name": name, "code": f"VEN-{index + 1:03d}", "risk": risk,
            "rate": float(rng.uniform(1.5, 8.0)),                  # invoice lines per month
            "markup": float(rng.uniform(0.95, 1.10)),
            "terms": int(rng.choice([15, 30, 30, 45, 60])),
            "catalog": [int(item) for item in catalog],
        })
    return vendors


def _business_day(rng, start, days, weekend_share):
    for _ in range(20):
        day = start + pd.Timedelta(days=int(rng.integers(0, days)))
        if day.weekday() < 5 or rng.random() < weekend_share:
            return day
    return day


def _lines(rng, vendors, start, end, counter):
    rows = []
    months = pd.date_range(start, end, freq="MS")
    for month in months:
        days = month.days_in_month
        quarter = (month.year, (month.month - 1) // 3)
        for vendor in vendors:
            key = ("drift", quarter)              # the hidden risk drifts a little each quarter
            if key not in vendor:
                vendor[key] = float(np.clip(vendor["risk"] + rng.normal(0, 0.03), 0, 0.97))
            risk = vendor[key]
            for _ in range(int(rng.poisson(vendor["rate"]))):
                rows.append(_normal_line(rng, vendor, risk, month, days, counter))
                if rng.random() < IRREGULAR_P[0] + IRREGULAR_P[1] * risk ** IRREGULAR_P[2]:
                    _make_irregular(rng, rows, vendor, risk, month, days, counter)
    return rows


def _normal_line(rng, vendor, risk, month, days, counter):
    item_index = int(rng.choice(vendor["catalog"]))
    item, base, typical = ITEMS[item_index]
    noise = rng.normal(1.0, 0.02 + 0.22 * risk)                        # risky vendors: noisier prices
    price = round(max(base * vendor["markup"] * noise, base * 0.5), 2)
    qty = int(max(1, round(rng.lognormal(np.log(typical), 0.35))))
    if rng.random() < 0.015 + 0.25 * risk:                               # round amounts are more common at risky vendors
        target = max(1000.0, round(qty * price, -3))
        qty = int(max(1, round(target / price)))
        price = round(target / qty, 2)
    date = _business_day(rng, month, days, 0.02 + 0.30 * risk)
    terms = vendor["terms"] if rng.random() > 0.02 + 0.35 * risk else int(rng.integers(3, 10))
    counter[0] += 1
    return {"invoice": f"INV-{counter[0]:06d}", "date": date, "due": date + pd.Timedelta(days=terms),
            "vendor": vendor["name"], "item": item, "qty": qty, "price": price, "label": 0, "type": ""}


def _make_irregular(rng, rows, vendor, risk, month, days, counter):
    kind = rng.choice(["inflated_price", "duplicate", "split_below_limit", "round_amount_weekend",
                       "unusual_quantity", "rush_due_date"], p=[0.28, 0.20, 0.12, 0.14, 0.14, 0.12])
    last = rows[-1]
    if kind == "inflated_price":
        last.update(price=round(last["price"] * rng.uniform(1.15, 1.7), 2), label=1, type=kind)
    elif kind == "unusual_quantity":
        last.update(qty=int(last["qty"] * rng.uniform(3, 9)), label=1, type=kind)
    elif kind == "rush_due_date":
        last.update(due=last["date"] + pd.Timedelta(days=int(rng.integers(0, 3))), label=1, type=kind)
    elif kind == "duplicate":
        copy = dict(last)
        if rng.random() < 0.5:
            counter[0] += 1
            copy["invoice"] = f"INV-{counter[0]:06d}"
        copy["date"] = last["date"] + pd.Timedelta(days=int(rng.integers(0, 12)))
        copy["due"] = copy["date"] + pd.Timedelta(days=vendor["terms"])
        copy.update(label=1, type=kind)
        rows.append(copy)
    elif kind == "round_amount_weekend":
        day = month + pd.Timedelta(days=int(rng.integers(0, days)))
        while day.weekday() < 5:
            day += pd.Timedelta(days=1)
        amount = float(rng.choice([5000, 10000, 15000, 20000, 25000, 40000]))
        counter[0] += 1
        rows.append({"invoice": f"INV-{counter[0]:06d}", "date": day, "due": day + pd.Timedelta(days=vendor["terms"]),
                     "vendor": vendor["name"], "item": str(rng.choice(SERVICES)), "qty": 1, "price": amount,
                     "label": 1, "type": kind})
    else:  # split_below_limit: 2-3 invoices just under the approval limit within a few days
        start = _business_day(rng, month, max(days - 4, 1), 0.0)
        for part in range(int(rng.integers(2, 4))):
            amount = round(APPROVAL_LIMIT * rng.uniform(0.90, 0.995), 2)
            counter[0] += 1
            day = start + pd.Timedelta(days=int(rng.integers(0, 3)))
            rows.append({"invoice": f"INV-{counter[0]:06d}", "date": day, "due": day + pd.Timedelta(days=vendor["terms"]),
                         "vendor": vendor["name"], "item": str(rng.choice(SERVICES)), "qty": 1, "price": amount,
                         "label": 1, "type": kind})


def _frame(rng, rows, end):
    frame = pd.DataFrame(rows)
    # A duplicate or split invoice made at the end of the period must not spill into the next one.
    late = frame["date"] > pd.Timestamp(end)
    frame.loc[late, "due"] = frame.loc[late, "due"] - (frame.loc[late, "date"] - pd.Timestamp(end))
    frame.loc[late, "date"] = pd.Timestamp(end)
    frame = frame.sort_values(["date", "invoice"]).reset_index(drop=True)
    # Audits miss some problems: 3 % of irregular lines stay labelled 0.
    missed = frame.index[(frame["label"] == 1) & (rng.random(len(frame)) < 0.03)]
    frame.loc[missed, "label"] = 0
    frame.loc[missed, "type"] = ""
    amount = (frame["qty"] * frame["price"]).round(2)
    return pd.DataFrame({
        "Invoice No": frame["invoice"],
        "Invoice Date": frame["date"].dt.strftime("%d/%m/%Y"),
        "Due Date": frame["due"].dt.strftime("%d/%m/%Y"),
        "Vendor": frame["vendor"],
        "Item": frame["item"],
        "Qty": frame["qty"],
        "Unit Price": frame["price"].round(2),
        "Amount": amount,
        "Tax": (amount * 0.18).round(2),
        "Irregular": frame["label"].astype(int),
        "Irregularity type": frame["type"],
    })


def main():
    rng = np.random.default_rng(SEED)
    vendors = _vendors(rng)
    counter = [100000]
    history = _frame(rng, _lines(rng, vendors, TRAIN_START, TRAIN_END, counter), TRAIN_END)
    upcoming = _frame(rng, _lines(rng, vendors, SCORE_START, SCORE_END, counter), SCORE_END)
    os.makedirs(OUT, exist_ok=True)
    history.to_csv(os.path.join(OUT, "invoice_history_labelled.csv"), index=False)
    upcoming.drop(columns=["Irregular", "Irregularity type"]).to_csv(os.path.join(OUT, "invoices_to_score.csv"), index=False)
    key = upcoming[["Invoice No", "Vendor", "Irregular", "Irregularity type"]].copy()
    key.insert(0, "Row", range(2, len(key) + 2))
    key.to_csv(os.path.join(OUT, "invoices_to_score_answer_key.csv"), index=False)
    print(f"history: {len(history)} lines, {int(history['Irregular'].sum())} irregular "
          f"({history['Irregular'].mean():.1%}); to score: {len(upcoming)} lines, "
          f"{int(upcoming['Irregular'].sum())} irregular -> {OUT}")


if __name__ == "__main__":
    main()
