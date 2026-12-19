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
AuditLensAi2/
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

```powershell
# Terminal 1 - Python environment + (temporary) FastAPI service
cd mlservices
py -3.12 -m venv venv
.\venv\Scripts\Activate.ps1
pip install -r requirements.txt
python check_environment.py --pretty
uvicorn app.main:app --reload --port 8000

# Terminal 2 - backend
cd backend
npm install
npm run migrate     # one time: copies your old "anomai" database
npm run setup
npm start
```

Open http://localhost:8080/auditlens

Health checks: `/api/health` and `/api/health/python`.

## Development phases

- [x] 1. Project setup and architecture
- [ ] 2. Authentication (roles) and company/vendor management
- [ ] 3. File and folder upload
- [ ] 4. Data analytics and cleaning
- [ ] 5. Cross-file business auditing
- [ ] 6. Machine learning model training
- [ ] 7. TensorFlow Autoencoder
- [ ] 8. Hybrid detection and model comparison
- [ ] 9. Dashboard and reporting
- [ ] 10. Power BI integration
- [ ] 11. Testing, documentation and deployment

## Transitional state after Phase 1

Login and history still use Mongoose, and uploads still go to the FastAPI service.
Phase 2 moves auth to the official MongoDB driver; Phases 3-4 move upload and
analysis to `python.service.js`, after which FastAPI, axios and Mongoose are removed.

## Data preservation

- The original project folder `D:\projects\AnomAi` is untouched.
- The original `anomai` MongoDB database is untouched; `npm run migrate` copies it to `auditlens_ai`.
- Old cleaned files (`anomai_*.csv`) remain downloadable.
