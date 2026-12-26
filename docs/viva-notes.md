# AuditLens AI - Viva notes

## Phase 1: Setup and architecture

**Q: Explain your architecture.**
A three-tier web app plus an analytics layer. The browser (HTML/CSS/JS) calls a
Node.js/Express REST API using fetch and a JWT token. Express stores data in
MongoDB. For analytics and ML, Express starts Python scripts with child_process
and exchanges JSON with them. Cleaned data is exported to CSV/Excel for Power BI.

**Q: Why child_process instead of a Python web server (Flask/FastAPI)?**
Fewer moving parts: one server to run, no second port, no HTTP calls between
services. Python only runs when needed. The contract is simple: JSON in on stdin,
one JSON line out on stdout, exit code 0 = success. Trade-off: starting Python
(and importing TensorFlow) costs a few seconds per call, which is acceptable at
this scale.

**Q: Why the official MongoDB driver instead of Mongoose?**
It is the required stack, it has fewer abstractions to learn, and it shows the
real MongoDB queries (find, insertOne, aggregate). Validation is done in our own
code and with MongoDB's $jsonSchema validators.

**Q: Why Python 3.12 and a virtual environment?**
TensorFlow publishes installers only for supported Python versions (not 3.15).
A venv isolates project libraries from the rest of the PC, and
requirements-lock.txt records exact versions so the project installs the same
way on any machine.

**Q: How do you protect the original data?**
1) The original AnomAi folder is untouched, 2) the old database was copied, not
moved, 3) old cleaned files stay downloadable, 4) secrets live in .env, which is
never committed.

**Q: What is a JWT?**
A signed token the server gives after login. The browser sends it in the
Authorization header; the server checks the signature with JWT_SECRET, so it
knows who the user is without storing sessions.

**Q: Why is .env.example committed but .env is not?**
.env holds secrets (JWT secret, database URI). .env.example lists the required
settings with placeholder values so anyone can create their own .env.

---

## Frontend (interactive redesign)

**Q: Why vanilla JavaScript instead of React?**
The spec requires HTML5, CSS3, vanilla JS and the Fetch API. The UI is split into
`shell.js` (shared helpers: API calls, toasts, icons, sidebar, health checks),
`app.js` (sign in, upload, dashboard, history) and `audit.js` (business audit).
Each file is wrapped in an IIFE so its variables don't leak into the global scope.

**Q: How does the upload progress bar work? Is it fake?**
No. The upload percentage comes from `XMLHttpRequest.upload.onprogress`
(the Fetch API cannot report upload progress). Once the file has arrived, the
server's analysis time is unknown, so the bar switches to an "indeterminate" stripe
with a real elapsed-seconds timer. The stage chips only light up after the server
actually returns the result.

**Q: How are animations done, and are they accessible?**
They are CSS keyframes and transitions, plus an `IntersectionObserver` that reveals
cards and draws charts only when they scroll into view. Numbers count up with
`requestAnimationFrame`. If the operating system has "reduce motion" turned on,
`prefers-reduced-motion` disables all of them.

**Q: How does the page switch between Workspace and History without reloading?**
It uses the History API (`history.pushState` plus the `popstate` event). The URL
changes (`/auditlens/<userId>/history`), so the back button and refresh still work.

**Q: How do you prevent XSS when showing data from uploaded files?**
Every value from a file or the server passes through `AL.escape()` before it is
inserted into HTML.

**Q: How is the cleaned-file download protected?**
The download endpoint needs the JWT. The browser fetches the file with the
`Authorization` header, turns it into a Blob, and saves it. A plain link would
not send the token.

## Phase 2: Roles, companies and vendor management

**Q: What is role-based access control (RBAC) and how did you build it?**
Each user has one role: admin, analyst, finance or vendor. Instead of writing
`if (role === "admin")` everywhere, `backend/config/roles.js` has a permission
matrix, for example `vendors:write -> [admin, finance]`. Each route declares
the permission it needs (`requirePermission("vendors:write")`). Adding a role or
changing what a role can do means editing one file.

**Q: Does hiding a button make the app secure?**
No. The frontend hides buttons using the permission list the server sends
(`AL.can(...)`), but that is only for a cleaner screen. The real check is on the
server for every request, so calling the API directly still returns 403.

**Q: How is one company's data kept away from another company (multi-tenancy)?**
Every document stores `companyId`, and the signed-in user's `companyId` comes
from the database, never from the request body. Every query adds
`{ companyId: req.user.companyId }`. A user from company B asking for company
A's vendor id gets 404, as if it did not exist, so ids cannot even be guessed.
The automated tests check this for vendors, users, history, downloads and the
activity log.

**Q: How do you sign someone out immediately when their role changes?**
A JWT cannot be "deleted" because the server does not store it. We store
`passwordChangedAt` on the user. When the role, status or password changes we
update it, and the middleware rejects any token issued (`iat`) before that time
with `TOKEN_REVOKED`.

**Q: Why must new team members change their password first?**
The admin creates the account with a temporary password, so the admin knows
it. `mustChangePassword: true` makes every protected route return
`PASSWORD_CHANGE_REQUIRED` until the person picks their own password.

**Q: How do you stop password-guessing attacks?**
A login limiter counts failures per IP + email. After 5 failures in 15 minutes
the server answers 429 (Too Many Requests) without checking the password.
Passwords are hashed with scrypt and a random salt, never stored in plain text.

