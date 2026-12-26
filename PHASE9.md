# AuditLens AI · Phase 9 guide (for complete beginners)

**Phase 9 = dashboard and reporting.**
Phases 3 to 8 each have their own page. Phase 9 puts their results on **one dashboard** and turns them into a **management report**
(PDF and Excel). Nothing has to be trained and nothing has to be installed.

Phases 1–8 must already work. Do the steps **in order**. Expect about **30 minutes**.

---

## What is new in Phase 9

| New thing | What it means in plain English |
|---|---|
| **Dashboard** | The first page after signing in: files, data quality, audit findings, exposure, high-risk lines, verified savings. |
| **What needs attention** | The most important points as sentences, with a link to the right page. |
| **Charts** | Findings by check, high-risk lines by vendor, quality by file, exposure and savings per audit. Each has a **Show table** button. |
| **Vendors to watch** | Joins risk scores, audit findings and vendor risk by vendor name and shows how many of these checks agree. |
| **Period** | 30 days, 90 days, 12 months or all time. |
| **First steps** | A short checklist until every part has been used once. |
| **Reports** | One click makes a PDF (to read or print) and an Excel workbook (longer lists, editable charts). Saved reports never change. |

Admins, data analysts and finance managers can use both pages. Vendor users cannot. No page or report names a model or method.

### How the numbers are counted
- **Data quality:** the latest analysis of every file, so analysing a file twice does not count twice.
- **Findings and exposure:** the **latest** audit in the period. Audits are never added up, because they can cover the same invoices.
- **Open exposure:** the audit's exposure without findings you dismissed or resolved.
- **High-risk lines:** the latest scored file (overall risk, otherwise invoice line risk).
- **Verified savings:** amounts confirmed with evidence in the period, added up.

---

# PART A · Start the app

If the backend is already running, stop it with **Ctrl + C** first: Phase 9 adds new pages, so it needs **one** restart.
In **Antigravity**, open `D:\projects\AuditLensAI`, then a terminal (**Ctrl + `**):
```powershell
cd D:\projects\AuditLensAI\backend
```
```powershell
npm start
```
Open **http://localhost:8080/auditlens** and press **Ctrl + Shift + R** once. The new database collection is created automatically.

---

# PART B · Test Phase 9 (tick each box)

### B1 · The dashboard
- [ ] After signing in you land on the **Dashboard**. It is the first item in the menu.
- [ ] **First steps** shows what you have already done. Parts you have not used show a dash (—), not an invented number.

### B2 · Fill it
- [ ] **Business audit:** run an audit with the files from `mlservices\datasets\synthetic\phase5_audit\`.
- [ ] **Risk intelligence:** score `invoices_to_score.csv` (in `mlservices\datasets\synthetic\phase6_ml\`) for **Overall risk**.
- [ ] Back on the dashboard, the tiles, charts, riskiest lines, largest findings and vendors are filled.
- [ ] The number of findings is the same as on the audit page, and the number of high-risk lines the same as on the risk page.

### B3 · Use it
- [ ] Point at a bar: a box shows the exact values. **Show table** shows the same numbers as a table.
- [ ] Change the period: dates and numbers change. An old file only appears in a longer period.
- [ ] On the audit page, **dismiss** a finding that has an exposure (a reason is required). On the dashboard, **Open exposure** goes down
      by that amount.

### B4 · Reports
- [ ] Click **Create report**, enter a title and click **Create report** again. It takes a few seconds.
- [ ] **PDF** and **Excel** download. The first PDF page shows the same numbers as the dashboard for that period.
- [ ] The Excel file has the sheets Summary, Audit findings, Audit history, Risky invoice lines, Vendors to watch and Data quality
      (a part you have not used is left out).
- [ ] The dashboard's **Recent activity** shows that you created the report (admins only).

### B5 · Roles
- [ ] An **analyst** and a **finance** user land on the dashboard and can create reports.
- [ ] A **vendor** user has no Dashboard and no Reports page.

---

# PART C · Run the tests

In a second terminal:
```powershell
cd D:\projects\AuditLensAI\mlservices
```
```powershell
.\venv\Scripts\Activate.ps1
```
Report tests; they train nothing (about half a minute). **You should see** `9 passed`:
```powershell
python -m pytest test_report.py -v
```
The Phase 9 API tests alone; they train nothing either. **You should see** `pass 6` and `fail 0`:
```powershell
cd D:\projects\AuditLensAI\backend
```
```powershell
node --test tests/phase9.dashboard.test.js
```
All backend tests. The Phase 4 and Phase 6 ones train small engines. **You should see** `pass 49` and `fail 0`:
```powershell
npm test
```
`npm test` now runs one file after the other. Before, the files ran at the same time and could disturb each other's file counts.

---

# PART D · Where things are stored

| What | Where |
|---|---|
| Saved reports | `backend/storage/management_reports/` (git-ignored) and MongoDB `managementReports` |
| Numbers for dashboard **and** report | `backend/services/overview.service.js` |
| API | `backend/controllers/dashboard.controller.js`, `backend/routes/dashboard.routes.js` |
| PDF and Excel | `mlservices/build_report.py`, `mlservices/app/reporting/management.py` |
| Pages | `frontend/dashboard.html`, `dashboard.js`, `reports.html`, `reports.js` |

---

# PART E · Save to GitHub
```powershell
cd D:\projects\AuditLensAI
```
```powershell
git status
```
Check that `backend/.env`, `backend/storage` and `mlservices/models` are **not** listed.
```powershell
git add .
```
```powershell
git commit -m "Phase 9: dashboard and reporting"
```
```powershell
git push
```

---

# Troubleshooting

| Problem | Cause | Fix |
|---|---|---|
| *Cannot GET /dashboard*, or the page stays empty | The backend still runs the old version | Restart it (Part A) |
| The menu has no **Dashboard** | The browser shows an old file | **Ctrl + Shift + R** |
| Tiles show a dash (—) | That part was not used in this period | Choose **All time**, or do step B2 |
| *"There is nothing to report…"* | No analysis, audit or score in the period | Choose a longer period |
| Tables instead of charts | Chart.js loads from the internet | Connect to the internet and reload |
| *"Could not start Python…"* when creating a report | `mlservices\venv` is missing | Do the Python steps in `SETUP.md` |
| Excel opens the file in *Protected View* | Normal for downloaded files | **Enable Editing** if you want to change it |

---

## Phase 9 is complete when

- [ ] The dashboard shows your audit, risk and quality results
- [ ] A PDF and an Excel report download and match the dashboard
- [ ] The tests in Part C pass
- [ ] The code is on GitHub without `.env`, `storage` or `mlservices/models`

When everything is ticked, reply **"Phase 9 confirmed"** and we move to **Phase 10: Power BI integration**.
For the viva, read the **Phase 9** section of `docs/viva-notes.md`.
