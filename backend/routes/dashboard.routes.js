/* ==========================================================================
   dashboard.routes.js - /api/dashboard and /api/reports (Phase 9)
   ========================================================================== */
const router = require("express").Router();
const asyncHandler = require("../utils/asyncHandler");
const { requireAuth, requirePermission } = require("../middleware/auth.middleware");
const controller = require("../controllers/dashboard.controller");

router.get("/dashboard", requireAuth, requirePermission("dashboard:read"), asyncHandler(controller.getDashboard));
router.get("/reports", requireAuth, requirePermission("dashboard:read"), asyncHandler(controller.listReports));
router.post("/reports", requireAuth, requirePermission("reports:create"), asyncHandler(controller.createReport));
router.get("/reports/:id/:format", requireAuth, requirePermission("dashboard:read"), asyncHandler(controller.downloadReport));

module.exports = router;
