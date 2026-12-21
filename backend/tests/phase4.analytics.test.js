/* ==========================================================================
   Phase 4 API tests: data analytics and cleaning through child_process.

   Run:  npm test   (MongoDB must be running; mlservices/venv must exist)

   Uses its own database "auditlens_p4_test" (deleted at the end) and removes
   every original, cleaned file and report it created. Your real data is never touched.
   ========================================================================== */
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

process.env.MONGODB_URI = process.env.TEST_P4_MONGODB_URI || "mongodb://127.0.0.1:27017/auditlens_p4_test";
process.env.JWT_SECRET = crypto.randomBytes(32).toString("hex");
process.env.NODE_ENV = "test";

const app = require("../app");
const { connectDatabase, disconnectDatabase, getDb, collection } = require("../services/db.service");
const { ensureSchema } = require("../db/setup");
const { CLEANED_DIR, REPORTS_DIR } = require("../controllers/analysis.controller");

const ORIGINALS = path.join(__dirname, "../storage/originals");
const MESSY_FILE = path.join(__dirname, "../../mlservices/datasets/synthetic/phase4_messy_invoices.csv");
const PASSWORD = "Str0ng!Pass";
const companies = [];
let server;
let base;

before(async () => {
    const db = await connectDatabase();
    if (!/_test$/.test(db.databaseName)) throw new Error(`Refusing to run tests on "${db.databaseName}".`);
    await db.dropDatabase();
    await ensureSchema(db);
    server = app.listen(0);
    await new Promise(resolve => server.once("listening", resolve));
    base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
    if (server) await new Promise(resolve => server.close(resolve));
    // remove every cleaned file / report this test created, then the stored originals
    const records = await collection("analysishistories").find({}, { projection: { cleanedFile: 1, reportFile: 1 } }).toArray();
    for (const record of records) {
        if (record.cleanedFile) fs.rmSync(path.join(CLEANED_DIR, record.cleanedFile.storageName), { force: true });
        if (record.reportFile) fs.rmSync(path.join(REPORTS_DIR, record.reportFile.storageName), { force: true });
    }
    for (const id of companies) {
        const folder = path.join(ORIGINALS, id);
        if (fs.existsSync(folder)) {
            for (const file of fs.readdirSync(folder)) fs.chmodSync(path.join(folder, file), 0o666);
            fs.rmSync(folder, { recursive: true, force: true });
        }
    }
    await getDb().dropDatabase();
    await disconnectDatabase();
});

/* ---------- helpers ---------- */
async function call(method, url, { token, body } = {}) {
    const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const response = await fetch(base + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, body: await response.json().catch(() => ({})) };
}

async function fetchBytes(url, token) {
    const response = await fetch(base + url, { headers: { Authorization: `Bearer ${token}` } });
    return { status: response.status, bytes: Buffer.from(await response.arrayBuffer()), type: response.headers.get("content-type"), disposition: response.headers.get("content-disposition") };
}

const unique = name => `${name}.${crypto.randomUUID().slice(0, 8)}@example.test`;

async function registerCompany(companyName) {
    const result = await call("POST", "/api/auth/register", { body: { name: `${companyName} Admin`, email: unique("admin"), password: PASSWORD, companyName } });
    assert.equal(result.status, 201, JSON.stringify(result.body));
    companies.push(result.body.user.company.id);
    return result.body;
}

async function addMember(adminToken, role) {
    const email = unique(role);
    const created = await call("POST", "/api/users", { token: adminToken, body: { name: `Test ${role}`, email, role, password: "Temp-pass-123" } });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const login = await call("POST", "/api/auth/login", { body: { email, password: "Temp-pass-123" } });
    const changed = await call("POST", "/api/auth/change-password", { token: login.body.token, body: { currentPassword: "Temp-pass-123", newPassword: PASSWORD } });
    return changed.body.token;
}

// Upload one file through the Phase 3 endpoints and return its dataset id.
async function store(token, name, content) {
    const batch = await call("POST", "/api/datasets/batches", { token, body: { source: "single", fileCount: 1, totalBytes: content.length } });
    const form = new FormData();
    form.append("batchId", batch.body.batch.id);
    form.append("relativePath", name);
    form.append("file", new Blob([content]), name);
    const response = await fetch(`${base}/api/datasets/upload`, { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: form });
    const body = await response.json();
    assert.ok([200, 201].includes(response.status), JSON.stringify(body));
    await call("POST", `/api/datasets/batches/${batch.body.batch.id}/complete`, { token, body: { rejected: 0 } });
    return body.dataset ? body.dataset.id : body.duplicateOf.id;
}

const sha = buffer => crypto.createHash("sha256").update(buffer).digest("hex");

