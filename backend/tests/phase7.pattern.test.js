/* ==========================================================================
   Phase 7 API tests: the "Unusual patterns" engine on the website. NOTHING IS TRAINED HERE.

   Run:  npm test   (MongoDB must be running; mlservices/venv must exist)

   A hand-made engine (mlservices/test_support.py: fixed formulas, not learnt) is saved in a temporary
   engine folder (AUDITLENS_MODELS_DIR), so mlservices/models is never touched. Uses its own database
   "auditlens_p7_test" (deleted at the end). Every original and CSV the tests create is removed.
   ========================================================================== */
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

process.env.MONGODB_URI = process.env.TEST_P7_MONGODB_URI || "mongodb://127.0.0.1:27017/auditlens_p7_test";
process.env.JWT_SECRET = crypto.randomBytes(32).toString("hex");
process.env.NODE_ENV = "test";
const MODELS_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "auditlens_p7_models_"));
process.env.AUDITLENS_MODELS_DIR = MODELS_DIR;

const app = require("../app");
const { connectDatabase, disconnectDatabase, getDb, collection } = require("../services/db.service");
const { ensureSchema } = require("../db/setup");
const { getPythonPath, ML_DIR } = require("../services/python.service");
const { SCORES_DIR } = require("../controllers/risk.controller");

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

test("before training: the engine is not ready and points to the right guide", async () => {
    const admin = await registerCompany("Untrained Pattern Co");
    const status = await call("GET", "/api/risk/status", { token: admin.token });
    const pattern = status.body.engines.find(engine => engine.task === "pattern");
    assert.equal(pattern.ready, false);
    assert.equal(pattern.guide, "PHASE7.md");
    const datasetId = await store(admin.token, "invoices_to_score.csv");
    const refused = await call("POST", "/api/risk/scores", { token: admin.token, body: { task: "pattern", datasetId } });
    assert.equal(refused.status, 409);
    assert.equal(refused.body.code, "ENGINE_NOT_READY");
    assert.match(refused.body.error, /PHASE7\.md/);
    assert.deepEqual(namesAModel(status.text + refused.text), []);
});

test("a saved engine appears as ready, described without method names", { timeout: 120000 }, async () => {
    const made = spawnSync(getPythonPath(), ["test_support.py", MODELS_DIR], { cwd: ML_DIR, encoding: "utf8", timeout: 120000 });
    assert.equal(made.status, 0, made.stderr || made.stdout);
    const admin = await registerCompany("Pattern Demo Co");
    const status = await call("GET", "/api/risk/status", { token: admin.token });
    const pattern = status.body.engines.find(engine => engine.task === "pattern");
    assert.equal(pattern.ready, true);
    assert.equal(pattern.label, "Unusual patterns");
    assert.equal(pattern.examples, 22124);
    assert.ok(pattern.test.recall > 0 && pattern.test.top.share === 5 && pattern.signals.length > 0);
    assert.deepEqual(namesAModel(status.text), []);
    shared = { token: admin.token, datasetId: await store(admin.token, "invoices_to_score.csv") };
});

test("scoring for unusual patterns: bands, percentiles, reasons, CSV, history and activity", { timeout: 120000 }, async () => {
    const { token, datasetId } = shared;
    const scored = await call("POST", "/api/risk/scores", { token, body: { task: "pattern", datasetId } });
    assert.equal(scored.status, 201, JSON.stringify(scored.body).slice(0, 500));
    const s = scored.body.summary;
    assert.equal(s.rows, 2182);
    assert.equal(s.bands.high + s.bands.medium + s.bands.low, s.rows);
    assert.equal(s.threshold, 0.5);
    assert.ok(s.watch > 0 && s.watch <= 0.5);
    assert.equal(s.expected_irregular, undefined);
    const top = scored.body.rows[0];
    assert.ok(top.band === "high" && top.percentile > 0.99 && top.reasons.length >= 1);
    assert.ok(scored.body.notes.some(note => /unusual does not mean wrong/.test(note)));
    assert.deepEqual(namesAModel(JSON.stringify({ ...scored.body, rows: scored.body.rows.map(r => ({ ...r, vendor: "", item: "" })) })), []);

    const csv = await fetch(base + scored.body.csv_url, { headers: { Authorization: `Bearer ${token}` } });
    const lines = (await csv.text()).trim().split(/\r?\n/);
    assert.equal(lines.length, s.rows + 1);
    assert.match(lines[0], /Unusualness \(0-100\)/);
    const list = await call("GET", "/api/risk/scores", { token });
    assert.deepEqual(list.body.scores.map(item => [item.task, item.taskLabel]), [["pattern", "Unusual patterns"]]);
    const activity = await collection("activityLogs").findOne({ action: "risk.score" });
    assert.equal(activity.details.task, "pattern");
    // It is not a vendor scoring, so the Vendors page stays empty.
    assert.equal((await call("GET", "/api/risk/vendors", { token })).body.scoredAt, null);
    shared.scored = scored.body;
});

test("roles and company isolation", async () => {
    const { token, datasetId, scored } = shared;
    const finance = await addMember(token, "finance");
    assert.equal((await call("GET", `/api/risk/scores/${scored.id}`, { token: finance })).body.task, "pattern");
    const supplier = await call("POST", "/api/vendors", { token, body: { name: "Portal Supplier" } });
    const vendorUser = await addMember(token, "vendor", { vendorId: supplier.body.vendor?.id || supplier.body.id });
    assert.equal((await call("POST", "/api/risk/scores", { token: vendorUser, body: { task: "pattern", datasetId } })).status, 403);
    const other = await registerCompany("Other Pattern Co");
    assert.equal((await call("GET", `/api/risk/scores/${scored.id}`, { token: other.token })).status, 404);
    assert.equal((await call("POST", "/api/risk/scores", { token: other.token, body: { task: "pattern", datasetId } })).status, 404);
});

test("an engine learnt without labels is ready but has no measured quality; a changed file is refused", { timeout: 120000 }, async () => {
    const folder = path.join(MODELS_DIR, "pattern");
    const active = JSON.parse(fs.readFileSync(path.join(folder, "active.json"), "utf8"));
    const metaFile = path.join(folder, active.run, "metadata.json");
    const engineFile = path.join(folder, active.run, "engine.joblib");
    const meta = fs.readFileSync(metaFile, "utf8");
    const engine = fs.readFileSync(engineFile);
    try {
        fs.writeFileSync(metaFile, JSON.stringify({ ...JSON.parse(meta), test: null, quality: { grade: "Not measured", text: "" } }));
        const pattern = (await call("GET", "/api/risk/status", { token: shared.token })).body.engines.find(item => item.task === "pattern");
        assert.equal(pattern.ready, true);
        assert.equal(pattern.test, null);
        fs.writeFileSync(engineFile, Buffer.concat([engine, Buffer.from("tampered")]));
        const refused = await call("POST", "/api/risk/scores", { token: shared.token, body: { task: "pattern", datasetId: shared.datasetId } });
        assert.equal(refused.status, 422);
        assert.match(refused.body.error, /fingerprint/);
    } finally {
        fs.writeFileSync(metaFile, meta);
        fs.writeFileSync(engineFile, engine);
    }
});
