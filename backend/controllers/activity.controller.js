/* ==========================================================================
   activity.controller.js - GET /api/activity: the company's audit trail.
   ========================================================================== */
const { collection } = require("../services/db.service");

async function listActivity(req, res) {
    const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200);
    const items = await collection("activityLogs")
        .find({ companyId: req.user.companyId })
        .sort({ at: -1 })
        .limit(limit)
        .toArray();
    res.json({ success: true, activity: items });
}

module.exports = { listActivity };