/* ---------- tests ---------- */
test("analytics config comes from the shared Python settings file", async () => {
    const { token } = await registerCompany("Config Co");
    const result = await call("GET", "/api/analytics/config", { token });
    assert.equal(result.status, 200);
    assert.ok(result.body.fields.some(field => field.key === "invoice_number" && field.label === "Invoice number"));
    assert.equal(result.body.cleaning.defaults.outliers, "flag");
    assert.deepEqual(result.body.cleaning.choices.missing_numeric, ["leave", "median", "mean", "zero"]);
    assert.equal((await call("GET", "/api/analytics/config")).status, 401);
});

test("full analysis of a messy invoice file: findings, cleaning, files and history", async () => {
    const { token } = await registerCompany("Kaveri Traders");
    const original = fs.readFileSync(MESSY_FILE);
    const id = await store(token, "phase4_messy_invoices.csv", original);

    const result = await call("POST", `/api/datasets/${id}/analyze`, { token, body: { options: { output_format: "xlsx" } } });
    assert.equal(result.status, 200, JSON.stringify(result.body));
    const history = result.body.history;
    assert.equal(history.analyticsVersion, 4);
    assert.equal(history.mapping.document_type.type, "invoice");
    assert.equal(history.mapping.columns.find(item => item.column === "Total Amt").field, "amount");
    const rules = new Set(history.quality.before.issues.map(issue => issue.rule));
    for (const rule of ["arithmetic", "future_date", "negative", "conflicting_key", "exact_duplicate", "date_format", "spelling"]) {
        assert.ok(rules.has(rule), `missing rule ${rule}`);
    }
    assert.equal(history.dataset.rows, 42);
    assert.equal(history.dataset.cleaned_rows, 41);
    assert.equal(history.options.output_format, "xlsx");
    assert.ok(history.cleaning.changes.length > 0 && history.insights.length >= 3);
    assert.equal(history.cleanedFile.filename, "phase4_messy_invoices_cleaned.xlsx");

    // The original is unchanged, byte for byte.
    const stored = await fetchBytes(`/api/datasets/${id}/download`, token);
    assert.equal(sha(stored.bytes), sha(original));

    // Cleaned file and Excel report download (both are .xlsx = zip files starting with "PK").
    const cleaned = await fetchBytes(history.cleaned_file.download_url, token);
    assert.equal(cleaned.status, 200);
    assert.equal(cleaned.bytes.subarray(0, 2).toString(), "PK");
    const report = await fetchBytes(history.report_url, token);
    assert.equal(report.status, 200);
    assert.equal(report.bytes.subarray(0, 2).toString(), "PK");
    assert.match(report.disposition, /phase4_messy_invoices_quality_report\.xlsx/);

    // History list + detail + the dataset remembers its last analysis.
    const list = await call("GET", "/api/history", { token });
    assert.equal(list.body.history[0].quality.after.grade, history.quality.after.grade);
    const detail = await call("GET", `/api/history/${history.id}`, { token });
    assert.equal(detail.body.history.report_url, `/api/history/${history.id}/report`);
    const dataset = await call("GET", `/api/datasets/${id}`, { token });
    assert.equal(dataset.body.dataset.lastAnalysis.historyId, history.id);
    assert.equal(dataset.body.dataset.lastAnalysis.documentType, "Invoices");
    const activity = await collection("activityLogs").findOne({ action: "dataset.analyzed" });
    assert.equal(activity.details.grade, history.quality.after.grade);
});

test("cleaning options are validated before Python runs", async () => {
    const { token } = await registerCompany("Options Co");
    const id = await store(token, "orders.csv", "po,vendor,qty,price\nPO-1,Acme,10,2.50\nPO-2,Zenith,5,10.00\n");
    const bad = [{ outliers: "delete" }, { shred: true }, { trim_whitespace: "yes" }, "everything"];
    for (const options of bad) {
        const result = await call("POST", `/api/datasets/${id}/analyze`, { token, body: { options } });
        assert.equal(result.status, 400, JSON.stringify(options));
        assert.equal(result.body.code || result.body.error?.code || "INVALID_OPTIONS", "INVALID_OPTIONS");
    }
    assert.equal(await collection("analysishistories").countDocuments({ companyId: { $exists: true } , originalFilename: "orders.csv" }), 0);
});

