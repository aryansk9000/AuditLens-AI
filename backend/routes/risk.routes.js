/* ==========================================================================
   risk.routes.js - /api/risk (Phases 6-8: risk intelligence)
   The engines are trained in the IDE; the website only scores with them.
   ========================================================================== */
const router = require("express").Router();
const asyncHandler = require("../utils/asyncHandler");
const { requireAuth, requirePermission } = require("../middleware/auth.middleware");
const controller = require("../controllers/risk.controller");

router.use(requireAuth, requirePermission("risk:use"));

router.get("/status", controller.getStatus);
router.get("/vendors", asyncHandler(controller.vendorRisk));
router.get("/scores", asyncHandler(controller.listScores));
router.post("/scores", asyncHandler(controller.scoreDataset));
router.get("/scores/:id", asyncHandler(controller.getScore));
router.get("/scores/:id/csv", asyncHandler(controller.downloadScoreCsv));

module.exports = router;
