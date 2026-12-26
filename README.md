# AuditLens AI

**Intelligent Business Data Auditing, Vendor Risk Prediction and Financial Anomaly Detection Platform**
Final-year B.Tech CSE project.

AuditLens AI helps companies upload, verify, clean and analyse business datasets
(purchase orders, invoices, goods receipts, inventory, sales, payments), detect
financial irregularities, predict vendor risk and support decisions using
Machine Learning, TensorFlow deep learning and Power BI.

> First time here? Follow **[SETUP.md](SETUP.md)** step by step.

## Technology stack

| Layer | Technology |
|---|---|
| Frontend | HTML5, CSS3, Vanilla JavaScript, Fetch API, Chart.js |
| Backend | Node.js, Express.js, REST APIs |
| Database | MongoDB (official MongoDB Node.js driver) |
| Node to Python | `child_process` + JSON over stdin/stdout |
| Data analytics | Python 3.12, Pandas, NumPy, SciPy, OpenPyXL |
| Visualisation | Matplotlib, Seaborn, Plotly |
| Machine learning | Scikit-learn, XGBoost, Joblib |
| Deep learning | TensorFlow / Keras |
| BI | Power BI, Power Query, DAX, Excel |

## Architecture

```
Browser (HTML/CSS/JS + Chart.js)
        |  Fetch API (JSON, JWT)
        v
Node.js + Express REST API  ---->  MongoDB (auditlens_ai)
        |  child_process.spawn  (JSON in -> JSON out)
        v
Python scripts (Pandas, Scikit-learn, XGBoost, TensorFlow)
        |
        v
CSV / Excel exports  ---->  Power BI dashboards
```

## Folder structure

```
AuditLens AI/
├── backend/              Node.js + Express REST API
│   ├── controllers/      what each API route does
│   ├── middleware/       auth, upload, error handling
│   ├── routes/           URL -> controller mapping
│   ├── services/         MongoDB + Python bridge (python.service.js)
│   └── scripts/          setup / migration scripts
├── frontend/             HTML, CSS, vanilla JS; Phase 9: dashboard.js, reports.js
├── mlservices/           Python: analytics, ML, deep learning
│   ├── app/analytics/    Phase 4: schema, mapping, profiling, statistics, quality, cleaning, Excel report
│   ├── app/audit/        Phase 5: three-way match, duplicates, payments, vendor list, stock, Benford, audit report
│   ├── app/ml/           Phase 6: risk features, training (tuning, ensemble, calibration), explanations, engine registry;
│   │                     Phase 7: autoencoder.py (TensorFlow), novelty.py (website engine), patterns.py;
│   │                     Phase 8: rules.py, hybrid.py (overall risk), hybrid_training.py (model comparison)
│   ├── app/reporting/    Phase 9: management report (PDF + Excel)
│   ├── app/anomaly/      rule, statistical and Isolation Forest detectors
│   ├── app/ingestion/    Phase 3: file reader + validator
│   ├── analyze_dataset.py   Phase 4 entry point (JSON in -> JSON out)
│   ├── audit_files.py       Phase 5 entry point (JSON in -> JSON out)
│   ├── ml_models.py         Phase 6-8 scoring entry point for the website (JSON in -> JSON out)
│   ├── build_report.py      Phase 9 report entry point (JSON in -> JSON out)
│   ├── train_models.py      Phase 6 training, run in the IDE terminal (never by the website)
│   ├── train_autoencoder.py Phase 7 training (TensorFlow), run in the IDE terminal
│   ├── train_hybrid.py      Phase 8 training and model comparison, run in the IDE terminal
│   ├── notebooks/        Jupyter: phase6_model_training.ipynb, phase7_autoencoder.ipynb, phase8_hybrid.ipynb
│   ├── models/           trained risk engines: <task>/<run>/engine.joblib + metadata.json + report (git-ignored)
│   ├── reports/          measured metrics + plots
│   └── datasets/         samples + raw / synthetic / processed
├── powerbi/              dashboards, exports, DAX measures (Phase 10)
└── docs/                 viva notes and documentation
```

## Quick start (Windows PowerShell)

Requirements: Node.js 20+, Python 3.12, MongoDB 7+ running locally.
Beginner guides: `SETUP.md` (Phase 1 setup), `PHASE2.md` (roles, companies, vendors), `PHASE3.md` (file and folder upload),
`PHASE4.md` (data analytics and cleaning), `PHASE5.md` (cross-file business auditing), `PHASE6.md` (risk engines), `PHASE7.md` (unusual patterns),
`PHASE8.md` (overall risk and model comparison) and `PHASE9.md` (dashboard and reports).

