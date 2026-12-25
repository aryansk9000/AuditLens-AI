/* ==========================================================================
   risk.controller.js - risk intelligence (machine learning in the backend, Phases 6, 7 and 8).

   The risk engines are trained in the IDE (training programs or notebooks in
   mlservices) and saved in mlservices/models/<task>/. The website never trains them.
   Score : a user picks a dataset from the library (Phase 3). Node sends the stored original
           and its saved column mapping (Phase 4) to mlservices/ml_models.py (child_process,
           JSON in -> JSON out). Python loads the active engine (after checking its SHA-256)
           and returns a calibrated risk probability, a risk band and plain-English reasons
           for every row. Results go to the riskScores collection plus a CSV of every row.
   Vendor risk from the latest vendor scoring is also shown on the Vendors page.
   The "pattern" task (Phase 7) returns a degree of unusualness (0 to 1) instead of a probability.
   The "overall" task (Phase 8) combines all checks; it also returns which checks point at a line and
   newRows: unusual lines that resemble no known problem.
   No response names a model or an algorithm.
   ========================================================================== */
const fs = require("fs");
const fsp = require("fs/promises");
const path = require("path");
const crypto = require("crypto");

const AppError = require("../utils/AppError");
const validate = require("../utils/validate");
const { collection, toObjectId } = require("../services/db.service");
const { logActivity } = require("../services/activity.service");
const { runPythonScript } = require("../services/python.service");
const { originalPath } = require("./datasets.controller");
const risk = require("../config/risk");

const SCORES_DIR = path.join(__dirname, "..", "storage", "risk_scores");
fs.mkdirSync(SCORES_DIR, { recursive: true });
const scores = () => collection("riskScores");

/* ---------- helpers ---------- */

async function findOwnDataset(req, datasetId) {
    const dataset = await collection("datasets").findOne({ _id: toObjectId(datasetId), companyId: req.user.companyId },
        { projection: { originalName: 1, storageName: 1, companyId: 1, status: 1, columnMapping: 1 } });
    if (!dataset) throw new AppError("That dataset is not in your library.", 404, "DATASET_NOT_FOUND");
    if (dataset.status === "invalid") throw new AppError(`"${dataset.originalName}" could not be read when it was uploaded.`, 400, "DATASET_INVALID");
    const filePath = originalPath(dataset);
    if (!fs.existsSync(filePath)) throw new AppError(`The original of "${dataset.originalName}" is missing from storage.`, 404, "ORIGINAL_MISSING");
    return { dataset, file: { path: filePath, name: dataset.originalName, mapping: dataset.columnMapping || {} } };
}

async function findOwnScore(req, id, projection) {
    const objectId = toObjectId(id);
    const record = objectId && await scores().findOne({ _id: objectId, companyId: req.user.companyId }, projection ? { projection } : undefined);
    if (!record) throw new AppError("Risk score not found.", 404, "NOT_FOUND");
    return record;
}

function toClient(record, withRows = true) {
    const id = record._id.toString();
    return {
        id, task: record.task, taskLabel: risk.TASKS[record.task]?.label || record.task,
        dataset: record.dataset ? { id: record.dataset.id?.toString(), name: record.dataset.name } : null,
        engine: record.engine, createdAt: record.createdAt, createdByName: record.createdByName,
        summary: record.summary, notes: record.notes || [],
        ...(withRows ? { rows: record.rows || [], file: record.file, ...(record.newRows ? { newRows: record.newRows } : {}) } : {}),
        csv_url: record.csvFile ? `/api/risk/scores/${id}/csv` : null,
        processing: record.processing
    };
}

/* ---------- handlers ---------- */

// GET /api/risk/status - are the engines ready, how good are they (no model names)
function getStatus(_req, res) {
    res.json({ engines: risk.allEngines() });
}

