"""
matching.py - duplicate invoices and the THREE-WAY MATCH (Phase 5).

Three-way match = the classic accounts-payable control:
    purchase order (what we agreed to buy)  <->  goods receipt (what arrived)  <->  invoice (what we are billed)
An invoice line is only "clean" when all three agree on quantity, price and vendor.

Lines are matched on (PO number, item). If one of the files has no item column, the match
falls back to whole POs. Exposure (money that may have been over-billed) is counted once:
    excess quantity  x invoice price            (billed but not received / not ordered)
  + price difference x accepted quantity        (price above PO)
"""
import numpy as np
import pandas as pd

from app.audit.common import amt, first, iso, money, qty, rows_of


def _item_level(frames):
    """Pick the item key every file can use: item code, else item name, else none (whole POs)."""
    frames = [frame for frame in frames if frame is not None and len(frame)]
    if not frames:
        return None
    for column in ("item_code_key", "item_name_key"):
        if all(frame[column].notna().mean() >= 0.8 for frame in frames):
            return column
    return None


def add_item_key(frames, level):
    for frame in frames:
        if frame is not None:
            frame["ikey"] = frame[level].fillna("") if level else ""


def _weighted_price(frame):
    """Average unit price weighted by quantity (ignores lines without a price)."""
    ok = frame["price"].notna() & frame["qty"].notna() & (frame["qty"] > 0)
    if ok.any():
        return float((frame.loc[ok, "price"] * frame.loc[ok, "qty"]).sum() / frame.loc[ok, "qty"].sum())
    prices = frame["price"].dropna()
    return float(prices.mean()) if len(prices) else None


def find_duplicates(inv, findings):
    """Marks repeated invoice lines (inv['is_copy']) and adds duplicate findings."""
    if inv is None:
        return inv
    inv["is_copy"] = False
    if not len(inv):
        return inv
    item = inv["item_code_key"].fillna(inv["item_name_key"]).fillna("")
    keyed = inv["invoice_key"].notna()
    signature = pd.DataFrame({"v": inv["vendor_key"].fillna(""), "i": inv["invoice_key"], "item": item,
                              "q": inv["qty"].round(4), "t": inv["total"].round(2)})
    duplicated = keyed & signature.duplicated(keep=False)
    for _key, group in inv[duplicated].groupby([signature["v"], signature["i"], signature["item"],
                                                signature["q"].fillna(-1), signature["t"].fillna(-1)], sort=False):
        copies = group.iloc[1:]
        inv.loc[copies.index, "is_copy"] = True
        files = sorted(set(group["file"]))
        where = f"in {files[0]}" if len(files) == 1 else f"across {', '.join(files)}"
        line_total = group["total"].iloc[0]
        findings.add("duplicate_invoice",
                     f"Invoice {group['invoice'].iloc[0]} from {group['vendor'].iloc[0] or 'an unknown vendor'} appears {len(group)} times {where} "
                     f"with the same item, quantity and amount ({amt(line_total)}). Only one should be paid.",
                     vendor=group["vendor"].iloc[0], invoice=group["invoice"].iloc[0], po=first(group["po"]), item=first(group["item"]),
                     amount=line_total * len(group), exposure=(line_total or 0) * len(copies), rows=rows_of(group),
                     details={"copies": int(len(copies)), "files": files})

    # Same vendor + invoice number, but the lines disagree (different dates, or one item billed twice differently).
    clean = inv[keyed & ~inv["is_copy"]]
    for (_vendor, _invoice), group in clean.groupby([clean["vendor_key"].fillna(""), "invoice_key"], sort=False):
        if len(group) < 2:
            continue
        dates = group["date"].dropna().dt.normalize().unique()
        items = group["item_code_key"].fillna(group["item_name_key"])
        repeated_item = items.notna().any() and items.duplicated(keep=False).any()
        no_items_differ = items.isna().all() and group["total"].round(2).nunique() > 1
        if len(dates) > 1 or repeated_item or no_items_differ:
            reason = (f"{len(dates)} different invoice dates" if len(dates) > 1
                      else "the same item is billed more than once with different details" if repeated_item
                      else "lines with different amounts and no item to tell them apart")
            findings.add("invoice_number_conflict",
                         f"Invoice number {group['invoice'].iloc[0]} from {group['vendor'].iloc[0] or 'an unknown vendor'} is used on {len(group)} lines "
                         f"with {reason}. Check whether two different bills share one number.",
                         vendor=group["vendor"].iloc[0], invoice=group["invoice"].iloc[0], amount=group["total"].sum(), rows=rows_of(group))

    # Different invoice numbers, same vendor, same date and same total: possibly the same bill entered twice.
    headers = clean[clean["date"].notna()].groupby([clean["vendor_key"].fillna(""), "invoice_key"], sort=False).agg(
        vendor=("vendor", "first"), invoice=("invoice", "first"), date=("date", "min"), total=("total", "sum"))
    headers = headers[headers["total"] > 0].reset_index()
    for (_vendor, _date, total), group in headers.groupby(["vendor_key", headers["date"].dt.normalize(), headers["total"].round(2)], sort=False):
        if len(group) >= 2 and _vendor:
            numbers = ", ".join(group["invoice"].astype(str))
            rows = rows_of(clean[clean["invoice_key"].isin(group["invoice_key"]) & (clean["vendor_key"].fillna("") == _vendor)])
            findings.add("possible_duplicate",
                         f"{group['vendor'].iloc[0]} sent {len(group)} invoices ({numbers}) on {iso(_date)}, each for {amt(total)}. "
                         "Same vendor, date and amount with different numbers can mean one bill was entered twice.",
                         vendor=group["vendor"].iloc[0], invoice=numbers, amount=total * len(group), rows=rows,
                         details={"invoices": list(group["invoice"].astype(str))})
    return inv


