/* ==========================================================================
   vendors.controller.js - vendor management (CRUD) + vendor self-service

   Company isolation: EVERY query below includes { companyId: req.user.companyId },
   so one company can never read or change another company's vendors.
   ========================================================================== */
const AppError = require("../utils/AppError");
const validate = require("../utils/validate");
const { collection, toObjectId } = require("../services/db.service");
const { logActivity } = require("../services/activity.service");
const { VENDOR_STATUS } = require("../db/setup");

const FIELDS = ["code", "name", "category", "contactName", "email", "phone", "taxId", "city", "country", "paymentTermsDays", "status", "notes"];
const SELF_SERVICE_FIELDS = ["contactName", "email", "phone", "city", "country"];

function toPublic(vendor, userCount = 0) {
    return {
        id: vendor._id.toString(),
        code: vendor.code,
        name: vendor.name,
        category: vendor.category || "",
        contactName: vendor.contactName || "",
        email: vendor.email || "",
        phone: vendor.phone || "",
        taxId: vendor.taxId || "",
        city: vendor.city || "",
        country: vendor.country || "",
        paymentTermsDays: vendor.paymentTermsDays ?? null,
        status: vendor.status,
        notes: vendor.notes || "",
        userCount,
        createdAt: vendor.createdAt,
        updatedAt: vendor.updatedAt
    };
}

function phone(value) {
    const clean = validate.text(value, "Phone", { max: 30 });
    if (clean && !/^[0-9+()\-\s.]+$/.test(clean)) throw new AppError("Phone can contain only digits, spaces and + - ( ) .", 400, "VALIDATION_ERROR");
    return clean;
}

// Reads and checks the vendor fields sent by the browser.
function readVendor(body, fields = FIELDS) {
    const vendor = {};
    if (fields.includes("code") && body.code !== undefined && String(body.code).trim() !== "") {
        vendor.code = String(body.code).trim().toUpperCase();
        if (!/^[A-Z0-9-]{2,20}$/.test(vendor.code)) {
            throw new AppError("Vendor code must be 2-20 letters, digits or dashes (e.g. VEN-0001).", 400, "VALIDATION_ERROR");
        }
    }
    if (fields.includes("name")) {
        vendor.name = validate.text(body.name, "Vendor name", { min: 2, max: 120, required: true });
        vendor.nameKey = vendor.name.toLowerCase();
    }
    if (fields.includes("category")) vendor.category = validate.text(body.category, "Category", { max: 60 });
    if (fields.includes("contactName")) vendor.contactName = validate.text(body.contactName, "Contact person", { max: 80 });
    if (fields.includes("email")) vendor.email = validate.email(body.email, { required: false });
    if (fields.includes("phone")) vendor.phone = phone(body.phone);
    if (fields.includes("taxId")) vendor.taxId = validate.text(body.taxId, "Tax ID", { max: 30 }).toUpperCase();
    if (fields.includes("city")) vendor.city = validate.text(body.city, "City", { max: 60 });
    if (fields.includes("country")) vendor.country = validate.text(body.country, "Country", { max: 60 });
    if (fields.includes("paymentTermsDays")) {
        vendor.paymentTermsDays = validate.integer(body.paymentTermsDays, "Payment terms (days)", { min: 0, max: 365, fallback: 30 });
    }
    if (fields.includes("status")) vendor.status = validate.oneOf(body.status || "active", VENDOR_STATUS, "Status");
    if (fields.includes("notes")) vendor.notes = validate.text(body.notes, "Notes", { max: 1000 });
    return vendor;
}

// Turns a "duplicate key" error from a unique index into a clear message.
function duplicateError(error, vendor) {
    if (error.code !== 11000) return error;
    if (error.keyPattern && error.keyPattern.nameKey) {
        return new AppError(`A vendor named "${vendor.name}" already exists.`, 409, "VENDOR_EXISTS");
    }
    return new AppError(`Vendor code ${vendor.code} is already used by another vendor.`, 409, "VENDOR_CODE_EXISTS");
}

