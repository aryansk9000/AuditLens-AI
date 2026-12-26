/* ==========================================================================
   Phase 9 API tests: dashboard numbers and management reports.

   Run:  node --test tests/phase9.dashboard.test.js   (from backend; MongoDB running; mlservices/venv must exist)

   NO MODEL IS TRAINED OR USED. The business audit is a real run over the demo files (rules only); analyses and
   risk scores are written straight into the test database, so every expected number can be checked by hand.
   Uses its own database "auditlens_p9_test" (deleted at the end) and removes every file it created.
   ========================================================================== */
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

process.env.MONGODB_URI = process.env.TEST_P9_MONGODB_URI || "mongodb://127.0.0.1:27017/auditlens_p9_test";
process.env.JWT_SECRET = crypto.randomBytes(32).toString("hex");
process.env.NODE_ENV = "test";

const app = require("../app");
const { connectDatabase, disconnectDatabase, getDb, collection, toObjectId } = require("../services/db.service");
const { ensureSchema } = require("../db/setup");
const { AUDITS_DIR } = require("../controllers/audit.controller");
const { REPORTS_DIR } = require("../controllers/dashboard.controller");

const ORIGINALS = path.join(__dirname, "../storage/originals");
const DEMO = path.join(__dirname, "../../mlservices/datasets/synthetic/phase5_audit");
const DEMO_FILES = ["purchase_orders.csv", "goods_receipts.csv", "invoices.csv", "payments.csv", "inventory.csv", "sales.csv"];
const PASSWORD = "Str0ng!Pass";
const DAY = 24 * 3600 * 1000;
const daysAgo = days => new Date(Date.now() - days * DAY);
const companies = [];
let server;
let base;
let reportsBefore;

