/* ==========================================================================
   activity.service.js - the company's audit trail ("who did what, when").

   Every important change (vendor added, role changed, password reset, review
   recorded…) is written to the activityLogs collection. Logging never breaks
   the main action: if it fails, the error is only printed.
   ========================================================================== */
const { collection } = require("./db.service");

async function logActivity(req, action, target = null, details = null) {
    try {
        await collection("activityLogs").insertOne({
            companyId: req.user.companyId,
            actorId: req.user._id,
            actorName: req.user.name,
            actorRole: req.user.role,
            action,                     // e.g. "vendor.created"
            target,                     // e.g. { type: "vendor", id: ObjectId, label: "Acme Supplies" }
            details,                    // e.g. { changed: ["status"] }
            at: new Date()
        });
    } catch (error) {
        console.warn("[AuditLens AI] Could not write activity log:", error.message);
    }
}

module.exports = { logActivity };
