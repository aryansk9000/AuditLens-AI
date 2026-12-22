# Synthetic datasets (clearly labelled: NOT real company data)

| File | Made for | What is planted in it |
|---|---|---|
| `phase4_messy_invoices.csv` | Phase 4 data analytics and cleaning demo | 42 invoice lines with known problems: two date styles, a disguised blank (`N/A`), a future invoice date, supplier spelled 4 ways, a `₹1,250.00` price, a negative and a non-numeric quantity, two over-billed totals, blank GST, an extreme total, one exact duplicate row and one invoice number reused with a different amount. |

| `phase5_audit/` (6 files) | Phase 5 cross-file business audit demo | See the table below. Rebuild with `python datasets/synthetic/make_phase5_audit.py`. |

Generated with fixed values (Phase 4: a fixed random seed) so the numbers are the same every time.

## Phase 5 demo: what is planted

Files: `purchase_orders.csv` (24 POs), `goods_receipts.csv` (25 receipts), `invoices.csv` (27 lines),
`payments.csv` (24 payments, amounts written like `₹7,375.00`), `inventory.csv` (6 items), `sales.csv` (7 lines).
The audit expects this vendor list (add it on the **Vendors** page): Acme Traders, Zenith Supplies,
Kaveri Steel, Nova Packaging (active) and Orbit Logistics (**blocked**).

| Planted problem | Where | Check that finds it | Exposure |
|---|---|---|---|
| Gloves invoiced at 92.00, PO price 85.00 | PO-1004 / INV-2004 | Price above PO | 280.00 |
| 50 units invoiced, 45 received | PO-1007 / INV-2007 | Billed but not received | 3,200.00 |
| Second invoice INV-2041 for the same boxes (same date, same total) | PO-1016 | Billed but not received + Possible duplicate | 6,600.00 |
| Invoice line entered twice | INV-2009 (rows 10 and 11) | Duplicate invoice line | 5,097.60 |
| Invoice from an unknown vendor against a non-existent PO | INV-2030, Shadow Enterprises, PO-1099 | Invoice without PO + Vendor not in vendor list | – |
| Look-alike vendor "Acme Tradres" bills Acme's PO | PO-1012 / INV-2012 | Different vendor than PO + Vendor not in vendor list | – |
| INV-2005 reused by Acme with another date | PO-1005 and PO-1021 | Invoice number reused | – |
| Invoice dated before its PO | PO-1015 / INV-2015 | Invoice dated before PO | – |
| 230 boxes received, 200 ordered | PO-1010 | Received more than ordered (+ 30 received, not invoiced) | – |
| Receipt against a non-existent PO | GRN-3099 / PO-1098 | Receipt without PO | – |
| Kaveri Steel delivers 4–10 days late (5 of 6 POs) | PO-1003, 1007, 1011, 1019, 1023 | Late delivery (on time 16.7 %) | – |
| Blocked vendor still ordered from, invoiced and paid | Orbit Logistics, PO-1020 | Blocked or on-hold vendor | – |
| Paid for an invoice that does not exist | PAY-5024 → INV-2099 | Payment without invoice | 18,500.00 |
| Same invoice paid twice | INV-2006 (PAY-5006, PAY-5007) | Invoice paid more than once (+ second payment is late) | 10,384.00 |
| Paid 500 more than the invoice | INV-2003 | Overpayment | 500.00 |
| Paid before the invoice date | INV-2008 | Paid before invoice date | – |
| Paid 40 days late | INV-2011 | Paid after due date | – |
| Never paid | INV-2022, 2023, 2024 | Unpaid and overdue (as of 30 June 2026) | – |
| Negative stock | Packing tape (−12) | Negative stock | – |
| Received / sold items missing from inventory | Hydraulic oil 20L, LED panel light | Item missing from inventory | – |
| Gloves sold at 79.00, bought at 85.00 | sales.csv | Sold below purchase price | – |

Expected result (as of 2026-06-30 with the vendor list above): **33 findings** (12 high, 8 medium, 13 low),
**potential exposure 44,561.60**, 14 of 24 PO lines matched (58.3 %). Only 26 invoice amounts, so Benford's
law reports "too few" (it needs 50+).
