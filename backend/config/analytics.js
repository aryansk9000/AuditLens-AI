/* ==========================================================================
   config/analytics.js - Phase 4 settings, read from the SAME file Python uses
   (mlservices/app/analytics/config.json), so the business fields and cleaning
   options can never disagree between Node and Python.
   ========================================================================== */
const fs = require("node:fs");
const path = require("node:path");
const AppError = require("../utils/AppError");

const CONFIG_PATH = path.resolve(__dirname, "..", "..", "mlservices", "app", "analytics", "config.json");
const config = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8"));

const FIELDS = config.fields.map(({ key, label, group, kind }) => ({ key, label, group, kind }));
const FIELD_KEYS = new Set(FIELDS.map(field => field.key));
const CLEANING = config.cleaning;

// Checks the cleaning options a user sent. Unknown keys or values are refused (400), never ignored.
function validateCleaningOptions(input) {
    if (input == null) return {};
    if (typeof input !== "object" || Array.isArray(input)) throw new AppError("Cleaning options must be an object.", 400, "INVALID_OPTIONS");
    const options = {};
    for (const [key, value] of Object.entries(input)) {
        if (!(key in CLEANING.defaults)) throw new AppError(`Unknown cleaning option: ${key}.`, 400, "INVALID_OPTIONS");
        const choices = CLEANING.choices[key];
        if (choices ? !choices.includes(value) : typeof value !== "boolean") {
            throw new AppError(choices ? `${key} must be one of: ${choices.join(", ")}.` : `${key} must be true or false.`, 400, "INVALID_OPTIONS");
        }
        options[key] = value;
    }
    return options;
}

// Checks a column mapping {"column name": "field_key" | null} against the dataset's columns.
function validateMapping(input, columnNames) {
    if (!input || typeof input !== "object" || Array.isArray(input)) throw new AppError("The mapping must be an object of column: field.", 400, "INVALID_MAPPING");
    const columns = new Set(columnNames);
    const used = new Map();
    const mapping = {};
    for (const [column, field] of Object.entries(input)) {
        if (!columns.has(column)) throw new AppError(`"${column}" is not a column of this dataset.`, 400, "INVALID_MAPPING");
        if (field !== null && !FIELD_KEYS.has(field)) throw new AppError(`"${field}" is not a known business field.`, 400, "INVALID_MAPPING");
        if (field !== null && used.has(field)) {
            throw new AppError(`"${column}" and "${used.get(field)}" cannot both be mapped to the same field.`, 400, "INVALID_MAPPING");
        }
        if (field !== null) used.set(field, column);
        mapping[column] = field;
    }
    return mapping;
}

module.exports = { FIELDS, CLEANING, DOCUMENT_TYPES: config.document_types.map(({ key, label }) => ({ key, label })), validateCleaningOptions, validateMapping };