test("column mapping: saved by an analyst, validated, and used by the next analysis", async () => {
    const { token: admin } = await registerCompany("Mapping Co");
    const analyst = await addMember(admin, "analyst");
    const finance = await addMember(admin, "finance");
    const id = await store(admin, "mixed.csv", "ref,who,qty,price,total\nA-1,Acme,2,10,20\nA-2,Zen,3,10,30\n");

    assert.equal((await call("PUT", `/api/datasets/${id}/mapping`, { token: analyst, body: { mapping: { nope: "amount" } } })).status, 400);
    assert.equal((await call("PUT", `/api/datasets/${id}/mapping`, { token: analyst, body: { mapping: { ref: "made_up" } } })).status, 400);
    assert.equal((await call("PUT", `/api/datasets/${id}/mapping`, { token: analyst, body: { mapping: { ref: "po_number", who: "po_number" } } })).status, 400);
    assert.equal((await call("PUT", `/api/datasets/${id}/mapping`, { token: finance, body: { mapping: { ref: "po_number" } } })).status, 403);

    const saved = await call("PUT", `/api/datasets/${id}/mapping`, { token: analyst, body: { mapping: { ref: "po_number", who: "vendor_name", total: null } } });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    const result = await call("POST", `/api/datasets/${id}/analyze`, { token: analyst });
    assert.equal(result.status, 200, JSON.stringify(result.body));
    const columns = Object.fromEntries(result.body.history.mapping.columns.map(item => [item.column, item]));
    assert.equal(columns.ref.field, "po_number");
    assert.equal(columns.ref.source, "user");
    assert.equal(columns.who.field, "vendor_name");
    assert.equal(columns.total.field, null);
    assert.equal(columns.qty.field, "quantity");          // not chosen by the user: still mapped automatically
    assert.equal(columns.qty.source, "auto");
});

test("company isolation and permissions for analyses, reports and cleaned files", async () => {
    const { token: adminA } = await registerCompany("Alpha Analytics");
    const { token: adminB } = await registerCompany("Beta Analytics");
    const financeA = await addMember(adminA, "finance");
    const vendorA = await addMember(adminA, "vendor").catch(() => null);
    const id = await store(adminA, "sales.csv", "customer,item,qty,amount\nRavi,Pen,2,20\nAsha,Ink,1,15\nRavi,Pen,2,20\n");

    assert.equal((await call("POST", `/api/datasets/${id}/analyze`, { token: financeA })).status, 403);
    assert.equal((await call("POST", `/api/datasets/${id}/analyze`, { token: adminB })).status, 404);
    const run = await call("POST", `/api/datasets/${id}/analyze`, { token: adminA, body: { options: { remove_duplicates: "none" } } });
    assert.equal(run.status, 200, JSON.stringify(run.body));
    const history = run.body.history;
    assert.equal(history.dataset.cleaned_rows, 3, "duplicates kept when the option is off");

    // finance can READ the result and download its files; company B cannot
    assert.equal((await call("GET", `/api/history/${history.id}`, { token: financeA })).status, 200);
    assert.equal((await fetchBytes(history.report_url, financeA)).status, 200);
    assert.equal((await call("GET", `/api/history/${history.id}`, { token: adminB })).status, 404);
    assert.equal((await fetchBytes(history.report_url, adminB)).status, 404);
    assert.equal((await fetchBytes(history.cleaned_file.download_url, adminB)).status, 404);
    if (vendorA) assert.equal((await call("GET", `/api/history/${history.id}`, { token: vendorA })).status, 403);
    assert.equal((await fetchBytes("/api/download/..%2F..%2Fserver.js", adminA)).status, 400);
});

test("an unreadable or missing file gives a clear error and leaves no files behind", async () => {
    const { token } = await registerCompany("Broken Co");
    const id = await store(token, "broken.json", '[{"a": 1},');
    const result = await call("POST", `/api/datasets/${id}/analyze`, { token });
    assert.equal(result.status, 400);
    const before = fs.readdirSync(REPORTS_DIR).length;
    // A valid record whose original vanished from disk: 404, and no partial output.
    const good = await store(token, "ok.csv", "a,b\n1,2\n3,4\n");
    const record = await collection("datasets").findOne({ originalName: "ok.csv" });
    const file = path.join(ORIGINALS, record.companyId.toString(), record.storageName);
    fs.chmodSync(file, 0o666);
    fs.renameSync(file, file + ".bak");
    assert.equal((await call("POST", `/api/datasets/${good}/analyze`, { token })).status, 404);
    fs.renameSync(file + ".bak", file);
    assert.equal(fs.readdirSync(REPORTS_DIR).length, before);
});

test("health reports MongoDB and Python, with no FastAPI service", async () => {
    const result = await call("GET", "/api/health");
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.equal(result.body.database, "connected");
    assert.equal(result.body.python, "ready");
    assert.equal(result.body.mlService, undefined);
    const { token } = await registerCompany("Health Co");
    assert.equal((await call("POST", "/api/upload", { token })).status, 404, "the old quick-upload route is gone");
});
