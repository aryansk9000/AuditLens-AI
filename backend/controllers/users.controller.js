/* ==========================================================================
   users.controller.js - team management (company administrators only)

   Accounts are never deleted, only disabled, so the activity log and the
   analysis history always know who did what.
   ========================================================================== */
const AppError = require("../utils/AppError");
const validate = require("../utils/validate");
const { hashPassword } = require("../utils/password");
const { collection, toObjectId } = require("../services/db.service");
const { logActivity } = require("../services/activity.service");
const { ROLES, isRole } = require("../config/roles");

function toPublic(user, vendorNames) {
    return {
        id: user._id.toString(),
        name: user.name,
        email: user.email,
        role: user.role,
        roleLabel: ROLES[user.role] ? ROLES[user.role].label : user.role,
        status: user.status,
        vendorId: user.vendorId ? user.vendorId.toString() : null,
        vendorName: user.vendorId ? vendorNames.get(user.vendorId.toString()) || "(deleted vendor)" : null,
        mustChangePassword: Boolean(user.mustChangePassword),
        lastLoginAt: user.lastLoginAt || null,
        createdAt: user.createdAt || null
    };
}

async function vendorNameMap(companyId) {
    const vendors = await collection("vendors").find({ companyId }, { projection: { name: 1 } }).toArray();
    return new Map(vendors.map(vendor => [vendor._id.toString(), vendor.name]));
}

// The user being changed must exist AND belong to the admin's own company.
async function findTeamMember(req) {
    const id = toObjectId(req.params.id);
    const user = id && await collection("users").findOne({ _id: id, companyId: req.user.companyId }, { projection: { passwordHash: 0 } });
    if (!user) throw new AppError("Team member not found.", 404, "USER_NOT_FOUND");
    return user;
}

// A vendor account must point at one of this company's vendors.
async function checkVendor(req, role, vendorIdValue) {
    if (role !== "vendor") return null;
    const vendorId = toObjectId(vendorIdValue);
    const vendor = vendorId && await collection("vendors").findOne({ _id: vendorId, companyId: req.user.companyId });
    if (!vendor) throw new AppError("Choose which vendor this account belongs to.", 400, "VENDOR_REQUIRED");
    return vendor._id;
}

// GET /api/users
async function listUsers(req, res) {
    const [users, names] = await Promise.all([
        collection("users").find({ companyId: req.user.companyId }, { projection: { passwordHash: 0 } }).sort({ name: 1 }).toArray(),
        vendorNameMap(req.user.companyId)
    ]);
    res.json({ success: true, users: users.map(user => toPublic(user, names)) });
}

// POST /api/users - the admin sets a temporary password; the new member must change it at first sign-in.
async function createUser(req, res) {
    const name = validate.text(req.body.name, "Name", { min: 2, max: 80, required: true });
    const email = validate.email(req.body.email);
    const role = validate.oneOf(req.body.role, Object.keys(ROLES), "Role");
    const password = validate.password(req.body.password, "Temporary password");
    const vendorId = await checkVendor(req, role, req.body.vendorId);

    if (await collection("users").findOne({ email }, { projection: { _id: 1 } })) {
        throw new AppError("An account with this email already exists.", 409, "EMAIL_EXISTS");
    }

    const now = new Date();
    const user = {
        name, email, role, vendorId,
        passwordHash: await hashPassword(password),
        status: "active",
        companyId: req.user.companyId,
        mustChangePassword: true,
        createdBy: req.user._id,
        createdAt: now,
        updatedAt: now
    };
    user._id = (await collection("users").insertOne(user)).insertedId;
    await logActivity(req, "user.created", { type: "user", id: user._id, label: name }, { role });
    res.status(201).json({ success: true, user: toPublic(user, await vendorNameMap(req.user.companyId)) });
}

// PATCH /api/users/:id - change name, role, linked vendor or status (active / disabled).
async function updateUser(req, res) {
    const target = await findTeamMember(req);
    const isSelf = target._id.equals(req.user._id);
    const update = {};

    if (req.body.name !== undefined) update.name = validate.text(req.body.name, "Name", { min: 2, max: 80, required: true });
    if (req.body.role !== undefined) {
        if (!isRole(req.body.role)) throw new AppError("Unknown role.", 400, "VALIDATION_ERROR");
        update.role = req.body.role;
    }
    if (req.body.status !== undefined) update.status = validate.oneOf(req.body.status, ["active", "disabled"], "Status");

    // Admins cannot lock themselves out. This also guarantees the company always keeps at least one admin.
    if (isSelf && ((update.role && update.role !== target.role) || update.status === "disabled")) {
        throw new AppError("You cannot change your own role or disable your own account.", 400, "SELF_CHANGE_BLOCKED");
    }

    const finalRole = update.role || target.role;
    if (finalRole === "vendor") {
        update.vendorId = await checkVendor(req, "vendor", req.body.vendorId !== undefined ? req.body.vendorId : target.vendorId);
    } else if (target.vendorId) {
        update.vendorId = null;
    }

    const changed = Object.keys(update).filter(key => String(update[key]) !== String(target[key] ?? null));
    if (changed.length) {
        update.updatedAt = new Date();
        // Disabling or changing role signs that person out everywhere.
        if (changed.includes("status") || changed.includes("role")) update.passwordChangedAt = new Date();
        await collection("users").updateOne({ _id: target._id }, { $set: update });
        await logActivity(req, "user.updated", { type: "user", id: target._id, label: update.name || target.name }, {
            changed,
            ...(update.role ? { role: update.role } : {}),
            ...(update.status ? { status: update.status } : {})
        });
    }

    const fresh = await collection("users").findOne({ _id: target._id }, { projection: { passwordHash: 0 } });
    res.json({ success: true, user: toPublic(fresh, await vendorNameMap(req.user.companyId)) });
}

// POST /api/users/:id/reset-password - sets a new temporary password.
async function resetPassword(req, res) {
    const target = await findTeamMember(req);
    if (target._id.equals(req.user._id)) {
        throw new AppError("Use My account to change your own password.", 400, "SELF_CHANGE_BLOCKED");
    }
    const password = validate.password(req.body.password, "Temporary password");
    const now = new Date();
    await collection("users").updateOne({ _id: target._id }, {
        $set: { passwordHash: await hashPassword(password), mustChangePassword: true, passwordChangedAt: now, updatedAt: now }
    });
    await logActivity(req, "user.password_reset", { type: "user", id: target._id, label: target.name });
    res.json({ success: true });
}

module.exports = { listUsers, createUser, updateUser, resetPassword };
