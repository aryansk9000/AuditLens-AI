/* ==========================================================================
   company.controller.js - the signed-in user's company profile and overview.
   A user can only ever see or change their OWN company (req.user.companyId).
   ========================================================================== */
const validate = require("../utils/validate");
const AppError = require("../utils/AppError");
const { collection } = require("../services/db.service");
const { logActivity } = require("../services/activity.service");

// Counts things in this company, e.g. { admin: 1, analyst: 2 }.
async function countBy(name, companyId, field) {
    const rows = await collection(name).aggregate([
        { $match: { companyId } },
        { $group: { _id: `$${field}`, count: { $sum: 1 } } }
    ]).toArray();
    return Object.fromEntries(rows.map(row => [row._id ?? "unknown", row.count]));
}

// GET /api/company
async function getCompany(req, res) {
    const companyId = req.user.companyId;
    const [company, usersByRole, usersByStatus, vendorsByStatus, analyses, audits, datasets] = await Promise.all([
        collection("companies").findOne({ _id: companyId }),
        countBy("users", companyId, "role"),
        countBy("users", companyId, "status"),
        countBy("vendors", companyId, "status"),
        collection("analysishistories").countDocuments({ companyId }),
        collection("businessAudits").countDocuments({ companyId }),
        collection("datasets").countDocuments({ companyId })
    ]);
    if (!company) throw new AppError("Company not found.", 404, "COMPANY_NOT_FOUND");

    res.json({
        success: true,
        company: {
            id: company._id.toString(),
            name: company.name,
            industry: company.industry || "",
            country: company.country || "",
            currency: company.currency || "INR",
            createdAt: company.createdAt
        },
        stats: { usersByRole, usersByStatus, vendorsByStatus, analyses, audits, datasets }
    });
}

// PUT /api/company
async function updateCompany(req, res) {
    const update = {
        name: validate.text(req.body.name, "Company name", { min: 2, max: 120, required: true }),
        industry: validate.text(req.body.industry, "Industry", { max: 80 }),
        country: validate.text(req.body.country, "Country", { max: 80 }),
        currency: String(req.body.currency || "INR").trim().toUpperCase()
    };
    if (!/^[A-Z]{3}$/.test(update.currency)) {
        throw new AppError("Currency must be a 3-letter code such as INR, USD or EUR.", 400, "VALIDATION_ERROR");
    }

    const before = await collection("companies").findOne({ _id: req.user.companyId });
    const changed = Object.keys(update).filter(key => (before[key] || "") !== update[key]);
    await collection("companies").updateOne({ _id: req.user.companyId }, { $set: { ...update, updatedAt: new Date() } });
    if (changed.length) {
        await logActivity(req, "company.updated", { type: "company", id: req.user.companyId, label: update.name }, { changed });
    }
    return getCompany(req, res);
}

module.exports = { getCompany, updateCompany };
