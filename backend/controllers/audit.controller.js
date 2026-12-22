/* ==========================================================================
   audit.controller.js - Phase 5 cross-file business audit.

   The user picks files from the dataset library (Phase 3) and, optionally, says what
   each one is (purchase orders, goods receipts, invoices, payments, inventory, sales).
   Node sends the stored originals, their saved column mappings (Phase 4) and the
   company's vendor list to mlservices/audit_files.py (child_process, JSON in -> JSON out).
   Python writes ONE new file - the Excel audit report - and Node stores the result in
   the businessAudits collection, scoped to the user's company.

   Reviewing: each finding can be marked confirmed / dismissed / resolved (audit:review),
   and verified savings are recorded once per audit with evidence (audit:review).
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
const audit = require("../config/audit");

const AUDITS_DIR = path.join(__dirname, "..", "storage", "audits");
fs.mkdirSync(AUDITS_DIR, { recursive: true });
const audits = () => collection("businessAudits");

// Lists and the history page do not need the (large) finding tables.
const LIST_PROJECTION = { findings: 0, matches: 0, payments: 0, vendors: 0, coverage: 0, benford: 0, risks: 0 };

function toClient(record) {
    const id = record._id.toString();
    return {
        ...record,
        id,
        legacy: !record.auditVersion,
        report_url: record.reportFile ? `/api/business-audit/${id}/report` : null
    };
}

function toListItem(record) {
    const id = record._id.toString();
    if (!record.auditVersion) {      // audits made by the Phase 1 tool
        return { id, legacy: true, createdAt: record.created, createdByName: record.createdByName || null,
            files: [], findings: { total: (record.findings || []).length }, exposure: record.exposure ?? null, review: record.review || null };
    }
    return {
        id, legacy: false, auditVersion: record.auditVersion, createdAt: record.createdAt, createdByName: record.createdByName,
        files: (record.files || []).map(file => ({ name: file.name, role: file.role, roleLabel: file.role_label })),
        findings: record.summary.findings, exposure: record.summary.exposure, matchRate: record.summary.match.match_rate,
        reviewed: record.reviewCounts || null, review: record.review || null
    };
}

async function findOwnAudit(req, projection) {
    const id = toObjectId(req.params.id);
    const record = id && await audits().findOne({ _id: id, companyId: req.user.companyId }, projection ? { projection } : undefined);
    if (!record) throw new AppError("Audit not found.", 404, "AUDIT_NOT_FOUND");
    return record;
}

// GET /api/business-audit/config - file types, checks and options for the screen
function getConfig(_req, res) {
    res.json({ roles: audit.ROLES, checks: audit.CHECKS, groups: audit.GROUPS, options: audit.OPTIONS,
        limits: audit.LIMITS, findingStatus: audit.FINDING_STATUS });
}

// POST /api/business-audit  body { files: [{ datasetId, role }], options, asOf }
async function runAudit(req, res) {
    const files = audit.validateAuditFiles(req.body?.files);
    const options = audit.validateAuditOptions(req.body?.options);
    const asOf = audit.validateAsOf(req.body?.asOf);

    // Every file must be one of the company's own stored, readable datasets.
    const ids = files.map(file => toObjectId(file.datasetId));
    const datasets = await collection("datasets").find({ _id: { $in: ids }, companyId: req.user.companyId },
        { projection: { originalName: 1, storageName: 1, companyId: 1, status: 1, columnMapping: 1 } }).toArray();
    const byId = new Map(datasets.map(dataset => [dataset._id.toString(), dataset]));
    const specs = files.map(file => {
        const dataset = byId.get(file.datasetId);
        if (!dataset) throw new AppError("One of the chosen files is not in your dataset library.", 404, "DATASET_NOT_FOUND");
        if (dataset.status === "invalid") {
            throw new AppError(`"${dataset.originalName}" could not be read when it was uploaded, so it cannot be audited.`, 400, "DATASET_INVALID");
        }
        const filePath = originalPath(dataset);
        if (!fs.existsSync(filePath)) throw new AppError(`The original of "${dataset.originalName}" is missing from storage.`, 404, "ORIGINAL_MISSING");
        return { path: filePath, name: dataset.originalName, role: file.role, mapping: dataset.columnMapping || {}, dataset_id: file.datasetId };
    });

    const vendors = await collection("vendors").find({ companyId: req.user.companyId },
        { projection: { _id: 0, code: 1, name: 1, status: 1, paymentTermsDays: 1 } }).toArray();

    const storageName = `auditlens_audit_${crypto.randomUUID()}.xlsx`;
    const reportPath = path.join(AUDITS_DIR, storageName);
    const startedAt = Date.now();
    let result;
    try {
        result = await runPythonScript("audit_files.py", { files: specs, vendors, options, as_of: asOf, report_path: reportPath }, { timeoutMs: 300000 });
    } catch (error) {
        await fsp.rm(reportPath, { force: true });
        if (error.code === "PYTHON_SCRIPT_ERROR") error.code = "AUDIT_FAILED";
        throw error;
    }

    const now = new Date();
    const record = {
        companyId: req.user.companyId,
        owner: req.user._id,              // field names kept from Phase 1 audits
        createdBy: req.user._id,
        createdByName: req.user.name,
        created: now,
        createdAt: now,
        auditVersion: result.audit_version,
        files: result.files.map(({ dataset_id: datasetId, ...file }) => ({ ...file, datasetId: toObjectId(datasetId) })),
        options: result.options,
        asOf: result.summary.as_of,
        summary: result.summary,
        coverage: result.coverage,
        groups: result.groups,
        findings: result.findings,
        findingsTruncated: result.findings_truncated,
        matches: result.matches,
        payments: result.payments,
        vendors: result.vendors,
        benford: result.benford,
        insights: result.insights,
        exposure: result.summary.exposure,          // used by the verified-savings review
        lines: result.summary.invoice_lines,
        reviewCounts: { open: result.findings.length, confirmed: 0, dismissed: 0, resolved: 0 },
        reportFile: { filename: `audit_report_${now.toISOString().slice(0, 10)}.xlsx`, storageName, sizeBytes: result.report_file.size },
        processing: { durationMs: Date.now() - startedAt, pythonMs: result.timing_ms }
    };
    record._id = (await audits().insertOne(record)).insertedId;
    await logActivity(req, "audit.run", { type: "audit", id: record._id, label: `${record.files.length} files` },
        { findings: record.summary.findings.total, exposure: record.exposure });
    res.status(201).json(toClient(record));
}

// GET /api/business-audit - the company's audits, newest first
async function listAudits(req, res) {
    const limit = validate.integer(req.query.limit, "Limit", { min: 1, max: 100, fallback: 30 });
    const records = await audits().find({ companyId: req.user.companyId }, { projection: LIST_PROJECTION })
        .sort({ _id: -1 }).limit(limit).toArray();
    res.json({ audits: records.map(toListItem) });
}

// GET /api/business-audit/latest - the company's most recent audit (kept from Phase 1)
async function latestAudit(req, res) {
    const record = await audits().findOne({ companyId: req.user.companyId }, { sort: { _id: -1 } });
    res.json(record ? toClient(record) : {});
}

// GET /api/business-audit/:id
async function getAudit(req, res) {
    res.json(toClient(await findOwnAudit(req)));
}

// GET /api/business-audit/:id/report - the Excel audit report
async function downloadReport(req, res) {
    const record = await findOwnAudit(req, { reportFile: 1 });
    const file = record.reportFile && path.join(AUDITS_DIR, path.basename(record.reportFile.storageName));
    if (!file || !fs.existsSync(file)) throw new AppError("This audit has no report file.", 404, "REPORT_NOT_FOUND");
    res.download(file, record.reportFile.filename);
}

// PUT /api/business-audit/:id/findings/:findingId  body { status, note }
async function reviewFinding(req, res) {
    const status = validate.oneOf(req.body?.status, audit.FINDING_STATUS, "Status");
    const note = validate.text(req.body?.note, "Note", { max: 500 });
    if (status === "dismissed" && !note) throw new AppError("Say why the finding is dismissed (e.g. 'credit note CN-114 already received').", 400, "VALIDATION_ERROR");
    const findingId = String(req.params.findingId || "");
    if (!/^F\d{4,6}$/.test(findingId)) throw new AppError("Invalid finding id.", 400, "VALIDATION_ERROR");

    const record = await findOwnAudit(req, { auditVersion: 1, findings: 1 });
    if (!record.auditVersion) throw new AppError("Findings of old (Phase 1) audits cannot be reviewed. Run a new audit.", 400, "LEGACY_AUDIT");
    const finding = (record.findings || []).find(item => item.id === findingId);
    if (!finding) throw new AppError("Finding not found.", 404, "FINDING_NOT_FOUND");

    const review = status === "open"
        ? { status: "open", note: null, reviewedBy: null, reviewedByName: null, reviewedAt: null }
        : { status, note: note || null, reviewedBy: req.user._id, reviewedByName: req.user.name, reviewedAt: new Date() };
    const set = Object.fromEntries(Object.entries(review).map(([key, value]) => [`findings.$.${key}`, value]));
    const counts = { open: 0, confirmed: 0, dismissed: 0, resolved: 0 };
    for (const item of record.findings) counts[item.id === findingId ? status : (item.status || "open")] += 1;
    set.reviewCounts = counts;
    await audits().updateOne({ _id: record._id, companyId: req.user.companyId, "findings.id": findingId }, { $set: set });

    await logActivity(req, "audit.finding", { type: "audit", id: record._id, label: `${findingId} ${finding.label}` }, { status });
    res.json({ finding: { ...finding, ...review }, reviewCounts: counts });
}

// PUT /api/business-audit/:id/review - finance managers / admins confirm verified savings (once per audit)
async function reviewSavings(req, res) {
    const { amount, evidence } = req.body || {};
    const id = toObjectId(req.params.id);
    if (!id || !Number.isFinite(amount) || amount < 0 || typeof evidence !== "string" || !evidence.trim() || evidence.length > 250) {
        throw new AppError("Enter a nonnegative correction amount and reference.", 400, "VALIDATION_ERROR");
    }
    const record = await audits().findOneAndUpdate(
        { _id: id, companyId: req.user.companyId, exposure: { $gte: amount }, review: { $exists: false } },
        { $set: { review: { amount, evidence: evidence.trim(), date: new Date(), by: req.user._id, byName: req.user.name } } },
        { returnDocument: "after", projection: { review: 1, exposure: 1 } }
    );
    if (!record) throw new AppError("The amount can't be more than the potential exposure, and each audit is reviewed once. Reload to see the latest.", 409, "REVIEW_CONFLICT");
    await logActivity(req, "audit.reviewed", { type: "audit", id, label: evidence.trim() }, { amount });
    res.json(record);
}

module.exports = { getConfig, runAudit, listAudits, latestAudit, getAudit, downloadReport, reviewFinding, reviewSavings, AUDITS_DIR };
