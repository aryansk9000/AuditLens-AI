const express = require("express");
const asyncHandler = require("../utils/asyncHandler");
const { requireAuth, requirePermission } = require("../middleware/auth.middleware");
const company = require("../controllers/company.controller");
const activity = require("../controllers/activity.controller");

// /api/company and /api/activity
const router = express.Router();
router.use(requireAuth);
router.get("/company", requirePermission("company:manage"), asyncHandler(company.getCompany));
router.put("/company", requirePermission("company:manage"), asyncHandler(company.updateCompany));
router.get("/activity", requirePermission("activity:read"), asyncHandler(activity.listActivity));
module.exports = router;
