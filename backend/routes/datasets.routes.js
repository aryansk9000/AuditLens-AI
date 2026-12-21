const express = require("express");
const asyncHandler = require("../utils/asyncHandler");
const { requireAuth, requirePermission } = require("../middleware/auth.middleware");
const { datasetFile } = require("../middleware/upload.middleware");
const controller = require("../controllers/datasets.controller");

// /api/datasets/... (Phase 3: file and folder upload, dataset library)
const router = express.Router();
router.use(requireAuth);

router.get("/limits", requirePermission("datasets:read"), controller.getLimits);
router.post("/batches", requirePermission("datasets:upload"), asyncHandler(controller.createBatch));
router.post("/batches/:id/complete", requirePermission("datasets:upload"), asyncHandler(controller.completeBatch));
// The permission is checked BEFORE multer saves anything to disk.
router.post("/upload", requirePermission("datasets:upload"), datasetFile, asyncHandler(controller.uploadFile));

router.get("/", requirePermission("datasets:read"), asyncHandler(controller.listDatasets));
router.get("/:id", requirePermission("datasets:read"), asyncHandler(controller.getDataset));
router.get("/:id/download", requirePermission("datasets:read"), asyncHandler(controller.downloadOriginal));
router.post("/:id/analyze", requirePermission("analysis:run"), asyncHandler(controller.analyzeDataset));
router.put("/:id/mapping", requirePermission("analysis:run"), asyncHandler(controller.saveMapping));
router.delete("/:id", requirePermission("datasets:delete"), asyncHandler(controller.deleteDataset));

module.exports = router;