before(async () => {
    const db = await connectDatabase();
    if (!/_test$/.test(db.databaseName)) throw new Error(`Refusing to run tests on "${db.databaseName}".`);
    await db.dropDatabase();
    await ensureSchema(db);
    reportsBefore = fs.readdirSync(REPORTS_DIR).sort();
    server = app.listen(0);
    await new Promise(resolve => server.once("listening", resolve));
    base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
    if (server) await new Promise(resolve => server.close(resolve));
    for (const record of await collection("businessAudits").find({}, { projection: { reportFile: 1 } }).toArray()) {
        if (record.reportFile) fs.rmSync(path.join(AUDITS_DIR, record.reportFile.storageName), { force: true });
    }
    for (const record of await collection("managementReports").find({}).toArray()) {
        for (const file of Object.values(record.files)) fs.rmSync(path.join(REPORTS_DIR, file.storageName), { force: true });
    }
    for (const id of companies) {
        const folder = path.join(ORIGINALS, id);
        if (!fs.existsSync(folder)) continue;
        for (const file of fs.readdirSync(folder)) fs.chmodSync(path.join(folder, file), 0o666);
        fs.rmSync(folder, { recursive: true, force: true });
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

const unique = name => `${name}.${crypto.randomUUID().slice(0, 8)}@example.test`;

async function registerCompany(companyName) {
    const result = await call("POST", "/api/auth/register", { body: { name: `${companyName} Admin`, email: unique("admin"), password: PASSWORD, companyName } });
    assert.equal(result.status, 201, JSON.stringify(result.body));
    companies.push(result.body.user.company.id);
    return { token: result.body.token, companyId: toObjectId(result.body.user.company.id) };
}

async function addMember(adminToken, role, extra = {}) {
    const email = unique(role);
    const created = await call("POST", "/api/users", { token: adminToken, body: { name: `Test ${role}`, email, role, password: "Temp-pass-123", ...extra } });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const login = await call("POST", "/api/auth/login", { body: { email, password: "Temp-pass-123" } });
    const changed = await call("POST", "/api/auth/change-password", { token: login.body.token, body: { currentPassword: "Temp-pass-123", newPassword: PASSWORD } });
    return changed.body.token;
}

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
    return body.dataset.id;
}

const analysis = (companyId, name, before, after, days, datasetId = toObjectId(crypto.randomBytes(12).toString("hex"))) => ({
    companyId, datasetId, originalFilename: name, createdAt: daysAgo(days), dataset: { rows: 100, columns: 5 },
    quality: { before: { overall_score: before, grade: "Good", row_health: 90, metrics: { high_issues: 2 } }, after: { overall_score: after } }
});

const riskRow = (rank, score, band, vendor, amount) => ({ rank, row: rank + 1, score, band, vendor, item: "Paper", invoice: `INV-${rank}`, date: "2026-06-01", amount,
    reasons: [{ text: "The price is far above this vendor's usual price." }], seen_by: ["known"], new_kind: false });

const riskScore = (companyId, days, rows) => ({
    companyId, task: "overall", dataset: { id: "x", name: "june.csv" }, engine: { quality: { grade: "Very good" }, trainedAt: "2026-12-24T12:00:00Z" }, createdAt: daysAgo(days), createdByName: "Tester",
    summary: { rows: 50, bands: { high: rows.filter(r => r.band === "high").length, medium: 1, low: 47 }, flagged_amount: rows.filter(r => r.band === "high").reduce((t, r) => t + r.amount, 0),
        expected_irregular: 2.4, agreement: { 1: 1, 2: 1, 3: 1 }, new_kinds: 1 },
    rows, newRows: []
});

const dashboard = (token, period = "90d") => call("GET", `/api/dashboard?period=${period}`, { token });

/* ---------- tests ---------- */
let shared;     // one company with an audit, analyses and a risk score

test("an empty company gets a first-steps list and no invented numbers", async () => {
    const { token } = await registerCompany("Empty Co");
    const { status, body } = await call("GET", "/api/dashboard", { token });
    assert.equal(status, 200, JSON.stringify(body));
    assert.equal(body.period.key, "90d", "90 days is the default period");
    assert.equal(body.hasData, false);
    assert.deepEqual([body.quality, body.audit, body.risk], [null, null, null]);
    assert.deepEqual(body.savings, { amount: 0, audits: 0 });
    assert.deepEqual(body.setup.map(step => step.done), [false, false, false, false, false]);
    assert.deepEqual(body.periods.map(item => item.key), ["30d", "90d", "12m", "all"]);

    const report = await call("POST", "/api/reports", { token, body: { period: "all" } });
    assert.equal(report.status, 400);
    assert.equal(report.body.code, "NOTHING_TO_REPORT");
    assert.equal((await dashboard(token, "7d")).status, 400);
    assert.equal((await dashboard(token, "constructor")).status, 400);
    assert.equal((await call("GET", "/api/dashboard?period=30d&period=90d", { token })).status, 400);
});

test("quality uses the latest analysis per file; risk uses the latest score; periods filter both", async () => {
    shared = await registerCompany("Dashboard Co");
    const { token, companyId } = shared;
    const again = toObjectId(crypto.randomBytes(12).toString("hex"));
    await collection("analysishistories").insertMany([
        analysis(companyId, "a.csv", 50, 60, 20, again), analysis(companyId, "a.csv", 70, 95, 2, again),   // the same file twice: only 70 counts
        analysis(companyId, "b.csv", 90, 99, 60), analysis(companyId, "old.csv", 20, 30, 200)
    ]);
    await collection("riskScores").insertMany([
        riskScore(companyId, 10, [riskRow(1, 0.9, "high", "Old Score Vendor", 1)]),
        riskScore(companyId, 1, [riskRow(1, 0.999, "high", "Acme Traders Pvt. Ltd.", 1000.5), riskRow(2, 0.9, "high", "ACME TRADERS", 500), riskRow(3, 0.4, "medium", "Zenith Supplies", 70)])
    ]);

    const d90 = (await dashboard(token)).body;
    assert.deepEqual([d90.quality.files, d90.quality.analyses, d90.quality.averageBefore, d90.quality.averageAfter], [2, 3, 80, 97]);
    assert.deepEqual(d90.quality.list.map(file => file.name), ["a.csv", "b.csv"], "lowest score first");
    assert.deepEqual([d90.risk.file, d90.risk.bands.high, d90.risk.amount], ["june.csv", 2, 1500.5]);
    assert.deepEqual(d90.risk.vendors, [{ vendor: "Acme Traders Pvt. Ltd.", lines: 2, amount: 1500.5 }], "two spellings are one vendor");
    assert.equal(d90.risk.top.length, 2, "only high-risk lines are listed");

    assert.equal((await dashboard(token, "30d")).body.quality.averageBefore, 70);
    assert.equal((await dashboard(token, "12m")).body.quality.averageBefore, 60);
    assert.equal((await dashboard(token, "all")).body.quality.files, 3);
});

test("a real audit, its review and the verified savings reach the dashboard", async () => {
    const { token } = shared;
    for (const [name, status] of [["Acme Traders", "active"], ["Zenith Supplies", "active"], ["Kaveri Steel", "active"], ["Nova Packaging", "active"], ["Orbit Logistics", "blocked"]]) {
        await call("POST", "/api/vendors", { token, body: { name, status, paymentTermsDays: 30 } });
    }
    const files = [];
    for (const file of DEMO_FILES) files.push({ datasetId: await store(token, file, fs.readFileSync(path.join(DEMO, file))), role: "auto" });
    const audit = await call("POST", "/api/business-audit", { token, body: { files, asOf: "2026-06-30" } });
    assert.equal(audit.status, 201, JSON.stringify(audit.body));
    const id = audit.body.id || audit.body._id;

    const first = (await dashboard(token)).body;
    assert.deepEqual(first.audit.findings, audit.body.summary.findings);
    assert.equal(first.audit.exposure, audit.body.exposure);
    assert.equal(first.audit.openExposure, audit.body.exposure);
    assert.equal(first.audit.openHigh, audit.body.summary.findings.high);
    assert.equal(first.audit.byCheck.reduce((total, item) => total + item.count, 0), audit.body.summary.findings.total);
    const acme = first.vendors.list.find(item => item.vendor === "Acme Traders");
    assert.equal(acme.highLines, 2, "risk and vendor list are joined by vendor name");
    assert.equal(first.vendors.list.find(item => item.vendor === "Orbit Logistics")?.status, "blocked");

    // dismissing the largest finding takes it out of the open exposure, not out of the audit's total
    const largest = first.audit.largest[0];
    const review = await call("PUT", `/api/business-audit/${id}/findings/${largest.id}`, { token, body: { status: "dismissed", note: "credit note received" } });
    assert.equal(review.status, 200, JSON.stringify(review.body));
    assert.equal((await call("PUT", `/api/business-audit/${id}/review`, { token, body: { amount: 1200.5, evidence: "CN-114" } })).status, 200);
    const second = (await dashboard(token)).body;
    assert.equal(second.audit.exposure, first.audit.exposure);
    assert.equal(second.audit.openExposure, Math.round(100 * (first.audit.exposure - largest.exposure)) / 100);
    assert.notEqual(second.audit.largest[0].id, largest.id);
    assert.equal(second.audit.review.dismissed, 1);
    assert.deepEqual(second.savings, { amount: 1200.5, audits: 1 });
    assert.equal(second.audit.history[0].saved, 1200.5);
    assert.deepEqual(second.setup.map(step => step.done), [true, true, true, true, false]);
    assert.ok(second.messages.length >= 4 && second.messages[0].level === "high");
});

test("a report is saved as PDF and Excel, keeps its numbers and is logged", async () => {
    const { token, companyId } = shared;
    const shown = (await dashboard(token)).body;
    const created = await call("POST", "/api/reports", { token, body: { period: "90d", title: "  Board   pack " } });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    shared.report = created.body;
    assert.equal(created.body.title, "Board pack");
    assert.deepEqual(created.body.headline, { quality: shown.quality.averageBefore, findings: shown.audit.findings.total, openExposure: shown.audit.openExposure,
        highRisk: shown.risk.bands.high, savings: 1200.5, currency: "INR" });
    assert.ok(!JSON.stringify(created.body).includes("storageName"), "the file name on disk stays in the backend");

    for (const [format, magic] of [["pdf", "%PDF"], ["xlsx", "PK"]]) {
        const response = await fetch(base + created.body.files[format].url, { headers: { Authorization: `Bearer ${token}` } });
        assert.equal(response.status, 200);
        assert.match(response.headers.get("content-disposition"), new RegExp(`auditlens_report_.*\\.${format}`));
        const content = Buffer.from(await response.arrayBuffer());
        assert.equal(content.subarray(0, magic.length).toString(), magic);
        assert.equal(content.length, created.body.files[format].sizeBytes);
    }
    assert.equal((await call("GET", `/api/reports/${created.body.id}/exe`, { token })).status, 400);
    assert.equal((await call("GET", "/api/reports/bad-id/pdf", { token })).status, 404);
    assert.equal((await dashboard(token)).body.setup[4].done, true);
    assert.equal(await collection("activityLogs").countDocuments({ companyId, action: "report.created" }), 1);
    assert.equal((await call("POST", "/api/reports", { token, body: { title: "x".repeat(121) } })).status, 400);
});

test("other companies and vendor users see nothing; analyst and finance can create reports", async () => {
    const other = await registerCompany("Other Co");
    assert.equal((await dashboard(other.token)).body.hasData, false);
    assert.deepEqual((await call("GET", "/api/reports", { token: other.token })).body.reports, []);
    assert.equal((await call("GET", `/api/reports/${shared.report.id}/pdf`, { token: other.token })).status, 404);
    assert.equal((await call("GET", "/api/dashboard")).status, 401);

    const vendor = (await call("POST", "/api/vendors", { token: shared.token, body: { name: "Portal Vendor" } })).body.vendor;
    const vendorToken = await addMember(shared.token, "vendor", { vendorId: vendor.id });
    for (const [method, url] of [["GET", "/api/dashboard"], ["GET", "/api/reports"], ["POST", "/api/reports"], ["GET", `/api/reports/${shared.report.id}/pdf`]]) {
        assert.equal((await call(method, url, { token: vendorToken, ...(method === "POST" ? { body: {} } : {}) })).status, 403, `${method} ${url}`);
    }
    for (const role of ["analyst", "finance"]) {
        const token = await addMember(shared.token, role);
        assert.equal((await dashboard(token)).status, 200);
        assert.equal((await call("POST", "/api/reports", { token, body: { period: "30d" } })).status, 201, role);
    }
    assert.equal((await call("GET", "/api/reports", { token: shared.token })).body.reports.length, 3);
});

test("a failed report leaves no files, and no response names a model or algorithm", async () => {
    const { token, companyId } = shared;
    const stored = async () => (await collection("managementReports").countDocuments({})) * 2 + reportsBefore.length;
    // a broken stored score (text where the number belongs) makes the report program fail
    const broken = riskScore(companyId, 0, [riskRow(1, 0.9, "high", "Acme Traders", 10)]);
    broken.rows[0].score = "broken";
    const { insertedId } = await collection("riskScores").insertOne(broken);
    const failed = await call("POST", "/api/reports", { token, body: { period: "90d" } });
    assert.ok(failed.status >= 400, "the report must fail");
    assert.equal(failed.body.code, "REPORT_FAILED");
    assert.equal(fs.readdirSync(REPORTS_DIR).length, await stored(), "no half-written file stays behind");
    await collection("riskScores").deleteOne({ _id: insertedId });

    const texts = [JSON.stringify((await dashboard(token)).body), JSON.stringify((await call("GET", "/api/reports", { token })).body),
        ...["dashboard.html", "dashboard.js", "reports.html", "reports.js"].map(name => fs.readFileSync(path.join(__dirname, "../../frontend", name), "utf8"))];
    for (const text of texts) assert.equal(text.match(/random forest|xgboost|isolation forest|autoencoder|logistic regression|tensorflow|neural/i), null);
});
