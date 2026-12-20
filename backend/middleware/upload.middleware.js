/* ==========================================================================
   upload.middleware.js - receives uploaded files with multer

   Files first land in backend/uploads (a temporary folder). The controller
   then either moves them into permanent storage (dataset library) or deletes
   them after the analysis (quick single-file analysis).

   - default export        : upload.single("dataset") for POST /api/upload
   - datasetFile           : one file per request for POST /api/datasets/upload
   ========================================================================== */
const multer = require("multer");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const AppError = require("../utils/AppError");
const { ALLOWED_EXTENSIONS, LIMITS, MB } = require("../config/uploads");

const uploadDirectory = path.join(__dirname, "../uploads");
fs.mkdirSync(uploadDirectory, { recursive: true });

const storage = multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, uploadDirectory),
    // A random temporary name: the user's file name is never used as a path on disk.
    filename: (_req, file, cb) => {
        const extension = path.extname(file.originalname).toLowerCase();
        cb(null, `${Date.now()}-${crypto.randomUUID()}${extension}`);
    }
});

const fileFilter = (_req, file, cb) => {
    // Browsers send file names as UTF-8 but multer reads them as latin1: fix names like "Café.csv".
    file.originalname = Buffer.from(file.originalname, "latin1").toString("utf8");
    const extension = path.extname(file.originalname).toLowerCase();
    if (!ALLOWED_EXTENSIONS.includes(extension)) {
        return cb(new AppError(
            `"${extension || file.originalname}" files are not supported. Supported formats: ${ALLOWED_EXTENSIONS.join(", ")}.`,
            415,
            "UNSUPPORTED_FILE_FORMAT"
        ));
    }
    cb(null, true);
};

const options = {
    storage,
    fileFilter,
    limits: { fileSize: LIMITS.maxFileMb * MB, files: 1, fields: 10, fieldSize: 4096 }
};

module.exports = multer(options);
module.exports.datasetFile = multer(options).single("file");
