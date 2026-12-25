# AuditLens AI · Phase 7 guide (for complete beginners)

**Phase 7 = TensorFlow autoencoder → "Unusual patterns".**
The Phase 6 engines learnt from _examples of problems_. This new engine learns only what **normal** invoice lines look like, so
it can point out lines that are different in ways nobody has labelled before. **You** train it in the IDE terminal; the website
only uses the result.

Phases 1–6 must already work. Do the steps **in order**. Expect about **1 hour**, most of it waiting for the training.

---

## What is new in Phase 7

| New thing                             | What it means in plain English                                                                                                                                                                              |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Autoencoder (TensorFlow)**          | A neural network that squeezes an invoice line through a narrow middle and rebuilds it. It learns from normal lines only. A line it cannot rebuild, or that lands where normal lines never are, is unusual. |
| **Full training**                     | 152 small networks: 36 settings compared on 3 later periods, the best 5 repeated with other random starts, then 7 networks averaged for the final test and 7 for the website.                               |
| **"Unusual patterns" on the website** | A third engine on the **Risk intelligence** page. Every invoice line gets an unusualness score from 0 to 100 (50 = alert), a band (_Very unusual_, _Unusual_, _Typical_) and the reasons.                   |
| **Not a probability**                 | "Unusual" does not mean "wrong". The score says how different a line is from normal business.                                                                                                               |
| **Fast scoring**                      | The website does not start TensorFlow. The trained weights are copied into a small engine that gives the same answer.                                                                                       |
| **No method names on the website**    | As in Phase 6, model details are only in the terminal, the notebook and the Excel report.                                                                                                                   |

Admins, data analysts and finance managers can use it (the same `risk:use` permission as Phase 6). Vendors cannot.

---

# PART A · Check the installation

You should not need to install anything: TensorFlow came with `requirements.txt` in Phase 1.

### Step A1 · Open the terminal

