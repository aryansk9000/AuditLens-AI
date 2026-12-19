const express = require("express");
const asyncHandler = require("../utils/asyncHandler");
const { requireAuth, requirePermission } = require("../middleware/auth.middleware");
const controller = require("../controllers/history.controller");

// /api/history/... (company-wide analysis history)
const router = express.Router();
router.use(requireAuth, requirePermission("history:read"));
router.get("/", asyncHandler(controller.listHistory));
router.get("/:id", asyncHandler(controller.getHistoryItem));
module.exports = router;
