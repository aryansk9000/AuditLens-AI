/* ==========================================================================
   datasets.controller.js - the dataset library (Phase 3: file and folder upload)

   How an upload works:
     1. The browser checks the files itself (format, size, empty, duplicates).
     2. POST /api/datasets/batches      creates an "upload batch" (one per action:
                                        a single file, several files or a folder).
     3. POST /api/datasets/upload       is called ONCE PER FILE, so every file has
                                        its own real progress bar and one bad file
                                        never cancels the others.
        For each file the server:
          a. computes its SHA-256 fingerprint and skips exact duplicates,
          b. moves it, unchanged and read-only, to storage/originals/<company>/,
          c. asks Python (child_process + JSON) to validate it and build a preview,
          d. saves one "datasets" document.
     4. POST /api/datasets/batches/:id/complete  closes the batch and logs it.

   Company isolation: every query includes { companyId: req.user.companyId }.
   ========================================================================== */
const fs = require("fs");
const fsp = require("fs/promises");
const path = require("path");
const crypto = require("crypto");
const { pipeline } = require("stream/promises");

const AppError = require("../utils/AppError");
const validate = require("../utils/validate");
const { collection, toObjectId, ObjectId } = require("../services/db.service");
const { logActivity } = require("../services/activity.service");
const { runPythonScript } = require("../services/python.service");
const { runAnalysis, toClient } = require("./analysis.controller");
const { validateCleaningOptions, validateMapping } = require("../config/analytics");
const { FORMATS, LIMITS, MB } = require("../config/uploads");
const { DATASET_STATUS } = require("../db/setup");

const ORIGINALS_DIR = path.resolve(__dirname, "../storage/originals");
fs.mkdirSync(ORIGINALS_DIR, { recursive: true });

/* ---------------------------------------------------------------- helpers */

// "Q1 Data\\..\\orders.csv" -> "Q1 Data/orders.csv": no "..", no drive letters, no control characters.
function cleanRelativePath(value, fallback) {
    const parts = String(value || fallback || "")
        .replace(/[\u0000-\u001f\u007f]/g, "")
        .replace(/\\/g, "/")
        .split("/")
        .map(part => part.trim())
        .filter(part => part && part !== "." && part !== ".." && !/^[a-zA-Z]:$/.test(part))
        .map(part => part.slice(0, 150));
    return parts.join("/").slice(-500) || "file";
}

// SHA-256 = a fingerprint of the file's bytes. Same bytes -> same fingerprint.
async function sha256Of(filePath) {
    const hash = crypto.createHash("sha256");
    await pipeline(fs.createReadStream(filePath), hash);
    return hash.digest("hex");
}

function originalPath(dataset) {
    const filePath = path.resolve(ORIGINALS_DIR, dataset.companyId.toString(), dataset.storageName);
    if (!filePath.startsWith(ORIGINALS_DIR + path.sep)) throw new AppError("Invalid storage path.", 400, "INVALID_PATH");
    return filePath;
}

async function moveFile(from, to) {
    await fsp.mkdir(path.dirname(to), { recursive: true });
    try {
        await fsp.rename(from, to);
    } catch (error) {
        if (error.code !== "EXDEV") throw error;     // different drive: copy, then delete the temp file
        await fsp.copyFile(from, to);
        await fsp.rm(from, { force: true });
    }
    await fsp.chmod(to, 0o444).catch(() => {});      // read-only: originals are never edited
}

async function removeOriginal(filePath) {
    await fsp.chmod(filePath, 0o666).catch(() => {});
    await fsp.rm(filePath, { force: true });
}

async function findOwnDataset(req) {
    const id = toObjectId(req.params.id);
    const dataset = id && await collection("datasets").findOne({ _id: id, companyId: req.user.companyId });
    if (!dataset) throw new AppError("Dataset not found.", 404, "DATASET_NOT_FOUND");
    return dataset;
}

const folderOf = relativePath => relativePath.includes("/") ? relativePath.slice(0, relativePath.lastIndexOf("/")) : "";

function issueCounts(issues = []) {
    return issues.reduce((counts, issue) => ({ ...counts, [issue.level]: (counts[issue.level] || 0) + 1 }), { error: 0, warning: 0, info: 0 });
}