// POST /api/risk/scores { task, datasetId }
async function scoreDataset(req, res) {
    const task = risk.validateTask(req.body?.task);
    const datasetId = risk.validateDatasetId(req.body?.datasetId);
    const engine = risk.engineStatus(task);
    if (!engine.ready) {
        throw new AppError(engine.problem || `The ${engine.label.toLowerCase()} engine has not been trained yet. An analyst trains it in the IDE (see ${engine.guide}).`,
            409, "ENGINE_NOT_READY");
    }
    const { dataset, file } = await findOwnDataset(req, datasetId);
    const storageName = `auditlens_risk_${crypto.randomUUID()}.csv`;
    const csvPath = path.join(SCORES_DIR, storageName);
    let result;
    try {
        result = await runPythonScript("ml_models.py", { action: "score", task, file, out_csv: csvPath }, { timeoutMs: 300000 });
    } catch (error) {
        await fsp.rm(csvPath, { force: true });
        if (error.code === "PYTHON_SCRIPT_ERROR") error.code = "SCORING_FAILED";
        throw error;
    }

    const now = new Date();
    const record = {
        companyId: req.user.companyId, task,
        engine: { version: engine.version, trainedAt: result.engine.trained_at, quality: result.engine.quality, threshold: result.engine.threshold },
        dataset: { id: dataset._id, name: dataset.originalName },
        createdBy: req.user._id, createdByName: req.user.name, createdAt: now,
        summary: result.summary, rows: result.rows, ...(result.new_rows ? { newRows: result.new_rows } : {}), notes: result.notes, file: result.file,
        csvFile: { filename: `risk_scores_${task}_${now.toISOString().slice(0, 10)}.csv`, storageName, sizeBytes: fs.statSync(csvPath).size },
        processing: { pythonMs: result.timing_ms }
    };
    record._id = (await scores().insertOne(record)).insertedId;
    await logActivity(req, "risk.score", { type: "riskScore", id: record._id, label: dataset.originalName },
        { task, high: result.summary.bands.high, rows: result.summary.rows });
    res.status(201).json(toClient(record));
}

// GET /api/risk/scores
async function listScores(req, res) {
    const limit = validate.integer(req.query.limit, "Limit", { min: 1, max: 100, fallback: 30 });
    const records = await scores().find({ companyId: req.user.companyId }, { projection: { rows: 0, newRows: 0 } }).sort({ _id: -1 }).limit(limit).toArray();
    res.json({ scores: records.map(record => toClient(record, false)) });
}

// GET /api/risk/scores/:id
async function getScore(req, res) {
    res.json(toClient(await findOwnScore(req, req.params.id)));
}

// GET /api/risk/scores/:id/csv
async function downloadScoreCsv(req, res) {
    const record = await findOwnScore(req, req.params.id, { csvFile: 1 });
    const file = record.csvFile && path.join(SCORES_DIR, path.basename(record.csvFile.storageName));
    if (!file || !fs.existsSync(file)) throw new AppError("This risk score has no CSV file.", 404, "CSV_NOT_FOUND");
    res.download(file, record.csvFile.filename);
}

// GET /api/risk/vendors - each registered vendor's latest risk, from the most recent vendor scoring
async function vendorRisk(req, res) {
    const record = await scores().findOne({ companyId: req.user.companyId, task: "vendor" }, { sort: { _id: -1 } });
    if (!record) return res.json({ scoredAt: null, vendors: {} });
    const byKey = new Map((record.rows || []).map(row => [row.vendor_key || risk.vendorKey(row.vendor), row]));
    const registered = await collection("vendors").find({ companyId: req.user.companyId }, { projection: { name: 1 } }).toArray();
    const vendors = {};
    for (const vendor of registered) {
        const row = byKey.get(risk.vendorKey(vendor.name));
        if (row) {
            vendors[vendor._id.toString()] = { score: row.score, band: row.band, period: row.period, rank: row.rank,
                reasons: (row.reasons || []).map(item => item.text) };
        }
    }
    res.json({ scoredAt: record.createdAt, scoreId: record._id.toString(), dataset: record.dataset?.name || null,
        period: record.summary?.latest_period || null, scored: (record.rows || []).length, matched: Object.keys(vendors).length, vendors });
}

module.exports = { getStatus, scoreDataset, listScores, getScore, downloadScoreCsv, vendorRisk, SCORES_DIR };
