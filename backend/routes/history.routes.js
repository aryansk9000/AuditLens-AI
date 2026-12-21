const express = require("express");
const asyncHandler = require("../utils/asyncHandler");
const { requireAuth, requirePermission } = require("../middleware/auth.middleware");
const controller = require("../controllers/history.controller");
const { downloadReport } = require("../controllers/analysis.controller");

// /api/history/... (company-wide analysis history)
const router = express.Router();
router.use(requireAuth, requirePermission("history:read"));
router.get("/", asyncHandler(controller.listHistory));
router.get("/:id", asyncHandler(controller.getHistoryItem));
router.get("/:id/report", asyncHandler(downloadReport));     // Phase 4 Excel quality report
module.exports = router;
