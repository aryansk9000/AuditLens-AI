/* ==========================================================================
   Phase 5 API tests: cross-file business audit through child_process.

   Run:  npm test   (MongoDB must be running; mlservices/venv must exist)

   Uses its own database "auditlens_p5_test" (deleted at the end) and removes
   every original and audit report it created. Your real data is never touched.
   ========================================================================== */
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

process.env.MONGODB_URI = process.env.TEST_P5_MONGODB_URI || "mongodb://127.0.0.1:27017/auditlens_p5_test";
process.env.JWT_SECRET = crypto.randomBytes(32).toString("hex");
process.env.NODE_ENV = "test";

const app = require("../app");
const { connectDatabase, disconnectDatabase, getDb, collection } = require("../services/db.service");
const { ensureSchema } = require("../db/setup");
const { AUDITS_DIR } = require("../controllers/audit.controller");

const ORIGINALS = path.join(__dirname, "../storage/originals");
const DEMO = path.join(__dirname, "../../mlservices/datasets/synthetic/phase5_audit");
const DEMO_FILES = ["purchase_orders.csv", "goods_receipts.csv", "invoices.csv", "payments.csv", "inventory.csv", "sales.csv"];
const VENDORS = [["Acme Traders", "active", 30], ["Zenith Supplies", "active", 45], ["Kaveri Steel", "active", 30],
    ["Nova Packaging", "active", 15], ["Orbit Logistics", "blocked", 30]];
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
    const records = await collection("businessAudits").find({}, { projection: { reportFile: 1 } }).toArray();
    for (const record of records) {
        if (record.reportFile) fs.rmSync(path.join(AUDITS_DIR, record.reportFile.storageName), { force: true });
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

// A company with the demo vendor list and the six demo files in its library.
async function demoCompany(name) {
    const admin = await registerCompany(name);
    for (const [vendor, status, paymentTermsDays] of VENDORS) {
        const created = await call("POST", "/api/vendors", { token: admin.token, body: { name: vendor, status, paymentTermsDays } });
        assert.equal(created.status, 201, JSON.stringify(created.body));
    }
    const ids = {};
    for (const file of DEMO_FILES) ids[file] = await store(admin.token, file, fs.readFileSync(path.join(DEMO, file)));
    return { ...admin, ids };
}

const allFiles = ids => DEMO_FILES.map(file => ({ datasetId: ids[file], role: "auto" }));

/* ---------- tests ---------- */
let shared;     // one demo company, audited once, reused by several tests

test("audit config comes from the shared Python settings file", async () => {
    const { token } = await registerCompany("Config Audit Co");
    const result = await call("GET", "/api/business-audit/config", { token });
    assert.equal(result.status, 200);
    assert.deepEqual(result.body.roles.map(role => role.key), ["purchase_order", "goods_receipt", "invoice", "payment", "inventory", "sales"]);
    assert.equal(result.body.options.price_tolerance_pct.default, 2);
    assert.ok(result.body.checks.some(check => check.key === "billed_not_received" && check.severity === "high"));
    assert.deepEqual(result.body.findingStatus, ["open", "confirmed", "dismissed", "resolved"]);
});

test("full audit of the demo files: findings, exposure, report and history", async () => {
    shared = await demoCompany("Demo Audit Co");
    const originals = Object.fromEntries(DEMO_FILES.map(file => [file, fs.readFileSync(path.join(DEMO, file))]));
    const result = await call("POST", "/api/business-audit", { token: shared.token, body: { files: allFiles(shared.ids), asOf: "2026-06-30" } });
    assert.equal(result.status, 201, JSON.stringify(result.body));
    const audit = result.body;
    shared.audit = audit;
    assert.equal(audit.auditVersion, 5);
    assert.deepEqual(audit.summary.findings, { total: 33, high: 12, medium: 8, low: 13 });
    assert.equal(audit.summary.exposure, 44561.6);
    assert.equal(audit.exposure, 44561.6);
    assert.equal(audit.summary.match.match_rate, 58.3);
    assert.equal(audit.summary.vendor_list_size, 5);
    assert.deepEqual(audit.files.map(file => file.role), ["purchase_order", "goods_receipt", "invoice", "payment", "inventory", "sales"]);
    assert.equal(audit.files[0].datasetId, shared.ids["purchase_orders.csv"]);
    assert.ok(audit.findings.some(f => f.check === "blocked_vendor" && f.vendor === "Orbit Logistics"));
    assert.ok(audit.findings.every(f => f.status === "open"));

    // Excel report download
    const report = await fetch(base + audit.report_url, { headers: { Authorization: `Bearer ${shared.token}` } });
    assert.equal(report.status, 200);
    assert.match(report.headers.get("content-type"), /spreadsheetml/);
    assert.ok(Buffer.from(await report.arrayBuffer()).subarray(0, 2).equals(Buffer.from("PK")));

    // History list, one audit, latest audit
    const list = await call("GET", "/api/business-audit", { token: shared.token });
    assert.equal(list.body.audits.length, 1);
    assert.equal(list.body.audits[0].findings.total, 33);
    assert.equal(list.body.audits[0].files.length, 6);
    assert.equal(list.body.audits[0].findings.high, 12);
    const one = await call("GET", `/api/business-audit/${audit.id}`, { token: shared.token });
    assert.equal(one.body.findings.length, 33);
    assert.equal((await call("GET", "/api/business-audit/latest", { token: shared.token })).body.id, audit.id);

    // Activity log and unchanged originals
    const activity = await call("GET", "/api/activity", { token: shared.token });
    assert.ok(activity.body.activity.some(item => item.action === "audit.run" && item.details.findings === 33));
    for (const file of DEMO_FILES) {
        const download = await fetch(`${base}/api/datasets/${shared.ids[file]}/download`, { headers: { Authorization: `Bearer ${shared.token}` } });
        assert.ok(Buffer.from(await download.arrayBuffer()).equals(originals[file]), `${file} changed`);
    }
});

test("options, roles and a saved column mapping change the result", async () => {
    const { token, ids } = shared;
    const relaxed = await call("POST", "/api/business-audit", { token, body: { files: allFiles(ids), options: { price_tolerance_pct: 10 }, asOf: "2026-06-30" } });
    assert.equal(relaxed.status, 201, JSON.stringify(relaxed.body));
    assert.equal(relaxed.body.summary.by_check.price_above_po, undefined);
    assert.equal(relaxed.body.options.price_tolerance_pct, 10);

    // Invoices + payments only; the PO checks are reported as skipped
    const two = await call("POST", "/api/business-audit", { token, body: { files: [
        { datasetId: ids["invoices.csv"], role: "invoice" }, { datasetId: ids["payments.csv"], role: "payment" }] } });
    assert.equal(two.status, 201, JSON.stringify(two.body));
    assert.equal(two.body.coverage.find(c => c.check === "price_above_po").ran, false);

    // Mark the PO number column of the invoices as "not a business field": every invoice loses its PO
    const mapping = await call("PUT", `/api/datasets/${ids["invoices.csv"]}/mapping`, { token, body: { mapping: { "PO Number": null } } });
    assert.equal(mapping.status, 200, JSON.stringify(mapping.body));
    const unmapped = await call("POST", "/api/business-audit", { token, body: { files: allFiles(ids), asOf: "2026-06-30" } });
    assert.equal(unmapped.status, 201, JSON.stringify(unmapped.body));
    assert.equal(unmapped.body.summary.by_check.invoice_without_po, 25);
    await call("PUT", `/api/datasets/${ids["invoices.csv"]}/mapping`, { token, body: { mapping: {} } });
});

test("bad requests are refused before Python runs", async () => {
    const { token, ids } = shared;
    const bad = async (body, pattern) => {
        const result = await call("POST", "/api/business-audit", { token, body });
        assert.equal(result.status, 400, JSON.stringify(result.body));
        assert.match(result.body.error || result.body.detail, pattern);
    };
    await bad({ files: [{ datasetId: ids["invoices.csv"] }] }, /at least two files/);
    await bad({ files: [{ datasetId: ids["invoices.csv"] }, { datasetId: ids["invoices.csv"] }] }, /chosen twice/);
    await bad({ files: allFiles(ids), options: { price_tolerance_pct: 99 } }, /between 0 and 50/);
    await bad({ files: allFiles(ids), options: { colour: 1 } }, /Unknown audit option/);
    await bad({ files: [{ datasetId: ids["invoices.csv"], role: "receipts" }, { datasetId: ids["payments.csv"] }] }, /not a known file type/);
    await bad({ files: allFiles(ids), asOf: "30/06/2026" }, /2026-06-30/);

    // Python's own checks come back as clear 422 errors, with no report file left behind
    const before = fs.readdirSync(AUDITS_DIR).length;
    const noInvoice = await call("POST", "/api/business-audit", { token, body: { files: [
        { datasetId: ids["purchase_orders.csv"] }, { datasetId: ids["goods_receipts.csv"] }] } });
    assert.equal(noInvoice.status, 422);
    assert.match(noInvoice.body.error, /at least one invoice file/);
    const wrongRole = await call("POST", "/api/business-audit", { token, body: { files: [
        { datasetId: ids["inventory.csv"], role: "goods_receipt" }, { datasetId: ids["invoices.csv"] }] } });
    assert.equal(wrongRole.status, 422);
    assert.match(wrongRole.body.error, /inventory\.csv.*no column mapped to PO number/);
    assert.equal(fs.readdirSync(AUDITS_DIR).length, before);
});

test("reviewing findings and recording verified savings", async () => {
    const { token, audit } = shared;
    const finance = await addMember(token, "finance");
    const analyst = await addMember(token, "analyst");
    const url = id => `/api/business-audit/${audit.id}/findings/${id}`;

    assert.equal((await call("PUT", url("F0001"), { token: analyst, body: { status: "confirmed" } })).status, 403);
    const noNote = await call("PUT", url("F0001"), { token: finance, body: { status: "dismissed" } });
    assert.equal(noNote.status, 400);
    assert.equal((await call("PUT", url("F0001"), { token: finance, body: { status: "fine" } })).status, 400);
    assert.equal((await call("PUT", url("F9999"), { token: finance, body: { status: "confirmed" } })).status, 404);

    const confirmed = await call("PUT", url("F0001"), { token: finance, body: { status: "confirmed", note: "Asked Zenith for a refund" } });
    assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body));
    assert.equal(confirmed.body.finding.status, "confirmed");
    assert.equal(confirmed.body.reviewCounts.confirmed, 1);
    await call("PUT", url("F0002"), { token: finance, body: { status: "dismissed", note: "Second payment was refunded on 2026-03-01" } });
    const stored = await call("GET", `/api/business-audit/${audit.id}`, { token: analyst });
    assert.equal(stored.body.findings[0].reviewedByName, "Test finance");
    assert.equal(stored.body.findings[1].status, "dismissed");
    assert.deepEqual(stored.body.reviewCounts, { open: 31, confirmed: 1, dismissed: 1, resolved: 0 });

    // Savings: never more than the exposure, and only once
    const review = `/api/business-audit/${audit.id}/review`;
    assert.equal((await call("PUT", review, { token: analyst, body: { amount: 10, evidence: "CN-1" } })).status, 403);
    assert.equal((await call("PUT", review, { token: finance, body: { amount: 50000, evidence: "CN-1" } })).status, 409);
    const saved = await call("PUT", review, { token: finance, body: { amount: 18500, evidence: "CN-2026-0142" } });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.equal(saved.body.review.amount, 18500);
    assert.equal((await call("PUT", review, { token: finance, body: { amount: 1, evidence: "CN-2" } })).status, 409);

    const activity = await call("GET", "/api/activity", { token });
    assert.ok(activity.body.activity.some(item => item.action === "audit.finding" && item.details.status === "dismissed"));
});

test("company isolation and role permissions", async () => {
    const other = await registerCompany("Other Audit Co");
    const { audit, ids } = shared;
    assert.equal((await call("GET", `/api/business-audit/${audit.id}`, { token: other.token })).status, 404);
    assert.equal((await fetch(base + audit.report_url, { headers: { Authorization: `Bearer ${other.token}` } })).status, 404);
    assert.equal((await call("GET", "/api/business-audit", { token: other.token })).body.audits.length, 0);
    const foreign = await call("POST", "/api/business-audit", { token: other.token, body: { files: allFiles(ids) } });
    assert.equal(foreign.status, 404);
    assert.equal((await call("PUT", `/api/business-audit/${audit.id}/findings/F0003`, { token: other.token, body: { status: "confirmed" } })).status, 404);

    const supplier = await call("POST", "/api/vendors", { token: other.token, body: { name: "Portal Supplier" } });
    const vendor = await addMember(other.token, "vendor", { vendorId: supplier.body.vendor?.id || supplier.body.id });
    assert.equal((await call("GET", "/api/business-audit", { token: vendor })).status, 403);
    assert.equal((await call("GET", "/api/business-audit/config", { token: vendor })).status, 403);
    assert.equal((await call("GET", "/api/business-audit")).status, 401);
});
