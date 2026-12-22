"""
vendors.py - documents compared with the company's vendor list, plus a per-vendor summary (Phase 5).

The vendor list comes from MongoDB (Vendors page); Node sends it with the request.
A vendor in the files is matched to the list by vendor code, else by name key
("Acme Traders Pvt. Ltd." = "ACME TRADERS"). Unknown names that are very close to a known
vendor ("Acme Tradres") are pointed out: look-alike vendors are a classic fraud signal.
"""
import difflib
from collections import Counter

import pandas as pd

from app.audit.common import amt, CONFIG, money, rows_of, vendor_key

POINTS = CONFIG["severity_points"]


def master_index(vendors):
    by_code, by_key = {}, {}
    for vendor in vendors or []:
        record = {"code": vendor.get("code"), "name": vendor.get("name"), "status": vendor.get("status") or "active",
                  "terms": vendor.get("paymentTermsDays")}
        if record["code"]:
            by_code[str(record["code"]).upper()] = record
        key = vendor_key(record["name"])
        if key:
            by_key[key] = record
    return by_code, by_key


def collect(frames):
    """Every vendor seen in the files: {vendor_key: {...}}."""
    seen = {}
    for role, frame in frames.items():
        if frame is None or not len(frame):
            continue
        frame = frame[frame["vendor_key"].notna()]
        for key, group in frame.groupby("vendor_key", sort=False):
            entry = seen.setdefault(key, {"key": key, "names": Counter(), "codes": set(), "roles": set(), "frames": []})
            entry["names"].update(group["vendor"].dropna())
            entry["codes"].update(group["vendor_code"].dropna())
            entry["roles"].add(role)
            entry["frames"].append(group)
    return seen


def check_vendors(frames, vendors, findings):
    """Returns ({vendor_key: master record or None}, {vendor_key: payment terms})."""
    by_code, by_key = master_index(vendors)
    seen = collect(frames)
    links, terms = {}, {}
    if not by_code and not by_key:
        return {}, terms     # no vendor list: nothing to compare with
    for key, entry in seen.items():
        record = next((by_code[code] for code in entry["codes"] if code in by_code), None) or by_key.get(key)
        links[key] = record
        name = entry["names"].most_common(1)[0][0] if entry["names"] else key
        rows = rows_of(pd.concat(entry["frames"]))
        invoiced = sum(frame["total"].sum() for frame in entry["frames"] if frame["role"].iloc[0] == "invoice")
        paid = sum(frame["paid"].sum() for frame in entry["frames"] if frame["role"].iloc[0] == "payment")
        roles = ", ".join(sorted(entry["roles"])).replace("_", " ")
        if record is None:
            close = difflib.get_close_matches(key, list(by_key), n=1, cutoff=0.8)
            hint = f' It looks very like "{by_key[close[0]]["name"]}" in your vendor list: a typo, or a look-alike vendor?' if close else ""
            findings.add("unknown_vendor", f'"{name}" appears in {roles} files but is not in your vendor list.{hint}',
                         vendor=name, amount=invoiced or paid or None, rows=rows,
                         details={"look_alike": by_key[close[0]]["name"] if close else None, "documents": roles})
            continue
        if record["terms"] is not None:
            terms[key] = int(record["terms"])
        if record["status"] in ("blocked", "on_hold"):
            status = "blocked" if record["status"] == "blocked" else "on hold"
            findings.add("blocked_vendor", f'{record["name"]} ({record["code"]}) is {status} in your vendor list, but has {roles} documents'
                         f'{f" worth {amt(invoiced)} invoiced" if invoiced else ""}{f" and {amt(paid)} paid" if paid else ""}.',
                         vendor=name, amount=invoiced or paid or None, rows=rows, details={"status": record["status"], "code": record["code"]})
    return links, terms


def vendor_summary(frames, links, findings, deliveries):
    """One row per vendor for the Vendors tab and Power BI."""
    seen = collect(frames)
    by_vendor = {}
    for item in findings:
        key = vendor_key(item["vendor"]) if item["vendor"] else None
        if key:
            by_vendor.setdefault(key, []).append(item)
    rows = []
    for key, entry in seen.items():
        record = links.get(key)
        flags = by_vendor.get(key, [])
        late = [d for d in deliveries if d["vendor_key"] == key]
        po = frames.get("purchase_order")
        inv = frames.get("invoice")
        pay = frames.get("payment")
        mine = lambda frame: frame[frame["vendor_key"] == key] if frame is not None else None
        p, i, y = mine(po), mine(inv), mine(pay)
        counts = Counter(item["severity"] for item in flags)
        score = min(100, sum(POINTS[s] * n for s, n in counts.items()))
        rows.append({
            "vendor": entry["names"].most_common(1)[0][0] if entry["names"] else key,
            "in_vendor_list": record is not None if links else None,
            "code": record["code"] if record else None, "status": record["status"] if record else None,
            "purchase_orders": int(p["po_key"].nunique()) if p is not None else 0,
            "ordered_value": money((p["qty"] * p["price"]).sum()) if p is not None else 0,
            "invoices": int(i.loc[~i["is_copy"], "invoice_key"].nunique()) if i is not None else 0,
            "invoiced": money(i.loc[~i["is_copy"], "total"].sum()) if i is not None else 0,
            "paid": money(y["paid"].sum()) if y is not None else 0,
            "findings": len(flags), "high": counts.get("high", 0), "medium": counts.get("medium", 0), "low": counts.get("low", 0),
            "exposure": money(sum(item["exposure"] or 0 for item in flags)),
            "deliveries": len(late), "late_deliveries": sum(1 for d in late if d["late"]),
            "on_time_pct": round(100 * sum(1 for d in late if not d["late"]) / len(late), 1) if late else None,
            "avg_days_late": round(sum(d["days_late"] for d in late if d["late"]) / max(1, sum(1 for d in late if d["late"])), 1) if late else None,
            "flag_score": score, "flag_level": "high" if score >= 30 else "medium" if score >= 10 else "low",
        })
    rows.sort(key=lambda row: (-row["flag_score"], -(row["exposure"] or 0), row["vendor"]))
    return rows
