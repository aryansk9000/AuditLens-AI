/* ==========================================================================
   config/audit.js - Phase 5 settings, read from the SAME file Python uses
   (mlservices/app/audit/config.json): file roles, checks and audit options.
   ========================================================================== */
const fs = require("node:fs");
const path = require("node:path");
const AppError = require("../utils/AppError");

const CONFIG_PATH = path.resolve(__dirname, "..", "..", "mlservices", "app", "audit", "config.json");
const config = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8"));

const ROLES = config.roles.map(({ key, label, short, hint }) => ({ key, label, short, hint }));
const ROLE_KEYS = new Set(ROLES.map(role => role.key));
const CHECKS = config.checks;
const OPTIONS = config.options;
const LIMITS = config.limits;
const FINDING_STATUS = ["open", "confirmed", "dismissed", "resolved"];

// Checks the audit options a user sent. Unknown keys or values outside the range are refused (400).
function validateAuditOptions(input) {
    if (input == null) return {};
    if (typeof input !== "object" || Array.isArray(input)) throw new AppError("Audit options must be an object.", 400, "INVALID_OPTIONS");
    const options = {};
    for (const [key, value] of Object.entries(input)) {
        const spec = OPTIONS[key];
        if (!spec) throw new AppError(`Unknown audit option: ${key}.`, 400, "INVALID_OPTIONS");
        if (typeof value !== "number" || !Number.isFinite(value) || value < spec.min || value > spec.max) {
            throw new AppError(`${spec.label} must be a number between ${spec.min} and ${spec.max}.`, 400, "INVALID_OPTIONS");
        }
        options[key] = value;
    }
    return options;
}

// files = [{ datasetId, role }] -> checked list. role "auto" lets Python decide from the columns.
function validateAuditFiles(input) {
    if (!Array.isArray(input) || input.length < 2) throw new AppError("Choose at least two files: invoices plus orders, receipts or payments.", 400, "INVALID_FILES");
    if (input.length > LIMITS.max_files) throw new AppError(`Choose at most ${LIMITS.max_files} files for one audit.`, 400, "INVALID_FILES");
    const seen = new Set();
    return input.map(item => {
        if (!item || typeof item !== "object") throw new AppError("Each file must be { datasetId, role }.", 400, "INVALID_FILES");
        const datasetId = String(item.datasetId || "");
        if (!/^[a-f0-9]{24}$/i.test(datasetId)) throw new AppError("Invalid dataset id.", 400, "INVALID_FILES");
        if (seen.has(datasetId)) throw new AppError("The same file was chosen twice.", 400, "INVALID_FILES");
        seen.add(datasetId);
        const role = item.role == null || item.role === "" ? "auto" : String(item.role);
        if (role !== "auto" && !ROLE_KEYS.has(role)) throw new AppError(`"${role}" is not a known file type.`, 400, "INVALID_FILES");
        return { datasetId, role };
    });
}

// "2026-06-30" -> the same string; anything else -> 400. Empty -> null (today).
function validateAsOf(value) {
    if (value == null || value === "") return null;
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(value))) {
        throw new AppError("The 'as of' date must look like 2026-06-30.", 400, "INVALID_OPTIONS");
    }
    return value;
}

module.exports = {
    ROLES, CHECKS, OPTIONS, LIMITS, GROUPS: config.groups, FINDING_STATUS,
    validateAuditOptions, validateAuditFiles, validateAsOf
};
