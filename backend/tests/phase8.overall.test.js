/* ==========================================================================
   Phase 8 API tests: "Overall risk" on the website. NOTHING IS TRAINED HERE.

   Run:  npm test   (MongoDB must be running; mlservices/venv must exist)

   mlservices/test_support.py runs the real Phase 8 program with fixed formulas in place of everything that
   learns, and saves the engine in a temporary folder (AUDITLENS_MODELS_DIR), so mlservices/models is never
   touched. Uses its own database "auditlens_p8_test" (deleted at the end). Every file it creates is removed.
   ========================================================================== */
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

process.env.MONGODB_URI = process.env.TEST_P8_MONGODB_URI || "mongodb://127.0.0.1:27017/auditlens_p8_test";
process.env.JWT_SECRET = crypto.randomBytes(32).toString("hex");
process.env.NODE_ENV = "test";
const MODELS_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "auditlens_p8_models_"));
process.env.AUDITLENS_MODELS_DIR = MODELS_DIR;

const app = require("../app");
const { connectDatabase, disconnectDatabase, getDb, collection } = require("../services/db.service");
const { ensureSchema } = require("../db/setup");
const { getPythonPath, ML_DIR } = require("../services/python.service");
const { SCORES_DIR } = require("../controllers/risk.controller");
const { CLEANED_DIR, REPORTS_DIR } = require("../controllers/analysis.controller");

const ORIGINALS = path.join(__dirname, "../storage/originals");
const DEMO = path.join(ML_DIR, "datasets", "synthetic", "phase6_ml");
const MODEL_NAMES = ["logistic", "random forest", "xgboost", "isolation forest", "ensemble", "autoencoder", "neural", "tensorflow", "keras",
    "deep learning", "bottleneck"];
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
    const records = await collection("riskScores").find({}, { projection: { csvFile: 1 } }).toArray();
    for (const record of records) {
        if (record.csvFile) fs.rmSync(path.join(SCORES_DIR, record.csvFile.storageName), { force: true });
    }
    const analyses = await collection("analysishistories").find({}, { projection: { cleanedFile: 1, reportFile: 1 } }).toArray();
    for (const record of analyses) {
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
    fs.rmSync(MODELS_DIR, { recursive: true, force: true });
    await getDb().dropDatabase();
    await disconnectDatabase();
});

