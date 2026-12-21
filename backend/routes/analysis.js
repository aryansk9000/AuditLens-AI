const express = require("express");
const { requireAuth, requirePermission } = require("../middleware/auth.middleware");
const asyncHandler = require("../utils/asyncHandler");
const controller = require("../controllers/analysis.controller");

const router = express.Router();

// GET /api/analytics/config - business fields + cleaning options (Phase 4)
router.get("/analytics/config", requireAuth, requirePermission("datasets:read"), controller.getConfig);

// GET /api/download/:filename - a cleaned dataset from the company's history
router.get("/download/:filename", requireAuth, requirePermission("history:read"), asyncHandler(controller.downloadHistoryFile));

// Phase 4: analyses run on stored datasets only (POST /api/datasets/:id/analyze), so the
// original is always preserved. The old quick POST /api/upload route was removed.
module.exports = router;
