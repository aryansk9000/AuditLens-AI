/* ==========================================================================
   Phase 2 API tests: roles, permissions and company data isolation.

   Run:  npm test        (from the backend folder, MongoDB must be running)

   The tests start their own copy of the backend on a free port and use a
   SEPARATE database called "auditlens_test", which is deleted at the end.
   Your real "auditlens_ai" data is never touched.
   Uses only Node's built-in test runner (node:test), no extra packages.
   ========================================================================== */
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { ObjectId } = require("mongodb");

process.env.MONGODB_URI = process.env.TEST_MONGODB_URI || "mongodb://127.0.0.1:27017/auditlens_test";
process.env.JWT_SECRET = crypto.randomBytes(32).toString("hex");
process.env.NODE_ENV = "test";

const app = require("../app");
const { connectDatabase, disconnectDatabase, getDb, collection } = require("../services/db.service");
const { ensureSchema } = require("../db/setup");

let server;
let base;
const PASSWORD = "Str0ng!Pass";

before(async () => {
    const db = await connectDatabase();
    if (!/_test$/.test(db.databaseName)) throw new Error(`Refusing to run tests on "${db.databaseName}": the name must end with _test.`);
    await db.dropDatabase();
    await ensureSchema(db);
    server = app.listen(0);
    await new Promise(resolve => server.once("listening", resolve));
    base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
    if (server) await new Promise(resolve => server.close(resolve));
    await getDb().dropDatabase();
    await disconnectDatabase();
});

// Small helper: call the API and return { status, body }.
async function call(method, path, { token, body } = {}) {
    const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const response = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, body: await response.json().catch(() => ({})) };
}

const unique = name => `${name}.${crypto.randomUUID().slice(0, 8)}@example.test`;

async function registerCompany(companyName) {
    const result = await call("POST", "/api/auth/register", {
        body: { name: `${companyName} Admin`, email: unique("admin"), password: PASSWORD, companyName }
    });
    assert.equal(result.status, 201, JSON.stringify(result.body));
    return result.body;
}

// The admin creates a member; the member signs in and replaces the temporary password.
async function addMember(adminToken, role, extra = {}) {
    const email = unique(role);
    const created = await call("POST", "/api/users", { token: adminToken, body: { name: `Test ${role}`, email, role, password: "Temp-pass-123", ...extra } });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const login = await call("POST", "/api/auth/login", { body: { email, password: "Temp-pass-123" } });
    assert.equal(login.status, 200);
    assert.equal(login.body.user.mustChangePassword, true);
    const changed = await call("POST", "/api/auth/change-password", { token: login.body.token, body: { currentPassword: "Temp-pass-123", newPassword: PASSWORD } });
    assert.equal(changed.status, 200, JSON.stringify(changed.body));
    return { id: created.body.user.id, email, token: changed.body.token, tempToken: login.body.token };
}

test("registering creates a company and its administrator", async () => {
    const data = await registerCompany("Alpha Traders");
    assert.equal(data.user.role, "admin");
    assert.equal(data.user.company.name, "Alpha Traders");
    assert.ok(data.user.permissions.includes("users:manage"));

    const again = await call("POST", "/api/auth/register", { body: { name: "Copy", email: data.user.email, password: PASSWORD, companyName: "Copy Ltd" } });
    assert.equal(again.status, 409);

    const noCompany = await call("POST", "/api/auth/register", { body: { name: "No Company", email: unique("x"), password: PASSWORD } });
    assert.equal(noCompany.status, 400);
});

test("vendor CRUD with automatic codes, validation and duplicates", async () => {
    const { token } = await registerCompany("Vendor Co");
    const first = await call("POST", "/api/vendors", { token, body: { name: "Acme Supplies", category: "Raw materials", email: "sales@acme.test" } });
    assert.equal(first.status, 201);
    assert.equal(first.body.vendor.code, "VEN-0001");
    assert.equal(first.body.vendor.paymentTermsDays, 30);

    const second = await call("POST", "/api/vendors", { token, body: { name: "Zenith Gears", status: "on_hold" } });
    assert.equal(second.body.vendor.code, "VEN-0002");

    assert.equal((await call("POST", "/api/vendors", { token, body: { name: "acme supplies" } })).status, 409, "names are unique, ignoring case");
    assert.equal((await call("POST", "/api/vendors", { token, body: { name: "Bad Mail", email: "not-an-email" } })).status, 400);
    assert.equal((await call("POST", "/api/vendors", { token, body: { name: "Bad Terms", paymentTermsDays: 900 } })).status, 400);
    assert.equal((await call("POST", "/api/vendors", { token, body: { name: "Bad Status", status: "deleted" } })).status, 400);

    const list = await call("GET", "/api/vendors?status=on_hold", { token });
    assert.deepEqual(list.body.vendors.map(v => v.name), ["Zenith Gears"]);
    assert.equal(list.body.summary.total, 2);

    const search = await call("GET", "/api/vendors?search=acme", { token });
    assert.equal(search.body.vendors.length, 1);

    const updated = await call("PUT", `/api/vendors/${first.body.vendor.id}`, { token, body: { ...first.body.vendor, status: "blocked" } });
    assert.equal(updated.status, 200);
    assert.deepEqual(updated.body.changed, ["status"]);

    const detail = await call("GET", `/api/vendors/${first.body.vendor.id}`, { token });
    assert.deepEqual(detail.body.activity.map(a => a.action), ["vendor.updated", "vendor.created"]);

    assert.equal((await call("DELETE", `/api/vendors/${second.body.vendor.id}`, { token })).status, 200);
    assert.equal((await call("GET", `/api/vendors/${second.body.vendor.id}`, { token })).status, 404);
});

