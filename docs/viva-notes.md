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
No. It is a transparent count for this audit only: 10 per high, 4 per medium, 1 per low finding, capped at 100. Phase 6 trains a
machine-learning model for vendor risk; the delivery statistics (on-time %) and findings from Phase 5 are inputs it can use.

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
