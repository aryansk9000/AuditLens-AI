# AuditLens AI · Phase 5 guide (for complete beginners)

**Phase 5 = Cross-file business auditing.**
Purchase orders, goods receipts, invoices and payments are compared **with each other** and with your vendor list:
three-way match, duplicate invoices, payment checks, vendor checks, stock checks and Benford's law.

Phases 1–4 must already work on your computer (`SETUP.md`, `PHASE2.md`, `PHASE3.md`, `PHASE4.md`).
Do the steps **in order**. Expect about **30 minutes**.

---

## What is new in Phase 5

| New thing | What it means in plain English |
|---|---|
| **Audit files from your library** | No more pasting CSV files with fixed column names. You tick files you already uploaded (Phase 3). Any column names work: Phase 4's column mapping tells the audit which column is the PO number, quantity, price… |
| **File types** | Each file is used as *purchase orders*, *goods receipts (GRN)*, *invoices*, *payments*, *inventory* or *sales*. The type is **detected** from the columns; you can change it. Several files of one type (e.g. January and February invoices) are joined. |
| **Three-way match** | Every PO line is compared with what was **received** (GRN) and what was **invoiced**: billed but not received, price above PO, invoice without PO, invoice from a different vendor than the PO, over-delivery, received but not yet invoiced. |
| **Duplicate invoices** | Exact copies (also across two files), one invoice number reused with different details, and different numbers with the same vendor, date and amount. |
| **Payment checks** | Payment without an invoice, overpayment, invoice paid twice, paid to a different vendor, paid before the invoice date, paid late, unpaid and overdue. Due date = the invoice's due date, else the vendor's **payment terms** from the Vendors page, else the default. |
| **Vendor list checks** | Vendors that are **not in your vendor list** (look-alike names such as "Acme Tradres" are pointed out) and vendors that are **blocked** or **on hold**. |
| **Stock checks** | Negative stock, received or sold items missing from inventory, items sold below their purchase price. |
| **Benford's law** | A classic fraud-screening test on the first digits of invoice amounts (needs 50+ amounts). |
| **Exposure** | Money that **may** have been over-billed or wrongly paid. It is a lead to investigate, not a confirmed loss. |
| **Review** | Every finding has an ID, the file **and row number** to look at, and a status: *open, confirmed, dismissed (with a reason), resolved*. A finance manager records the **verified savings** with a credit-note number. |
| **Coverage** | A table of all 26 checks: which ran and, for the others, why not (e.g. "needs goods receipts and invoices"). |
| **Excel audit report + CSVs** | 8 sheets (Summary, Findings, Three-way match, Payments, Vendors, Benford, Files & coverage, Charts) plus Findings / Match / Vendors CSVs for Power BI. |

### Who can do what

| | Admin | Data analyst | Finance manager | Vendor |
|---|:-:|:-:|:-:|:-:|
| Run an audit, open reports, download the Excel report and CSVs | ✓ | ✓ | ✓ | |
| Mark findings confirmed / dismissed / resolved, record verified savings | ✓ | | ✓ | |

---

# PART A · Check

