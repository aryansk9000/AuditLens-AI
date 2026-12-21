/* ==========================================================================
   analysis.controller.js - Phase 4 data analytics and cleaning.

   Node runs mlservices/analyze_dataset.py with child_process (JSON in, JSON out).
   Python writes two NEW files - the cleaned dataset and an Excel quality report -
   and the result is saved as one analysis-history record of the user's company.
   The original upload in storage/originals is only read, never changed.
   ========================================================================== */
const fs = require("fs");
const fsp = require("fs/promises");
const path = require("path");
const crypto = require("crypto");
const { collection, toObjectId } = require("../services/db.service");
const { runPythonScript } = require("../services/python.service");
const AppError = require("../utils/AppError");
const { FIELDS, CLEANING, DOCUMENT_TYPES } = require("../config/analytics");

const STORAGE = path.join(__dirname, "..", "storage");
const CLEANED_DIR = path.join(STORAGE, "cleaned");
const REPORTS_DIR = path.join(STORAGE, "reports");
fs.mkdirSync(CLEANED_DIR, { recursive: true });
fs.mkdirSync(REPORTS_DIR, { recursive: true });

const safeFilename = name => String(name || "file").replace(/[^a-zA-Z0-9._-]/g, "_");
const baseName = name => String(name || "dataset").replace(/\.[^.]+$/, "");
const OUTPUT_EXTENSIONS = [".csv", ".tsv", ".txt", ".xlsx", ".ods", ".json", ".jsonl", ".xml", ".parquet"];

// Runs the analysis of one stored file and saves the history record.
// file = { path, originalname }; extra = { datasetId, options, mapping }
async function runAnalysis(req, file, { datasetId = null, options = {}, mapping = {} } = {}) {
    const id = crypto.randomUUID();
    const cleanedBase = path.join(CLEANED_DIR, `auditlens_${id}`);
    const reportStorage = `auditlens_report_${id}.xlsx`;
    const startedAt = Date.now();

    let result;
    try {
        result = await runPythonScript("analyze_dataset.py", {
            path: file.path, name: file.originalname, options, mapping,
            cleaned_base: cleanedBase, report_path: path.join(REPORTS_DIR, reportStorage)
        }, { timeoutMs: 300000 });
    } catch (error) {
        // Python failed half-way: remove anything it may have written.
        await Promise.all([
            fsp.rm(path.join(REPORTS_DIR, reportStorage), { force: true }),
            ...OUTPUT_EXTENSIONS.map(extension => fsp.rm(cleanedBase + extension, { force: true }))
        ]);
        if (error.code === "PYTHON_SCRIPT_ERROR") error.code = "ANALYSIS_FAILED";
        throw error;
    }

    const cleaned = result.cleaned_file;
    const record = {
        companyId: req.user.companyId,          // company isolation
        user: req.user._id,
        datasetId,
        originalFilename: file.originalname,
        format: result.dataset.format,
        analyticsVersion: result.analytics_version,
        options: result.cleaning.options,
        dataset: {
            ...result.dataset,
            // names kept from Phases 1-3 so the history list and company statistics still work
            originalRows: result.dataset.rows, cleanedRows: result.dataset.cleaned_rows,
            originalColumns: result.dataset.columns, cleanedColumns: result.dataset.cleaned_columns,
            changesApplied: result.cleaning.changes_total
        },
        schema: result.schema,
        mapping: result.mapping,
        profile: result.profile,
        missing: result.missing,
        duplicates: result.duplicates,
        statistics: result.statistics,
        quality: result.quality,
        cleaning: result.cleaning,
        anomalies: { before: result.anomalies },
        remidiation: { suggestions: result.suggestions || [] },
        insights: result.insights,
        preview: result.preview,
        cleanedFile: {
            filename: `${safeFilename(baseName(file.originalname))}_cleaned${cleaned.extension}`,
            storageName: path.basename(cleaned.path), format: cleaned.format, sizeBytes: cleaned.size, note: cleaned.note || null
        },
        reportFile: {
            filename: `${safeFilename(baseName(file.originalname))}_quality_report.xlsx`,
            storageName: reportStorage, sizeBytes: result.report_file.size
        },
        processing: { status: "completed", durationMs: Date.now() - startedAt, pythonMs: result.timing.total_ms, steps: result.timing.steps },
        createdAt: new Date(),
        updatedAt: new Date()
    };
    record._id = (await collection("analysishistories").insertOne(record)).insertedId;
    return record;
}

// What the browser receives: the record plus its download links.
function toClient(record, authorName) {
    const id = record._id.toString();
    return {
        ...record,
        id,
        createdByName: authorName,
        cleaned_file: record.cleanedFile ? {
            filename: record.cleanedFile.filename, format: record.cleanedFile.format,
            download_url: `/api/download/${encodeURIComponent(record.cleanedFile.storageName)}`
        } : null,
        report_url: record.reportFile ? `/api/history/${id}/report` : null
    };
}

// GET /api/download/:filename - a cleaned dataset from the company's history
async function downloadHistoryFile(req, res) {
    const filename = safeFilename(req.params.filename);
    if (!/^(auditlens|anomai)_/.test(filename)) throw new AppError("Invalid cleaned dataset filename.", 400, "INVALID_FILENAME");

    const resolvedDir = path.resolve(CLEANED_DIR);
    const resolvedFile = path.resolve(CLEANED_DIR, filename);
    if (!resolvedFile.startsWith(resolvedDir + path.sep)) throw new AppError("Invalid file path.", 400, "INVALID_PATH");

    // The file must belong to an analysis of the user's OWN company.
    const record = await collection("analysishistories").findOne(
        { companyId: req.user.companyId, "cleanedFile.storageName": filename },
        { projection: { "cleanedFile.filename": 1 } }
    );
    if (!record || !fs.existsSync(resolvedFile)) throw new AppError("Cleaned dataset file not found.", 404, "CLEANED_FILE_NOT_FOUND");
    res.download(resolvedFile, safeFilename(record.cleanedFile.filename || filename));
}

// GET /api/history/:id/report - the Excel data quality report
async function downloadReport(req, res) {
    const id = toObjectId(req.params.id);
    const record = id && await collection("analysishistories").findOne(
        { _id: id, companyId: req.user.companyId }, { projection: { reportFile: 1 } });
    const file = record?.reportFile && path.join(REPORTS_DIR, path.basename(record.reportFile.storageName));
    if (!file || !fs.existsSync(file)) throw new AppError("This analysis has no report file.", 404, "REPORT_NOT_FOUND");
    res.download(file, record.reportFile.filename);
}

// GET /api/analytics/config - business fields and cleaning options for the screens
function getConfig(_req, res) {
    res.json({ fields: FIELDS, cleaning: CLEANING, documentTypes: DOCUMENT_TYPES });
}

module.exports = { runAnalysis, toClient, downloadHistoryFile, downloadReport, getConfig, REPORTS_DIR, CLEANED_DIR };