// Atomic counter on the company document: VEN-0001, VEN-0002, ...
async function nextVendorCode(companyId) {
    const company = await collection("companies").findOneAndUpdate(
        { _id: companyId },
        { $inc: { vendorSeq: 1 } },
        { returnDocument: "after", projection: { vendorSeq: 1 } }
    );
    return `VEN-${String(company.vendorSeq).padStart(4, "0")}`;
}

async function userCounts(companyId) {
    const rows = await collection("users").aggregate([
        { $match: { companyId, role: "vendor", status: "active", vendorId: { $ne: null } } },
        { $group: { _id: "$vendorId", count: { $sum: 1 } } }
    ]).toArray();
    return new Map(rows.map(row => [row._id.toString(), row.count]));
}

async function findVendor(req) {
    const id = toObjectId(req.params.id);
    const vendor = id && await collection("vendors").findOne({ _id: id, companyId: req.user.companyId });
    if (!vendor) throw new AppError("Vendor not found.", 404, "VENDOR_NOT_FOUND");
    return vendor;
}

// GET /api/vendors?search=&status=&category=
async function listVendors(req, res) {
    const companyId = req.user.companyId;
    const filter = { companyId };
    if (VENDOR_STATUS.includes(req.query.status)) filter.status = req.query.status;
    if (req.query.category) filter.category = String(req.query.category);
    const search = String(req.query.search || "").trim().slice(0, 80);
    if (search) {
        const pattern = { $regex: validate.escapeRegex(search), $options: "i" };
        filter.$or = ["name", "code", "category", "contactName", "email", "city", "country", "taxId"].map(field => ({ [field]: pattern }));
    }

    const [vendors, counts, statusRows, categories] = await Promise.all([
        collection("vendors").find(filter).sort({ nameKey: 1 }).limit(1000).toArray(),
        userCounts(companyId),
        collection("vendors").aggregate([{ $match: { companyId } }, { $group: { _id: "$status", count: { $sum: 1 } } }]).toArray(),
        collection("vendors").distinct("category", { companyId, category: { $nin: ["", null] } })
    ]);
    const summary = { total: 0, active: 0, on_hold: 0, blocked: 0 };
    statusRows.forEach(row => { summary[row._id] = row.count; summary.total += row.count; });

    res.json({
        success: true,
        vendors: vendors.map(vendor => toPublic(vendor, counts.get(vendor._id.toString()) || 0)),
        summary,
        categories: categories.sort()
    });
}

// GET /api/vendors/:id - one vendor with its user accounts and change history.
async function getVendor(req, res) {
    const vendor = await findVendor(req);
    const [users, activity] = await Promise.all([
        collection("users").find(
            { companyId: req.user.companyId, vendorId: vendor._id },
            { projection: { name: 1, email: 1, status: 1, lastLoginAt: 1 } }
        ).toArray(),
        collection("activityLogs").find({ companyId: req.user.companyId, "target.id": vendor._id }).sort({ at: -1 }).limit(25).toArray()
    ]);
    res.json({
        success: true,
        vendor: toPublic(vendor, users.filter(user => user.status === "active").length),
        users: users.map(user => ({ id: user._id.toString(), name: user.name, email: user.email, status: user.status, lastLoginAt: user.lastLoginAt || null })),
        activity
    });
}

