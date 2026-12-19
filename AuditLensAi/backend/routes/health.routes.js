const express = require("express");
const mongoose = require("mongoose");
const asyncHandler = require("../utils/asyncHandler");
const { healthCheck } = require("../services/ml.services");
const { runPythonScript } = require("../services/python.service");

const router = express.Router();

// GET /api/health - is MongoDB connected and is the (temporary) FastAPI service up?
router.get("/", async (_req, res) => {
    const ml = await healthCheck();
    const mongo = mongoose.connection.readyState === 1;
    const healthy = mongo && ml.status === "healthy";
    res.status(healthy ? 200 : 503).json({
        success: healthy,
        service: "AuditLens AI Backend",
        database: mongo ? "connected" : "disconnected",
        mlService: ml.status,
        timestamp: new Date().toISOString()
    });
});

// GET /api/health/python - Phase 1 test of the Node -> Python bridge (child_process + JSON).
// The first call is slow (~10-20 s) because TensorFlow is loaded.
router.get("/python", asyncHandler(async (_req, res) => {
    const report = await runPythonScript("check_environment.py", {}, { timeoutMs: 180000 });
    res.status(report.ok ? 200 : 503).json({ success: report.ok, bridge: "child_process", ...report });
}));

module.exports = router;