**Q: Why the official MongoDB driver instead of Mongoose?**
The project specification asked for it, and it shows the database work
directly: `insertOne`, `find`, `updateOne`, `aggregate`. Validation that
Mongoose did in JavaScript is now done by MongoDB itself with `$jsonSchema`
validators (`backend/db/setup.js`), so even a script that bypasses the API
cannot insert a vendor without a name or with an unknown status.

**Q: How do you prevent duplicate vendors?**
Unique compound indexes: `{companyId, code}` and `{companyId, nameKey}`, where
`nameKey` is the lower-cased name. Two companies may both have "Acme", but one
company cannot have "Acme" and "ACME". The database rejects duplicates with
error 11000, which we turn into a friendly 409 message.

**Q: How are vendor codes like VEN-0001 generated safely?**
`findOneAndUpdate` with `$inc: { vendorSeq: 1 }` on the company document. The
increment is atomic, so two people adding vendors at the same moment get
different numbers.

**Q: Registration creates a company and a user. What if the second step fails?**
Our local MongoDB is a standalone server, which does not support multi-document
transactions. We use a compensating action: if creating the admin user fails,
the company that was just created is deleted, so no half-finished company
remains.

**Q: Why are team members disabled instead of deleted?**
The activity log and history store who did what. Deleting a person would break
that record. Disabling blocks sign-in and revokes their tokens while keeping
the history readable.

**Q: What is the activity log for?**
It is the company's audit trail: sign-ins, team changes, vendor changes,
business audits and reviews, with who, what and when. An auditing product must
itself be auditable.

**Q: How does the history list show who ran each analysis?**
An aggregation pipeline: `$match` by company, `$sort`, `$limit`, then `$lookup`
into `users` to fetch the name, like a SQL join. If the person no longer
exists it shows "Former member".

**Q: What happened to accounts created before Phase 2?**
On start-up, `upgradeLegacyData` finds users without a `companyId`, creates a
company named after them, makes them its administrator, and attaches their
old analyses and audits to it. It is idempotent: running it again changes
nothing.

**Q: How did you test Phase 2?**
`npm test` runs six API tests with Node's built-in `node:test` runner against a
separate `auditlens_test` database (it refuses to run on any database whose
name does not end in `_test`). They cover registration, vendor CRUD and
validation, cross-company isolation, every role's permissions, account safety
(disable, reset, lock-out) and the company profile. We also tested each role
by hand in the browser.

## Phase 3: File and folder upload

**In one line:** files or whole folders go in through drag-and-drop or pickers, each file is checked in the browser, uploaded with real progress, fingerprinted, stored read-only, validated by Python, and listed in a searchable dataset library.

### The flow
```
Browser checks -> create batch -> one request per file (3 at a time)
  -> SHA-256 -> duplicate? -> store original (read-only) -> Python inspects
  -> datasets document -> complete batch -> activity log
```

### Likely questions

**Q: Which formats are supported and how do you read them?**
CSV, TSV, TXT, Excel (.xlsx/.xls/.ods), JSON (+ JSON Lines), XML and Parquet. One Python reader (`app/ingestion/inspector.py`) uses pandas. Text files: encoding detected by trying UTF-8, then cp1252, then Latin-1; separator detected by `csv.Sniffer` over `, tab ; |`. Excel: first sheet that has data. Nested JSON: flattened with `json_normalize`. The analysis pipeline uses the **same reader**, so "valid in the Upload center" means "readable by the analysis".

**Q: How does folder upload work in the browser?**
Two ways. The picker uses `<input webkitdirectory>`, and each File has `webkitRelativePath` (e.g. `Q1 Data/receipts/grn.csv`). Drag-and-drop uses `DataTransferItem.webkitGetAsEntry()` and walks the folder recursively with `readEntries()` (called in a loop, because it returns at most 100 entries per call). The relative path is sent with each file so the folder structure is kept.

**Q: Why one HTTP request per file instead of one big multipart request?**
(1) Real per-file progress. (2) One bad file fails alone, not the whole upload. (3) The server holds one file in memory/disk at a time. (4) 3 requests run in parallel (a small worker pool), which is faster than one-by-one but doesn't flood the server. A **batch** document ties the files of one upload together.

**Q: How do you show upload progress? Why not `fetch`?**
`XMLHttpRequest.upload.onprogress` reports bytes sent. `fetch` has no standard upload-progress event. After 100% sent, the file shows "Checking…" while Python validates it.

**Q: How do you detect duplicates?**
SHA-256 of the file bytes, computed while the file is on disk. A **unique compound index** `{companyId, sha256}` guarantees one copy per company. If two identical files arrive at the same moment, the second insert fails with error **11000** (duplicate key), which we turn into "Already uploaded". The same file in two *different* companies is not a duplicate (company isolation).

**Q: Why SHA-256 and not the file name?**
Names change (`copy.csv`), content doesn't. A changed byte gives a completely different hash, and collisions are practically impossible.

**Q: How are originals preserved?**
Moved to `storage/originals/<companyId>/<datasetId><ext>` and made **read-only** (`chmod 0o444`). Nothing ever edits them: cleaning writes new files elsewhere. Downloading gives back byte-identical content (the test compares hashes). Deleting is admin-only and logged.

**Q: How does Node talk to Python here?**
`child_process.spawn` runs `mlservices/inspect_files.py`. Node writes JSON to its **stdin** (`{"files":[{path,name}]}`), Python prints JSON to **stdout** (`{"ok":true,"results":[...]}`). Exit code 1 + `{"ok":false,"error"}` on failure. If Python can't run, the file is stored with status **unchecked** rather than lost.

