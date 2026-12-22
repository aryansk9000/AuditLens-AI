"""
payments.py - payments compared with invoices (Phase 5).

Each payment is linked to an invoice by its invoice number (and vendor, when the payments
file has one). Then, per invoice:  total billed  vs  total paid  vs  dates.
Due date = the invoice's own due date, else invoice date + the vendor's payment terms
(Vendors page), else invoice date + the default terms chosen in the audit options.
"""
import pandas as pd

from app.audit.common import amt, first, iso, money, rows_of


def invoice_headers(inv):
    """One row per invoice (vendor + invoice number), copies of duplicate lines left out."""
    live = inv[~inv["is_copy"] & inv["invoice_key"].notna()]
    headers = []
    for (vendor_key, invoice_key), group in live.groupby([live["vendor_key"].fillna(""), "invoice_key"], sort=False):
        headers.append({"vendor_key": vendor_key or None, "invoice_key": invoice_key, "invoice": first(group["invoice"]),
                        "vendor": first(group["vendor"]), "total": float(group["total"].sum(min_count=1) or 0),
                        "date": group["date"].min(), "due": group["due_date"].min(), "frame": group})
    return headers


def check_payments(inv, pay, vendor_terms, options, as_of, findings):
    tolerance = float(options["amount_tolerance"])
    grace = int(options["payment_grace_days"])
    headers = invoice_headers(inv)
    by_number = {}
    for header in headers:
        by_number.setdefault(header["invoice_key"], []).append(header)
    paid = {id(header): [] for header in headers}

    for _index, payment in pay.iterrows():
        amount = payment["paid"]
        if pd.isna(amount):
            continue
        rows = [{"file": payment["file"], "row": int(payment["row"])}]
        ref = payment["payment_ref"] or f"row {int(payment['row'])}"
        candidates = by_number.get(payment["invoice_key"], []) if payment["invoice_key"] else []
        if not candidates:
            why = f"refers to invoice {payment['invoice']}, which is not in the invoice files" if payment["invoice"] else "has no invoice number"
            findings.add("payment_without_invoice", f"Payment {ref} of {amt(amount)} to {payment['vendor'] or 'an unknown payee'} {why}.",
                         vendor=payment["vendor"], payment=ref, invoice=payment["invoice"], amount=amount, exposure=amount, rows=rows)
            continue
        match = next((header for header in candidates if payment["vendor_key"] and header["vendor_key"] == payment["vendor_key"]), None)
        if match is None:
            match = candidates[0]
            if payment["vendor_key"] and match["vendor_key"] and payment["vendor_key"] != match["vendor_key"]:
                findings.add("payment_vendor_mismatch",
                             f"Payment {ref} of {amt(amount)} settles invoice {match['invoice']} from {match['vendor']}, "
                             f"but was made to {payment['vendor']}.",
                             vendor=payment["vendor"], payment=ref, invoice=match["invoice"], amount=amount,
                             rows=rows + rows_of(match["frame"]), details={"invoice_vendor": match["vendor"], "paid_to": payment["vendor"]})
        paid[id(match)].append(payment)

    table = []
    for header in headers:
        payments = paid[id(header)]
        total_paid = float(sum(float(p["paid"]) for p in payments))
        count = len(payments)
        dates = [p["date"] for p in payments if pd.notna(p["date"])]
        refs = ", ".join(str(p["payment_ref"] or f"row {int(p['row'])}") for p in payments)
        rows = rows_of(header["frame"]) + [{"file": p["file"], "row": int(p["row"])} for p in payments]
        terms = vendor_terms.get(header["vendor_key"])
        terms_source = "vendor list" if terms is not None else "default"
        terms = terms if terms is not None else int(options["payment_terms_days"])
        due = header["due"] if pd.notna(header["due"]) else (header["date"] + pd.Timedelta(days=terms) if pd.notna(header["date"]) else pd.NaT)
        total = header["total"]
        about = f"Invoice {header['invoice']} from {header['vendor'] or 'an unknown vendor'}"

        if total_paid > total + tolerance:
            check = "duplicate_payment" if count >= 2 else "overpayment"
            text = (f"{about} ({amt(total)}) was paid {count} times ({refs}), {amt(total_paid)} in total."
                    if check == "duplicate_payment" else f"{about} is for {amt(total)} but {amt(total_paid)} was paid ({refs}).")
            findings.add(check, text, vendor=header["vendor"], invoice=header["invoice"], payment=refs, amount=total_paid,
                         exposure=total_paid - total, rows=rows, details={"invoice_total": money(total), "paid": money(total_paid), "payments": count})
        if pd.notna(header["date"]):
            early = [p for p in payments if pd.notna(p["date"]) and p["date"] < header["date"]]
            if early:
                findings.add("payment_before_invoice",
                             f"{about} is dated {iso(header['date'])}, but payment {early[0]['payment_ref'] or ''} was made on {iso(early[0]['date'])}.",
                             vendor=header["vendor"], invoice=header["invoice"], payment=early[0]["payment_ref"], amount=float(early[0]["paid"]), rows=rows)
        settled = total_paid >= total - tolerance and count > 0
        if settled and dates and pd.notna(due):
            last = max(dates)
            days = int((last.normalize() - due.normalize()).days)
            if days > grace:
                findings.add("late_payment", f"{about} was due on {iso(due)} ({terms_source} terms) and paid on {iso(last)}, {days} day(s) late.",
                             vendor=header["vendor"], invoice=header["invoice"], payment=refs, amount=total, rows=rows, details={"days_late": days})
        outstanding = total - total_paid
        if not settled and pd.notna(due) and as_of is not None and (as_of - due.normalize()).days > grace and outstanding > tolerance:
            findings.add("overdue_unpaid",
                         f"{about} was due on {iso(due)}; {amt(outstanding)} of {amt(total)} is still unpaid on {iso(as_of)}.",
                         vendor=header["vendor"], invoice=header["invoice"], amount=outstanding, rows=rows,
                         details={"days_overdue": int((as_of - due.normalize()).days)})

        status = ("overpaid" if total_paid > total + tolerance else "paid" if settled
                  else "part paid" if total_paid > tolerance else "unpaid")
        table.append({"invoice": header["invoice"], "vendor": header["vendor"], "invoice_date": iso(header["date"]), "due_date": iso(due),
                      "total": money(total), "paid": money(total_paid), "payments": count, "last_payment": iso(max(dates)) if dates else None,
                      "outstanding": money(max(0.0, outstanding)), "status": status})
    return table