test("companies cannot see or change each other's data", async () => {
    const a = await registerCompany("Company A");
    const b = await registerCompany("Company B");
    const vendor = (await call("POST", "/api/vendors", { token: a.token, body: { name: "A's Supplier" } })).body.vendor;

    assert.equal((await call("GET", "/api/vendors", { token: b.token })).body.vendors.length, 0);
    assert.equal((await call("GET", `/api/vendors/${vendor.id}`, { token: b.token })).status, 404);
    assert.equal((await call("PUT", `/api/vendors/${vendor.id}`, { token: b.token, body: { name: "Hacked" } })).status, 404);
    assert.equal((await call("DELETE", `/api/vendors/${vendor.id}`, { token: b.token })).status, 404);

    // B cannot change A's users or link a vendor user to A's vendor.
    assert.equal((await call("PATCH", `/api/users/${a.user.id}`, { token: b.token, body: { status: "disabled" } })).status, 404);
    const crossVendor = await call("POST", "/api/users", { token: b.token, body: { name: "Sneaky", email: unique("v"), role: "vendor", vendorId: vendor.id, password: "Temp-pass-123" } });
    assert.equal(crossVendor.status, 400);

    // Analysis history and cleaned files are company-scoped.
    const companyA = (await call("GET", "/api/auth/me", { token: a.token })).body.user.company.id;
    const { insertedId } = await collection("analysishistories").insertOne({
        companyId: new ObjectId(companyA),
        user: new ObjectId(a.user.id),
        originalFilename: "a.csv", format: "csv", createdAt: new Date(),
        cleanedFile: { filename: "a_clean.csv", storageName: "auditlens_test-only.csv", format: "csv" }
    });
    assert.equal((await call("GET", "/api/history", { token: a.token })).body.count, 1);
    assert.equal((await call("GET", "/api/history", { token: b.token })).body.count, 0);
    assert.equal((await call("GET", `/api/history/${insertedId}`, { token: b.token })).status, 404);
    assert.equal((await call("GET", "/api/download/auditlens_test-only.csv", { token: b.token })).status, 404);

    // Activity logs are company-scoped too.
    const activityB = (await call("GET", "/api/activity", { token: b.token })).body.activity;
    assert.ok(activityB.every(item => item.companyId === b.user.company.id));
    assert.ok(!activityB.some(item => item.action === "vendor.created"));
});

