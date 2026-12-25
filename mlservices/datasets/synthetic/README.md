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

---

## Phases 6, 7 and 8 · `phase6_ml/` (risk engine training data)

Made by `make_phase6_ml.py` (seed 2026, so it is the same on every computer). **Synthetic**: no real company, vendor or invoice.

| File | What it is |
|---|---|
| `invoice_history_labelled.csv` | 30 months (Jan 2024 – Jun 2026) of invoice lines from 150 vendors: **22,124 lines, 968 irregular (4.4 %)**. Column `Irregular` (1/0) is the audited label; `Irregularity type` says which problem was planted (never used by the engines). |
| `invoices_to_score.csv` | The next quarter (Jul – Sep 2026): **2,182 lines, no labels**, for scoring on the website. |
| `invoices_to_score_answer_key.csv` | The truth for that file (`Row`, `Invoice No`, `Vendor`, `Irregular`, `Irregularity type`): **83 irregular lines**. Use it to check the website's results. |

How it is built:
- Each vendor has a hidden **risk level** that drifts a little every quarter. Riskier vendors produce more irregular lines, which is what the vendor risk engine has to discover from behaviour alone.
- Six planted problem types: **inflated price** (1.15–1.7× the usual price), **duplicate** (the same line again within 12 days, half of them with a new invoice number), **split below limit** (two or three service invoices at 90–99.5 % of the 50,000 approval limit within a few days), **round amount on a weekend** (5,000–40,000 for a service), **unusual quantity** (3–9× the usual) and **rush due date** (due within 0–2 days).
- Risky vendors also behave a little worse on normal lines (noisier prices, more round amounts, more weekend dates, more short payment terms).
- 3 % of planted problems are labelled 0, like findings a real audit missed. So no engine can be perfect.
- Normal lines are noisy too (prices vary, some normal invoices fall on weekends or are round), so every signal overlaps.

Limits: real fraud is rarer, more varied and changes as fraudsters adapt. These numbers show the method works; they are not a promise for real data.