```powershell
# One time - Python environment (Node starts Python itself; no Python server to run)
cd mlservices
py -3.12 -m venv venv
.\venv\Scripts\Activate.ps1
pip install -r requirements.txt
python check_environment.py --pretty
python -m pytest test_report.py test_hybrid.py test_hybrid_training.py test_autoencoder.py test_autoencoder_training.py test_ml.py test_audit.py test_analytics.py test_inspector.py
python train_models.py          # Phase 6: trains the risk engines (thorough: 20-60 min; --profile quick: ~1 min)
python train_autoencoder.py     # Phase 7: trains the unusual-pattern engine (estimated 25-45 min; --check trains nothing)
python train_hybrid.py          # Phase 8: overall risk engine + model comparison (estimated 10-25 min; --check trains nothing)

# Backend (the only terminal you need)
cd backend
npm install
npm run migrate     # one time: copies your old "anomai" database
npm run backup      # optional: copies your database before an upgrade
npm run setup
npm start
npm test            # API tests for Phases 2-9 (use their own *_test databases)
```

Open http://localhost:8080/auditlens

Health checks: `/api/health` and `/api/health/python`.

## Development phases

- [x] 1. Project setup and architecture
- [x] 2. Authentication (roles) and company/vendor management
- [x] 3. File and folder upload
- [x] 4. Data analytics and cleaning
- [x] 5. Cross-file business auditing
- [x] 6. Machine learning model training (risk intelligence)
- [x] 7. TensorFlow Autoencoder (unusual patterns)
- [x] 8. Hybrid detection and model comparison (overall risk)
- [x] 9. Dashboard and reporting
- [ ] 10. Power BI integration
- [ ] 11. Testing, documentation and deployment

## Roles (Phases 2-9)

| Role | Can do |
|---|---|
| Company administrator | everything, plus team, company profile, activity log and deleting datasets |
| Data analyst | upload and analyse datasets, correct column mappings, history, run business audits and read their reports, score files for risk, view vendors, dashboard and reports |
| Finance manager | upload and download datasets, read analysis reports and download cleaned files, run business audits, review audit findings, record verified savings, score files for risk, add/edit vendors, dashboard and reports |
| Vendor | only their own supplier profile (contact details) |

Every company is a separate workspace: every query is filtered by `companyId`,
so one company can never read another company's vendors, users, history or files.
The full permission matrix is in `backend/config/roles.js` and on the Team page.

## REST API (Phases 2-9)

| Method and path | Permission |
|---|---|
| `POST /api/auth/register` | public: creates a company and its administrator |
| `POST /api/auth/login` | public (5 failed tries in 15 min → wait) |
| `GET /api/auth/me`, `POST /api/auth/change-password`, `GET /api/auth/roles` | signed in |
| `GET/PUT /api/company`, `GET /api/activity` | admin |
| `GET/POST /api/users`, `PATCH /api/users/:id`, `POST /api/users/:id/reset-password` | admin |
| `GET /api/vendors`, `GET /api/vendors/:id` | vendors:read |
| `POST /api/vendors`, `PUT /api/vendors/:id` | vendors:write |
| `DELETE /api/vendors/:id` | vendors:delete (admin) |
| `GET/PUT /api/vendors/me` | vendor portal |
| `GET /api/history`, `GET /api/history/:id`, `GET /api/download/:filename` (cleaned file) | history:read |
| `GET /api/history/:id/report` (Excel quality report) | history:read |
| `GET /api/analytics/config` (business fields + cleaning options) | datasets:read |
| `GET /api/business-audit/config` (file types, checks, tolerances) | audit:run |
| `POST /api/business-audit` body `{ files: [{ datasetId, role }], options, asOf }` | audit:run |
| `GET /api/business-audit`, `GET /api/business-audit/latest`, `GET /api/business-audit/:id` | audit:run |
| `GET /api/business-audit/:id/report` (Excel audit report) | audit:run |
| `PUT /api/business-audit/:id/findings/:findingId` body `{ status, note }` | audit:review |
| `PUT /api/business-audit/:id/review` (verified savings, once per audit) | audit:review |
| `GET /api/datasets/limits` | datasets:read |
| `POST /api/datasets/batches`, `POST /api/datasets/batches/:id/complete` | datasets:upload |
| `POST /api/datasets/upload` (one file per request: `batchId`, `relativePath`, `file`) | datasets:upload |
| `GET /api/datasets`, `GET /api/datasets/:id`, `GET /api/datasets/:id/download` | datasets:read |
| `POST /api/datasets/:id/analyze` body `{ options }` (cleaning options, validated) | analysis:run |
| `PUT /api/datasets/:id/mapping` body `{ mapping: { column: field \| null } }` | analysis:run |
| `DELETE /api/datasets/:id` | datasets:delete (admin) |
| `GET /api/risk/status` (engines ready, quality, signals; no model names) | risk:use |
| `POST /api/risk/scores` body `{ task: "transaction" \| "vendor" \| "pattern", datasetId }` | risk:use |
| `GET /api/risk/scores`, `GET /api/risk/scores/:id`, `GET /api/risk/scores/:id/csv` | risk:use |
| `GET /api/risk/vendors` (latest risk of each registered vendor) | risk:use |
| `GET /api/dashboard`, `GET /api/reports`, `GET /api/reports/:id/pdf` or `/xlsx` | dashboard:read |
| `POST /api/reports` (create a PDF + Excel report) | reports:create |