In **Antigravity**, open `D:\projects\AuditLensAI`, then a terminal (**Ctrl + `**):

```powershell
cd D:\projects\AuditLensAI\mlservices
```

```powershell
.\venv\Scripts\Activate.ps1
```

You should see `(venv)` at the start of the line.

### Step A2 · Check that everything is ready

```powershell
python train_autoencoder.py --check
```

This trains nothing. It takes about half a minute, because TensorFlow is slow to start. **You should see:**

```
  OK  TensorFlow 2.22.0, Keras 3.16.0, Python 3.12.10, 20 CPU threads
  OK  invoice_history_labelled.csv: 22,124 invoice lines, 968 irregular, 19 features, 10 quarters
  OK  thorough training would train 152 networks
Everything is ready. Start the training with:  python train_autoencoder.py
```

**Only if it says `No module named 'tensorflow'`** (or another missing library), install the libraries and repeat Step A2:

```powershell
pip install -r requirements.txt
```

---

# PART B · Train the engine (full training)

Use **one** of the two ways. Both run the same code.

### Way 1 · The terminal (recommended)

```powershell
python train_autoencoder.py
```

**How long it takes:** an estimated **25–45 minutes** on a 20-thread PC, longer on a slower one. The full training had not been
timed when this guide was written, but the program tells you how many minutes are left after every network:

```
[10:15:40 +   62s]   3/152 networks · setting 1/36: PR-AUC 0.6.., 84 epochs · about .. min left
```

Keep the terminal open and stop the computer from going to sleep. To cancel, press **Ctrl + C**; nothing is saved or changed.

**A successful finish looks like this** (your numbers will differ):

```
== Unusual patterns: quality Very good ==
   test ROC-AUC 0.9.. · PR-AUC 0.6.. (chance 0.04.) · recall ..% · precision ..%
   - The networks learnt from ... normal lines only; they never saw an irregular example.
   - Isolation Forest on the same normal lines reaches PR-AUC 0.4..: the autoencoder is better (+0.1..).
   - Caught by kind of problem: ...
Done in .. min. Reload the Risk intelligence page in the website.
```

Small trials during development reached a test PR-AUC of about 0.5 to 0.65. If your result is far below 0.45, keep the output and
ask for help.

> **Why are the numbers lower than Phase 6 (PR-AUC 0.89)?** Phase 6 was shown hundreds of examples of these exact problems. This
> engine was shown none. Its value is catching what Phase 6 has never been taught. Phase 8 combines both.

### Way 2 · The notebook

1. Open `mlservices\notebooks\phase7_autoencoder.ipynb`.
2. **Select Kernel** → **Python Environments** → `mlservices\venv\Scripts\python.exe`.
3. Keep `PROFILE = "thorough"` in the first code cell and click **Run All**. Section 4 is the long one.

### Step B2 · Look at what was saved

```powershell
python train_autoencoder.py --list
```

Under **Unusual patterns** you should see one run with a `*` (active). Then open
`mlservices\models\pattern\<run>\training_report.xlsx` in Excel: Summary, Network (layers), Settings tried, Test results
(comparison with Isolation Forest and the kinds of problems caught), Feature importance, Learning curves, Test examples, Charts.

### Useful options

| Command                                                                           | What it does                                                                             |
| --------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `python train_autoencoder.py --profile quick`                                     | Optional first look: 6 networks, about a minute. Not for the final engine.               |
| `python train_autoencoder.py --no-publish`                                        | Save a run without making it active.                                                     |
| `python train_autoencoder.py --publish 20261223-101500`                           | Make an older run active again.                                                          |
| `python train_autoencoder.py --file my_file.xlsx --label "Fraud?" --positive Yes` | Learn from your own file.                                                                |
| `python train_autoencoder.py --file my_file.xlsx --label none`                    | Learn from a file **without any audit results**. It then cannot measure its own quality. |

---

# PART C · Run the tests

These tests train nothing (about half a minute). **You should see** `15 passed`:

```powershell
python -m pytest test_autoencoder.py -v
```

This one really trains a small temporary network (about a minute). **You should see** `2 passed`:

```powershell
python -m pytest test_autoencoder_training.py -v
```

The tests of the earlier phases (the Phase 6 ones train small engines too). **You should see** `75 passed`:

```powershell
python -m pytest test_ml.py test_audit.py test_analytics.py test_inspector.py
```

Backend tests, in a second terminal. **You should see** `pass 38` and `fail 0`:

```powershell
cd D:\projects\AuditLensAI\backend
```

```powershell
npm test
```

All tests use temporary folders and their own `*_test` databases.

---

# PART D · Run the app

If the backend is already running, stop it with **Ctrl + C** first: Phase 7 changed its settings, so it needs **one** restart.

```powershell
cd D:\projects\AuditLensAI\backend
```

```powershell
npm start
```

Open **http://localhost:8080/auditlens** and press **Ctrl + Shift + R** once. After later trainings no restart is needed.

---

# PART E · Test Phase 7 (tick each box)

### E1 · The engine

- [ ] **Risk intelligence** shows three engines. **Unusual patterns** is **Ready**, with a grade and "without being shown any problem".
- [ ] No page shows the words autoencoder, neural network, TensorFlow or Isolation Forest.

### E2 · Score a file

- [ ] Choose **Unusual patterns** and `invoices_to_score.csv` (uploaded in Phase 6; otherwise upload it from
      `mlservices\datasets\synthetic\phase6_ml\`). Click **Score risk**. It takes a few seconds.
- [ ] The result says "… very unusual invoice lines of 2,182". Most lines are _Typical_.
- [ ] Each unusual line has a score, "more unusual than … of normal lines" and reasons such as _"dated on a weekend"_.
- [ ] The chips _Very unusual_, _Unusual_ and _Typical_ filter the list. Typical lines say "Nothing unusual".
- [ ] **All scores (CSV)** downloads `risk_scores_pattern.csv`.

### E3 · Compare with the answer key (in the `mlservices` terminal)

```powershell
$key = Import-Csv datasets\synthetic\phase6_ml\invoices_to_score_answer_key.csv | Group-Object Row -AsHashTable -AsString
```

```powershell
(Import-Csv $HOME\Downloads\risk_scores_pattern.csv | Select-Object -First 50 | Where-Object { $key[$_.'File row'].Irregular -eq '1' }).Count
```

- [ ] At least **20 of the top 50** are real problems. Picking 50 lines at random would find about 2.

### E4 · Something the engine has never seen

- [ ] Copy `invoices_to_score.csv`, open the copy in Excel, and on one ordinary line change **Tax** to three times its value. Save it as
      CSV, upload it and score it for **Unusual patterns**.
- [ ] That line should now be _Very unusual_ or _Unusual_, with a reason about its **tax rate**, although no training example ever had
      a wrong tax rate. (Find it in the CSV by its invoice number.)

### E5 · History and roles

- [ ] **Scored files** lists the scoring as _Unusual patterns_. **Team & company → Activity** says "checked … for unusual patterns".
- [ ] A **vendor** user has no Risk intelligence page.

---

# PART F · Where things are stored

| What                        | Where                                                                                                                                             |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Engine used by the website  | `mlservices/models/pattern/<run>/engine.joblib` (git-ignored)                                                                                     |
| Trained TensorFlow networks | `mlservices/models/pattern/<run>/network_1.keras` … `network_7.keras`                                                                             |
| Metrics and Excel report    | `metadata.json` and `training_report.xlsx` in the same folder                                                                                     |
| Active run                  | `mlservices/models/pattern/active.json`                                                                                                           |
| Scored files                | MongoDB `riskScores` (task `pattern`) and `backend/storage/risk_scores/`                                                                          |
| Code                        | `mlservices/app/ml/`: `autoencoder.py` (TensorFlow), `novelty.py` (website engine), `patterns.py` (training run and scoring), `pattern_report.py` |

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
git commit -m "Phase 7: TensorFlow autoencoder for unusual patterns"
```

```powershell
git push
```

---

# Troubleshooting

| Problem                                                   | Cause                                                | Fix                                             |
| --------------------------------------------------------- | ---------------------------------------------------- | ----------------------------------------------- |
| `No module named 'tensorflow'`                            | The venv is not active, or the libraries are missing | Step A1, then `pip install -r requirements.txt` |
| `DLL load failed`                                         | Microsoft C++ files are missing                      | `SETUP.md`, Step B4                             |
| Nothing happens for half a minute                         | TensorFlow is starting                               | Wait                                            |
| Lines with `oneDNN` or `cpu_feature_guard`                | Information from TensorFlow, not errors              | Ignore them                                     |
| **Unusual patterns** shows _Not trained yet_              | No active run                                        | Part B, then reload the page                    |
| Only two engines on the page, or _"Task must be one of…"_ | The backend still runs the old version               | Restart it (Part D)                             |
| _"…does not match its fingerprint"_                       | `engine.joblib` was changed                          | Train again                                     |
| Many lines are _Very unusual_ in your own file            | Your business differs from the demo history          | Train with your own history (`--file`)          |

---

## Phase 7 is complete when

- [ ] `python train_autoencoder.py` finished and `--list` shows an active **Unusual patterns** run
- [ ] The Excel report opens and shows the autoencoder ahead of Isolation Forest
- [ ] The tests in Part C pass
- [ ] The website scores a file for unusual patterns, with reasons and without method names
- [ ] The code is on GitHub without `.env`, `storage` or `mlservices/models`

When everything is ticked, reply **"Phase 7 confirmed"** and we move to **Phase 8: Hybrid detection and model comparison**.
For the viva, read the **Phase 7** section of `docs/viva-notes.md`.