test("each role only gets its own permissions", async () => {
    const admin = await registerCompany("Roles Ltd");
    const vendor = (await call("POST", "/api/vendors", { token: admin.token, body: { name: "Role Vendor" } })).body.vendor;
    const analyst = await addMember(admin.token, "analyst");
    const finance = await addMember(admin.token, "finance");
    const vendorUser = await addMember(admin.token, "vendor", { vendorId: vendor.id });

    // a temporary password must be replaced before anything else works
    const fresh = await call("POST", "/api/users", { token: admin.token, body: { name: "New Person", email: unique("new"), role: "analyst", password: "Temp-pass-123" } });
    const freshLogin = await call("POST", "/api/auth/login", { body: { email: fresh.body.user.email, password: "Temp-pass-123" } });
    const blocked = await call("GET", "/api/vendors", { token: freshLogin.body.token });
    assert.equal(blocked.status, 403);
    assert.equal(blocked.body.code, "PASSWORD_CHANGE_REQUIRED");

    // analyst: reads vendors, cannot change them or manage the team
    assert.equal((await call("GET", "/api/vendors", { token: analyst.token })).status, 200);
    assert.equal((await call("POST", "/api/vendors", { token: analyst.token, body: { name: "Nope" } })).status, 403);
    assert.equal((await call("GET", "/api/users", { token: analyst.token })).status, 403);
    assert.equal((await call("GET", "/api/history", { token: analyst.token })).status, 200);

    // finance: adds vendors, cannot delete them, can review audits (route reached, audit id missing -> 400)
    assert.equal((await call("POST", "/api/vendors", { token: finance.token, body: { name: "Finance Added" } })).status, 201);
    assert.equal((await call("DELETE", `/api/vendors/${vendor.id}`, { token: finance.token })).status, 403);
    assert.equal((await call("PUT", "/api/business-audit/bad-id/review", { token: finance.token, body: { amount: 1, evidence: "x" } })).status, 400);
    assert.equal((await call("PUT", "/api/business-audit/bad-id/review", { token: analyst.token, body: { amount: 1, evidence: "x" } })).status, 403);
    assert.equal((await call("POST", "/api/datasets/000000000000000000000000/analyze", { token: finance.token })).status, 403, "finance cannot run analyses");

    // vendor: only their own profile, and only contact fields
    assert.equal((await call("GET", "/api/vendors", { token: vendorUser.token })).status, 403);
    assert.equal((await call("GET", "/api/history", { token: vendorUser.token })).status, 403);
    const own = await call("PUT", "/api/vendors/me", { token: vendorUser.token, body: { phone: "+91 90000 00000", name: "Renamed", status: "active", paymentTermsDays: 1 } });
    assert.equal(own.status, 200);
    assert.deepEqual(own.body.changed, ["phone"]);
    assert.equal(own.body.vendor.name, "Role Vendor");
    assert.equal(own.body.vendor.paymentTermsDays, 30);
    assert.equal((await call("GET", "/api/vendors/me", { token: admin.token })).status, 403);
});

test("account safety: self-protection, disabling, password reset and login limit", async () => {
    const admin = await registerCompany("Safety Ltd");
    const vendor = (await call("POST", "/api/vendors", { token: admin.token, body: { name: "Linked Vendor" } })).body.vendor;
    const vendorUser = await addMember(admin.token, "vendor", { vendorId: vendor.id });
    const analyst = await addMember(admin.token, "analyst");

    assert.equal((await call("PATCH", `/api/users/${admin.user.id}`, { token: admin.token, body: { role: "analyst" } })).status, 400);
    assert.equal((await call("PATCH", `/api/users/${admin.user.id}`, { token: admin.token, body: { status: "disabled" } })).status, 400);

    // a vendor with an active account cannot be deleted; after disabling the account it can
    assert.equal((await call("DELETE", `/api/vendors/${vendor.id}`, { token: admin.token })).status, 409);
    await new Promise(resolve => setTimeout(resolve, 1100)); // tokens record time in whole seconds
    assert.equal((await call("PATCH", `/api/users/${vendorUser.id}`, { token: admin.token, body: { status: "disabled" } })).status, 200);
    assert.equal((await call("GET", "/api/vendors/me", { token: vendorUser.token })).status, 401, "disabled accounts are signed out");
    assert.equal((await call("POST", "/api/auth/login", { body: { email: vendorUser.email, password: PASSWORD } })).status, 403);
    assert.equal((await call("DELETE", `/api/vendors/${vendor.id}`, { token: admin.token })).status, 200);

    // resetting a password ends the old session
    await new Promise(resolve => setTimeout(resolve, 1100));
    assert.equal((await call("POST", `/api/users/${analyst.id}/reset-password`, { token: admin.token, body: { password: "Another-temp-1" } })).status, 200);
    const old = await call("GET", "/api/auth/me", { token: analyst.token });
    assert.equal(old.status, 401);
    assert.equal(old.body.code, "TOKEN_REVOKED");

    // 5 wrong passwords -> the 6th attempt is blocked, even with the right password
    for (let i = 0; i < 5; i++) {
        assert.equal((await call("POST", "/api/auth/login", { body: { email: admin.user.email, password: "wrong-password" } })).status, 401);
    }
    assert.equal((await call("POST", "/api/auth/login", { body: { email: admin.user.email, password: PASSWORD } })).status, 429);
});

test("company profile validation and activity log", async () => {
    const admin = await registerCompany("Profile Ltd");
    assert.equal((await call("PUT", "/api/company", { token: admin.token, body: { name: "Profile Ltd", currency: "RUPEES" } })).status, 400);
    const saved = await call("PUT", "/api/company", { token: admin.token, body: { name: "Profile Pvt Ltd", industry: "Retail", country: "India", currency: "inr" } });
    assert.equal(saved.status, 200);
    assert.equal(saved.body.company.currency, "INR");
    const actions = (await call("GET", "/api/activity", { token: admin.token })).body.activity.map(item => item.action);
    assert.deepEqual(actions, ["company.updated", "company.created"]);
});
