/* ==========================================================================
   Phase 3 API tests: file and folder upload, validation, duplicates,
   preserved originals, company isolation and permissions.

   Run:  npm test   (MongoDB must be running; mlservices/venv must exist,
                     because every upload is validated by Python)

   Uses its own database "auditlens_p3_test" (deleted at the end) and removes
   the files it stored. Your real data is never touched.
   ========================================================================== */
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

process.env.MONGODB_URI = process.env.TEST_P3_MONGODB_URI || "mongodb://127.0.0.1:27017/auditlens_p3_test";
process.env.JWT_SECRET = crypto.randomBytes(32).toString("hex");
process.env.NODE_ENV = "test";
process.env.MAX_BATCH_FILES = "5";

const app = require("../app");
const { connectDatabase, disconnectDatabase, getDb, collection } = require("../services/db.service");
const { ensureSchema } = require("../db/setup");
const { ObjectId } = require("mongodb");
const { cleanRelativePath } = require("../controllers/datasets.controller");

const ORIGINALS = path.join(__dirname, "../storage/originals");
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

async function upload(token, batchId, relativePath, content, name = relativePath.split("/").pop()) {
    const form = new FormData();
    form.append("batchId", batchId);
    form.append("relativePath", relativePath);
    form.append("file", new Blob([content]), name);
    const response = await fetch(`${base}/api/datasets/upload`, { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: form });
    return { status: response.status, body: await response.json().catch(() => ({})) };
}

