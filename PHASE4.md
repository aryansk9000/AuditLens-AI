# AuditLens AI · Phase 4 guide (for complete beginners)

**Phase 4 = Data analytics and cleaning.**
Automatic schema detection, column mapping, data profiling, missing-value detection, duplicate
detection, data cleaning, descriptive statistics and data quality scoring.

Phases 1–3 must already work on your computer (`SETUP.md`, `PHASE2.md`, `PHASE3.md`).
Do the steps **in order**. Expect about **30 minutes**.

---

## What is new in Phase 4

| New thing | What it means in plain English |
|---|---|
| **One terminal is enough** | The Python FastAPI service is **gone**. Node now starts Python itself (`child_process`) for every analysis. You only run `npm start`. |
| **Schema detection** | Python decides the real type of every column from its **values**, not its name: ID, integer, decimal, money, percent, date, yes/no, category, text, email, phone. A type needs **≥ 80 %** of the filled cells to agree; the cells that don't agree are listed as **invalid** (e.g. `"ten"` in a quantity column). |
| **Dates done right** | `05/03/2026` vs `2026-03-05` vs `5 Mar 2026`: all are recognised. Indian day-first order is used when a date is ambiguous, and the report tells you so. |
| **Column mapping** | Every column is matched to one of **27 standard business fields** (Invoice number, Vendor name, Quantity, Unit price, Tax/GST, Invoice date…). `Inv No.`, `Bill #` and `invoice_no` all become **Invoice number**. The file's **document type** (invoices, purchase orders, goods receipts, inventory, sales, payments) is detected too. You can **correct** any mapping and re-run. |
| **Profiling** | Per column: filled %, unique values, most common values, min/max/mean/median, a histogram (numbers) or rows per month (dates). |
| **Missing values** | Real blanks **and disguised blanks** (`N/A`, `-`, `null`, `?`) per column, columns that are blank together, and the rows with the most gaps. |
| **Duplicates** | Exact copies, near copies (same after ignoring case/spaces) and **repeated document numbers**, classified as *line items of one invoice*, *exact copy* or *conflict* (same invoice number, different amount!). |
| **Descriptive statistics** | Mean, median, mode, standard deviation, quartiles, IQR, skewness, kurtosis, outliers (IQR and z-score), a normality test, category evenness, date ranges, and a Pearson/Spearman **correlation** heatmap with p-values. |
| **Quality score** | 0–100 from five dimensions: **completeness 30 %, validity 25 %, uniqueness 20 %, consistency 15 %, plausibility 10 %**. Grade A–E. Any serious problem (e.g. an invoice total that is not qty × price + GST) caps the grade at **B**. **Row health** = % of rows with no problem. |
| **Cleaning with options** | Trim spaces, standardise blanks, fix types (₹1,200 → 1200, dates → ISO), unify spellings, remove exact duplicates, fill missing values (median/mean/zero/most common) and flag or cap outliers. **Money, quantities, tax and IDs are never filled in or capped.** Every single change is logged (row, column, before, after). |
| **Two new files per analysis** | A **cleaned copy** (same format as the original, or CSV/Excel) and an **Excel quality report** with 8 sheets and charts. The original upload is **never** changed. |
| **New Analyze page** | Pick a dataset from your library (or upload one), choose cleaning options, run, then explore an 8-tab report. Old analyses keep their old dashboard. |

### Who can do what

| | Admin | Data analyst | Finance manager | Vendor |
|---|:-:|:-:|:-:|:-:|
| Run an analysis, change column mapping | ✓ | ✓ | | |
| Open reports, download cleaned file and Excel report | ✓ | ✓ | ✓ | |

---

# PART A · Update and check