function toSummary(dataset) {
    const validation = dataset.validation || {};
    const issues = validation.issues || [];
    return {
        id: dataset._id.toString(),
        batchId: dataset.batchId.toString(),
        originalName: dataset.originalName,
        relativePath: dataset.relativePath,
        folder: folderOf(dataset.relativePath || ""),
        extension: dataset.extension,
        format: dataset.format,
        sizeBytes: dataset.sizeBytes,
        sha256: dataset.sha256,
        status: dataset.status,
        rows: validation.rows ?? null,
        columns: validation.columns ?? null,
        issueCounts: issueCounts(issues),
        mainIssue: (issues.find(issue => issue.level === "error") || issues.find(issue => issue.level === "warning") || {}).message || null,
        uploadedByName: dataset.uploadedByName,
        createdAt: dataset.createdAt,
        lastAnalysis: dataset.lastAnalysis ? {
            historyId: dataset.lastAnalysis.historyId.toString(),
            at: dataset.lastAnalysis.at,
            reliability: dataset.lastAnalysis.reliability ?? null,
            grade: dataset.lastAnalysis.grade ?? null,
            documentType: dataset.lastAnalysis.documentType ?? null
        } : null
    };
}

function toDetail(dataset) {
    const validation = dataset.validation || {};
    return {
        ...toSummary(dataset),
        validation: {
            encoding: validation.encoding || null,
            delimiter: validation.delimiter || null,
            sheet: validation.sheet || null,
            sheets: validation.sheets || null,
            missingCells: validation.missingCells ?? 0,
            missingPct: validation.missingPct ?? 0,
            duplicateRows: validation.duplicateRows ?? 0,
            emptyRows: validation.emptyRows ?? 0,
            issues: validation.issues || [],
            readMs: validation.readMs ?? null,
            checkedAt: validation.checkedAt || null
        },
        schema: dataset.schema || [],
        preview: dataset.preview || { columns: [], rows: [] },
        columnMapping: dataset.columnMapping || {}
    };
}

function toBatch(batch) {
    return {
        id: batch._id.toString(),
        source: batch.source,
        label: batch.label,
        fileCount: batch.fileCount,
        totalBytes: batch.totalBytes,
        received: batch.received || 0,
        counts: batch.counts,
        status: batch.status,
        createdByName: batch.createdByName,
        createdAt: batch.createdAt,
        completedAt: batch.completedAt || null
    };
}

/* ---------------------------------------------------------------- routes */

// GET /api/datasets/limits - the browser uses the same rules as the server
function getLimits(_req, res) {
    res.json({ formats: FORMATS, ...LIMITS });
}

// POST /api/datasets/batches  { source: "single"|"files"|"folder", label, fileCount, totalBytes }
async function createBatch(req, res) {
    const source = validate.oneOf(req.body.source, ["single", "files", "folder"], "Upload type");
    const fileCount = validate.integer(req.body.fileCount, "Number of files", { min: 1, max: LIMITS.maxFiles });
    if (fileCount === null) throw new AppError("Number of files is required.", 400, "VALIDATION_ERROR");
    const totalBytes = validate.integer(req.body.totalBytes, "Total size", { min: 0, max: Number.MAX_SAFE_INTEGER, fallback: 0 });
    if (totalBytes > LIMITS.maxBatchMb * MB) {
        throw new AppError(`These files add up to ${(totalBytes / MB).toFixed(1)} MB. One upload can be at most ${LIMITS.maxBatchMb} MB.`, 413, "BATCH_TOO_LARGE");
    }
    const label = validate.text(req.body.label, "Label", { max: 200 })
        || (source === "folder" ? "Folder upload" : fileCount === 1 ? "Single file" : `${fileCount} files`);

    const batch = {
        companyId: req.user.companyId,
        source,
        label,
        fileCount,
        totalBytes,
        received: 0,
        counts: { valid: 0, warning: 0, invalid: 0, unchecked: 0, duplicate: 0, rejected: 0 },
        status: "uploading",
        createdBy: req.user._id,
        createdByName: req.user.name,
        createdAt: new Date()
    };
    batch._id = (await collection("uploadBatches").insertOne(batch)).insertedId;
    res.status(201).json({ batch: toBatch(batch) });
}

