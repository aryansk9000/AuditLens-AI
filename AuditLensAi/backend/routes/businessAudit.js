const router = require("express").Router();
const path = require("node:path");
const fs = require("node:fs");
const { execFile } = require("node:child_process");
const mongoose = require("mongoose");
const requireAuth = require("../middleware/auth.middleware");

const folder = path.resolve(__dirname, "../../mlservices");
const localPython = path.join(folder, "venv", "Scripts", "python.exe");
const python = process.env.AUDIT_PYTHON || (fs.existsSync(localPython) ? localPython : "python3");
const audits = () => mongoose.connection.collection("businessAudits");

router.use(requireAuth);

router.post("/", async (req, res) => {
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
    const record = { owner: req.user._id, created: new Date(), ...result };
    await audits().insertOne(record);
    res.json(record);
});

router.get("/latest", async (req, res) => {
    const record = await audits().findOne({ owner: req.user._id }, { sort: { _id: -1 } });
    res.json(record || {});
});

router.put("/:id/review", async (req, res) => {
    const { amount, evidence } = req.body || {};
    if (!mongoose.isObjectIdOrHexString(req.params.id) || !Number.isFinite(amount) ||
        amount < 0 || typeof evidence !== "string" || !evidence.trim() || evidence.length > 250) {
        return res.status(400).json({ detail: "Enter a nonnegative correction amount and reference." });
    }
    const record = await audits().findOneAndUpdate({
        _id: new mongoose.Types.ObjectId(req.params.id), owner: req.user._id,
        exposure: { $gte: amount }, review: { $exists: false }
    }, { $set: { review: { amount, evidence: evidence.trim(), date: new Date() } } },
    { returnDocument: "after", includeResultMetadata: false });
    if (!record) return res.status(409).json({ detail: "Check the amount or reload the reviewed audit." });
    res.json(record);
});

module.exports = router;

