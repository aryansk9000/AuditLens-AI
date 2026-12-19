const express = require("express");
const asyncHandler = require("../utils/asyncHandler");
const { requireAuth, requirePermission } = require("../middleware/auth.middleware");
const controller = require("../controllers/users.controller");

// /api/users/... (team management, company administrators only)
const router = express.Router();
router.use(requireAuth, requirePermission("users:manage"));
router.get("/", asyncHandler(controller.listUsers));
router.post("/", asyncHandler(controller.createUser));
router.patch("/:id", asyncHandler(controller.updateUser));
router.post("/:id/reset-password", asyncHandler(controller.resetPassword));
module.exports = router;