// POST /api/datasets/upload  (multipart: batchId, relativePath, file)
async function uploadFile(req, res) {
    if (!req.file) throw new AppError("Choose a file to upload.", 400, "FILE_REQUIRED");
    const tempPath = req.file.path;
    try {
        const batchId = toObjectId(req.body.batchId);
        if (!batchId) throw new AppError("batchId is missing. Start the upload again.", 400, "BATCH_REQUIRED");

        // Count this file in the batch atomically, so a batch can never receive more files than announced.
        const batch = await collection("uploadBatches").findOneAndUpdate(
            { _id: batchId, companyId: req.user.companyId, status: "uploading", $expr: { $lt: ["$received", "$fileCount"] } },
            { $inc: { received: 1 } },
            { returnDocument: "after" }
        );
        if (!batch) {
            const exists = await collection("uploadBatches").findOne({ _id: batchId, companyId: req.user.companyId });
            if (!exists) throw new AppError("Upload batch not found.", 404, "BATCH_NOT_FOUND");
            throw new AppError("This upload is already complete. Start a new upload for more files.", 409, "BATCH_CLOSED");
        }
        if (req.file.size === 0) {
            await collection("uploadBatches").updateOne({ _id: batchId }, { $inc: { "counts.rejected": 1 } });
            throw new AppError(`"${req.file.originalname}" is empty (0 bytes).`, 400, "EMPTY_FILE");
        }

        const extension = path.extname(req.file.originalname).toLowerCase();
        let relativePath = cleanRelativePath(req.body.relativePath, req.file.originalname);
        if (path.posix.extname(relativePath).toLowerCase() !== extension) relativePath = cleanRelativePath(req.file.originalname);
        const originalName = path.posix.basename(relativePath);
        const sha256 = await sha256Of(tempPath);

        const duplicateOf = async () => {
            await collection("uploadBatches").updateOne({ _id: batchId }, { $inc: { "counts.duplicate": 1 } });
            const existing = await collection("datasets").findOne(
                { companyId: req.user.companyId, sha256 },
                { projection: { originalName: 1, relativePath: 1, createdAt: 1, uploadedByName: 1 } }
            );
            return {
                status: "duplicate",
                originalName,
                relativePath,
                duplicateOf: existing && {
                    id: existing._id.toString(),
                    originalName: existing.originalName,
                    relativePath: existing.relativePath,
                    uploadedByName: existing.uploadedByName,
                    createdAt: existing.createdAt
                }
            };
        };
        if (await collection("datasets").findOne({ companyId: req.user.companyId, sha256 }, { projection: { _id: 1 } })) {
            return res.status(200).json(await duplicateOf());
        }

        // Keep the original exactly as uploaded.
        const _id = new ObjectId();
        const dataset = {
            _id,
            companyId: req.user.companyId,
            batchId,
            originalName,
            relativePath,
            extension,
            format: FORMATS[extension],
            sizeBytes: req.file.size,
            sha256,
            storageName: `${_id}${extension}`,
            mimeType: req.file.mimetype || "application/octet-stream",
            uploadedBy: req.user._id,
            uploadedByName: req.user.name,
            createdAt: new Date(),
            lastAnalysis: null
        };
        const storedPath = originalPath(dataset);
        await moveFile(tempPath, storedPath);

        // Validate with Python (child_process, JSON in / JSON out).
        let report = null;
        let failure = null;
        try {
            const output = await runPythonScript("inspect_files.py", { files: [{ path: storedPath, name: originalName }] }, { timeoutMs: 180000 });
            report = output.results && output.results[0];
        } catch (error) {
            failure = error.message;
        }
        dataset.status = report ? report.status : "unchecked";
        dataset.validation = report ? {
            rows: report.rows,
            columns: report.columns,
            encoding: report.encoding,
            delimiter: report.delimiter,
            sheet: report.sheet,
            sheets: report.sheets,
            missingCells: report.missing_cells,
            missingPct: report.missing_pct,
            duplicateRows: report.duplicate_rows,
            emptyRows: report.empty_rows,
            issues: report.issues,
            readMs: report.read_ms,
            checkedAt: new Date()
        } : {
            issues: [{ level: "warning", code: "NOT_CHECKED", message: `The file was saved, but validation could not run: ${failure}` }],
            checkedAt: new Date()
        };
        dataset.schema = report ? report.schema : [];
        dataset.preview = report ? report.preview : { columns: [], rows: [] };

        try {
            await collection("datasets").insertOne(dataset);
        } catch (error) {
            await removeOriginal(storedPath);
            if (error.code === 11000) return res.status(200).json(await duplicateOf());   // the same file arrived twice at once
            throw error;
        }
        await collection("uploadBatches").updateOne({ _id: batchId }, { $inc: { [`counts.${dataset.status}`]: 1 } });
        res.status(201).json({ status: dataset.status, dataset: toDetail(dataset) });
    } finally {
        await fsp.rm(tempPath, { force: true }).catch(() => {});   // already moved on success; cleans up on failure
    }
}