**Q: What are the validation statuses?**
`valid` (no problems), `warning` (readable but e.g. duplicate rows, empty columns, ≥20% blanks, repeated header names), `invalid` (can't be read: broken JSON, ragged rows, binary content, reserved column), `unchecked` (Python unavailable). Duplicates and browser-skipped files are counted on the batch, not stored.

**Q: What security checks are on uploads?**
- Extension allow-list in multer's `fileFilter` → **415** for anything else.
- Size limits: per file (25 MB), files per batch (50), MB per batch (200) → **413/400**.
- **Path traversal:** `cleanRelativePath` removes `..`, drive letters (`C:`), leading slashes and control characters, so `../../etc/passwd` can't escape.
- Random temp names; the user's file name is never used as a disk path.
- Every query filters by `companyId`; another company's batch or dataset gives **404**.
- Permissions: `datasets:upload`, `datasets:read`, `datasets:delete`, checked on the server (the UI only hides buttons).

**Q: Why did non-English file names look broken, and how did you fix it?**
Multer (busboy) decodes the multipart file name as Latin-1. We re-decode it: `Buffer.from(name, "latin1").toString("utf8")`.

**Q: How do you stop a batch receiving more files than announced?**
An **atomic** update: `findOneAndUpdate({_id, status:"uploading", $expr:{$lt:["$received","$fileCount"]}}, {$inc:{received:1}})`. The check and the increment happen in one database operation, so two parallel requests can't both pass.

**Q: How is the `datasets` collection protected?**
A `$jsonSchema` validator (required fields, extension enum, `sizeBytes ≥ 1`, SHA-256 must match `^[a-f0-9]{64}$`, status enum) plus indexes: `{companyId, createdAt}`, `{companyId, batchId}` and the unique `{companyId, sha256}`.

**Q: How is it tested?**
`npm test`: 6 Phase 3 API tests (folder upload with all statuses, bad uploads, filters and summary, company isolation, roles, delete and re-upload). `pytest test_inspector.py`: 20 tests that build every format plus broken files and check the inspector's answers.

## Phase 4: Data analytics and cleaning

### The flow
`POST /api/datasets/:id/analyze {options}` → Node validates the options against `config.json` → `child_process` runs
`analyze_dataset.py` (JSON on stdin, JSON on stdout) → read → **schema detection** → **column mapping** → profiling,
missing values, duplicates → **descriptive statistics** → **quality score (before)** → **cleaning** → quality score (after)
→ cleaned copy + Excel report → one `analysishistories` record (`analyticsVersion: 4`).

### Likely questions

**Q: How do you detect a column's type?**
From the **values**, not the name. Every cell is first read as text (`dtype=str, keep_default_na=False`) so nothing is
guessed by pandas. Then each type is tried in order (yes/no → date → number → email/URL → phone → ID → category → text).
A type wins when **≥ 80 %** of the filled cells parse as it; the rest are reported as **invalid** with row numbers
(e.g. `"ten"` in Qty). Numbers accept ₹, commas, `(500)` for negatives and `%`. Integer columns named like IDs and ≥ 95 % unique
become **identifiers**, so they are never averaged.

**Q: How do you handle 05/03/2026: 5 March or 3 May?**
If any value has a day > 12 in the first position, the column is day-first; in the second, month-first. If no value decides it,
we use **day-first** (the Indian convention) and the report shows an *ambiguous dates* note so a person can check.

**Q: What is column mapping and why is it needed?**
Different files call the same thing differently (`Inv No.`, `Bill #`, `invoice_no`). We map each column to one of **27 standard
business fields** using normalised names, synonyms, abbreviations (`qty`, `amt`, `no`), fuzzy matching (`difflib`), type
compatibility (a date column can't be *Quantity*) and value prefixes (`INV-`, `PO-`, `GRN-`). The **document type** is scored from the
fields found. Phase 5 needs this to join POs, GRNs and invoices. A user's correction is stored on the dataset and always wins.

**Q: What are disguised missing values?**
Cells that look filled but mean "nothing": `N/A`, `-`, `null`, `?`, `none`. Counting them as filled would overstate completeness,
so we count them as missing and the cleaning step turns them into real blanks. We deliberately did **not** treat `unknown`
as missing, because it can be a real category value.

**Q: Exact vs near duplicates vs repeated keys?**
Exact = every original cell identical (removed if the option is on). Near = identical after lower-casing and trimming
(**only reported**, since deleting could lose data). Repeated **document numbers** are classified: *line items* (same invoice,
different items: normal), *exact copy*, or **conflict** (same invoice number, different amount/vendor: suspicious, high severity).

**Q: Which descriptive statistics do you compute, and why median not mean?**
Count, sum, mean, median, mode, standard deviation, variance, min/max, range, Q1/Q3, IQR, P5/P95, **skewness, kurtosis**
(SciPy, bias-corrected), coefficient of variation, IQR and z-score outliers, and a **normality test** (Shapiro–Wilk up to 5000
values, D'Agostino above). Business amounts are usually right-skewed (a few huge invoices), so the **median** is the typical value;
the report says so when skewness > 1. Correlation: Pearson (linear) and Spearman (rank) with **p-values** (significant if p < 0.05).

**Q: How is the quality score calculated?**
Five dimensions, each 0–100, weighted: **completeness 30 %** (filled cells), **validity 25 %** (cells matching their type and rules
such as no negative quantities, no future invoice dates), **uniqueness 20 %** (no exact duplicates or conflicting keys),
**consistency 15 %** (half formats/spellings, half arithmetic `amount = qty × price + tax − discount`), **plausibility 10 %**
(numbers inside 3 × IQR). Score = weighted sum. Grades: A ≥ 95, B ≥ 85, C ≥ 70, D ≥ 50, else E; **any high-severity issue caps
the grade at B**, because a file with billing errors must not look "excellent". **Row health** = % of rows with no problem at all.

**Q: Why does the demo file score 97 but only 45 % row health?**
The score is per **cell**: 7 missing cells out of 420 is small. Row health is per **row**: problems are spread over many rows.
Both are shown because they answer different questions ("how much is wrong?" vs "how many records need a look?").

**Q: Why don't you fill in missing amounts or cap outliers in money columns?**
A guessed invoice amount is worse than a blank: it hides a problem an auditor must see, and it would change totals. With
`protect_financial` (default on), amounts, prices, quantities, tax and IDs are **never imputed or capped**. Outliers are **flagged**
by default; capping (to the 1.5 × IQR fence) is optional and only for unprotected columns.

**Q: How do you preserve the original and keep an audit trail?**
The original stays read-only in `storage/originals`. Cleaning works on a copy and writes a **new** file. Every change is
logged: step, row (file row number), column, old value, new value. The report has the full log; the test checks that the original's
SHA-256 hash is unchanged after analysis.

**Q: Why did you remove FastAPI?**
The brief says Node runs Python through `child_process` with JSON. One process per analysis means no second server to start,
no port 8000, and the same bridge (`python.service.js`) as validation. Cost: about 1 s Python start-up per run, which is fine for
batch analysis.

**Q: How do Node and Python agree on the options and business fields?**
Both read the same `mlservices/app/analytics/config.json`. Node refuses unknown options or values with **400** before Python runs;
Python validates again (`ValueError` → `{ok:false}`).

**Q: How is Phase 4 tested?**
`pytest test_analytics.py` (16): types, dates, numeric IDs, mapping, missing, duplicates, statistics compared with NumPy/SciPy,
quality arithmetic, grade cap, cleaning log, and the full pipeline on the synthetic messy file (original hash unchanged, report sheets).
`npm test` adds 7 API tests: full analysis and downloads, option validation, mapping validation and re-run, company isolation
and roles, error clean-up, and health. The demo data is a **clearly labelled synthetic** file with planted problems.

## Phase 5: Cross-file business auditing

### The flow
`POST /api/business-audit {files: [{datasetId, role}], options, asOf}` → Node checks the files belong to the company, are readable
and the options are in range → loads the company's **vendor list** from MongoDB → `child_process` runs `audit_files.py`
(JSON in, JSON out) → every file goes through the **Phase 4 schema detection and column mapping** (saved corrections win) and is
copied into one standard table → duplicate invoices → **three-way match** → payments → vendor list → inventory and sales →
**Benford's law** → vendor summary → Excel audit report → one `businessAudits` record (`auditVersion: 5`).

### Likely questions

**Q: What is a three-way match?**
The standard accounts-payable control: the **purchase order** (what we agreed to buy, at what price), the **goods receipt / GRN**
(what actually arrived) and the **invoice** (what the vendor bills) must agree. An invoice is only "clean" when the quantity billed
is not more than received, the price is not above the PO price (beyond the tolerance) and the vendor is the PO's vendor.
We match on **PO number + item** (item code if every file has one, else item name); if a file has no item column we fall back to
whole POs and say so.

**Q: How do you compare files whose columns are named differently?**
Phase 4's column mapping turns `PO Ref`, `Order No.` and `purchase_order` into the same field (`po_number`). Keys are then
normalised: `po-0501` = `PO 501` (case, separators, leading zeros), `Acme Traders Pvt. Ltd.` = `ACME TRADERS` (legal suffixes
removed). If a mapping is wrong, the user fixes it once on the Analyze page and every later audit uses it.

**Q: What is "exposure" and how do you avoid counting it twice?**
Money that **may** have been over-billed or wrongly paid: excess units × invoice price, price difference × accepted units,
duplicate invoice copies, overpayments, double payments and payments without an invoice. For a line that is both over-priced
and over-billed, the price difference is applied only to the **accepted** units, so the two parts add up exactly to
`billed − accepted units × PO price` (a unit test checks this). Duplicate invoice copies are removed before matching, so a copy
is not also counted as over-billing. Exposure is a **lead, not a loss**: it becomes **verified savings** only when a finance
manager records evidence (credit note), never more than the exposure and once per audit.

**Q: Which checks run, and what if a file is missing?**
26 checks in 6 areas (three-way match, duplicate invoices, payments, vendor list, dates and delivery, inventory and sales), each
with a fixed severity. The **coverage** table lists every check as *ran* or *skipped* with the reason ("needs goods receipts and
invoices"), so nobody mistakes "not checked" for "no problem".

**Q: How do you find duplicate invoices?**
Three levels: **exact** (same vendor, invoice number, item, quantity and amount, also across files: exposure = the copies),
**reused number** (same vendor and number but different dates, or one item billed twice differently), and **possible duplicate**
(different numbers, same vendor, same date and same total: a classic double entry).

**Q: How is a payment matched to an invoice? How is "late" decided?**
By invoice number (and vendor when the payment file has one). Due date = the invoice's own due date, else invoice date + the
vendor's payment terms from the Vendors page, else the default terms option (30 days). Checks: payment without invoice,
overpayment, invoice paid more than once, paid to a different vendor, paid before the invoice date, paid late (after due date +
grace days), and unpaid and overdue on the "as of" date.

**Q: Why compare with the vendor list?**
Paying a vendor that is not approved, or one that is **blocked**, is a control failure. Unknown names are compared with the
list using `difflib` (≥ 0.8 similarity): "Acme Tradres" is pointed out as looking like "Acme Traders", because look-alike vendors
are a known fraud pattern.

**Q: What is Benford's law and how do you use it?**
In many natural financial datasets the first digit d appears with probability log₁₀(1 + 1/d): 1 leads 30.1 % of the time,
9 only 4.6 %. We compare invoice amounts with it using the **mean absolute deviation** with Nigrini's first-digit limits
(≤ 0.006 close, ≤ 0.012 acceptable, ≤ 0.015 marginal, above = nonconformity) and a **chi-square** test (SciPy). It needs at least
50 amounts (we say "too few" below that, as in the 26-invoice demo) and is only a screening signal, never proof.

**Q: What is the vendor "flag score"? Is it the Phase 6 risk model?**
No. It is a transparent count for this audit only: 10 per high, 4 per medium, 1 per low finding, capped at 100. Phase 6's vendor
risk engine is separate: a forecast learnt from labelled invoice history (see the Phase 6 section).

**Q: How do reviewers work with findings?**
Each finding has an ID (`F0001`, most serious first), the file and **original row numbers**, and a status: open, confirmed,
dismissed (a note is required) or resolved. Only admins and finance managers (`audit:review`) can change it; every change is in
the activity log. Analysts can run audits and read reports.

**Q: How is Phase 5 tested?**
`pytest test_audit.py` (17): key normalisation, every planted problem in the synthetic demo found with exact exposure, match
counts, row numbers, report sheets and unchanged originals (SHA-256), tolerances, no vendor list, invoices + payments only,
exposure counted once, whole-PO fallback, duplicates across files, saved mapping used, clear errors, and Benford against generated
data. `npm test` adds 6 API tests: config, the full demo audit through the API, options and mapping changing the result,
validation, finding review and verified savings, company isolation and roles.

## Phase 6: Machine learning model training (risk intelligence)

### The flow
1. **Train in the IDE** (`python train_models.py` or `notebooks/phase6_model_training.ipynb`), never on the website.
2. Labelled history → Phase 4 column mapping → **features** → **time split** → **repeated stratified k-fold CV with random search**
   → **ensemble** → choose by CV PR-AUC → **calibrate** → **threshold** on CV → **one test** → **refit on all rows** → save.
3. Saved in `mlservices/models/<task>/<run>/`: `engine.joblib`, `metadata.json` (metrics + SHA-256), `training_report.xlsx`;
   `active.json` says which run the website uses.
4. **Website**: Risk intelligence page scores a library file (`POST /api/risk/scores` → `ml_models.py`) and shows a calibrated
   probability, a band and plain-English reasons per row. The Vendors page shows each vendor's latest risk. No model names.

### Likely questions

**Q: What do the two engines predict?**
*Invoice line risk*: the probability that an invoice line is irregular. *Vendor risk*: the probability that a vendor sends at
least one irregular line in the **next** quarter, judged from its behaviour this quarter. The second is a forecast, so its label
comes from the following period and its features only from the current one; that keeps the future out of the inputs.

**Q: Which algorithms did you compare and why?**
Logistic Regression (linear, interpretable baseline), Random Forest (bagged trees, robust, little tuning), XGBoost (gradient
boosting, usually strongest on tabular data) and Isolation Forest (unsupervised anomaly detection, no labels). Isolation Forest is
the baseline that shows what labels add: on the demo test data it reaches PR-AUC ≈ 0.48 against ≈ 0.88 for the supervised engine.

**Q: What features do the models use?**
21 per invoice line, built only from business columns: amount, quantity and unit price (log), price vs the item's usual price,
quantity vs usual, amount vs the vendor's usual (ratio and robust z-score), round 100 / 1000, just below an approval limit,
other just-below-limit invoices from the vendor within 7 days, same vendor + same amount, exact copies, weekend, month end,
days to due date, invoices from the vendor that day, days since the vendor's previous line, vendor size, rare vendor, tax-rate
deviation. 15 per vendor-quarter: number of lines, spend, average line, amount variability, number of items, average and largest
price deviation, quantity deviation, share of round / weekend / short-due / just-below-limit / repeated amounts, spend growth,
periods active. "Usual" values are medians per item or vendor.

**Q: How did you avoid label leakage?**
Only a fixed list of mapped business fields can become features. The label column and free-text columns (here "Irregularity type")
are never inputs, and the program refuses a label column that is a model input. Scaling and filling in missing values happen
inside each scikit-learn Pipeline, so they are learnt from the training folds only. The threshold and the calibration are chosen
on out-of-fold predictions, never on the test data.

**Q: Why a time split and not a random split?**
In real use the engine scores invoices that come **after** everything it learnt from. The test part is the most recent 20 %
(for vendors, whole recent quarters), so the test imitates that. A random split would let the model see the future and look
better than it is. If the recent part has fewer than 5 irregular rows, the program falls back to a stratified random split and says so.

**Q: Explain your cross-validation and tuning.**
On the training part only: 5-fold **stratified** CV (each fold keeps the same share of irregular rows), **repeated 3 times** with
different shuffles in the thorough profile (more stable estimates, with a standard deviation). Random search tries 16 settings for
Logistic Regression, 24 for Random Forest, 60 for XGBoost and 6 for Isolation Forest (1,590 fits for invoice lines). Each model
keeps the setting with the best mean CV PR-AUC. Random search covers wide ranges better than a grid for the same number of fits.

**Q: Why PR-AUC and not accuracy?**
Only 4.4 % of lines are irregular, so calling everything "normal" is 95.6 % accurate and useless. PR-AUC (average precision)
measures how well irregular rows are ranked at the top; chance level equals the irregular share (≈ 0.044). We also report ROC-AUC,
precision, recall, F1, MCC, balanced accuracy, Brier score and the share of problems caught in the riskiest 5 % / 10 %.

**Q: How did you handle class imbalance?**
Class weights (`balanced`, `balanced_subsample`) and XGBoost `scale_pos_weight` are part of the search, so CV decides how much
weight helps. PR-AUC as the selection metric and a threshold chosen by F1 also avoid the "everything is normal" trap.

**Q: What is the ensemble?**
The tuned supervised models' out-of-fold scores are each put on a probability scale with **Platt scaling** and averaged, weighted
by how much better than chance each model is (models with less than a quarter of the best gain are dropped). The ensemble competes
with the single models; the best CV PR-AUC wins. On the demo, XGBoost wins for invoice lines and the ensemble for vendors.

**Q: What is calibration and why does it matter?**
A model score of 0.8 is not automatically an 80 % chance. **Isotonic regression** (a monotone step function; Platt scaling when
there are fewer than 100 irregular rows) maps scores to observed frequencies on out-of-fold data. So "30 %" on the website means
about 3 in 10 such rows were irregular. Check: the demo file gets an expected 79.6 problems against 83 in the answer key. Brier
score and a calibration chart are in the report.

**Q: How is the alert threshold chosen?**
On the calibrated out-of-fold predictions: the threshold with the best F1 (default), or the highest threshold that still reaches a
recall target such as 80 %. High band = at or above it, medium = at least half of it, low = below.

**Q: Why refit on all rows after testing?**
The test measures the method. Once measured, the deployed engine should learn from every labelled example, including the most
recent ones, which matter most. The same settings, calibration and threshold are kept, so nothing is chosen with the test data.

**Q: How are the scores explained?**
For an XGBoost engine, exact **SHAP** values from XGBoost (TreeSHAP); they add up to the model output. For Logistic Regression,
coefficient × standardised value. For the ensemble or a forest, occlusion: how much the score drops when a feature is set to its
typical (median) value. Only features that raised the score **and** are unusual in context become reasons ("quantity 1" is not a
reason if the item is always bought one at a time), at most one per topic, in plain words such as "amount 58,416 is 4.3× this
vendor's usual 13,228".

**Q: Why does the website hide the model names?**
Users need decisions, not algorithms: a probability, a band and the reasons. Model details belong to the people who build and
validate the engine, so they are in the IDE output, `metadata.json` and the Excel training report.

**Q: Why train in the IDE and not on the website?**
Training is heavy (minutes to an hour on all CPU cores), needs supervision and a decision about whether the new engine is good
enough. Separating it keeps the website fast and means only a trained, tested, saved engine reaches users. `--no-publish` saves a
run without activating it; `--publish <task> <run>` activates or rolls back to a run.

**Q: Joblib files are pickles. Is loading them safe?**
Loading a pickle can run code, so: the website never sends a path (Node only names the task); Python loads only
`models/<task>/<run>/engine.joblib` where the run id matches a strict pattern; and the SHA-256 written at training time (in
`metadata.json` and `active.json`) is checked before every load. A changed file is refused; this is tested.

**Q: How good are the engines on the demo data?**
Quick profile, test data the engine never saw: invoice lines ROC-AUC ≈ 0.98, PR-AUC ≈ 0.88, recall ≈ 85 %, precision ≈ 82 %;
vendors ROC-AUC ≈ 0.88. On `invoices_to_score.csv` 63 of the 83 planted problems are in the high band and 43 of the top 50 rows
are real problems. The thorough profile searches much wider; its numbers are in `metadata.json` after you train.

**Q: What are the limits?**
The data is synthetic: real irregularities are rarer, more varied and adapt. Labels come from past audits, which miss problems
(3 % are mislabelled on purpose), so the engine can only learn what auditors found. It needs retraining as behaviour drifts
(each run is timestamped and can be rolled back). Phase 7 adds an autoencoder for problems nobody has labelled; Phase 8 combines
and compares all detectors.

**Q: How is Phase 6 tested?**
`pytest test_ml.py` (22): options and search plan, label helpers, features (price ratio, limits, splits, weekend, duplicates, due
days), missing columns, next-period vendor labels, label leakage refused, time split, threshold and metrics, calibration on
over-confident scores, full quick training of both engines with metric floors, publish and list, scoring against the answer key,
no model names in scores, one row per vendor, changed engine file refused, SHAP additivity, same seed same engine, clear errors and
"the website can only score". `npm test` adds 8 API tests: not ready → 409, no training routes, engines trained by the IDE command
appear as ready without model names, scoring with history and CSV, vendor risk matched to the Vendors page, roles, company
isolation and validation, and a tampered engine refused.

## Phase 7: TensorFlow autoencoder (unusual patterns)

### The flow
1. **Train in the IDE** (`python train_autoencoder.py` or `notebooks/phase7_autoencoder.ipynb`), never on the website.
2. Invoice lines -> 19 features, computed **quarter by quarter** -> time split -> autoencoders trained on **normal lines only** ->
   settings chosen by **forward validation** -> 7 networks averaged -> one test -> trained again on all normal lines -> saved.
3. **Website**: "Unusual patterns" on the Risk intelligence page. Score 0-100, bands Very unusual / Unusual / Typical, reasons.

### Likely questions

**Q: What is an autoencoder?**
A neural network whose target is its own input. The *encoder* squeezes the row into a few numbers (the bottleneck), the *decoder*
rebuilds the row from them. Because the bottleneck is narrow it cannot copy; it must learn how the features normally hang
together. Trained on normal rows, it rebuilds normal rows well and unusual rows badly.

**Q: Why do you need it when Phase 6 has ROC-AUC 0.98?**
Phase 6 is *supervised*: it recognises the kinds of problems auditors labelled. A new kind of problem has no labels. The
autoencoder only knows normal behaviour, so anything different stands out. Example: a wrong tax rate is in none of the training
examples, yet it stands out with a reason about the tax rate (step E4 of PHASE7.md shows how to try it).

**Q: Is it supervised or unsupervised?**
Semi-supervised novelty detection. The networks see only normal lines and no labels. Labels are used around them: to leave known
irregular lines out, to choose settings and the alert level, and to measure. With `--label none` it runs without any labels.

**Q: How is the score computed?**
(1) Rebuilding error per feature, divided by that feature's usual error on normal lines. (2) **Density**: a Gaussian mixture
describes where normal lines lie in the bottleneck; an empty area is suspicious. Both are scaled so that a typical line is 0 and
only 5 % of normal lines exceed 1, then added and averaged over 7 networks. Score = 1 - 0.5^(distance / alert distance), so 0 is
typical and 50 of 100 is the alert level.

**Q: Why add the density part?**
An autoencoder can rebuild a rare but simple line (a weekend invoice) well, so its error alone misses it. In development trials the
error alone reached a PR-AUC around 0.35-0.55 and error + density around 0.5-0.65 on the demo test data.

**Q: Why is the score not a probability?**
The engine has never learnt what a problem is, only what normal is. "Unusual" is not "wrong": a yearly bulk order is unusual and fine.

**Q: Describe the network and its training.**
Fully connected, e.g. 19-32-16-8-16-32-19 with tanh activations and a linear output; Huber or MSE loss; Adam. Gaussian noise on the
inputs (**denoising** autoencoder), L2 and optional dropout stop it from memorising. **Early stopping** watches 15 % of the normal
lines that are kept out of training, restores the best weights, and the learning rate halves on a plateau.

**Q: Why your own training loop instead of model.fit()?**
`tf.GradientTape` computes the gradients and `@tf.function` compiles a whole epoch into one graph. For such small networks Keras'
per-batch overhead is larger than the arithmetic: measured 0.08 s instead of 0.58 s per epoch, about 8 times faster.

**Q: What is forward validation and why not k-fold?**
Learn from the earlier months, check on the following ones, three times with a growing history. That copies real use. The best 5
settings are repeated with other random starts, because one lucky start can make a poor setting look good.

**Q: Why are features computed per quarter?**
"Repeated amounts" and "usual for this vendor" depend on how much data is in the file: 30 months of history differ from a 3-month
upload. The network would call that difference unusual. Computing both quarter by quarter removes the shift. Two features that only
measure file size (number of lines of the vendor, rare vendor) are left out.

**Q: How does the website run it without TensorFlow?**
Starting TensorFlow takes many seconds. A trained dense network is only multiply, add and activation, so the weights are copied into a
small NumPy engine. After every training both are compared; a difference above 0.001 stops the run. The `.keras` files are kept too.

**Q: How are the reasons found?**
Each feature is set to its typical value in turn; the drop in distance is its contribution. If no single value is odd, the reason is
"an unusual combination of otherwise ordinary values".

**Q: What do you compare it with?**
Isolation Forest, trained on the same normal lines and raising the same number of alerts. The report also lists which kinds of
problems were caught. The networks were never told that these kinds exist.

**Q: Why is there no autoencoder for vendors?**
There are only about 1,300 vendor-quarters. That is too few for a neural network to learn normal behaviour reliably.

**Q: What are the limits?**
More false alarms than the supervised engine; it learns the past, so a changed business looks unusual until it is trained again; if
normal data contains undetected problems, they look normal to it; and the demo data is synthetic.

**Q: How is Phase 7 tested?**
`pytest test_autoencoder.py` (15, no training): features per quarter, training plan, preprocessing, NumPy copy = Keras for every
activation, score scale, reasons, scoring, missing columns, tampered file, and the whole training program with the learning step
replaced by a stand-in. `test_autoencoder_training.py` (2) really trains a small network. `npm test` adds 5 API tests with a
hand-made engine.

## Phase 8: Hybrid detection and model comparison (overall risk)

### The flow
1. **Train in the IDE** (`python train_hybrid.py` or `notebooks/phase8_hybrid.ipynb`), never on the website.
2. Walk through the training months: every detector learns from the months **before** a period and scores it -> a non-negative
   logistic regression learns the weights from these scores -> alert levels -> all detectors and the hybrid tested once -> refit -> saved.
3. **Website**: "Overall risk" on the Risk intelligence page: probability, band, reasons, how many checks agree, possible new kinds.

### Likely questions

**Q: What is a hybrid detector?**
It combines methods with different strengths: supervised models know labelled problems, the autoencoder knows normal behaviour, and
rules state what an auditor would check. One score uses all of them.

**Q: How are they combined?**
**Stacking**: the detectors' outputs are the inputs of a second model, a logistic regression. Its weights are limited to zero or more
(L-BFGS-B with bounds), so more evidence can never lower the risk. L2 regularisation keeps the weights small.

**Q: Why not simply combine the engines saved in Phases 6 and 7?**
They were finally trained on all history. Their scores on that history look too good (leakage), so the weights would trust them too
much. Phase 8 reuses only their best settings, trains copies on earlier months and learns the weights from later months.

**Q: How do you choose which detectors to combine?**
Six sets are compared on later periods. The smallest set within 0.002 PR-AUC of the best wins: simpler is easier to explain.

**Q: Why PR-AUC and not accuracy?**
Only 4.4 % of lines are irregular, so "everything is fine" would be 95.6 % accurate and useless. PR-AUC looks at how clean and how
complete the alerts are.

**Q: How do you know the hybrid is really better?**
A **paired bootstrap**: the test lines are re-drawn 2,000 times and the difference in PR-AUC is measured each time. Only if the 95 %
range stays above 0 is it a real lead. The best single detector is chosen on the training months, not on the test. If the hybrid is
only equal, the report says so.

**Q: Then why use it, if one model is as good?**
Test lines contain the same kinds of problems as the training data, which favours supervised models. The hybrid also gives agreement,
rule-based reasons and a list for problems nobody has labelled. The "New kinds" sheet tests that: one kind of problem is hidden
from the supervised models, then we see who still catches it. Its limit is written there too.

**Q: What is a "possible new kind of problem"?**
Unusual at alert level, while the known-problem models are calm (below half their alert level). Such a line becomes medium risk even
if its probability is low. Most are harmless: it is a review list, not an accusation.

**Q: What are the audit rules and why are they not enough?**
11 fixed checks (`app/ml/rules.py`). They are transparent and need no training, but give many false alarms: in the demo history about a
quarter of the possible split invoices are real problems. Rules also cannot rank well.

**Q: What does the vendor's history add?**
The risk of the vendor from an **earlier** quarter (at most four quarters back), never from the invoice's own quarter. The engine file
stores only a SHA-256 fingerprint of each vendor name. It is used only if it improves the validation result.

**Q: How are the reasons found?**
Broken rules first, then the strongest contributions of the known-problem models (SHAP) and of the unusual-pattern engine.

**Q: What changed on the Analyze data page?**
For invoice files the overall engine replaces the Isolation Forest that was fitted on each file in Phase 1. Other tables, and
installations without a trained engine, keep the simple screening.

**Q: What are the limits?**
Synthetic data; in the hidden-kind test the weights and alert levels were chosen while that kind was known; a vendor without history
gets an average value; and after training Phase 6 or 7 again, Phase 8 must be trained again to use the new settings.

**Q: How is Phase 8 tested?**
`pytest test_hybrid.py` (21, no training): every rule, weights and monotonicity, the gradient of the loss, bands, vendor history without
look-ahead, saved settings, the whole program with fixed formulas in place of learning, scoring, a tampered file and the Analyze page.
`test_hybrid_training.py` (3) really trains. `npm test` adds 5 API tests with a hand-made engine.

## Phase 9: Dashboard and reporting

### The flow
1. The browser asks `GET /api/dashboard?period=90d`.
2. `overview.service.js` reads the datasets, analyses, audits, risk scores and vendors of the user's company and returns one summary.
3. `dashboard.js` draws tiles, sentences, charts (Chart.js) and lists from that one answer.
4. For a report, Node sends the same summary to `build_report.py`. Matplotlib writes the PDF, OpenPyXL the Excel file.
5. The files and a record are saved, and the creation is written to the activity log.

### Likely questions

**Q: Why are the dashboard and the report always equal?**
Both use the same function, `buildOverview()`. A saved report is a snapshot: it keeps the numbers of the moment it was created.

**Q: Why do you not add up the exposure of all audits?**
Two audits can cover the same invoices. Adding them would show the same money twice. The latest audit counts; the chart shows each
audit on its own.

**Q: What is the difference between potential exposure, open exposure and verified savings?**
Potential exposure is money that may be at risk. Open exposure leaves out findings a person dismissed or resolved. Verified savings were
confirmed by a finance manager or admin with evidence. Only the last one is a result.

**Q: How are vendors from different files matched?**
By a normalised name: lower case, without punctuation and legal endings, so "Acme Traders Pvt. Ltd." equals "ACME TRADERS". A misspelt
name is not merged on purpose: the audit reports it as an unknown, look-alike vendor.

**Q: Why are the amounts of the risk score and the audit not added per vendor?**
The same invoice can be in both files. The table shows them side by side and sorts by how many checks agree.

**Q: Why no PDF library?**
Matplotlib, which the project already uses, can write PDF pages. That avoids another dependency.

**Q: How do you protect the data?**
Every query is filtered by `companyId`, downloads check the company again, and vendor users get 403. Text from uploaded files that starts
with "=" is stored as text, so it cannot run as an Excel formula.

**Q: What did you consider for the charts?**
Bars from zero, no double axes, red, amber and green only for severity, exact values at the bars, and a table for every chart. So nobody
depends on colour alone, and the page also works when Chart.js cannot load.

**Q: What are the limits?**
Only the 1,000 riskiest lines of a score are stored, so with more high-risk lines the vendor counts are "at least" (the page says so).
Amounts are not converted between currencies. Nothing refreshes by itself: reload the page.

**Q: How is Phase 9 tested?**
`pytest test_report.py` (9): both files, missing parts, formulas from file text, other alphabets. `npm test` adds 6 API tests: counting
rules, periods, a real audit with review, roles, company isolation, and no files left after a failed report. Nothing is trained.
