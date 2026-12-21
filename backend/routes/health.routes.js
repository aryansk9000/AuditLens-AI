const express = require("express");
const asyncHandler = require("../utils/asyncHandler");
const { runPythonScript } = require("../services/python.service");
const { isDatabaseUp } = require("../services/db.service");

const router = express.Router();

// Is Python ready? Starting Python costs ~1 s, so the answer is cached for a minute
// and parallel requests share one check.
let pythonCheck = { at: 0, ready: null, pending: null };
async function pythonReady() {
    if (pythonCheck.ready !== null && Date.now() - pythonCheck.at < 60000) return pythonCheck.ready;
    if (!pythonCheck.pending) {
        pythonCheck.pending = runPythonScript("inspect_files.py", { ping: true }, { timeoutMs: 60000 })
            .then(result => result.ok === true)
            .catch(() => false)
            .then(ready => { pythonCheck = { at: Date.now(), ready, pending: null }; return ready; });
    }
    return pythonCheck.pending;
}

// GET /api/health - is MongoDB connected and can Node start Python (child_process)?
router.get("/", async (_req, res) => {
    const [python, mongo] = await Promise.all([pythonReady(), isDatabaseUp()]);
    const healthy = mongo && python;
    res.status(healthy ? 200 : 503).json({
        success: healthy,
        service: "AuditLens AI Backend",
        database: mongo ? "connected" : "disconnected",
        python: python ? "ready" : "unavailable",
        timestamp: new Date().toISOString()
    });
});

// GET /api/health/python - full check of every Python library (slow: TensorFlow is loaded).
router.get("/python", asyncHandler(async (_req, res) => {
    const report = await runPythonScript("check_environment.py", {}, { timeoutMs: 180000 });
    res.status(report.ok ? 200 : 503).json({ success: report.ok, bridge: "child_process", ...report });
}));

module.exports = router;