// POST /api/vendors
async function createVendor(req, res) {
    const vendor = readVendor(req.body);
    const now = new Date();
    Object.assign(vendor, { companyId: req.user.companyId, createdBy: req.user._id, updatedBy: req.user._id, createdAt: now, updatedAt: now });
    const autoCode = !vendor.code;

    for (let attempt = 0; ; attempt++) {
        if (autoCode) vendor.code = await nextVendorCode(req.user.companyId);
        try {
            vendor._id = (await collection("vendors").insertOne(vendor)).insertedId;
            break;
        } catch (error) {
            // An automatic code can clash with a code someone typed by hand: just take the next number.
            const codeClash = error.code === 11000 && error.keyPattern && error.keyPattern.code;
            if (autoCode && codeClash && attempt < 20) continue;
            throw duplicateError(error, vendor);
        }
    }

    await logActivity(req, "vendor.created", { type: "vendor", id: vendor._id, label: vendor.name }, { code: vendor.code });
    res.status(201).json({ success: true, vendor: toPublic(vendor) });
}

// PUT /api/vendors/:id
async function updateVendor(req, res) {
    const before = await findVendor(req);
    const update = readVendor(req.body);
    if (!update.code) update.code = before.code; // an empty code box keeps the old code

    const changed = FIELDS.filter(field => String(update[field] ?? "") !== String(before[field] ?? ""));
    if (changed.length) {
        try {
            await collection("vendors").updateOne(
                { _id: before._id, companyId: req.user.companyId },
                { $set: { ...update, updatedBy: req.user._id, updatedAt: new Date() } }
            );
        } catch (error) {
            throw duplicateError(error, update);
        }
        await logActivity(req, "vendor.updated", { type: "vendor", id: before._id, label: update.name }, { changed });
    }
    const counts = await userCounts(req.user.companyId);
    const fresh = await collection("vendors").findOne({ _id: before._id });
    res.json({ success: true, vendor: toPublic(fresh, counts.get(fresh._id.toString()) || 0), changed });
}

// DELETE /api/vendors/:id
async function deleteVendor(req, res) {
    const vendor = await findVendor(req);
    const activeUsers = await collection("users").countDocuments({ companyId: req.user.companyId, vendorId: vendor._id, status: "active" });
    if (activeUsers > 0) {
        throw new AppError(`${vendor.name} still has ${activeUsers} active user account(s). Disable them on the Team page first.`, 409, "VENDOR_HAS_USERS");
    }
    await collection("vendors").deleteOne({ _id: vendor._id, companyId: req.user.companyId });
    await logActivity(req, "vendor.deleted", { type: "vendor", id: vendor._id, label: vendor.name }, { code: vendor.code });
    res.json({ success: true });
}

/* ---------- vendor self-service (role "vendor") ---------- */
async function ownVendor(req) {
    const vendor = req.user.vendorId && await collection("vendors").findOne({ _id: req.user.vendorId, companyId: req.user.companyId });
    if (!vendor) throw new AppError("Your account is not linked to a vendor. Ask your company administrator.", 404, "VENDOR_NOT_LINKED");
    return vendor;
}

// GET /api/vendors/me
async function getOwnVendor(req, res) {
    const vendor = await ownVendor(req);
    const company = await collection("companies").findOne({ _id: req.user.companyId }, { projection: { name: 1 } });
    res.json({ success: true, vendor: toPublic(vendor), companyName: company ? company.name : "" });
}

// PUT /api/vendors/me - a vendor may only update their own contact details.
async function updateOwnVendor(req, res) {
    const before = await ownVendor(req);
    const update = readVendor(req.body, SELF_SERVICE_FIELDS);
    const changed = SELF_SERVICE_FIELDS.filter(field => String(update[field] ?? "") !== String(before[field] ?? ""));
    if (changed.length) {
        await collection("vendors").updateOne(
            { _id: before._id, companyId: req.user.companyId },
            { $set: { ...update, updatedBy: req.user._id, updatedAt: new Date() } }
        );
        await logActivity(req, "vendor.self_updated", { type: "vendor", id: before._id, label: before.name }, { changed });
    }
    const fresh = await collection("vendors").findOne({ _id: before._id });
    res.json({ success: true, vendor: toPublic(fresh), changed });
}

module.exports = { listVendors, getVendor, createVendor, updateVendor, deleteVendor, getOwnVendor, updateOwnVendor };
