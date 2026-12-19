const express = require("express");
const asyncHandler = require("../utils/asyncHandler");
const { requireAuth } = require("../middleware/auth.middleware");
const controller = require("../controllers/auth.controller");

// /api/auth/...
const router = express.Router();
router.post("/register", asyncHandler(controller.register));            // new company + its first admin
router.post("/login", asyncHandler(controller.login));
router.get("/me", requireAuth, asyncHandler(controller.me));
router.post("/change-password", requireAuth, asyncHandler(controller.changePassword));
router.get("/roles", requireAuth, controller.roles);                    // role + permission matrix
module.exports = router;