### Step A1 · Run the backend tests
Open VS Code with the `D:\projects\AuditLensAI` folder. Open a terminal (**Ctrl + `**):
```powershell
cd D:\projects\AuditLensAI\backend
```
```powershell
npm test
```
It takes 1–2 minutes. **You should see:**
```
ℹ tests 25
ℹ pass 25
ℹ fail 0
```
(6 Phase 2 + 6 Phase 3 + 7 Phase 4 + **6 new** Phase 5 tests.) They use their own `*_test` databases and delete every file they create.

### Step A2 · Run the Python tests
Open a second terminal (click **+**):
```powershell
cd D:\projects\AuditLensAI\mlservices
```
```powershell
.\venv\Scripts\Activate.ps1
```
```powershell
python -m pytest test_audit.py test_analytics.py test_inspector.py -v
```
**You should see** `53 passed` (17 new audit tests + 16 analytics + 20 inspector).

No new packages are needed: Phase 5 uses pandas, SciPy and OpenPyXL, which Phase 4 already installed.

### Step A3 · Try the engine by hand (optional, 1 minute)
Still in the `mlservices` terminal:
```powershell
'{"files":[{"path":"datasets/synthetic/phase5_audit/purchase_orders.csv"},{"path":"datasets/synthetic/phase5_audit/goods_receipts.csv"},{"path":"datasets/synthetic/phase5_audit/invoices.csv"},{"path":"datasets/synthetic/phase5_audit/payments.csv"}],"as_of":"2026-06-30"}' | python audit_files.py > $env:TEMP\audit.json
```
```powershell
Get-Content $env:TEMP\audit.json -Raw | ConvertFrom-Json | Select-Object -ExpandProperty insights
```
You should see about 10 plain-English findings, starting with the number of findings and the potential exposure.
(Without a vendor list the two vendor checks are skipped, so the numbers are a little lower than in Part C.)

---

# PART B · Run the app

```powershell
cd D:\projects\AuditLensAI\backend
```
```powershell
npm start
```
Open **http://localhost:8080/auditlens** and press **Ctrl + Shift + R** once (loads the new files).

---

# PART C · Test Phase 5 (tick each box)

The demo files are in `mlservices\datasets\synthetic\phase5_audit\`. They are **clearly labelled synthetic** data with
problems planted on purpose; `datasets\synthetic\README.md` lists every one.

### C1 · Prepare the vendor list and the files
- [ ] **Vendors** page → add these five vendors (name, status, payment terms):
  `Acme Traders` active 30 · `Zenith Supplies` active 45 · `Kaveri Steel` active 30 · `Nova Packaging` active 15 · `Orbit Logistics` **blocked** 30.
- [ ] **Upload center** → upload the whole `phase5_audit` folder (6 files). All 6 should be *valid*.

### C2 · Run the audit
- [ ] Open **Business audit**. Tick all six files. Leave every type on **Auto**.
- [ ] Leave the tolerances as they are. Set **Check overdue invoices as of** to **30/06/2026**.
- [ ] Click **Run audit** (about 5–15 s). A toast says **33 finding(s), potential exposure 44,561.60**.

### C3 · Read the report
- [ ] **KPI cards:** 33 findings (12 high · 8 medium · 13 low), exposure 44,561.60, match rate 58.3 % (14 of 24), 25 invoices, 7 vendors flagged (2 not in vendor list).
- [ ] **Overview:** the insights, the *Exposure by check* chart (largest: *Payment without invoice* 18,500.00) and *Findings by area*.
- [ ] **Findings:** click **High**: 12 findings, e.g. PAY-5024 paid for INV-2099 which does not exist; INV-2006 paid twice; PO-1007 billed 50 but 45 received; "Acme Tradres" looks like "Acme Traders"; Orbit Logistics is blocked. Each row shows the file and row number.
- [ ] **Three-way match:** click **Exceptions** (6). PO-1004 shows the invoice price 92.00 in red against the PO price 85.00.
- [ ] **Payments:** INV-2003 *overpaid*, INV-2022/2023/2024 *unpaid*.
- [ ] **Vendors:** Kaveri Steel on time only **16.7 %** (5 late of 6); Acme Tradres and Shadow Enterprises **NOT listed**.
- [ ] **Benford:** "Only 26 amounts: needs at least 50". Correct: 26 invoices are too few to judge.
- [ ] **Files & coverage:** each file's type and column mapping; 25 of 26 checks ran (*Billed more than ordered* is only used when there is no goods receipt file).

### C4 · Downloads
- [ ] **Excel report** → sheets *Summary, Findings, Three-way match, Payments, Vendors, Benford, Files & coverage, Charts*.
- [ ] **Findings CSV**, **Match CSV**, **Vendors CSV** open in Excel.
- [ ] **Upload center** → download any original: byte-for-byte unchanged.

### C5 · Change the options
- [ ] Set **Price tolerance (%)** to **10** → run again: *Price above PO* disappears (92 vs 85 is +8.2 %).
- [ ] Tick only `invoices.csv` and `payments.csv` → run: the three-way checks show as **skipped** in *Files & coverage*.
- [ ] Reload the page: your tolerances are remembered. **Reset to defaults** restores them.
- [ ] Untick everything except one file: the **Run audit** button stays grey.

### C6 · Review (as admin or finance manager)
- [ ] **Findings** → **Review** on F0001 → *Confirmed*, note "Asked Zenith for a refund" → **Save review**. The badge turns red, the *Reviewed* KPI counts it.
- [ ] Try *Dismissed* with no note: you get a clear error.
- [ ] **Overview** → **Verified savings**: try 50,000 → refused (more than the exposure). Enter **18500** and `CN-2026-0142` → saved. It can't be recorded twice.
- [ ] **Past audits** lists every audit with its review state. **Open** shows the full report again.

### C7 · Roles
- [ ] As a **data analyst**: can run audits and read reports, but there is no **Review** button and no savings form.
- [ ] As a **vendor**: no Business audit page.
- [ ] **Team & company → Activity**: "ran a business audit" and "marked audit finding … as confirmed" are logged.

---

# PART D · Where things are stored

| What | Where |
|---|---|
| Original uploads (never changed) | `backend/storage/originals/<companyId>/` |
| Excel audit reports | `backend/storage/audits/auditlens_audit_<id>.xlsx` |
| Audit results, finding reviews, verified savings | MongoDB `auditlens_ai` → `businessAudits` (`auditVersion: 5`) |
| File types, the 26 checks, tolerances | `mlservices/app/audit/config.json` (read by **both** Python and Node) |
| Demo files and their generator | `mlservices/datasets/synthetic/phase5_audit/`, `make_phase5_audit.py` |

Old audits made with the Phase 1 CSV tool still appear in **Past audits** (marked *Phase 1 audit*) and open as a simple table.
The old script `mlservices/business_audit.py` was removed: Phase 5 replaces it.

---

# PART E · Save to GitHub
```powershell
cd D:\projects\AuditLensAI
```
```powershell
git status
```
Check that `backend/.env` and `backend/storage` are **not** listed. The deleted `mlservices/business_audit.py` is expected.
If Phase 4 is not committed yet, commit it first (`PHASE4.md` Part E) so each phase has its own commit.
```powershell
git add .
```
```powershell
git commit -m "Phase 5: cross-file business auditing"
```
```powershell
git push
```

---

# Troubleshooting

| Problem | Cause | Fix |
|---|---|---|
| *"Could not tell what X holds"* | The file's columns don't look like any of the 6 types | Choose its type in step 1, or fix its column mapping on **Analyze data** → *Schema & mapping* |
| *"… has no column mapped to PO number"* | A needed column was not recognised | Correct the mapping on **Analyze data** (Phase 4), save, and run the audit again |
| *"Include at least one invoice file"* | Only POs / receipts were chosen | Add an invoice file |
| Every vendor is *not in vendor list* | The names differ from the Vendors page | Add the vendors (C1) or correct the names; legal suffixes like "Pvt. Ltd." are ignored |
| *Vendor list* checks show as skipped | Your Vendors page is empty | Add your vendors |
| No *overdue* findings | "As of" is before the due dates | Set **Check overdue invoices as of** |
| Old-looking page | Cached files | **Ctrl + Shift + R** |
| Audit takes > 1 minute | Very large files | Normal; the limit is 5 minutes |

---

## Phase 5 is complete when

- [ ] `npm test` shows **25 pass** and the pytest command shows **53 passed**
- [ ] The demo audit gives **33 findings** and exposure **44,561.60** (Part C2–C3)
- [ ] The Excel report and the three CSVs download, and the originals are unchanged
- [ ] Tolerances and file choices change the result, and skipped checks are explained
- [ ] Findings can be reviewed and verified savings recorded by a finance manager, not by an analyst
- [ ] The code is on GitHub without `.env` or `storage`

When everything is ticked, reply **"Phase 5 confirmed"** and we move to **Phase 6: machine learning model training**.
For the viva, read the **Phase 5** section of `docs/viva-notes.md`.
