const multer = require("multer");
const { LIMITS } = require("../config/uploads");

// Turns any error into a JSON answer: { success: false, error: "message", code: "CODE" }
module.exports = function errorMiddleware(error, req, res, _next) {
    let status = Number(error.statusCode) || 500;
    let code = typeof error.code === "string" ? error.code : "INTERNAL_ERROR";
    let message = error.message || "An unexpected server error occurred.";
    const details = error.details || undefined;

    if (error instanceof multer.MulterError) {
        status = error.code === "LIMIT_FILE_SIZE" ? 413 : 400;
        code = `UPLOAD_${error.code}`;
        message = error.code === "LIMIT_FILE_SIZE"
            ? `File is too large. Maximum allowed size is ${LIMITS.maxFileMb} MB.`
            : error.code === "LIMIT_FILE_COUNT" || error.code === "LIMIT_UNEXPECTED_FILE"
                ? "Send one file per upload request, in the field \"file\"."
                : "The uploaded file could not be processed.";
    }

    // MongoDB: a unique index refused a duplicate value.
    if (error.code === 11000) {
        status = 409;
        code = "DUPLICATE_RESOURCE";
        message = "A record with the same unique value already exists.";
    }

    // MongoDB: the document broke a collection's $jsonSchema validation rule.
    if (error.code === 121) {
        status = 400;
        code = "VALIDATION_ERROR";
        message = "The data did not pass the database validation rules.";
    }

    // Broken JSON in the request body.
    if (error.type === "entity.parse.failed") {
        status = 400;
        code = "INVALID_JSON";
        message = "The request body is not valid JSON.";
    }

    if (status >= 500) console.error(`[AuditLens AI ERROR] ${req.method} ${req.originalUrl}`, error);

    const body = { success: false, error: message, code };
    if (details !== undefined) body.detail = details;
    if (process.env.NODE_ENV !== "production" && status >= 500 && error.stack) body.stack = error.stack;

    res.status(status).json(body);
};