// POST /api/datasets/batches/:id/complete  { rejected: number of files the browser could not send }
async function completeBatch(req, res) {
    const id = toObjectId(req.params.id);
    const batch = id && await collection("uploadBatches").findOne({ _id: id, companyId: req.user.companyId });
    if (!batch) throw new AppError("Upload batch not found.", 404, "BATCH_NOT_FOUND");

    if (batch.status === "uploading") {
        // Files the browser refused before sending (wrong format, too big, empty) plus files the server refused.
        const rejected = validate.integer(req.body.rejected, "Rejected files", { min: 0, max: 100000, fallback: 0 });
        const updated = await collection("uploadBatches").findOneAndUpdate(
            { _id: id, status: "uploading" },
            { $set: { status: "completed", completedAt: new Date() }, $inc: { "counts.rejected": rejected } },
            { returnDocument: "after" }
        );
        if (updated) {
            Object.assign(batch, updated);
            await logActivity(req, "datasets.uploaded", { type: "batch", id, label: batch.label }, {
                source: batch.source,
                files: batch.fileCount,
                stored: batch.counts.valid + batch.counts.warning + batch.counts.invalid + batch.counts.unchecked,
                duplicates: batch.counts.duplicate,
                rejected: batch.counts.rejected
            });
        }
    }
    const datasets = await collection("datasets")
        .find({ companyId: req.user.companyId, batchId: id }, { projection: { schema: 0, preview: 0 } })
        .sort({ relativePath: 1 }).toArray();
    res.json({ batch: toBatch(batch), datasets: datasets.map(toSummary) });
}

// GET /api/datasets?search=&status=&format=&batchId=&limit=
async function listDatasets(req, res) {
    const filter = { companyId: req.user.companyId };
    const search = validate.text(req.query.search, "Search", { max: 100 });
    if (search) {
        const pattern = new RegExp(validate.escapeRegex(search), "i");
        filter.$or = [{ originalName: pattern }, { relativePath: pattern }];
    }
    if (req.query.status) filter.status = validate.oneOf(req.query.status, DATASET_STATUS, "Status");
    if (req.query.format) filter.format = validate.oneOf(req.query.format, [...new Set(Object.values(FORMATS))], "Format");
    if (req.query.batchId) {
        const batchId = toObjectId(req.query.batchId);
        if (!batchId) throw new AppError("Invalid batch id.", 400, "VALIDATION_ERROR");
        filter.batchId = batchId;
    }
    const limit = validate.integer(req.query.limit, "Limit", { min: 1, max: 500, fallback: 200 });

    const [datasets, totals, batches] = await Promise.all([
        collection("datasets").find(filter, { projection: { schema: 0, preview: 0 } }).sort({ createdAt: -1 }).limit(limit).toArray(),
        collection("datasets").aggregate([
            { $match: { companyId: req.user.companyId } },
            {
                $facet: {
                    all: [{ $group: { _id: null, count: { $sum: 1 }, bytes: { $sum: "$sizeBytes" }, rows: { $sum: { $ifNull: ["$validation.rows", 0] } } } }],
                    byStatus: [{ $group: { _id: "$status", count: { $sum: 1 } } }],
                    byFormat: [{ $group: { _id: "$format", count: { $sum: 1 } } }]
                }
            }
        ]).toArray(),
        collection("uploadBatches").find({ companyId: req.user.companyId }).sort({ createdAt: -1 }).limit(10).toArray()
    ]);

    const facets = totals[0] || { all: [], byStatus: [], byFormat: [] };
    const toMap = list => Object.fromEntries(list.map(item => [item._id, item.count]));
    res.json({
        datasets: datasets.map(toSummary),
        count: datasets.length,
        summary: {
            total: facets.all[0]?.count || 0,
            totalBytes: facets.all[0]?.bytes || 0,
            totalRows: facets.all[0]?.rows || 0,
            byStatus: { valid: 0, warning: 0, invalid: 0, unchecked: 0, ...toMap(facets.byStatus) },
            byFormat: toMap(facets.byFormat)
        },
        batches: batches.map(toBatch)
    });
}

