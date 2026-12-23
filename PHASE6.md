# AuditLens AI · Phase 6 guide (for complete beginners)

**Phase 6 = Machine learning model training → risk intelligence.**
Risk engines learn from audited invoice history what irregular invoices and risky vendors look like. You **train them in your
IDE** (Antigravity). The website then uses them in the backend to give every invoice line and every vendor a risk probability,
a band (high / medium / low) and plain-English reasons. The website never trains and never shows model or algorithm names.

Phases 1–5 must already work on your computer (`SETUP.md`, `PHASE2.md` … `PHASE5.md`).
Do the steps **in order**. Expect about **1 hour**, most of it waiting for the thorough training.

---

## What is new in Phase 6

| New thing | What it means in plain English |
|---|---|
| **Two risk engines** | *Invoice line risk*: how likely is this line to be irregular? *Vendor risk*: how likely is this vendor to send an irregular invoice **next quarter**? |
| **Training in the IDE** | `python train_models.py` in the Antigravity terminal, or the notebook `mlservices/notebooks/phase6_model_training.ipynb`. Both run the same code. |
| **Thorough training** | Logistic Regression, Random Forest, XGBoost and Isolation Forest are tuned with 5-fold cross-validation repeated 3 times (1,590 model fits for invoice lines), combined into an ensemble, calibrated and tested on the most recent data they never saw. |
| **Engine files** | `mlservices/models/<task>/<run>/` holds `engine.joblib`, `metadata.json` (all metrics + SHA-256 fingerprint) and `training_report.xlsx`. `active.json` says which run the website uses. |
| **Risk intelligence page** | Shows what each engine learnt (quality grade, how many problems it caught on unseen data, the signals it relies on), scores a file from your library, and lists the riskiest rows with reasons. CSV of every row. |
| **Vendors page** | New column **Risk next period** from the latest vendor scoring (names are matched even with "Pvt. Ltd.", "M/s" or different capitals). |
| **Upload center** | New target icon on each file: **Score risk**. |
| **No model names on the website** | The site shows probabilities, bands and reasons only. Model details are in the IDE output and the Excel training report. |

### Who can do what

| | Admin | Data analyst | Finance manager | Vendor |
|---|:-:|:-:|:-:|:-:|
| Open Risk intelligence, score files, see vendor risk | ✓ | ✓ | ✓ | |
| Train engines (in the IDE, on the computer that runs the backend) | whoever has the project | | | |

---

# PART A · Check

