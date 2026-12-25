/* ==========================================================================
   Phase 6 API tests: risk intelligence (engines trained outside the website).

   Run:  npm test   (MongoDB must be running; mlservices/venv must exist)

   Uses its own database "auditlens_p6_test" (deleted at the end) and its own engine folder
   in the system temp folder (AUDITLENS_MODELS_DIR), so mlservices/models is never touched.
   The engines are trained once with the QUICK profile (about a minute), as an analyst would
   in the IDE. Every original and CSV the tests create is removed.
   ========================================================================== */
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

process.env.MONGODB_URI = process.env.TEST_P6_MONGODB_URI || "mongodb://127.0.0.1:27017/auditlens_p6_test";
process.env.JWT_SECRET = crypto.randomBytes(32).toString("hex");
process.env.NODE_ENV = "test";
const MODELS_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "auditlens_p6_models_"));
process.env.AUDITLENS_MODELS_DIR = MODELS_DIR;

const app = require("../app");
const { connectDatabase, disconnectDatabase, getDb, collection } = require("../services/db.service");
const { ensureSchema } = require("../db/setup");
const { getPythonPath, ML_DIR } = require("../services/python.service");
const { SCORES_DIR } = require("../controllers/risk.controller");

const ORIGINALS = path.join(__dirname, "../storage/originals");
const DEMO = path.join(ML_DIR, "datasets", "synthetic", "phase6_ml");
const MODEL_NAMES = ["logistic", "random forest", "xgboost", "isolation forest", "ensemble", "regression", "classifier"];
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
let shared;     // { token, datasetId, tx, vendor }

test("before training: engines are not ready and scoring is refused", async () => {
    const admin = await registerCompany("Untrained Co");
    const status = await call("GET", "/api/risk/status", { token: admin.token });
    assert.equal(status.status, 200);
    assert.deepEqual(status.body.engines.map(engine => [engine.task, engine.ready]), [["overall", false], ["transaction", false], ["vendor", false], ["pattern", false]]);
    const datasetId = await store(admin.token, "invoices_to_score.csv");
    const refused = await call("POST", "/api/risk/scores", { token: admin.token, body: { task: "transaction", datasetId } });
    assert.equal(refused.status, 409);
    assert.equal(refused.body.code, "ENGINE_NOT_READY");
    assert.match(refused.body.error, /not been trained/);
});

test("the website has no training routes", async () => {
    const admin = await registerCompany("No Train Co");
    for (const [method, url] of [["GET", "/api/ml/config"], ["POST", "/api/ml/trainings"], ["POST", "/api/risk/train"], ["PUT", "/api/risk/engines/vendor"]]) {
        assert.equal((await call(method, url, { token: admin.token, body: method === "GET" ? undefined : {} })).status, 404, `${method} ${url}`);
    }
});

test("engines trained in the IDE appear as ready, described without model names", { timeout: 600000 }, async () => {
    // What an analyst runs in the IDE terminal (quick profile to keep the test short).
    const run = spawnSync(getPythonPath(), ["train_models.py", "--profile", "quick", "--no-report", "--models-dir", MODELS_DIR],
        { cwd: ML_DIR, encoding: "utf8", timeout: 600000, env: { ...process.env, PYTHONIOENCODING: "utf-8" } });
    assert.equal(run.status, 0, run.stderr || run.stdout);
    assert.ok(fs.existsSync(path.join(MODELS_DIR, "transaction", "active.json")));

    const admin = await registerCompany("Risk Demo Co");
    const status = await call("GET", "/api/risk/status", { token: admin.token });
    assert.equal(status.status, 200);
    const [tx, vendor] = ["transaction", "vendor"].map(task => status.body.engines.find(engine => engine.task === task));
    assert.equal(tx.ready, true);
    assert.equal(vendor.ready, true);
    assert.ok(["Excellent", "Very good"].includes(tx.quality.grade));
    assert.ok(tx.test.recall > 0.7 && tx.test.precision > 0.6 && tx.test.rocAuc > 0.95);
    assert.ok(tx.examples > 20000 && tx.irregularExamples > 500);
    assert.ok(tx.signals.length >= 3);
    assert.equal(vendor.period, "quarter");
    assert.deepEqual(namesAModel(status.text), []);
    shared = { token: admin.token, datasetId: await store(admin.token, "invoices_to_score.csv") };
});

test("scoring invoice lines: bands, reasons, history, CSV and activity", { timeout: 300000 }, async () => {
    const { token, datasetId } = shared;
    const scored = await call("POST", "/api/risk/scores", { token, body: { task: "transaction", datasetId } });
    assert.equal(scored.status, 201, JSON.stringify(scored.body));
    const s = scored.body.summary;
    assert.equal(s.rows, 2182);
    assert.equal(s.bands.high + s.bands.medium + s.bands.low, s.rows);
    assert.ok(s.bands.high >= 50 && s.bands.high <= 150, `high = ${s.bands.high}`);
    assert.ok(scored.body.rows[0].reasons.length >= 1 && scored.body.rows[0].band === "high");
    assert.ok(s.top_vendors.length > 0 && s.flagged_amount > 0);
    assert.deepEqual(namesAModel(JSON.stringify({ ...scored.body, rows: scored.body.rows.map(r => ({ ...r, vendor: "", item: "" })) })), []);

    // The planted problems (answer key) are at the top.
    const key = fs.readFileSync(path.join(DEMO, "invoices_to_score_answer_key.csv"), "utf8").trim().split(/\r?\n/).slice(1)
        .map(line => line.split(",")).reduce((map, cols) => map.set(Number(cols[0]), Number(cols[3])), new Map());
    const hits = scored.body.rows.slice(0, 50).filter(row => key.get(row.row) === 1).length;
    assert.ok(hits >= 35, `top 50 hits = ${hits}`);

    const list = await call("GET", "/api/risk/scores", { token });
    assert.equal(list.body.scores.length, 1);
    assert.equal(list.body.scores[0].rows, undefined);
    const again = await call("GET", `/api/risk/scores/${scored.body.id}`, { token });
    assert.equal(again.body.rows.length, scored.body.rows.length);
    const csv = await fetch(base + scored.body.csv_url, { headers: { Authorization: `Bearer ${token}` } });
    assert.equal(csv.status, 200);
    assert.equal((await csv.text()).trim().split(/\r?\n/).length, s.rows + 1);
    const activity = await collection("activityLogs").findOne({ action: "risk.score" });
    assert.equal(activity.details.high, s.bands.high);
    shared.tx = scored.body;
});

