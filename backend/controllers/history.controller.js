/* ==========================================================================
   history.controller.js - the company's analysis history.
   Everyone in the same company with "history:read" sees the same list,
   and each record shows who ran it. Other companies' records are never visible.
   ========================================================================== */
const AppError = require("../utils/AppError");
const { collection, toObjectId } = require("../services/db.service");
const { toClient } = require("./analysis.controller");

// GET /api/history?limit=100
async function listHistory(req, res) {
    const limit = Math.min(Math.max(Number(req.query.limit) || 20, 1), 100);

    // An aggregation pipeline: filter -> sort -> limit -> join the user's name -> keep only list fields.
    const records = await collection("analysishistories").aggregate([
        { $match: { companyId: req.user.companyId } },
        { $sort: { createdAt: -1 } },
        { $limit: limit },
        { $lookup: { from: "users", localField: "user", foreignField: "_id", as: "author", pipeline: [{ $project: { name: 1 } }] } },
        {
            $project: {
                originalFilename: 1, format: 1, dataset: 1, cleanedFile: 1, processing: 1, createdAt: 1, datasetId: 1, analyticsVersion: 1,
                "quality.before.overall_score": 1, "quality.after.overall_score": 1, "quality.before.grade": 1, "quality.after.grade": 1,
                "mapping.document_type.label": 1, "cleaning.changes_total": 1, "cleaning.rows_removed": 1,
                createdByName: { $ifNull: [{ $first: "$author.name" }, "Former member"] }
            }
        }
    ]).toArray();

    res.json({ success: true, count: records.length, history: records });
}

// GET /api/history/:id
async function getHistoryItem(req, res) {
    const id = toObjectId(req.params.id);
    if (!id) throw new AppError("Invalid history ID.", 400, "INVALID_HISTORY_ID");

    const record = await collection("analysishistories").findOne({ _id: id, companyId: req.user.companyId });
    if (!record) throw new AppError("Analysis history record not found.", 404, "HISTORY_NOT_FOUND");

    const author = record.user ? await collection("users").findOne({ _id: record.user }, { projection: { name: 1 } }) : null;
    res.json({ success: true, history: toClient(record, author ? author.name : "Former member") });
}

module.exports = { listHistory, getHistoryItem };