### Step A1 · Run the Python tests
Open **Antigravity** with the `D:\projects\AuditLensAI` folder. Open a terminal (**Ctrl + `**):
```powershell
cd D:\projects\AuditLensAI\mlservices
```
```powershell
.\venv\Scripts\Activate.ps1
```
```powershell
python -m pytest test_ml.py test_audit.py test_analytics.py test_inspector.py -v
```
It takes about 1–2 minutes. **You should see** `75 passed` (22 new Phase 6 tests + 17 audit + 16 analytics + 20 inspector).
The Phase 6 tests train small "quick" engines in a temporary folder; your `models` folder is not touched.

No new packages are needed: scikit-learn, XGBoost, joblib, matplotlib and ipykernel are already in `requirements.txt`.

### Step A2 · Run the backend tests
Open a second terminal (click **+**):
```powershell
cd D:\projects\AuditLensAI\backend
```
```powershell
npm test
```
It takes about 1–2 minutes. **You should see:**
```
ℹ tests 33
ℹ pass 33
ℹ fail 0
```
(6 Phase 2 + 6 Phase 3 + 7 Phase 4 + 6 Phase 5 + **8 new** Phase 6 tests.) They use their own `*_test` databases and a
temporary engine folder, and delete everything they create.

---

# PART B · Train the risk engines in Antigravity

The training file is `mlservices\datasets\synthetic\phase6_ml\invoice_history_labelled.csv`: **22,124 invoice lines, 968 of
them marked irregular** (clearly labelled synthetic data, see `datasets\synthetic\README.md`). Use **one** of the two ways.

### Way 1 · The terminal (recommended)
In the first terminal (still in `mlservices` with the venv active):
```powershell
python train_models.py
```
That trains **both** engines with the **thorough** profile and makes them active. You see the progress live, for example:
```
[10:15:02 +   12s] Random Forest: 24 setting(s) × 15 folds = 360 fits on 8 worker(s)…
[10:15:40 +   50s]   36/360 fits · 38 s
```

**How long it takes:** about **20–30 minutes** for both engines on a computer with 16–20 CPU threads, and up to about
**1 hour** on a 4-core laptop. Most of the time goes into Random Forest. The computer will be busy (fans on); that is normal.
Keep the terminal open until you see `Done in … s.`

At the end of each engine it prints a summary like this (your numbers will be close, not identical):
```
== Invoice line risk: final engine XGBoost · quality Excellent ==
   test ROC-AUC 0.98 · PR-AUC 0.88 (chance 0.044) · recall 85% · precision 82% · Brier 0.03
```

Useful options:

| Command | What it does |
|---|---|
| `python train_models.py --profile quick` | A first look in **about 1 minute** (smaller search). Fine for trying things, not for the final engine. |
| `python train_models.py --task vendor` | Train only one engine (`transaction` or `vendor`). |
| `python train_models.py --list` | Show every saved run, its test results and which one is active (`*`). |
| `python train_models.py --publish vendor 20261222-101500` | Make an older run active again (roll back). |
| `python train_models.py --no-publish` | Save the run without making it active (to compare first). |
| `python train_models.py --threshold recall --recall-target 0.9` | Choose the alert threshold to catch at least 90 % of problems (more alerts). |
| `python train_models.py --file my_file.xlsx --label "Fraud?" --positive Yes` | Train on your own labelled file. |
| `python train_models.py --help` | All options. |

### Way 2 · The notebook
1. In Antigravity open `mlservices\notebooks\phase6_model_training.ipynb`.
2. Click **Select Kernel** (top right) → **Python Environments** → choose `mlservices\venv\Scripts\python.exe`.
   If it asks to install *ipykernel*, click **Install**.
3. In the first code cell, keep `PROFILE = "thorough"` (or `"quick"` for a 1-minute try).
4. Click **Run All**. Section 5 is the long one (same time as Way 1). The other sections show the data, the features, the split,
   the search plan, the model comparison table, ROC and precision–recall curves, confusion matrices, calibration charts,
   permutation importance and the riskiest test rows with their reasons.

### Step B3 · Look at what was saved
```powershell
python train_models.py --list
```
Open the newest `mlservices\models\transaction\<run>\training_report.xlsx` in Excel: Summary, Model comparison, Tuning (every
setting tried), Best model (confusion matrix, top-5 % / top-10 % capture, calibration), Feature importance, Features, Test examples
and Charts. This report is for you and your examiners; the website does not show it.

---

# PART C · Run the app

```powershell
cd D:\projects\AuditLensAI\backend
```
```powershell
npm start
```
Open **http://localhost:8080/auditlens** and press **Ctrl + Shift + R** once (loads the new files).
The backend picks up newly trained engines immediately; no restart is needed after training.

---

# PART D · Test Phase 6 (tick each box)

### D1 · Upload the file to score
- [ ] **Upload center** → upload `mlservices\datasets\synthetic\phase6_ml\invoices_to_score.csv` (2,182 rows, July–September 2026, no labels).

### D2 · The engines
- [ ] The sidebar has **Risk intelligence**. Open it.
- [ ] **Risk engines** shows *Invoice line risk* and *Vendor risk* as **Ready** with a grade (*Excellent* / *Very good*),
      how many irregular rows each caught on unseen data, and the signals it relies on (e.g. *Price vs usual item price*).
- [ ] No page shows Logistic Regression, Random Forest, XGBoost, Isolation Forest or "ensemble".

### D3 · Score invoice lines
- [ ] Choose **Invoice line risk**, the file `invoices_to_score.csv`, click **Score risk**. It takes a few seconds.
- [ ] About **60–100 high-risk lines** of 2,182. **Expected problems** is close to **83** (the true number in the answer key),
      because the probabilities are calibrated.
- [ ] The list starts with lines whose reasons make sense, such as *"dated on a weekend"*, *"amount 58,416 is 4.3× this vendor's
      usual 13,228"*, *"2 other just-below-limit invoice(s) from this vendor within 7 days"*.
- [ ] The band chips (*High*, *Medium*, *Low*) filter the list; **Show 50 more** loads more rows.
- [ ] **All scores (CSV)** downloads `risk_scores_transaction.csv` with every row.

Check against the answer key (in the `mlservices` terminal; change the path if your downloads go elsewhere):
```powershell
$key = Import-Csv datasets\synthetic\phase6_ml\invoices_to_score_answer_key.csv | Group-Object Row -AsHashTable -AsString
```
```powershell
(Import-Csv $HOME\Downloads\risk_scores_transaction.csv | Select-Object -First 50 | Where-Object { $key[$_.'File row'].Irregular -eq '1' }).Count
```
- [ ] At least **40 of the top 50** rows are real problems (the quick engine already finds 43).

### D4 · Score vendors
- [ ] Choose **Vendor risk**, the same file, **Score risk**. One row per vendor (latest quarter **2026Q3**), riskiest first, with
      reasons such as *"prices deviate 25 % from usual on average"*.

### D5 · Vendors page
- [ ] **Vendors** → add two vendors from the scored list, one with a different spelling, e.g. `M/s SAPPHIRE HARDWARE SUPPLIES Pvt. Ltd.`
- [ ] The **Risk next period** column shows their band and probability; a vendor with no recent invoices says so.

### D6 · Shortcuts and history
- [ ] **Upload center** → the target icon on a file opens Risk intelligence with that file chosen.
- [ ] **Scored files** lists every scoring; **Open** shows it again.
- [ ] **Team & company → Activity**: "scored the risk of invoices_to_score.csv (… high risk of …)".

### D7 · Roles
- [ ] As a **finance manager** or **data analyst**: Risk intelligence works.
- [ ] As a **vendor**: no Risk intelligence page and no risk column.

### D8 · Retrain and roll back (optional)
- [ ] `python train_models.py --task vendor --profile quick`, then reload the page: the vendor engine's *trained* date changes.
- [ ] `python train_models.py --list`, then `--publish vendor <older run>`: the older engine is active again.

---

# PART E · Where things are stored

| What | Where |
|---|---|
| Trained engines, metrics, Excel training reports | `mlservices/models/<task>/<run>/` (git-ignored, rebuilt with `train_models.py`) |
| Which engine the website uses | `mlservices/models/<task>/active.json` (run id + SHA-256) |
| Scored files (top 1,000 rows, summary) | MongoDB `auditlens_ai` → `riskScores` |
| CSV of every scored row | `backend/storage/risk_scores/` |
| Tasks, training profiles, limits | `mlservices/app/ml/config.json` (read by Python and Node) |
| Training code | `mlservices/app/ml/` (`features.py`, `training.py`, `explain.py`, `registry.py`, `engine.py`, `report.py`) |
| Demo files and their generator | `mlservices/datasets/synthetic/phase6_ml/`, `make_phase6_ml.py` |

The engines are not in Git (they can be tens of MB and are rebuilt in minutes). On a new computer, run `python train_models.py`
once before using Risk intelligence.

---

# PART F · Save to GitHub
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
git commit -m "Phase 6: machine learning risk engines"
```
```powershell
git push
```

---

# Troubleshooting

| Problem | Cause | Fix |
|---|---|---|
| Engines show **Not trained yet** | No engine in `mlservices/models` | Part B, then reload the page |
| *"…does not match its fingerprint (SHA-256)"* | `engine.joblib` was changed or copied over | Train again (Part B) |
| `python` is not recognised / wrong packages | The venv is not active | `.\venv\Scripts\Activate.ps1` in `mlservices` |
| Notebook: *No kernel* or *ipykernel missing* | Kernel not chosen | Select Kernel → `mlservices\venv\Scripts\python.exe`, install ipykernel when asked |
| Training is slow or the PC is busy | Thorough training uses all CPU cores | Normal (20–60 min). Use `--profile quick` to try things |
| *"…missing most of the columns the risk engine learnt from"* | The file has no dates, prices or items | Fix the column mapping on **Analyze data** (Phase 4) or use a fuller file |
| Vendor column says *No recent invoices* | The name is not in the last vendor scoring | Score a recent file for **Vendor risk**; check the spelling |
| Old-looking page | Cached files | **Ctrl + Shift + R** |

---

## Phase 6 is complete when

- [ ] The pytest command shows **75 passed** and `npm test` shows **33 pass**
- [ ] `python train_models.py` finishes and `--list` shows both engines active, graded *Excellent* or *Very good*
- [ ] The Excel training report opens and compares all models
- [ ] Scoring `invoices_to_score.csv` finds at least 40 real problems in the top 50 rows, with sensible reasons
- [ ] Vendor risk appears on the Vendors page, and no page names a model or algorithm
- [ ] The code is on GitHub without `.env`, `storage` or `mlservices/models`

When everything is ticked, reply **"Phase 6 confirmed"** and we move to **Phase 7: TensorFlow Autoencoder**.
For the viva, read the **Phase 6** section of `docs/viva-notes.md`.
