const express = require("express");
const asyncHandler = require("../utils/asyncHandler");
const { requireAuth, requirePermission } = require("../middleware/auth.middleware");
const controller = require("../controllers/vendors.controller");

// /api/vendors/...
const router = express.Router();
router.use(requireAuth);

// Vendor self-service. These two must come BEFORE "/:id", otherwise "me" would be read as an id.
router.get("/me", requirePermission("portal:vendor"), asyncHandler(controller.getOwnVendor));
router.put("/me", requirePermission("portal:vendor"), asyncHandler(controller.updateOwnVendor));

router.get("/", requirePermission("vendors:read"), asyncHandler(controller.listVendors));
router.post("/", requirePermission("vendors:write"), asyncHandler(controller.createVendor));
router.get("/:id", requirePermission("vendors:read"), asyncHandler(controller.getVendor));
router.put("/:id", requirePermission("vendors:write"), asyncHandler(controller.updateVendor));
router.delete("/:id", requirePermission("vendors:delete"), asyncHandler(controller.deleteVendor));
module.exports = router;
