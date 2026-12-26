/* ==========================================================================
   dashboard.controller.js - Phase 9: the company dashboard and the management reports.

   Dashboard : GET /api/dashboard?period=90d -> services/overview.service.js
   Report    : the SAME overview is sent to mlservices/build_report.py (child_process, JSON in -> JSON out),
               which writes one PDF and one Excel file. Node stores them in storage/management_reports and keeps a
               record in managementReports, scoped to the user's company. A saved report never changes later.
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
const { PERIODS, DEFAULT_PERIOD, validatePeriod, buildOverview } = require("../services/overview.service");

const REPORTS_DIR = path.join(__dirname, "..", "storage", "management_reports");
fs.mkdirSync(REPORTS_DIR, { recursive: true });
const reports = () => collection("managementReports");
const FORMATS = { pdf: "pdf", xlsx: "xlsx" };
const periodList = () => Object.entries(PERIODS).map(([key, item]) => ({ key, label: item.label }));

function toClient(record) {
    const id = record._id.toString();
    return {
        id, title: record.title, period: record.period, createdAt: record.createdAt, createdByName: record.createdByName, headline: record.headline,
        files: Object.fromEntries(Object.entries(record.files).map(([format, file]) => [format, { filename: file.filename, sizeBytes: file.sizeBytes, url: `/api/reports/${id}/${format}` }]))
    };
}

// GET /api/dashboard?period=30d|90d|12m|all
async function getDashboard(req, res) {
    const overview = await buildOverview(req.user.companyId, validatePeriod(req.query.period));
    res.json({ ...overview, periods: periodList() });
}

// GET /api/reports
async function listReports(req, res) {
    const limit = validate.integer(req.query.limit, "Limit", { min: 1, max: 100, fallback: 50 });
    const records = await reports().find({ companyId: req.user.companyId }).sort({ _id: -1 }).limit(limit).toArray();
    res.json({ reports: records.map(toClient), periods: periodList(), defaultPeriod: DEFAULT_PERIOD });
}

// POST /api/reports { period, title }
async function createReport(req, res) {
    const period = validatePeriod(req.body?.period);
    const title = validate.text(req.body?.title, "Title", { max: 120 }) || "Management report";
    const overview = await buildOverview(req.user.companyId, period);
    if (!overview.hasData) throw new AppError(`There is nothing to report for "${overview.period.label}". Analyse, audit or score a file first, or choose a longer period.`, 400, "NOTHING_TO_REPORT");

    const base = `auditlens_management_${crypto.randomUUID()}`;
    const paths = Object.fromEntries(Object.keys(FORMATS).map(format => [format, path.join(REPORTS_DIR, `${base}.${format}`)]));
    try {
        await runPythonScript("build_report.py", { overview, title, author: req.user.name, pdf_path: paths.pdf, xlsx_path: paths.xlsx }, { timeoutMs: 120000 });
        const day = overview.generatedAt.toISOString().slice(0, 10);
        const record = {
            companyId: req.user.companyId, title, period: overview.period, createdBy: req.user._id, createdByName: req.user.name, createdAt: overview.generatedAt,
            headline: { quality: overview.quality?.averageBefore ?? null, findings: overview.audit?.findings.total ?? null, openExposure: overview.audit?.openExposure ?? null,
                highRisk: overview.risk?.bands.high ?? null, savings: overview.savings.amount, currency: overview.company.currency },
            files: Object.fromEntries(Object.entries(paths).map(([format, file]) => [format,
                { filename: `auditlens_report_${day}.${format}`, storageName: path.basename(file), sizeBytes: fs.statSync(file).size }]))
        };
        record._id = (await reports().insertOne(record)).insertedId;
        await logActivity(req, "report.created", { type: "report", id: record._id, label: title }, { period: overview.period.label });
        res.status(201).json(toClient(record));
    } catch (error) {
        await Promise.all(Object.values(paths).map(file => fsp.rm(file, { force: true })));
        if (error.code === "PYTHON_SCRIPT_ERROR") error.code = "REPORT_FAILED";
        throw error;
    }
}

// GET /api/reports/:id/pdf and /api/reports/:id/xlsx
async function downloadReport(req, res) {
    const format = validate.oneOf(req.params.format, Object.keys(FORMATS), "Format");
    const id = toObjectId(req.params.id);
    const record = id && await reports().findOne({ _id: id, companyId: req.user.companyId }, { projection: { files: 1 } });
    const file = record?.files?.[format] && path.join(REPORTS_DIR, path.basename(record.files[format].storageName));
    if (!file || !fs.existsSync(file)) throw new AppError("Report not found.", 404, "REPORT_NOT_FOUND");
    res.download(file, record.files[format].filename);
}

module.exports = { getDashboard, listReports, createReport, downloadReport, REPORTS_DIR };