test("vendor risk is scored per vendor and shown for registered vendors", { timeout: 300000 }, async () => {
    const { token, datasetId } = shared;
    const before = await call("GET", "/api/risk/vendors", { token });
    assert.equal(before.body.scoredAt, null);
    const scored = await call("POST", "/api/risk/scores", { token, body: { task: "vendor", datasetId } });
    assert.equal(scored.status, 201, JSON.stringify(scored.body));
    assert.equal(scored.body.summary.latest_period, "2026Q3");
    const names = scored.body.rows.map(row => row.vendor);
    assert.equal(new Set(names).size, names.length);

    // Register two scored vendors under slightly different names, and one unknown vendor.
    const top = scored.body.rows[0];
    const other = scored.body.rows[scored.body.rows.length - 1];
    const ids = {};
    for (const name of [`M/s ${top.vendor.toUpperCase()} Pvt. Ltd.`, other.vendor, "Never Invoiced Ltd"]) {
        const created = await call("POST", "/api/vendors", { token, body: { name } });
        assert.equal(created.status, 201, JSON.stringify(created.body));
        ids[name] = created.body.vendor?.id || created.body.id;
    }
    const risk = await call("GET", "/api/risk/vendors", { token });
    assert.equal(risk.status, 200);
    assert.equal(risk.body.matched, 2);
    assert.equal(risk.body.vendors[ids[`M/s ${top.vendor.toUpperCase()} Pvt. Ltd.`]].score, top.score);
    assert.equal(risk.body.vendors[ids[other.vendor]].band, other.band);
    assert.equal(risk.body.vendors[ids["Never Invoiced Ltd"]], undefined);
    assert.ok(risk.body.vendors[ids[other.vendor]].reasons.every(reason => typeof reason === "string"));
});

test("roles: admin, analyst and finance use risk; vendors cannot", async () => {
    const { token, datasetId } = shared;
    const finance = await addMember(token, "finance");
    const analyst = await addMember(token, "analyst");
    assert.equal((await call("GET", "/api/risk/status", { token: finance })).status, 200);
    assert.equal((await call("GET", "/api/risk/scores", { token: analyst })).status, 200);
    const byFinance = await call("POST", "/api/risk/scores", { token: finance, body: { task: "transaction", datasetId } });
    assert.equal(byFinance.status, 201);
    const supplier = await call("POST", "/api/vendors", { token, body: { name: "Portal Supplier" } });
    const vendorUser = await addMember(token, "vendor", { vendorId: supplier.body.vendor?.id || supplier.body.id });
    for (const url of ["/api/risk/status", "/api/risk/scores", "/api/risk/vendors"]) {
        assert.equal((await call("GET", url, { token: vendorUser })).status, 403, url);
    }
    assert.equal((await call("GET", "/api/risk/status")).status, 401);
});

test("company isolation and validation", async () => {
    const other = await registerCompany("Other Risk Co");
    assert.equal((await call("GET", `/api/risk/scores/${shared.tx.id}`, { token: other.token })).status, 404);
    assert.equal((await call("GET", `/api/risk/scores/${shared.tx.id}/csv`, { token: other.token })).status, 404);
    assert.equal((await call("GET", "/api/risk/scores", { token: other.token })).body.scores.length, 0);
    assert.equal((await call("GET", "/api/risk/vendors", { token: other.token })).body.scoredAt, null);
    const foreign = await call("POST", "/api/risk/scores", { token: other.token, body: { task: "transaction", datasetId: shared.datasetId } });
    assert.equal(foreign.status, 404);
    const badTask = await call("POST", "/api/risk/scores", { token: other.token, body: { task: "weather", datasetId: shared.datasetId } });
    assert.equal(badTask.status, 400);
    const badId = await call("POST", "/api/risk/scores", { token: other.token, body: { task: "vendor", datasetId: "nope" } });
    assert.equal(badId.status, 400);
    assert.equal((await call("GET", "/api/risk/scores/nope", { token: other.token })).status, 404);
});

test("a changed engine file is refused", { timeout: 120000 }, async () => {
    const active = JSON.parse(fs.readFileSync(path.join(MODELS_DIR, "vendor", "active.json"), "utf8"));
    const file = path.join(MODELS_DIR, "vendor", active.run, "engine.joblib");
    const original = fs.readFileSync(file);
    fs.writeFileSync(file, Buffer.concat([original, Buffer.from("tampered")]));
    try {
        const refused = await call("POST", "/api/risk/scores", { token: shared.token, body: { task: "vendor", datasetId: shared.datasetId } });
        assert.equal(refused.status, 422);
        assert.match(refused.body.error, /fingerprint/);
    } finally {
        fs.writeFileSync(file, original);
    }
});
