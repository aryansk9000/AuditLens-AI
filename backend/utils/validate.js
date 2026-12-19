/* ==========================================================================
   utils/validate.js - small input checks used by the controllers.
   Each helper either returns a clean value or throws a 400 AppError with a
   message that can be shown to the user as it is.
   ========================================================================== */
const AppError = require("./AppError");

function text(value, label, { min = 0, max = 200, required = false } = {}) {
    const clean = String(value ?? "").trim().replace(/\s+/g, " ");
    if (!clean) {
        if (required) throw new AppError(`${label} is required.`, 400, "VALIDATION_ERROR");
        return "";
    }
    if (clean.length < min) throw new AppError(`${label} must contain at least ${min} characters.`, 400, "VALIDATION_ERROR");
    if (clean.length > max) throw new AppError(`${label} can contain at most ${max} characters.`, 400, "VALIDATION_ERROR");
    return clean;
}

function email(value, { required = true } = {}) {
    const clean = String(value ?? "").trim().toLowerCase();
    if (!clean && !required) return "";
    if (!/^\S+@\S+\.\S+$/.test(clean) || clean.length > 160) {
        throw new AppError("Enter a valid email address.", 400, "INVALID_EMAIL");
    }
    return clean;
}

function password(value, label = "Password") {
    const clean = String(value ?? "");
    if (clean.length < 8) throw new AppError(`${label} must contain at least 8 characters.`, 400, "WEAK_PASSWORD");
    if (clean.length > 128) throw new AppError(`${label} can contain at most 128 characters.`, 400, "WEAK_PASSWORD");
    return clean;
}

function oneOf(value, allowed, label) {
    if (!allowed.includes(value)) {
        throw new AppError(`${label} must be one of: ${allowed.join(", ")}.`, 400, "VALIDATION_ERROR");
    }
    return value;
}

function integer(value, label, { min = 0, max = 1e9, fallback = null } = {}) {
    if (value === undefined || value === null || value === "") return fallback;
    const number = Number(value);
    if (!Number.isInteger(number) || number < min || number > max) {
        throw new AppError(`${label} must be a whole number from ${min} to ${max}.`, 400, "VALIDATION_ERROR");
    }
    return number;
}

// Makes user input safe to use inside a MongoDB $regex search.
const escapeRegex = value => String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

module.exports = { text, email, password, oneOf, integer, escapeRegex };
