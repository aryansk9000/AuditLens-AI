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
├── frontend/             HTML, CSS, vanilla JS (green redesign in Phase 9)
├── mlservices/           Python: analytics, ML, deep learning
│   ├── app/              existing pipeline (profiling, detection, cleaning)
│   ├── notebooks/        Jupyter: EDA, training, evaluation (Phases 6-8)
│   ├── models/           saved .joblib / .keras models
│   ├── reports/          measured metrics + plots
│   └── datasets/         samples + raw / synthetic / processed
├── powerbi/              dashboards, exports, DAX measures (Phase 10)
└── docs/                 viva notes and documentation
```

## Quick start (Windows PowerShell)

Requirements: Node.js 20+, Python 3.12, MongoDB 7+ running locally.
Beginner guides: `SETUP.md` (Phase 1 setup), `PHASE2.md` (roles, companies, vendors) and `PHASE3.md` (file and folder upload).

```powershell
# Terminal 1 - Python environment + (temporary) FastAPI service
cd mlservices
py -3.12 -m venv venv
.\venv\Scripts\Activate.ps1
pip install -r requirements.txt
python check_environment.py --pretty
python -m uvicorn app.main:app --reload --port 8000

# Terminal 2 - backend
cd backend
npm install
npm run migrate     # one time: copies your old "anomai" database
npm run backup      # optional: copies your database before an upgrade
npm run setup
npm start
npm test            # API tests for Phases 2-3 (use their own *_test databases)
```

Open http://localhost:8080/auditlens

Health checks: `/api/health` and `/api/health/python`.

## Development phases

- [x] 1. Project setup and architecture
- [x] 2. Authentication (roles) and company/vendor management
- [x] 3. File and folder upload
- [ ] 4. Data analytics and cleaning
- [ ] 5. Cross-file business auditing
- [ ] 6. Machine learning model training
- [ ] 7. TensorFlow Autoencoder
- [ ] 8. Hybrid detection and model comparison
- [ ] 9. Dashboard and reporting
- [ ] 10. Power BI integration
- [ ] 11. Testing, documentation and deployment

## Roles (Phases 2-3)

| Role | Can do |
|---|---|
| Company administrator | everything, plus team, company profile, activity log and deleting datasets |
| Data analyst | upload and analyse datasets, history, business audits, view vendors |
| Finance manager | upload and download datasets, history, business audits, record verified savings, add/edit vendors |
| Vendor | only their own supplier profile (contact details) |

Every company is a separate workspace: every query is filtered by `companyId`,
so one company can never read another company's vendors, users, history or files.
The full permission matrix is in `backend/config/roles.js` and on the Team page.

## REST API (Phases 2-3)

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
| `GET /api/history`, `GET /api/history/:id`, `GET /api/download/:filename` | history:read |
| `POST /api/upload` | analysis:run (quick analysis of one file, not kept) |
| `POST /api/business-audit`, `GET /api/business-audit/latest` | audit:run |
| `PUT /api/business-audit/:id/review` | audit:review |
| `GET /api/datasets/limits` | datasets:read |
| `POST /api/datasets/batches`, `POST /api/datasets/batches/:id/complete` | datasets:upload |
| `POST /api/datasets/upload` (one file per request: `batchId`, `relativePath`, `file`) | datasets:upload |
| `GET /api/datasets`, `GET /api/datasets/:id`, `GET /api/datasets/:id/download` | datasets:read |
| `POST /api/datasets/:id/analyze` | analysis:run |
| `DELETE /api/datasets/:id` | datasets:delete (admin) |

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

## Transitional state after Phase 3

Validation now runs through `child_process` (`python.service.js` + `mlservices/inspect_files.py`),
and the analysis pipeline reads files with the same reader as the validator.
The analysis itself still runs in the FastAPI service; Phase 4 moves it to
`child_process` as well, after which FastAPI and axios are removed.

## Data preservation

- The original project folder `D:\projects\AnomAi` is untouched.
- The original `anomai` MongoDB database is untouched; `npm run migrate` copies it to `auditlens_ai`.
- Old cleaned files (`anomai_*.csv`) remain downloadable.
