/* ==========================================================================
   config/uploads.js - which files can be uploaded, and how big (Phase 3)

   One list used everywhere: the upload middleware, the dataset controller,
   and (through GET /api/datasets/limits) the browser's own checks.
   Limits can be changed in backend/.env without touching code.
   ========================================================================== */

// extension -> format family shown to the user
const FORMATS = {
    ".csv": "CSV",
    ".tsv": "TSV",
    ".txt": "TXT",
    ".xlsx": "Excel",
    ".xls": "Excel",
    ".ods": "OpenDocument",
    ".json": "JSON",
    ".jsonl": "JSON Lines",
    ".ndjson": "JSON Lines",
    ".xml": "XML",
    ".parquet": "Parquet"
};

const number = (value, fallback) => {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

const LIMITS = {
    maxFileMb: number(process.env.MAX_UPLOAD_MB, 25),     // one file
    maxFiles: number(process.env.MAX_BATCH_FILES, 50),    // files in one upload (e.g. one folder)
    maxBatchMb: number(process.env.MAX_BATCH_MB, 200)     // all files of one upload together
};

const ALLOWED_EXTENSIONS = Object.keys(FORMATS);
const MB = 1024 * 1024;

module.exports = { FORMATS, ALLOWED_EXTENSIONS, LIMITS, MB };