## Upload pipeline (Phase 3)

```
Browser checks (format, size, empty, duplicates)
  -> POST /api/datasets/batches            one batch per upload action
  -> POST /api/datasets/upload  x N        one request per file, 3 in parallel, real progress
       SHA-256 fingerprint -> duplicate check -> original stored read-only
       -> child_process: python inspect_files.py (JSON in, JSON out)
       -> datasets document (status, report, column schema, preview)
  -> POST /api/datasets/batches/:id/complete   counts + activity log
```

Originals live in `backend/storage/originals/<companyId>/` and are never modified.

## Analytics and cleaning pipeline (Phase 4)

```
POST /api/datasets/:id/analyze { options }
  -> child_process: python analyze_dataset.py  (JSON in -> JSON out, 5 min limit)
       read every cell as text          (keeps "N/A", leading zeros, ₹ signs visible)
       schema detection                 type per column from its values (>= 80 % must agree)
       column mapping                   27 business fields + document type; saved user corrections win
       profiling, missing, duplicates   disguised blanks, blank patterns, exact / near / key duplicates
       descriptive statistics           pandas + SciPy (skewness, kurtosis, normality, correlation + p-values)
       quality score (before)           5 weighted dimensions -> 0-100, grade A-E, row health, issues
       cleaning (options)               every change logged; money, quantities, tax and IDs never imputed
       quality score (after)            same rules on the cleaned copy
       write cleaned copy + Excel report (openpyxl, Matplotlib/Seaborn charts)
  -> analysishistories record (analyticsVersion 4) + dataset.lastAnalysis + activity log
```

Shared settings (business fields, synonyms, document types, cleaning defaults and allowed values) live in
`mlservices/app/analytics/config.json` and are read by Python **and** Node (`backend/config/analytics.js`).
The FastAPI service, `axios` and `form-data` were removed in Phase 4: Node runs Python only through `child_process`.

## Cross-file business audit (Phase 5)

```
POST /api/business-audit { files: [{ datasetId, role }], options, asOf }
  -> Node: files must be the company's own readable datasets; options in range; loads the vendor list
  -> child_process: python audit_files.py  (JSON in -> JSON out, 5 min limit)
       each file: Phase 4 schema + column mapping (saved corrections win) -> one standard table
       role per file: chosen by the user or detected (POs, GRNs, invoices, payments, inventory, sales)
       duplicate invoices       exact copies (also across files), reused numbers, same vendor/date/total
       three-way match          PO <-> GRN <-> invoice on PO + item: price, quantity, vendor, dates, late delivery
       payments                 no invoice, overpaid, paid twice, other vendor, before invoice, late, overdue
       vendor list              not in list (with look-alike names), blocked / on hold
       inventory and sales      negative stock, items missing from inventory, sold below cost
       Benford's law            first digits of invoice amounts (MAD + chi-square)
       Excel audit report       8 sheets incl. findings with file + row numbers
  -> businessAudits record (auditVersion 5) + activity log
PUT /api/business-audit/:id/findings/:id   confirmed / dismissed / resolved (audit:review)
PUT /api/business-audit/:id/review         verified savings with evidence, <= exposure, once
```