### Step A1 · Remove the packages Phase 4 no longer needs
Open VS Code with the `D:\projects\AuditLensAI` folder. Open a terminal (**Ctrl + `**):
```powershell
cd D:\projects\AuditLensAI\backend
```
```powershell
npm install
```
This removes `axios` and `form-data` (they were only used to talk to FastAPI). **You should see** `removed 2 packages` or `up to date`.

**Optional:** open `backend\.env` in VS Code. If it has a line `ML_SERVICE_URL=...`, you may delete that line (it is no longer used; leaving it does no harm). Don't change anything else, and never share this file.

### Step A2 · Run the backend tests
```powershell
npm test
```
It takes 1–2 minutes (Python runs real analyses). **You should see:**
```
ℹ tests 19
ℹ pass 19
ℹ fail 0
```
(6 from Phase 2 + 6 from Phase 3 + **7 new** Phase 4 tests.) They use their own `*_test` databases and delete every file they create.

### Step A3 · Run the Python tests
Open a second terminal (click **+**):
```powershell
cd D:\projects\AuditLensAI\mlservices
```
```powershell
.\venv\Scripts\Activate.ps1
```
```powershell
python -m pytest test_analytics.py test_inspector.py -v
```
**You should see** `36 passed` (16 new analytics tests + 20 from Phase 3). The analytics tests check the
statistics against NumPy/SciPy, the quality-score arithmetic, the cleaning log, and that the original
file's SHA-256 fingerprint is unchanged after cleaning.

**Optional:** FastAPI is no longer used, so you may remove it from the venv:
```powershell
pip uninstall -y fastapi uvicorn python-multipart
```

### Step A4 · Try the engine by hand (optional, 1 minute)
Still in the `mlservices` terminal:
```powershell
'{"path":"datasets/synthetic/phase4_messy_invoices.csv"}' | python analyze_dataset.py > $env:TEMP\result.json
```
```powershell
Get-Content $env:TEMP\result.json -Raw | ConvertFrom-Json | Select-Object -ExpandProperty insights
```
You should see about 10 plain-English findings, starting with
*"Data quality is 97.02/100 (grade B …)"*. That is exactly what Node receives.

---

# PART B · Run the app

Only **one** terminal is needed now. Close the old Python/uvicorn terminal if it is still open (**Ctrl + C**).
```powershell
cd D:\projects\AuditLensAI\backend
```
```powershell
npm start
```
Open **http://localhost:8080/auditlens** and press **Ctrl + Shift + R** once (loads the new files).

Top right you should see three green pills: **API · Database · Python**. Hover a pill to see details.

---

# PART C · Test Phase 4 (tick each box)

### C1 · Upload the demo file
The file `mlservices\datasets\synthetic\phase4_messy_invoices.csv` is a **clearly labelled synthetic**
invoice file (42 rows) with problems planted on purpose (see `datasets\synthetic\README.md`).

- [ ] On **Analyze data**, click **Upload new file**, choose that file.
- [ ] In **2 · Cleaning options**, leave the defaults. Hover any option to read what it does.
- [ ] Click **Analyze & clean**. The bar shows the upload %, then the elapsed seconds while Python works (about 5–15 s).
- [ ] A toast says **grade B, quality score 97.55**. The file now appears (selected) under **From library**.

### C2 · Read the report
- [ ] **KPI cards:** quality score 97.6 (grade B), row health 45.2 %, 42 → 41 rows, 46 changes.
- [ ] **Overview:** the insights list and the 5-dimension chart (before vs after). Click the **High** chip: 5 serious issues, including *"5 row(s) where Total Amt is not Qty x Rate (+ GST)"* (rows 10, 19, 25, 32, 43), a future invoice date and a negative quantity.
- [ ] **Schema & mapping:** *Detected document type: Invoices*. `Inv No.` → Invoice number, `Total Amt` → Line/total amount, `GST` → Tax/GST. `Qty` shows **1 invalid** cell: row 14 `"ten"`.
- [ ] **Profile:** click `Qty` → histogram; click `Inv Date` → rows per month.
- [ ] **Missing values:** 4 disguised blanks (`N/A`, `null`, `-`) are counted as missing.
- [ ] **Duplicates:** row 27 is an exact copy of row 8; `INV-1011` appears on two rows with **different details** (conflict).
- [ ] **Statistics:** `Rate` is strongly right-skewed; the heatmap shows Rate ↔ GST r = 0.92.
- [ ] **Cleaning:** the steps, the removed row 27, and the change log (filter by step, search, **Change log CSV**).
- [ ] **Findings:** the row-level anomaly explorer from Phase 1.

### C3 · Downloads
- [ ] **Excel report** → open it: sheets *Summary, Quality issues, Columns, Statistics, Missing values, Duplicates, Cleaning log, Charts*.
- [ ] **Cleaned CSV** → open it: dates are `2026-03-05`, supplier spellings are unified, row 27 is gone, **Total Amt values are unchanged** (money is never altered).
- [ ] In **Upload center**, download the **original**: it is byte-for-byte the file you uploaded.

### C4 · Change the options
- [ ] Set **Cleaned file format = Excel (.xlsx)** and **Duplicate rows = Keep every row**. Run again.
- [ ] The button now says **Cleaned XLSX** and the row count stays 42.
- [ ] Reload the page: your options are remembered. **Reset to defaults** restores the safe defaults.

### C5 · Correct a column mapping
- [ ] **Schema & mapping** → change `Status` to *— not a business field —* → **Save mapping & re-run analysis**.
- [ ] The report refreshes; `Status` shows no field. Set it back to *Status* and save again: the badge says **Set by user**.
- [ ] Try mapping two columns to the same field: you get a clear error and nothing is saved.

### C6 · History and Upload center
- [ ] **Analysis history:** each card shows the grade and document type. **Open dashboard** shows the same 8-tab report.
- [ ] Older analyses (from Phases 1–3) still open with their old dashboard.
- [ ] **Upload center** → the **Analyze** icon on any file opens the Analyze page with that file selected.

### C7 · Roles
- [ ] As a **finance manager**: no Analyze page, but history reports open and both downloads work.
- [ ] As a **vendor**: no history at all.

---

# PART D · Where things are stored

| What | Where |
|---|---|
| Original uploads (never changed) | `backend/storage/originals/<companyId>/` |
| Cleaned copies | `backend/storage/cleaned/auditlens_<id>.<ext>` |
| Excel quality reports | `backend/storage/reports/auditlens_report_<id>.xlsx` |
| Analysis results | MongoDB `auditlens_ai` → `analysishistories` (`analyticsVersion: 4`) |
| Your column corrections | `datasets` → `columnMapping` |
| Business fields, synonyms, cleaning defaults | `mlservices/app/analytics/config.json` (read by **both** Python and Node) |

---

# PART E · Save to GitHub
```powershell
cd D:\projects\AuditLensAI
```
```powershell
git status
```
Check that `backend/.env` and `backend/storage` are **not** listed. Deleted files such as
`mlservices/app/main.py` and `backend/services/ml.services.js` are expected (FastAPI was removed).
```powershell
git add .
```
```powershell
git commit -m "Phase 4: data analytics, quality scoring and cleaning"
```
```powershell
git push
```

---

# Troubleshooting

| Problem | Cause | Fix |
|---|---|---|
| The **Python** pill is red | Node can't start Python | Check that `mlservices\venv` exists (`SETUP.md` Part B); restart `npm start` |
| *"Analysis failed"* with a Python message | The file has a problem Python reports | Read the message; open the file's report in the Upload center |
| The Analyze button stays grey | No dataset chosen | Pick a file under **From library**, or choose one under **Upload new file** |
| Old-looking page / no tabs | Cached files | **Ctrl + Shift + R** |
| *"is not a known business field"* | Old browser tab after an update | Reload the page |
| `EADDRINUSE :::8080` | The backend is already running | Use the running one, or stop it with **Ctrl + C** |
| Analysis takes > 1 minute | A very large file (hundreds of thousands of rows) | Normal; the limit is 5 minutes |

---

## Phase 4 is complete when

- [ ] `npm test` shows **19 pass** and `pytest test_analytics.py test_inspector.py` shows **36 passed**
- [ ] Only `npm start` is needed; the three status pills are green
- [ ] The demo file gives grade B with the planted problems found (Part C2)
- [ ] The cleaned file and the Excel report download, and the original is unchanged
- [ ] Options and mapping corrections change the result
- [ ] The code is on GitHub without `.env` or `storage`

When everything is ticked, reply **"Phase 4 confirmed"** and we move to **Phase 5: cross-file business auditing**.
For the viva, read the **Phase 4** section of `docs/viva-notes.md`.
