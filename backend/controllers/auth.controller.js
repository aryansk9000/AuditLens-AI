/* ==========================================================================
   auth.controller.js - create a company, sign in, who am I, change password
   ========================================================================== */
const jwt = require("jsonwebtoken");
const AppError = require("../utils/AppError");
const validate = require("../utils/validate");
const limiter = require("../utils/loginLimiter");
const { hashPassword, verifyPassword } = require("../utils/password");
const { collection } = require("../services/db.service");
const { logActivity } = require("../services/activity.service");
const { ROLES, PERMISSIONS, permissionsFor } = require("../config/roles");

function signToken(user) {
    return jwt.sign(
        { sub: user._id.toString() },
        process.env.JWT_SECRET,
        { expiresIn: process.env.JWT_EXPIRES_IN || "7d" }
    );
}

// What the browser is allowed to know about the signed-in user.
function publicUser(user, company) {
    return {
        id: user._id.toString(),
        name: user.name,
        email: user.email,
        role: user.role,
        roleLabel: ROLES[user.role] ? ROLES[user.role].label : user.role,
        permissions: permissionsFor(user.role),
        mustChangePassword: Boolean(user.mustChangePassword),
        vendorId: user.vendorId ? user.vendorId.toString() : null,
        company: company ? {
            id: company._id.toString(),
            name: company.name,
            industry: company.industry || "",
            country: company.country || "",
            currency: company.currency || "INR"
        } : null
    };
}

const findCompany = id => collection("companies").findOne({ _id: id });

// POST /api/auth/register - creates a NEW company and its first administrator.
// Other team members are added later by that administrator (Team page).
async function register(req, res) {
    const name = validate.text(req.body.name, "Name", { min: 2, max: 80, required: true });
    const email = validate.email(req.body.email);
    const password = validate.password(req.body.password);
    const companyName = validate.text(req.body.companyName, "Company name", { min: 2, max: 120, required: true });
    const industry = validate.text(req.body.industry, "Industry", { max: 80 });

    if (await collection("users").findOne({ email }, { projection: { _id: 1 } })) {
        throw new AppError("An account with this email already exists.", 409, "EMAIL_EXISTS");
    }

    const now = new Date();
    const company = { name: companyName, industry, country: "", currency: "INR", vendorSeq: 0, createdAt: now, updatedAt: now };
    company._id = (await collection("companies").insertOne(company)).insertedId;

    const user = {
        name, email,
        passwordHash: await hashPassword(password),
        role: "admin",
        status: "active",
        companyId: company._id,
        vendorId: null,
        mustChangePassword: false,
        createdAt: now,
        updatedAt: now
    };
    try {
        user._id = (await collection("users").insertOne(user)).insertedId;
    } catch (error) {
        // A local MongoDB has no multi-document transactions, so undo the company by hand.
        await collection("companies").deleteOne({ _id: company._id });
        throw error;
    }

    req.user = user;
    await logActivity(req, "company.created", { type: "company", id: company._id, label: company.name });
    res.status(201).json({ success: true, token: signToken(user), user: publicUser(user, company) });
}

// POST /api/auth/login
async function login(req, res) {
    const email = String(req.body.email || "").trim().toLowerCase();
    const password = String(req.body.password || "");
    if (!email || !password) throw new AppError("Email and password are required.", 400, "CREDENTIALS_REQUIRED");

    limiter.check(req, email);
    const user = await collection("users").findOne({ email });
    if (!user || !(await verifyPassword(password, user.passwordHash))) {
        limiter.fail(req, email);
        throw new AppError("Invalid email or password.", 401, "INVALID_CREDENTIALS");
    }
    limiter.succeed(req, email);

    if (user.status !== "active") {
        throw new AppError("This account has been disabled by your company administrator.", 403, "ACCOUNT_DISABLED");
    }

    await collection("users").updateOne({ _id: user._id }, { $set: { lastLoginAt: new Date() } });
    req.user = user;
    await logActivity(req, "auth.login", { type: "user", id: user._id, label: user.name });
    res.json({ success: true, token: signToken(user), user: publicUser(user, await findCompany(user.companyId)) });
}

// GET /api/auth/me - used by every page on load to refresh the user's role and company.
async function me(req, res) {
    res.json({ success: true, user: publicUser(req.user, await findCompany(req.user.companyId)) });
}

// POST /api/auth/change-password
async function changePassword(req, res) {
    const currentPassword = String(req.body.currentPassword || "");
    const newPassword = validate.password(req.body.newPassword, "New password");

    const user = await collection("users").findOne({ _id: req.user._id });
    if (!(await verifyPassword(currentPassword, user.passwordHash))) {
        throw new AppError("Your current password is not correct.", 400, "WRONG_PASSWORD");
    }
    if (currentPassword === newPassword) {
        throw new AppError("The new password must be different from the current one.", 400, "SAME_PASSWORD");
    }

    const now = new Date();
    await collection("users").updateOne(
        { _id: user._id },
        { $set: { passwordHash: await hashPassword(newPassword), mustChangePassword: false, passwordChangedAt: now, updatedAt: now } }
    );
    await logActivity(req, "auth.password_changed", { type: "user", id: user._id, label: user.name });

    // Older tokens stop working (see auth.middleware), so send a fresh one.
    const updated = { ...user, mustChangePassword: false };
    res.json({ success: true, token: signToken(updated), user: publicUser(updated, await findCompany(user.companyId)) });
}

// GET /api/auth/roles - the roles and permission matrix (shown on the Team page).
function roles(_req, res) {
    res.json({
        success: true,
        roles: Object.entries(ROLES).map(([key, role]) => ({ key, ...role })),
        permissions: Object.entries(PERMISSIONS).map(([key, permission]) => ({ key, ...permission }))
    });
}

module.exports = { register, login, me, changePassword, roles, publicUser };