Audit settings (file types, the 26 checks, tolerances) live in `mlservices/app/audit/config.json`, read by Python and
Node (`backend/config/audit.js`). Excel audit reports are stored in `backend/storage/audits/`.

## Risk intelligence (Phase 6)

```
IDE (analyst):  python train_models.py   or   notebooks/phase6_model_training.ipynb
  labelled history -> Phase 4 mapping -> features (21 per invoice line, 15 per vendor-quarter)
  -> time split (test = most recent 20 %) -> repeated stratified 5-fold CV, random search per model
     (Logistic Regression, Random Forest, XGBoost; Isolation Forest as an unsupervised baseline)
  -> weighted ensemble -> pick best CV PR-AUC -> isotonic calibration -> threshold on CV -> one test
  -> refit on all rows -> mlservices/models/<task>/<run>/engine.joblib (+ SHA-256) + metadata.json + Excel report
  -> active.json (the engine the website uses)

Website:
GET  /api/risk/status    Node reads active.json + metadata.json: ready, quality grade, test recall/precision, signals
POST /api/risk/scores    child_process: python ml_models.py -> SHA-256 check -> calibrated probability, band, reasons
                         -> riskScores record + CSV in backend/storage/risk_scores/
GET  /api/risk/vendors   latest vendor risk matched to the Vendors page (legal suffixes ignored)
```

The website never trains and never names a model or algorithm: it shows risk probabilities, bands and plain-English reasons.

## Unusual patterns (Phase 7)

```
IDE:      python train_autoencoder.py   or   notebooks/phase7_autoencoder.ipynb
  invoice history -> 19 features per line, computed quarter by quarter -> time split (test = most recent 20 %)
  -> autoencoders trained on NORMAL lines only (TensorFlow, tf.GradientTape loop, early stopping)
  -> 36 settings compared by forward validation -> best 5 repeated with other random starts
  -> 7 networks averaged -> one test (against Isolation Forest) -> trained again on all normal lines
  -> mlservices/models/pattern/<run>/engine.joblib (NumPy copy, SHA-256) + network_N.keras + metadata.json + Excel report

Website:  POST /api/risk/scores { task: "pattern" }  -> no TensorFlow needed
  distance = rebuilding error + how empty the area of the bottleneck is; score 0-100, 50 = alert level
```

The score is a degree of unusualness, not a probability. Labels are optional: `--label none` learns from unaudited history.

## Overall risk and model comparison (Phase 8)

```
IDE:      python train_hybrid.py   or   notebooks/phase8_hybrid.ipynb
  best settings of Phases 6 and 7 -> for each later period: detectors learn from the months before it and score it
  -> non-negative logistic regression learns the weights (known problems, unusual patterns, 11 audit rules, vendor history)
  -> alert levels -> one test of all 7 detectors on the most recent 20 % + paired bootstrap
  -> each kind of problem hidden from training once -> refit on all lines
  -> mlservices/models/overall/<run>/engine.joblib (SHA-256) + metadata.json + comparison_report.xlsx

Website:  POST /api/risk/scores { task: "overall" }  -> probability, band, reasons, seen_by (which checks agree), newRows
          Analyze data uses the same engine for invoice files (Phase 1 screening for other tables)
```

## Dashboard and reports (Phase 9)

```
GET  /api/dashboard?period=30d|90d|12m|all   services/overview.service.js: one summary from MongoDB, scoped by company
POST /api/reports { period, title }          the same summary -> child_process: python build_report.py -> PDF + Excel
                                             -> managementReports record + files in backend/storage/management_reports/
GET  /api/reports                            saved reports
GET  /api/reports/:id/pdf | xlsx             download
```

Counting rules: quality = latest analysis per file; findings, exposure and risk = latest audit and latest scored file (never added up);
open exposure = without dismissed or resolved findings; verified savings = the sum of confirmed amounts in the period.

## Data preservation

- The original project folder `D:\projects\AnomAi` is untouched.
- The original `anomai` MongoDB database is untouched; `npm run migrate` copies it to `auditlens_ai`.
- Old cleaned files (`anomai_*.csv`) remain downloadable, and older history records keep their original dashboard.
- Uploaded originals are read-only; analyses write **new** files to `storage/cleaned` and `storage/reports`, audits to `storage/audits`, risk scores to `storage/risk_scores`, management reports to `storage/management_reports`.
- Synthetic data is labelled: `mlservices/datasets/synthetic/` (see its README).