async function newBatch(token, fileCount, extra = {}) {
    const result = await call("POST", "/api/datasets/batches", { token, body: { source: "files", fileCount, totalBytes: 100, ...extra } });
    assert.equal(result.status, 201, JSON.stringify(result.body));
    return result.body.batch.id;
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

const ORDERS = "po,vendor,qty,price\nPO-1,Acme,10,2.50\nPO-2,Zenith,5,10.00\nPO-3,Acme,8,2.75\n";
const MESSY = "id,amount,notes\n1,10,\n1,10,\n2,,x\n";

/* ---------- tests ---------- */
test("path cleaning blocks folder tricks", () => {
    assert.equal(cleanRelativePath("../../Windows/system32/orders.csv"), "Windows/system32/orders.csv");
    assert.equal(cleanRelativePath("C:\\Users\\me\\Q1\\orders.csv"), "Users/me/Q1/orders.csv");
    assert.equal(cleanRelativePath("Q1/./sub//a.csv"), "Q1/sub/a.csv");
    assert.equal(cleanRelativePath("", "fallback.csv"), "fallback.csv");
});

test("folder upload: valid, warning, invalid and duplicate files", async () => {
    const { token } = await registerCompany("Folder Co");

    const limits = await call("GET", "/api/datasets/limits", { token });
    assert.equal(limits.status, 200);
    assert.equal(limits.body.maxFiles, 5);
    assert.equal(limits.body.formats[".parquet"], "Parquet");

    const created = await call("POST", "/api/datasets/batches", { token, body: { source: "folder", label: "Q1 Data", fileCount: 4, totalBytes: 400 } });
    assert.equal(created.status, 201);
    const batchId = created.body.batch.id;

    const good = await upload(token, batchId, "Q1 Data/orders.csv", ORDERS);
    assert.equal(good.status, 201, JSON.stringify(good.body));
    assert.equal(good.body.status, "valid");
    const dataset = good.body.dataset;
    assert.equal(dataset.relativePath, "Q1 Data/orders.csv");
    assert.equal(dataset.folder, "Q1 Data");
    assert.equal(dataset.rows, 3);
    assert.equal(dataset.columns, 4);
    assert.equal(dataset.format, "CSV");
    assert.equal(dataset.sha256, crypto.createHash("sha256").update(ORDERS).digest("hex"));
    assert.deepEqual(dataset.preview.columns, ["po", "vendor", "qty", "price"]);
    assert.equal(dataset.schema.find(column => column.name === "qty").type, "integer");

    const messy = await upload(token, batchId, "Q1 Data/messy.csv", MESSY);
    assert.equal(messy.body.status, "warning");
    assert.ok(messy.body.dataset.validation.issues.some(issue => issue.code === "DUPLICATE_ROWS"));

    const broken = await upload(token, batchId, "Q1 Data/raw/broken.json", "[{\"a\": 1},");
    assert.equal(broken.status, 201);
    assert.equal(broken.body.status, "invalid");
    assert.match(broken.body.dataset.mainIssue, /Invalid JSON/);

    const copy = await upload(token, batchId, "Q1 Data/orders (copy).csv", ORDERS);
    assert.equal(copy.status, 200);
    assert.equal(copy.body.status, "duplicate");
    assert.equal(copy.body.duplicateOf.relativePath, "Q1 Data/orders.csv");

    // The batch was announced with 4 files: a 5th is refused.
    const extra = await upload(token, batchId, "Q1 Data/more.csv", "a\n1\n");
    assert.equal(extra.status, 409);

    const done = await call("POST", `/api/datasets/batches/${batchId}/complete`, { token, body: { rejected: 0 } });
    assert.equal(done.status, 200);
    assert.equal(done.body.batch.status, "completed");
    assert.deepEqual(
        { valid: done.body.batch.counts.valid, warning: done.body.batch.counts.warning, invalid: done.body.batch.counts.invalid, duplicate: done.body.batch.counts.duplicate },
        { valid: 1, warning: 1, invalid: 1, duplicate: 1 }
    );
    assert.equal(done.body.datasets.length, 3);

    // The original is stored byte for byte and downloads under its own name.
    const response = await fetch(`${base}/api/datasets/${dataset.id}/download`, { headers: { Authorization: `Bearer ${token}` } });
    assert.equal(response.status, 200);
    assert.equal(await response.text(), ORDERS);
    assert.match(response.headers.get("content-disposition"), /orders\.csv/);

    const activity = await call("GET", "/api/activity", { token });
    const logged = activity.body.activity.find(item => item.action === "datasets.uploaded");
    assert.ok(logged, "the batch is in the activity log");
    assert.equal(logged.details.stored, 3);
});

test("bad uploads are refused with a clear reason", async () => {
    const { token } = await registerCompany("Strict Co");
    const batchId = await newBatch(token, 3);

    const exe = await upload(token, batchId, "virus.exe", "MZ...");
    assert.equal(exe.status, 415);
    assert.match(exe.body.error, /not supported/);

    const empty = await upload(token, batchId, "empty.csv", "");
    assert.equal(empty.status, 400);
    assert.equal(empty.body.code, "EMPTY_FILE");

    const sneaky = await upload(token, batchId, "../../outside/orders.csv", ORDERS);
    assert.equal(sneaky.status, 201);
    assert.equal(sneaky.body.dataset.relativePath, "outside/orders.csv");

    const tooMany = await call("POST", "/api/datasets/batches", { token, body: { source: "files", fileCount: 6 } });
    assert.equal(tooMany.status, 400);
    const tooBig = await call("POST", "/api/datasets/batches", { token, body: { source: "files", fileCount: 2, totalBytes: 500 * 1024 * 1024 } });
    assert.equal(tooBig.status, 413);
    const wrongBatch = await upload(token, "6b25535d4d743ebf383d679b", "a.csv", "a\n1\n");
    assert.equal(wrongBatch.status, 404);

    // Nothing is left behind in the temporary upload folder.
    const leftovers = fs.readdirSync(path.join(__dirname, "../uploads")).filter(name => !name.startsWith("."));
    assert.deepEqual(leftovers, []);
});

test("library list, filters, details and summary", async () => {
    const { token } = await registerCompany("Library Co");
    const batchId = await newBatch(token, 3);
    await upload(token, batchId, "sales/orders.csv", ORDERS);
    await upload(token, batchId, "sales/messy.csv", MESSY);
    await upload(token, batchId, "items.json", JSON.stringify([{ sku: "A", qty: 1 }, { sku: "B", qty: 2 }]));

    const all = await call("GET", "/api/datasets", { token });
    assert.equal(all.status, 200);
    assert.equal(all.body.summary.total, 3);
    assert.equal(all.body.summary.byStatus.valid, 2);
    assert.equal(all.body.summary.byStatus.warning, 1);
    assert.equal(all.body.summary.byFormat.JSON, 1);
    assert.equal(all.body.datasets[0].preview, undefined, "the list stays small: no preview rows");

    assert.equal((await call("GET", "/api/datasets?status=warning", { token })).body.datasets.length, 1);
    assert.equal((await call("GET", "/api/datasets?format=JSON", { token })).body.datasets[0].originalName, "items.json");
    assert.equal((await call("GET", "/api/datasets?search=sales%2F", { token })).body.datasets.length, 2);
    assert.equal((await call("GET", `/api/datasets?batchId=${batchId}`, { token })).body.datasets.length, 3);
    assert.equal((await call("GET", "/api/datasets?status=bogus", { token })).status, 400);

    const id = all.body.datasets.find(item => item.originalName === "items.json").id;
    const detail = await call("GET", `/api/datasets/${id}`, { token });
    assert.deepEqual(detail.body.dataset.preview.rows, [["A", 1], ["B", 2]]);
    assert.equal(detail.body.dataset.schema.length, 2);

    const company = await call("GET", "/api/company", { token });
    assert.equal(company.body.stats.datasets, 3);
});

test("companies cannot see each other's datasets", async () => {
    const a = await registerCompany("Iso A");
    const b = await registerCompany("Iso B");
    const batchA = await newBatch(a.token, 1);
    const stored = await upload(a.token, batchA, "secret.csv", ORDERS);
    const id = stored.body.dataset.id;

    assert.equal((await call("GET", `/api/datasets/${id}`, { token: b.token })).status, 404);
    assert.equal((await fetch(`${base}/api/datasets/${id}/download`, { headers: { Authorization: `Bearer ${b.token}` } })).status, 404);
    assert.equal((await call("DELETE", `/api/datasets/${id}`, { token: b.token })).status, 404);
    assert.equal((await call("POST", `/api/datasets/${id}/analyze`, { token: b.token })).status, 404);
    assert.equal((await call("GET", "/api/datasets", { token: b.token })).body.summary.total, 0);
    assert.equal((await call("POST", `/api/datasets/batches/${batchA}/complete`, { token: b.token })).status, 404);
    assert.equal((await upload(b.token, batchA, "x.csv", "a\n1\n")).status, 404, "B cannot add files to A's batch");

    // The same bytes in ANOTHER company are not a duplicate.
    const batchB = await newBatch(b.token, 1);
    const own = await upload(b.token, batchB, "secret.csv", ORDERS);
    assert.equal(own.status, 201);
    assert.equal(own.body.status, "valid");
});

test("role permissions for uploading, analysing and deleting", async () => {
    const admin = await registerCompany("Roles Co");
    const finance = await addMember(admin.token, "finance");
    const analyst = await addMember(admin.token, "analyst");
    const vendorRecord = await call("POST", "/api/vendors", { token: admin.token, body: { name: "Acme Roles" } });
    const vendor = await addMember(admin.token, "vendor", { vendorId: vendorRecord.body.vendor.id });

    // Finance managers upload financial files.
    const batch = await newBatch(finance, 2);
    const ok = await upload(finance, batch, "payments.csv", ORDERS);
    assert.equal(ok.status, 201);
    const broken = await upload(finance, batch, "broken.json", "{oops");
    const id = ok.body.dataset.id;
    assert.equal(ok.body.dataset.uploadedByName, "Test finance");

    // Vendors have no access to the library at all.
    assert.equal((await call("GET", "/api/datasets", { token: vendor })).status, 403);
    assert.equal((await call("POST", "/api/datasets/batches", { token: vendor, body: { source: "files", fileCount: 1 } })).status, 403);

    // Finance cannot run the analysis pipeline; an invalid file cannot be analysed by anyone.
    assert.equal((await call("POST", `/api/datasets/${id}/analyze`, { token: finance })).status, 403);
    const invalid = await call("POST", `/api/datasets/${broken.body.dataset.id}/analyze`, { token: analyst });
    assert.equal(invalid.status, 400);
    assert.equal(invalid.body.code, "DATASET_INVALID");

    // Only the administrator deletes; the stored original goes too.
    assert.equal((await call("DELETE", `/api/datasets/${id}`, { token: analyst })).status, 403);
    const record = await collection("datasets").findOne({ _id: new ObjectId(id) });
    const storedFile = path.join(ORIGINALS, record.companyId.toString(), record.storageName);
    assert.ok(fs.existsSync(storedFile));
    assert.equal((await call("DELETE", `/api/datasets/${id}`, { token: admin.token })).status, 200);
    assert.equal(fs.existsSync(storedFile), false);
    assert.equal((await call("GET", `/api/datasets/${id}`, { token: admin.token })).status, 404);

    // After deleting, the same file can be uploaded again.
    const again = await newBatch(analyst, 1);
    assert.equal((await upload(analyst, again, "payments.csv", ORDERS)).status, 201);
});
