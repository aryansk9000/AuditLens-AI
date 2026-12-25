# AuditLens AI · Phase 8 guide (for complete beginners)

**Phase 8 = hybrid detection and model comparison → "Overall risk".**
Phases 6 and 7 gave you separate engines. Phase 8 combines them with audit rules into **one risk score per invoice line**, and
compares every detector fairly on the same data. **You** train it in the IDE terminal; the website only uses the result.

Phases 1–7 must already work. Do the steps **in order**. Expect about **45 minutes**, part of it waiting for the training.

---

## What is new in Phase 8

| New thing | What it means in plain English |
|---|---|
| **Overall risk** | One probability per invoice line, made from known problems, unusual patterns, audit rules and, if it helps, the vendor's history. |
| **Learnt weights** | The program learns how much to trust each kind of evidence from past months. More evidence can only raise the risk. |
| **11 audit rules** | Exact copy, possible duplicate, amount ≠ quantity × price, unusual price or quantity, round amount on a weekend, tax rate, due dates, split invoice, zero or negative values. |
| **Agreement** | How many independent checks point at a line. When all three agree, look there first. |
| **Possible new kinds** | Lines that look unusual but resemble no known problem. Most turn out to be harmless; it is a list for a quick look, not a list of errors. |
| **Model comparison** | Logistic Regression, Random Forest, XGBoost, Isolation Forest, autoencoder, audit rules and the hybrid, on the same unseen lines, in an Excel report. |
| **Analyze data page** | For invoice files it now uses the overall risk engine instead of the simple check from Phase 1. Other files keep the simple check. |

The website still shows no model or method names. Admins, data analysts and finance managers can use it (`risk:use`).

---

# PART A · Check that everything is ready

Nothing new has to be installed.

