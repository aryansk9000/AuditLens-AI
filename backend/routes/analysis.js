const express = require("express");
const { requireAuth, requirePermission } = require("../middleware/auth.middleware");
const upload = require("../middleware/upload.middleware");
const asyncHandler = require("../utils/asyncHandler");
const controller = require("../controllers/analysis.controller");

const router = express.Router();

// POST /api/upload - analyse one dataset (permission is checked BEFORE the file is saved)
router.post("/upload", requireAuth, requirePermission("analysis:run"), upload.single("dataset"), asyncHandler(controller.uploadAndAnalyze));

// GET /api/download/:filename - a cleaned dataset from the company's history
router.get("/download/:filename", requireAuth, requirePermission("history:read"), asyncHandler(controller.downloadHistoryFile));

module.exports = router;