/* ---------- helpers ---------- */
async function call(method, url, { token, body } = {}) {
    const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const response = await fetch(base + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await response.text();
    let json = {};
    try { json = JSON.parse(text); } catch (_error) { json = { text }; }
    return { status: response.status, body: json, text };
}

const unique = name => `${name}.${crypto.randomUUID().slice(0, 8)}@example.test`;

async function registerCompany(companyName) {
    const result = await call("POST", "/api/auth/register", { body: { name: `${companyName} Admin`, email: unique("admin"), password: PASSWORD, companyName } });
    assert.equal(result.status, 201, JSON.stringify(result.body));
    companies.push(result.body.user.company.id);
    return result.body;
}

async function addMember(adminToken, role, extra = {}) {
    const email = unique(role);
    const created = await call("POST", "/api/users", { token: adminToken, body: { name: `Test ${role}`, email, role, password: "Temp-pass-123", ...extra } });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const login = await call("POST", "/api/auth/login", { body: { email, password: "Temp-pass-123" } });
    const changed = await call("POST", "/api/auth/change-password", { token: login.body.token, body: { currentPassword: "Temp-pass-123", newPassword: PASSWORD } });
    return changed.body.token;
}

async function store(token, name) {
    const content = fs.readFileSync(path.join(DEMO, name));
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

// Whole words only: vendor names such as "Orbit Logistics" are fine.
const namesAModel = text => MODEL_NAMES.filter(name => new RegExp(`\\b${name}\\b`, "i").test(text));

/* ---------- tests ---------- */
let shared;     // { token, datasetId, scored }

test("before training: overall risk comes first, is not ready and points to its guide", async () => {
    const admin = await registerCompany("Untrained Overall Co");
    const status = await call("GET", "/api/risk/status", { token: admin.token });
    assert.deepEqual(status.body.engines.map(engine => engine.task), ["overall", "transaction", "vendor", "pattern"]);
    assert.equal(status.body.engines[0].ready, false);
    assert.equal(status.body.engines[0].guide, "PHASE8.md");
    const datasetId = await store(admin.token, "invoices_to_score.csv");
    const refused = await call("POST", "/api/risk/scores", { token: admin.token, body: { task: "overall", datasetId } });
    assert.equal(refused.status, 409);
    assert.match(refused.body.error, /PHASE8\.md/);
    assert.deepEqual(namesAModel(status.text + refused.text), []);
});

test("a saved engine appears as ready, described without method names", { timeout: 180000 }, async () => {
    const made = spawnSync(getPythonPath(), ["test_support.py", MODELS_DIR, "overall"], { cwd: ML_DIR, encoding: "utf8", timeout: 180000 });
    assert.equal(made.status, 0, made.stderr || made.stdout);
    const admin = await registerCompany("Overall Demo Co");
    const status = await call("GET", "/api/risk/status", { token: admin.token });
    const overall = status.body.engines[0];
    assert.equal(overall.ready, true);
    assert.equal(overall.label, "Overall risk");
    assert.equal(overall.examples, 22124);
    assert.ok(overall.test.recall > 0 && overall.test.top.share === 5);
    assert.ok(overall.signals.length >= 2 && overall.signals.every(name => ["Known problems", "Unusual patterns", "Audit rules", "Vendor history"].includes(name)));
    assert.deepEqual(namesAModel(status.text), []);
    shared = { token: admin.token, datasetId: await store(admin.token, "invoices_to_score.csv") };
});

test("overall scoring: bands, agreement, audit rules, new kinds, CSV, history and activity", { timeout: 120000 }, async () => {
    const { token, datasetId } = shared;
    const scored = await call("POST", "/api/risk/scores", { token, body: { task: "overall", datasetId } });
    assert.equal(scored.status, 201, JSON.stringify(scored.body).slice(0, 500));
    const s = scored.body.summary;
    assert.equal(s.rows, 2182);
    assert.equal(s.bands.high + s.bands.medium + s.bands.low, s.rows);
    assert.ok(s.agreement["3"] > 0 && s.rules.length >= 5 && s.expected_irregular > 0);
    assert.ok(s.new_kinds > 0 && scored.body.newRows.length === Math.min(100, s.new_kinds));
    assert.ok(scored.body.newRows.every(row => row.new_kind && row.band === "medium" && row.reasons.length > 0));
    const top = scored.body.rows[0];
    assert.ok(top.band === "high" && top.seen_by.length >= 2 && top.reasons.length >= 1 && top.reasons.length <= 4);
    const plain = rows => rows.map(r => ({ ...r, vendor: "", item: "" }));
    assert.deepEqual(namesAModel(JSON.stringify({ ...scored.body, rows: plain(scored.body.rows), newRows: plain(scored.body.newRows) })), []);

    const csv = await fetch(base + scored.body.csv_url, { headers: { Authorization: `Bearer ${token}` } });
    const lines = (await csv.text()).trim().split(/\r?\n/);
    assert.equal(lines.length, s.rows + 1);
    assert.match(lines[0], /Overall risk \(probability\).*New kind of problem/);
    const list = await call("GET", "/api/risk/scores", { token });
    assert.deepEqual(list.body.scores.map(item => [item.task, item.taskLabel, item.rows, item.newRows]), [["overall", "Overall risk", undefined, undefined]]);
    const again = await call("GET", `/api/risk/scores/${scored.body.id}`, { token });
    assert.equal(again.body.newRows.length, scored.body.newRows.length);
    assert.equal((await collection("activityLogs").findOne({ action: "risk.score" })).details.task, "overall");
    assert.equal((await call("GET", "/api/risk/vendors", { token })).body.scoredAt, null);
    shared.scored = scored.body;
});

test("the Analyze data page uses the same engine for invoice files", { timeout: 180000 }, async () => {
    const { token, datasetId, scored } = shared;
    // Without a working engine the page falls back to the simple screening, which fits a small model on the file.
    assert.ok(scored, "The scoring test above must pass first.");
    const analysed = await call("POST", `/api/datasets/${datasetId}/analyze`, { token, body: {} });
    assert.ok([200, 201].includes(analysed.status), analysed.text.slice(0, 400));
    const before = analysed.body.history.anomalies.before;
    assert.equal(before.status, "completed");
    const risky = before.findings.filter(item => item.detection_methods.includes("overall_risk"));
    assert.ok(risky.length > 20 && before.summary.ml_evidence === risky.length);
    assert.ok(!before.findings.some(item => item.detection_methods.includes("isolation_forest")));
});

test("roles, company isolation and a changed engine file", { timeout: 120000 }, async () => {
    const { token, datasetId, scored } = shared;
    const finance = await addMember(token, "finance");
    assert.equal((await call("GET", `/api/risk/scores/${scored.id}`, { token: finance })).body.task, "overall");
    const supplier = await call("POST", "/api/vendors", { token, body: { name: "Portal Supplier" } });
    const vendorUser = await addMember(token, "vendor", { vendorId: supplier.body.vendor?.id || supplier.body.id });
    assert.equal((await call("POST", "/api/risk/scores", { token: vendorUser, body: { task: "overall", datasetId } })).status, 403);
    const other = await registerCompany("Other Overall Co");
    assert.equal((await call("GET", `/api/risk/scores/${scored.id}`, { token: other.token })).status, 404);
    const folder = path.join(MODELS_DIR, "overall");
    const file = path.join(folder, JSON.parse(fs.readFileSync(path.join(folder, "active.json"), "utf8")).run, "engine.joblib");
    fs.appendFileSync(file, "tampered");
    const refused = await call("POST", "/api/risk/scores", { token, body: { task: "overall", datasetId } });
    assert.equal(refused.status, 422);
    assert.match(refused.body.error, /fingerprint/);
});