### Step A1 · Open the terminal
In **Antigravity**, open `D:\projects\AuditLensAI`, then a terminal (**Ctrl + `**):
```powershell
cd D:\projects\AuditLensAI\mlservices
```
```powershell
.\venv\Scripts\Activate.ps1
```

### Step A2 · Run the check
```powershell
python train_hybrid.py --check
```
This trains nothing and takes about half a minute. **You should see** (your run numbers will differ):
```
  OK  TensorFlow 2.22.0, Python 3.12.10, 20 CPU threads
  OK  invoice_history_labelled.csv: 22,124 invoice lines, 968 irregular, 21 features, 11 audit rules, 1,485 vendor-quarters
  OK  settings for invoice line risk: run 20261222-233325 (thorough)
  OK  settings for unusual patterns: run 20261224-003213 (thorough)
  OK  settings for vendor risk: run 20261222-233748 (thorough)
  OK  thorough plan: 5 periods to learn the combination, one final test, every kind of problem hidden once, then the engine for the website
Everything is ready. Start the training with:  python train_hybrid.py
```
If a line says `defaults`, train that phase first (`PHASE6.md` or `PHASE7.md`). Phase 8 uses their best settings.

---

# PART B · Train and compare (full training)

Use **one** of the two ways. Both run the same code.

### Way 1 · The terminal (recommended)
```powershell
python train_hybrid.py
```
**How long it takes:** an estimated **10–25 minutes** on a 20-thread PC. This full training had not been timed when this guide was
written. After every step the program says how many minutes are left; hiding the kinds of problems (after step 6) comes on top.
Keep the terminal open and stop the computer from going to sleep. **Ctrl + C** cancels; nothing is saved or changed.

**A successful finish looks like this** (the numbers are yours):
```
== Model comparison on the most recent 4,425 invoice lines, 2026-01-05 to 2026-06-30 ==
   Detector                PR-AUC  ROC-AUC  Precision  Recall     F1
   ...                      0....    0....        ..%     ..%  0....
== Overall risk: quality ... ==
   - On the unseen test data ... the hybrid caught ..% of irregular lines ...
   - The best single detector is ... The hybrid's difference is ... (95 % range ... to ...): ...
Done in .. min. Reload the Risk intelligence page in the website.
```

> **What if the hybrid does not beat the best single detector?** That is a valid result, and the report says so. XGBoost learnt from
> hundreds of examples of exactly these problems (test PR-AUC 0.89 in Phase 6), so there is little left to gain on *known* problems.
> The hybrid adds agreement, reasons from rules and the list of new kinds. Report the numbers you get; do not tune until it "wins".

### Way 2 · The notebook
1. Open `mlservices\notebooks\phase8_hybrid.ipynb`.
2. **Select Kernel** → **Python Environments** → `mlservices\venv\Scripts\python.exe`.
3. Keep `PROFILE = "thorough"` and click **Run All**. Section 4 is the long one.

### Step B2 · Look at the report
```powershell
python train_hybrid.py --list
```
**Overall risk** should show one run with a `*` (active). Open `mlservices\models\overall\<run>\comparison_report.xlsx`:
Summary, Model comparison, Kinds of problems, New kinds, Combination (weights), Agreement, Audit rules, Settings, Test examples, Charts.

### Useful options

| Command | What it does |
|---|---|
| `python train_hybrid.py --profile quick` | Optional first look, about a minute (estimate). It never replaces a thorough engine by itself. |
| `python train_hybrid.py --no-publish` | Save a run without making it active. |
| `python train_hybrid.py --publish 20261224-101500` | Make a saved run active. |
| `python train_hybrid.py --file my_file.xlsx --label "Fraud?" --positive Yes` | Learn from your own audited file (1,000+ dated lines, 50+ irregular). |

---

# PART C · Run the tests

These train nothing (about half a minute). **You should see** `21 passed`:
```powershell
python -m pytest test_hybrid.py -v
```
This one **really trains** a small temporary engine (about a minute, estimate). **You should see** `3 passed`:
```powershell
python -m pytest test_hybrid_training.py -v
```
The tests of the earlier phases. `test_ml.py`, `test_analytics.py` and `test_autoencoder_training.py` train small engines too.
**You should see** `92 passed`:
```powershell
python -m pytest test_autoencoder.py test_autoencoder_training.py test_ml.py test_audit.py test_analytics.py test_inspector.py
```
Backend tests, in a second terminal (the Phase 4 and Phase 6 ones train small engines). **You should see** `pass 43` and `fail 0`:
```powershell
cd D:\projects\AuditLensAI\backend
```
```powershell
npm test
```
All tests use temporary folders and their own `*_test` databases.

---

# PART D · Run the app

If the backend is already running, stop it with **Ctrl + C** first: Phase 8 changed its settings, so it needs **one** restart.
```powershell
cd D:\projects\AuditLensAI\backend
```
```powershell
npm start
```
Open **http://localhost:8080/auditlens** and press **Ctrl + Shift + R** once. After later trainings no restart is needed.

---

# PART E · Test Phase 8 (tick each box)

### E1 · The engine
- [ ] **Risk intelligence** shows four engines. **Overall risk** is first, **Ready**, with a grade.
- [ ] No page shows the words hybrid, XGBoost, autoencoder, Isolation Forest or any other method.

### E2 · Score a file
- [ ] Choose **Overall risk** (already selected) and `invoices_to_score.csv` (uploaded in Phase 6; otherwise upload it from
      `mlservices\datasets\synthetic\phase6_ml\`). Click **Score risk**.
- [ ] You see high, medium and low risk lines, the expected number of problems, **How many checks agree** and **Audit rules broken**.
- [ ] Lines in the list have reasons and small labels: *Known problem*, *Unusual*, *Audit rule*.
- [ ] The chip **Possible new kinds** filters to unusual lines that resemble no known problem.
- [ ] **All scores (CSV)** downloads `risk_scores_overall.csv`.

### E3 · Compare with the answer key (in the `mlservices` terminal)
```powershell
$key = Import-Csv datasets\synthetic\phase6_ml\invoices_to_score_answer_key.csv | Group-Object Row -AsHashTable -AsString
```
```powershell
(Import-Csv $HOME\Downloads\risk_scores_overall.csv | Select-Object -First 50 | Where-Object { $key[$_.'File row'].Irregular -eq '1' }).Count
```
- [ ] At least **38 of the top 50** are real problems. Picking 50 lines at random would find about 2.

### E4 · A problem nobody has labelled
- [ ] Copy `invoices_to_score.csv`, open the copy in Excel, and on one ordinary line change **Tax** to three times its value. Save it as
      CSV, upload it and score it for **Overall risk**.
- [ ] That line is at least *medium* with a reason about its **tax rate**, although no training example ever had a wrong tax rate.

### E5 · Analyze data, history and roles
- [ ] **Analyze data** → `invoices_to_score.csv` → the findings contain **Overall risk (AI)** with reasons.
- [ ] **Scored files** lists the scoring as *Overall risk*; **Team & company → Activity** shows it too.
- [ ] A **vendor** user has no Risk intelligence page.

---

# PART F · Where things are stored

| What | Where |
|---|---|
| Engine used by the website | `mlservices/models/overall/<run>/engine.joblib` (git-ignored). It has its own copy of every detector, so training Phase 6 or 7 again does not change it: run Phase 8 again afterwards. |
| Results and Excel report | `metadata.json` and `comparison_report.xlsx` in the same folder |
| Active run | `mlservices/models/overall/active.json` |
| Scored files | MongoDB `riskScores` (task `overall`) and `backend/storage/risk_scores/` |
| Code | `mlservices/app/ml/`: `rules.py`, `hybrid.py` (website engine), `hybrid_training.py`, `hybrid_report.py` |

On another computer, train once before using the page: engines are not in Git.

---

# PART G · Save to GitHub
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
git commit -m "Phase 8: hybrid detection and model comparison"
```
```powershell
git push
```

---

# Troubleshooting

| Problem | Cause | Fix |
|---|---|---|
| `No module named ...` | The venv is not active | Step A1 |
| Nothing happens for half a minute | TensorFlow is starting | Wait |
| **Overall risk** shows *Not trained yet* | No active run | Part B, then reload the page |
| Only three engines, or *"Task must be one of…"* | The backend still runs the old version | Restart it (Part D) |
| *"(saved, not active)"* after a quick run | A thorough engine is active and stays active | `--publish <run>` if you really want the quick one |
| *"at least 80 % of the lines need a readable invoice date"* | The hybrid learns from earlier months | Use a history with invoice dates |
| *"…does not match its fingerprint"* | `engine.joblib` was changed | Train again |
| Analyze data shows *Unusual pattern (AI)* instead of *Overall risk (AI)* | The file is no invoice list, has under 50 lines, or the engine is not trained | Expected; otherwise Part B |

---

## Phase 8 is complete when

- [ ] `python train_hybrid.py` finished and `--list` shows an active **Overall risk** run
- [ ] The Excel report opens and you can say which detector was best and whether the hybrid's lead is real
- [ ] The tests in Part C pass
- [ ] The website scores a file for overall risk, with agreement and reasons and without method names
- [ ] The code is on GitHub without `.env`, `storage` or `mlservices/models`

When everything is ticked, reply **"Phase 8 confirmed"** and we move to **Phase 9: Dashboard and reporting**.
For the viva, read the **Phase 8** section of `docs/viva-notes.md`.