// GET /api/datasets/:id - full details: validation report, column schema, preview rows
async function getDataset(req, res) {
    res.json({ dataset: toDetail(await findOwnDataset(req)) });
}

// GET /api/datasets/:id/download - the original file, byte for byte
async function downloadOriginal(req, res) {
    const dataset = await findOwnDataset(req);
    const filePath = originalPath(dataset);
    if (!fs.existsSync(filePath)) throw new AppError("The original file is missing from storage.", 404, "ORIGINAL_MISSING");
    res.download(filePath, dataset.originalName);
}

// POST /api/datasets/:id/analyze - Phase 4 analytics + cleaning of a stored original
// body: { options: { cleaning options } }   (the saved column mapping is used automatically)
async function analyzeDataset(req, res) {
    const dataset = await findOwnDataset(req);
    if (dataset.status === "invalid") {
        throw new AppError("This file could not be read, so it cannot be analysed. Fix the problem shown in its report and upload it again.", 400, "DATASET_INVALID");
    }
    const options = validateCleaningOptions(req.body?.options);
    const filePath = originalPath(dataset);
    if (!fs.existsSync(filePath)) throw new AppError("The original file is missing from storage.", 404, "ORIGINAL_MISSING");

    const record = await runAnalysis(req, { path: filePath, originalname: dataset.originalName },
        { datasetId: dataset._id, options, mapping: dataset.columnMapping || {} });
    const after = record.quality.after;
    await collection("datasets").updateOne({ _id: dataset._id }, {
        $set: {
            lastAnalysis: {
                historyId: record._id, at: record.createdAt, by: req.user._id,
                reliability: after.overall_score, grade: after.grade,
                documentType: record.mapping.document_type.label
            }
        }
    });
    await logActivity(req, "dataset.analyzed", { type: "dataset", id: dataset._id, label: dataset.originalName },
        { score: after.overall_score, grade: after.grade, changes: record.cleaning.changes_total });
    res.json({ history: toClient(record, req.user.name) });
}

// PUT /api/datasets/:id/mapping - save which business field each column means (Phase 4)
// body: { mapping: { "Inv No.": "invoice_number", "Notes": null } }  - only the columns a user chose
async function saveMapping(req, res) {
    const dataset = await findOwnDataset(req);
    const columns = (dataset.schema || []).map(column => column.name);
    const mapping = validateMapping(req.body?.mapping, columns);
    await collection("datasets").updateOne({ _id: dataset._id }, {
        $set: { columnMapping: mapping, mappingUpdatedAt: new Date(), mappingUpdatedBy: req.user._id }
    });
    await logActivity(req, "dataset.mapping", { type: "dataset", id: dataset._id, label: dataset.originalName },
        { columns: Object.keys(mapping).length });
    res.json({ mapping });
}

// DELETE /api/datasets/:id - admin only; removes the stored original too
async function deleteDataset(req, res) {
    const dataset = await findOwnDataset(req);
    await collection("datasets").deleteOne({ _id: dataset._id, companyId: req.user.companyId });
    await removeOriginal(originalPath(dataset));
    await logActivity(req, "dataset.deleted", { type: "dataset", id: dataset._id, label: dataset.originalName }, { sizeBytes: dataset.sizeBytes });
    res.json({ deleted: true });
}

module.exports = {
    getLimits, createBatch, uploadFile, completeBatch,
    listDatasets, getDataset, downloadOriginal, analyzeDataset, saveMapping, deleteDataset,
    originalPath,      // used by the Phase 5 business audit
    cleanRelativePath  // exported for tests
};