def three_way_match(po, grn, inv, options, findings):
    """Returns (match rows for the report, delivery records per vendor)."""
    price_tol = options["price_tolerance_pct"] / 100.0
    qty_tol = options["quantity_tolerance_pct"] / 100.0
    has_po, has_grn, has_inv = po is not None, grn is not None, inv is not None
    inv_live = inv[~inv["is_copy"]] if has_inv else None
    po_keys = set(po["po_key"].dropna()) if has_po else set()

    # ---- invoices that do not belong to any purchase order
    if has_po and has_inv:
        no_po = inv_live[inv_live["po_key"].isna() | ~inv_live["po_key"].isin(po_keys)]
        for (_vendor, _invoice), group in no_po.groupby([no_po["vendor_key"].fillna(""), no_po["invoice_key"].fillna(no_po["row"].astype(str))], sort=False):
            po_text = first(group["po"])
            why = f"refers to {po_text}, which is not in the purchase order files" if po_text else "has no PO number"
            findings.add("invoice_without_po",
                         f"Invoice {group['invoice'].iloc[0] or '(no number)'} from {group['vendor'].iloc[0] or 'an unknown vendor'} {why}. "
                         "Spending without an approved PO needs justification.",
                         vendor=group["vendor"].iloc[0], invoice=group["invoice"].iloc[0], po=po_text, amount=group["total"].sum(), rows=rows_of(group))

    if has_po and has_grn:
        no_po = grn[grn["po_key"].isna() | ~grn["po_key"].isin(po_keys)]
        for _po, group in no_po.groupby(no_po["po_key"].fillna("(none)"), sort=False):
            findings.add("receipt_without_po",
                         f"Goods receipt{'s' if len(group) > 1 else ''} {', '.join(sorted(set(group['grn'].dropna().astype(str)))) or '(no GRN number)'} "
                         f"{'refer to' if len(group) > 1 else 'refers to'} {first(group['po']) or 'no PO'}, which is not in the purchase order files "
                         f"({qty(group['qty'].sum())} units received).",
                         vendor=first(group["vendor"]), po=first(group["po"]), grn=first(group["grn"]), item=first(group["item"]), rows=rows_of(group))

    # ---- aggregate each file to (PO, item)
    def aggregate(frame, source):
        """{(po_key, item_key): summary of that file's lines} - plain dicts, one per matched line."""
        out = {}
        if frame is None:
            return out
        frame = frame[frame["po_key"].notna()]
        for (po_key, ikey), group in frame.groupby(["po_key", "ikey"], sort=False):
            out[(po_key, ikey)] = {
                f"{source}_qty": group["qty"].sum(min_count=1),
                f"{source}_price": _weighted_price(group), f"{source}_total": group["total"].sum(min_count=1),
                f"{source}_vendor": first(group["vendor"]), f"{source}_vendor_key": first(group["vendor_key"]),
                f"{source}_vendor_keys": sorted(set(group["vendor_key"].dropna())),
                f"{source}_date": group["date"].min(), f"{source}_date_max": group["date"].max(),
                f"{source}_due": group["due_date"].min(), f"{source}_po": first(group["po"]), f"{source}_item": first(group["item"]),
                f"{source}_docs": sorted(set(group["invoice" if source == "inv" else "grn"].dropna().astype(str))) if source != "po" else [],
                f"{source}_frame": group,
            }
        return out

    a_po, a_grn = aggregate(po, "po"), aggregate(grn, "grn")
    a_inv = aggregate(inv_live[inv_live["po_key"].isin(po_keys)] if (has_po and has_inv) else inv_live, "inv")
    keys = list(dict.fromkeys(list(a_po) + list(a_grn) + list(a_inv)))

    matches, deliveries, seen_vendor_pairs = [], [], set()
    for key in keys:
        p, g, i = a_po.get(key), a_grn.get(key), a_inv.get(key)
        if has_po and p is None and (g is not None or i is not None):
            # PO exists but this item is not on it (PO-level problems were reported above when the PO is missing).
            if key[0] in po_keys:
                frames = [x[f"{s}_frame"] for x, s in ((g, "grn"), (i, "inv")) if x is not None]
                label = (g or i)
                check = "invoice_without_po" if i is not None else "receipt_without_po"
                findings.add(check,
                             f"{label.get('inv_item') or label.get('grn_item') or 'An item'} is {'invoiced' if i is not None else 'received'} against "
                             f"{label.get('inv_po') or label.get('grn_po')}, but that item is not on the purchase order.",
                             vendor=label.get("inv_vendor") or label.get("grn_vendor"), po=label.get("inv_po") or label.get("grn_po"),
                             invoice=", ".join(i["inv_docs"]) if i else None, item=label.get("inv_item") or label.get("grn_item"),
                             amount=i["inv_total"] if i else None, rows=rows_of(pd.concat(frames)))
            continue

        issues = []
        ordered = p["po_qty"] if p else None
        received = (g["grn_qty"] if g else 0.0) if has_grn else None
        invoiced = (i["inv_qty"] if i else 0.0) if has_inv else None
        po_price = p["po_price"] if p else None
        inv_price = i["inv_price"] if i else None
        vendor = (p or {}).get("po_vendor") or (i or {}).get("inv_vendor") or (g or {}).get("grn_vendor")
        po_text = (p or {}).get("po_po") or (i or {}).get("inv_po") or (g or {}).get("grn_po")
        item = (p or {}).get("po_item") or (i or {}).get("inv_item") or (g or {}).get("grn_item")
        invoices = ", ".join(i["inv_docs"]) if i else None
        row_frames = [x[f"{s}_frame"] for x, s in ((p, "po"), (g, "grn"), (i, "inv")) if x is not None]
        where = rows_of(pd.concat(row_frames))
        about = f"{po_text}{f' · {item}' if item else ''}"

        # Over-delivery
        if p is not None and g is not None and pd.notna(ordered) and pd.notna(received) and received > ordered * (1 + qty_tol) + 1e-9:
            issues.append("over_delivery")
            findings.add("over_delivery", f"{about}: {qty(received)} units received but only {qty(ordered)} ordered.",
                         vendor=vendor, po=po_text, item=item, grn=", ".join(g["grn_docs"]) or None, rows=where,
                         amount=(received - ordered) * (po_price or 0), details={"ordered": qty(ordered), "received": qty(received)})

        # Billing more units than allowed
        accepted = invoiced
        if i is not None and pd.notna(invoiced):
            limit, check = None, None
            if has_grn:
                limit, check = (received if pd.notna(received) else 0.0), "billed_not_received"
            elif p is not None and pd.notna(ordered):
                limit, check = ordered, "billed_over_ordered"
            if limit is not None and invoiced > limit * (1 + qty_tol) + 1e-9:
                excess = invoiced - limit
                price = inv_price if inv_price is not None else (po_price or 0)
                accepted = limit
                issues.append(check)
                text = (f"{qty(invoiced)} units invoiced but {qty(limit)} received" if check == "billed_not_received"
                        else f"{qty(invoiced)} units invoiced but only {qty(limit)} ordered")
                findings.add(check, f"{about}: {text}. {qty(excess)} unit(s) at {amt(price)} may be billed without delivery.",
                             vendor=vendor, po=po_text, invoice=invoices, item=item, amount=i["inv_total"], exposure=excess * price,
                             rows=where, details={"ordered": qty(ordered), "received": qty(received), "invoiced": qty(invoiced)})

        # Price above PO
        if p is not None and i is not None and po_price and inv_price is not None and inv_price > po_price * (1 + price_tol) + 0.005:
            units = accepted if pd.notna(accepted) else 0
            issues.append("price_above_po")
            findings.add("price_above_po",
                         f"{about}: invoiced at {amt(inv_price)} per unit, PO price is {amt(po_price)} "
                         f"(+{money(100 * (inv_price - po_price) / po_price, 1)}%).",
                         vendor=vendor, po=po_text, invoice=invoices, item=item, amount=i["inv_total"],
                         exposure=(inv_price - po_price) * units, rows=where,
                         details={"po_price": money(po_price), "invoice_price": money(inv_price), "units": qty(units)})

        # Vendor on invoice differs from vendor on PO
        if p is not None and i is not None and p["po_vendor_key"]:
            others = [v for v in i["inv_vendor_keys"] if v != p["po_vendor_key"]]
            pair = (key[0], tuple(others), invoices)
            if others and pair not in seen_vendor_pairs:
                seen_vendor_pairs.add(pair)
                issues.append("vendor_mismatch")
                billed_by = first(i["inv_frame"].loc[i["inv_frame"]["vendor_key"].isin(others), "vendor"])
                findings.add("vendor_mismatch",
                             f"{po_text} was raised with {p['po_vendor']}, but invoice {invoices} for it comes from {billed_by}.",
                             vendor=billed_by, po=po_text, invoice=invoices, item=item, amount=i["inv_total"], rows=where,
                             details={"po_vendor": p["po_vendor"], "invoice_vendor": billed_by})

        # Received but not (fully) invoiced yet
        if has_inv and g is not None and pd.notna(received) and received > (invoiced or 0) + 1e-9:
            issues.append("received_not_invoiced")
            findings.add("received_not_invoiced",
                         f"{about}: {qty(received)} units received, {qty(invoiced or 0)} invoiced so far.",
                         vendor=vendor, po=po_text, item=item, grn=", ".join(g["grn_docs"]) or None, rows=where,
                         amount=(received - (invoiced or 0)) * (po_price or inv_price or 0))

        # Dates
        if p is not None and pd.notna(p["po_date"]):
            if i is not None:
                early = i["inv_frame"][i["inv_frame"]["date"] < p["po_date"]]
                if len(early):
                    issues.append("invoice_before_po")
                    findings.add("invoice_before_po",
                                 f"Invoice {first(early['invoice'])} is dated {iso(early['date'].min())}, before {po_text} was raised on {iso(p['po_date'])}.",
                                 vendor=vendor, po=po_text, invoice=first(early["invoice"]), item=item, amount=early["total"].sum(), rows=rows_of(early))
            if g is not None:
                early = g["grn_frame"][g["grn_frame"]["date"] < p["po_date"]]
                if len(early):
                    issues.append("receipt_before_po")
                    findings.add("receipt_before_po",
                                 f"Goods receipt {first(early['grn']) or ''} on {iso(early['date'].min())} is before {po_text} was raised on {iso(p['po_date'])}.",
                                 vendor=vendor, po=po_text, grn=first(early["grn"]), item=item, rows=rows_of(early))
        if p is not None and g is not None and pd.notna(p["po_due"]) and pd.notna(g["grn_date_max"]):
            days = int((g["grn_date_max"].normalize() - p["po_due"].normalize()).days)
            deliveries.append({"vendor_key": p["po_vendor_key"], "vendor": p["po_vendor"], "late": days > 0, "days_late": max(0, days)})
            if days > 0:
                issues.append("late_delivery")
                findings.add("late_delivery", f"{about}: delivered on {iso(g['grn_date_max'])}, {days} day(s) after the due date {iso(p['po_due'])}.",
                             vendor=vendor, po=po_text, item=item, grn=", ".join(g["grn_docs"]) or None, rows=where, details={"days_late": days})

        severe = [check for check in issues if check not in ("received_not_invoiced", "late_delivery")]
        status = "exception" if severe else "open" if issues else "matched"
        matches.append({
            "po": po_text, "item": item or None, "vendor": vendor,
            "ordered": qty(ordered), "received": qty(received), "invoiced": qty(invoiced),
            "po_price": money(po_price), "invoice_price": money(inv_price),
            "invoiced_amount": money(i["inv_total"]) if i else None, "invoices": invoices,
            "grns": ", ".join(g["grn_docs"]) if g else None, "status": status, "checks": issues,
        })
    return matches, deliveries
