const fs = require("fs");
const fsp = require("fs/promises");
const path = require("path");
const crypto = require("crypto");
const { collection } = require("../services/db.service");
const AppError = require("../utils/AppError");
const { analyzeDataset, downloadCleanedDataset } = require("../services/ml.services");

const CLEANED_DIR = path.join(__dirname, "../storage/cleaned");
fs.mkdirSync(CLEANED_DIR, { recursive: true });

function safeFilename(name) {
    return String(name || "file").replace(/[^a-zA-Z0-9._-]/g, "_");
}

async function saveCleanedFile(result) {
    if (!result.cleaned_file?.filename) return null;

    const sourceFilename = result.cleaned_file.filename;
    const response = await downloadCleanedDataset(sourceFilename);
    const extension = path.extname(sourceFilename).toLowerCase() || ".bin";
    const storageName = `auditlens_${crypto.randomUUID()}${extension}`;
    const destination = path.join(CLEANED_DIR, storageName);
    const writer = fs.createWriteStream(destination);

    await new Promise((resolve, reject) => {
        response.data.pipe(writer);
        response.data.on("error", reject);
        writer.on("finish", resolve);
        writer.on("error", reject);
    });

    return { filename: sourceFilename, storageName, format: result.cleaned_file.format };
}

// Sends one file to the analysis pipeline and saves the result in the company's history.
// Used by the quick upload (POST /api/upload) and by the dataset library (POST /api/datasets/:id/analyze).
// file = { path, originalname, mimetype }; extra fields (e.g. datasetId) are stored on the history record.
async function runAnalysis(req, file, extra = {}) {
    const startedAt = Date.now();
    const result = await analyzeDataset(file);
    const savedFile = await saveCleanedFile(result);

    if (result.cleaned_file && savedFile) {
        result.cleaned_file = {
            ...result.cleaned_file,
            download_url: `/api/download/${encodeURIComponent(savedFile.storageName)}`
        };
    }

    const history = {
        companyId: req.user.companyId,  // company isolation: only this company can see the record
        user: req.user._id,             // who ran the analysis
        originalFilename: file.originalname,
        format: result.api?.input_format || path.extname(file.originalname).replace(".", ""),
        dataset: {
            originalRows: result.dataset?.original_rows,
            cleanedRows: result.dataset?.cleaned_rows,
            originalColumns: result.dataset?.original_columns,
            cleanedColumns: result.dataset?.cleaned_columns,
            changesApplied: result.dataset?.changes_applied
        },
        profile: result.profile || {},
        statistics: result.statistics || {},
        anomalies: result.anomalies || {},
        quality: result.quality || {},
        remidiation: result.remidiation || {},
        ...(savedFile ? { cleanedFile: savedFile } : {}),
        ...extra,
        processing: { status: "completed", durationMs: Date.now() - startedAt },
        createdAt: new Date(),
        updatedAt: new Date()
    };
    history._id = (await collection("analysishistories").insertOne(history)).insertedId;

    result.history = { id: history._id.toString(), createdAt: history.createdAt };
    return result;
}

// POST /api/upload - quick analysis of one file. The uploaded copy is deleted afterwards
// (use the dataset library to keep originals).
async function uploadAndAnalyze(req, res) {
    if (!req.file) throw new AppError("No dataset file was uploaded.", 400, "FILE_REQUIRED");
    try {
        res.status(200).json(await runAnalysis(req, req.file));
    } finally {
        await fsp.rm(req.file.path, { force: true }).catch(() => {});
    }
}

async function downloadHistoryFile(req, res) {
    const filename = safeFilename(req.params.filename);
    if (!/^(auditlens|anomai)_/.test(filename)) throw new AppError("Invalid cleaned dataset filename.", 400, "INVALID_FILENAME");

    const filePath = path.join(CLEANED_DIR, filename);
    const resolvedDir = path.resolve(CLEANED_DIR);
    const resolvedFile = path.resolve(filePath);
    if (!resolvedFile.startsWith(resolvedDir + path.sep)) throw new AppError("Invalid file path.", 400, "INVALID_PATH");

    // The file must belong to an analysis of the user's OWN company.
    const record = await collection("analysishistories").findOne(
        { companyId: req.user.companyId, "cleanedFile.storageName": filename },
        { projection: { "cleanedFile.filename": 1 } }
    );
    if (!record || !fs.existsSync(resolvedFile)) throw new AppError("Cleaned dataset file not found.", 404, "CLEANED_FILE_NOT_FOUND");
    res.download(resolvedFile, safeFilename(record.cleanedFile.filename || filename));
}

module.exports = { uploadAndAnalyze, downloadHistoryFile, runAnalysis };
