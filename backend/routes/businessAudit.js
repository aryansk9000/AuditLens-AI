/* ==========================================================================
   businessAudit.js - /api/business-audit (Phase 5: cross-file business audit)
   The work is done in controllers/audit.controller.js; Python runs through
   services/python.service.js like every other analysis.
   ========================================================================== */
const router = require("express").Router();
const asyncHandler = require("../utils/asyncHandler");
const { requireAuth, requirePermission } = require("../middleware/auth.middleware");
const controller = require("../controllers/audit.controller");

router.use(requireAuth);

router.get("/config", requirePermission("audit:run"), controller.getConfig);
router.get("/", requirePermission("audit:run"), asyncHandler(controller.listAudits));
router.post("/", requirePermission("audit:run"), asyncHandler(controller.runAudit));
router.get("/latest", requirePermission("audit:run"), asyncHandler(controller.latestAudit));
router.get("/:id", requirePermission("audit:run"), asyncHandler(controller.getAudit));
router.get("/:id/report", requirePermission("audit:run"), asyncHandler(controller.downloadReport));
router.put("/:id/findings/:findingId", requirePermission("audit:review"), asyncHandler(controller.reviewFinding));
router.put("/:id/review", requirePermission("audit:review"), asyncHandler(controller.reviewSavings));

module.exports = router;
