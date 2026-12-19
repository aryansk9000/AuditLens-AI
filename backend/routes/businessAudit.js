/* ==========================================================================
   businessAudit.js - /api/business-audit
   Runs mlservices/business_audit.py through child_process and stores the
   result in the businessAudits collection, scoped to the user's company.
   ========================================================================== */
const router = require("express").Router();
const path = require("node:path");
const fs = require("node:fs");
const { execFile } = require("node:child_process");
const { requireAuth, requirePermission } = require("../middleware/auth.middleware");
const { collection, toObjectId } = require("../services/db.service");
const { logActivity } = require("../services/activity.service");

const folder = path.resolve(__dirname, "../../mlservices");
const localPython = path.join(folder, "venv", "Scripts", "python.exe");
const python = process.env.AUDIT_PYTHON || (fs.existsSync(localPython) ? localPython : "python3");
const audits = () => collection("businessAudits");

router.use(requireAuth);

// POST /api/business-audit - run a new audit
router.post("/", requirePermission("audit:run"), async (req, res) => {
    const files = req.body?.files;
    if (!files || typeof files !== "object" || Array.isArray(files) ||
        Object.entries(files).some(([name, value]) =>
            !/^(orders|invoices|history|sales|inventory)\.csv$/.test(name) || typeof value !== "string")) {
        return res.status(400).json({ detail: "Check CSV names and contents." });
    }
    const result = await new Promise((resolve, reject) => {
        const child = execFile(python, [path.join(folder, "business_audit.py")],
            { timeout: 30000, windowsHide: true, maxBuffer: 4000000 }, (error, stdout) => {
                if (error) return reject(error);
                try { resolve(JSON.parse(stdout)); } catch (err) { reject(err); }
            });
        child.stdin.on("error", reject);
        child.stdin.end(JSON.stringify(files));
    });
    if (result.error) return res.status(400).json({ detail: result.error });

    const record = {
        companyId: req.user.companyId,
        owner: req.user._id,
        createdBy: req.user._id,
        createdByName: req.user.name,
        created: new Date(),
        ...result
    };
    record._id = (await audits().insertOne(record)).insertedId;
    await logActivity(req, "audit.run", { type: "audit", id: record._id, label: `${result.lines} invoice lines` }, { findings: result.findings.length });
    res.json(record);
});

// GET /api/business-audit/latest - the company's most recent audit
router.get("/latest", requirePermission("audit:run"), async (req, res) => {
    const record = await audits().findOne({ companyId: req.user.companyId }, { sort: { _id: -1 } });
    res.json(record || {});
});

// PUT /api/business-audit/:id/review - finance managers / admins confirm verified savings
router.put("/:id/review", requirePermission("audit:review"), async (req, res) => {
    const { amount, evidence } = req.body || {};
    const id = toObjectId(req.params.id);
    if (!id || !Number.isFinite(amount) || amount < 0 || typeof evidence !== "string" || !evidence.trim() || evidence.length > 250) {
        return res.status(400).json({ detail: "Enter a nonnegative correction amount and reference." });
    }
    const record = await audits().findOneAndUpdate(
        { _id: id, companyId: req.user.companyId, exposure: { $gte: amount }, review: { $exists: false } },
        { $set: { review: { amount, evidence: evidence.trim(), date: new Date(), by: req.user._id, byName: req.user.name } } },
        { returnDocument: "after" }
    );
    if (!record) return res.status(409).json({ detail: "Check the amount or reload the reviewed audit." });
    await logActivity(req, "audit.reviewed", { type: "audit", id, label: evidence.trim() }, { amount });
    res.json(record);
});

module.exports = router;
