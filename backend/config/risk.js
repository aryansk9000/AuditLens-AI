/* ==========================================================================
   config/risk.js - risk intelligence settings (Phases 6, 7 and 8).

   Reads the SAME file Python uses (mlservices/app/ml/config.json) for the task list, and
   finds the trained engines in mlservices/models/<task>/ (written by the
   training programs and notebooks in the IDE; the website never trains).
   Only plain-language facts leave this file: whether an engine is ready, when it was
   trained, on how many examples, how good it is and which signals it relies on. Model and
   algorithm names stay in the backend and in the training report.
   ========================================================================== */
const fs = require("fs");
const path = require("path");
const AppError = require("../utils/AppError");

const ML_DIR = path.join(__dirname, "..", "..", "mlservices");
const CONFIG = JSON.parse(fs.readFileSync(path.join(ML_DIR, "app", "ml", "config.json"), "utf8"));
const TASKS = Object.fromEntries(CONFIG.tasks.map(task => [task.key, { key: task.key, label: task.label, short: task.short, unit: task.unit, guide: task.guide }]));
const RUN_ID = /^\d{8}-\d{6}(-\d+)?$/;

// Read on every call so a test (or another deployment) can point it elsewhere.
const modelsDir = () => process.env.AUDITLENS_MODELS_DIR || path.join(ML_DIR, "models");

const bad = message => new AppError(message, 400, "VALIDATION_ERROR");
const isId = value => typeof value === "string" && /^[a-f0-9]{24}$/i.test(value);

function validateTask(value) {
    if (!Object.prototype.hasOwnProperty.call(TASKS, value)) throw bad(`Task must be one of: ${Object.keys(TASKS).join(", ")}.`);
    return value;
}

function validateDatasetId(value) {
    if (!isId(value)) throw bad("Choose a dataset from your library.");
    return value;
}

function readJson(file) {
    try {
        return JSON.parse(fs.readFileSync(file, "utf8"));
    } catch (_error) {
        return null;
    }
}

// What the website may know about one engine.
function engineStatus(task) {
    const spec = TASKS[task];
    const notReady = { task, ready: false, label: spec.label, short: spec.short, unit: spec.unit, guide: spec.guide };
    const active = readJson(path.join(modelsDir(), task, "active.json"));
    if (!active || !RUN_ID.test(String(active.run))) return notReady;
    const meta = readJson(path.join(modelsDir(), task, active.run, "metadata.json"));
    // Only the unusual-pattern engine can learn without audited labels; then there is no measured quality.
    const complete = meta && (meta.test || (task === "pattern" && meta.quality));
    if (!complete || meta.engine?.sha256 !== active.sha256) return { ...notReady, problem: "The trained engine files are incomplete. Train it again." };
    const test = meta.test;
    const top = test?.capture?.[task === "vendor" ? "top10" : "top5"] || null;
    return {
        task, ready: true, label: spec.label, short: spec.short, unit: spec.unit,
        trainedAt: meta.trained_at, publishedAt: active.published_at || null, version: active.run,
        examples: meta.data?.labelled, irregularExamples: meta.data?.positives, trainingFile: meta.data?.name,
        quality: meta.quality,
        test: test && { recall: test.recall, precision: test.precision, rocAuc: test.roc_auc, prAuc: test.pr_auc, rows: test.rows,
            positives: test.positives, top: top && { share: task === "vendor" ? 10 : 5, rows: top.rows, recall: top.recall } },
        signals: (meta.permutation_importance || []).filter(item => item.value > 0).slice(0, 6).map(item => item.label),
        period: meta.options?.period || null
    };
}

const allEngines = () => Object.keys(TASKS).map(engineStatus);

// Same rules as vendor_key() in mlservices/app/audit/common.py: "M/s Acme Traders Pvt. Ltd." -> "acme traders".
const LEGAL_SUFFIXES = new Set(["pvt", "private", "ltd", "limited", "llp", "llc", "inc", "incorporated", "co", "company",
    "corp", "corporation", "plc", "the", "and", "m s", "ms"]);
function vendorKey(value) {
    const text = String(value ?? "").replace(/\s+/g, " ").trim();
    if (!text) return null;
    const lowered = text.toLowerCase().replace(/\bm\/s\b/g, " ").replace(/&/g, " and ");
    const plain = lowered.replace(/[^a-z0-9]+/g, " ").trim();
    return plain.split(" ").filter(word => word && !LEGAL_SUFFIXES.has(word)).join(" ") || plain || null;
}

module.exports = { TASKS, modelsDir, validateTask, validateDatasetId, isId, engineStatus, allEngines, vendorKey };
