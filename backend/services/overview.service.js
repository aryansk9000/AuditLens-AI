/* ==========================================================================
   overview.service.js - the numbers behind the dashboard AND the management report (Phase 9).

   One function, buildOverview(), reads what Phases 3-8 stored and returns one summary. The dashboard
   shows it and the report prints it, so both always agree.

   Counting rules (so that nothing is counted twice):
     - data quality : the LATEST analysis of every file, not every analysis
     - audit        : findings and exposure of the LATEST business audit in the period. Two audits of the
                      same files would show the same money twice, so audits are never added up.
     - exposure     : findings a person dismissed or resolved no longer count as open exposure
     - risk         : the LATEST scored file (overall risk, otherwise invoice line risk)
     - savings      : amounts a person verified with evidence in the period, added up (one per audit)
   No model or algorithm is named here.
   ========================================================================== */
const { collection } = require("./db.service");
const audit = require("../config/audit");
const risk = require("../config/risk");
const AppError = require("../utils/AppError");

const DAY = 24 * 3600 * 1000;
const PERIODS = {
    "30d": { label: "Last 30 days", days: 30 },
    "90d": { label: "Last 90 days", days: 90 },
    "12m": { label: "Last 12 months", days: 365 },
    all: { label: "All time", days: null }
};
const DEFAULT_PERIOD = "90d";
const CHECKS = Object.fromEntries(audit.CHECKS.map(check => [check.key, check]));
const SEVERITIES = ["high", "medium", "low"];
const LISTED = { files: 50, audits: 12, lines: 25, findings: 25, vendors: 50 };

function validatePeriod(value) {
    const key = value === undefined || value === null || value === "" ? DEFAULT_PERIOD : value;
    if (typeof key !== "string" || !Object.prototype.hasOwnProperty.call(PERIODS, key)) {
        throw new AppError(`Period must be one of: ${Object.keys(PERIODS).join(", ")}.`, 400, "VALIDATION_ERROR");
    }
    return key;
}

const money = value => Math.round((Number(value) || 0) * 100) / 100;
const sum = (items, pick) => items.reduce((total, item) => total + (Number(pick(item)) || 0), 0);
const isClosed = finding => finding.status === "dismissed" || finding.status === "resolved";
const text = value => Number(value).toLocaleString("en-US");
const amount = (value, currency) => `${currency} ${Number(value).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const plural = (count, one, many = `${one}s`) => `${text(count)} ${count === 1 ? one : many}`;

/* ---------- one part per phase ---------- */

async function libraryPart(companyId, from) {
    const [row] = await collection("datasets").aggregate([
        { $match: { companyId } },
        { $group: { _id: null, files: { $sum: 1 }, rows: { $sum: { $ifNull: ["$validation.rows", 0] } },
            added: { $sum: { $cond: [from ? { $gte: ["$createdAt", from] } : true, 1, 0] } },
            invalid: { $sum: { $cond: [{ $eq: ["$status", "invalid"] }, 1, 0] } } } }
    ]).toArray();
    return { files: row?.files || 0, rows: row?.rows || 0, added: row?.added || 0, invalid: row?.invalid || 0 };
}

async function qualityPart(companyId, inPeriod) {
    const match = { companyId, "quality.before.overall_score": { $type: "number" }, ...(inPeriod ? { createdAt: inPeriod } : {}) };
    const latest = await collection("analysishistories").aggregate([
        { $match: match },
        { $sort: { createdAt: -1 } },
        { $project: { datasetId: 1, originalFilename: 1, createdAt: 1, before: "$quality.before.overall_score", after: "$quality.after.overall_score",
            grade: "$quality.before.grade", rowHealth: "$quality.before.row_health", rows: "$dataset.rows", serious: "$quality.before.metrics.high_issues" } },
        // the newest analysis per file (files analysed before Phase 3 have no dataset id: use the name)
        { $group: { _id: { $ifNull: ["$datasetId", "$originalFilename"] }, analyses: { $sum: 1 }, doc: { $first: "$$ROOT" } } },
        { $sort: { "doc.before": 1, "doc._id": -1 } }
    ]).toArray();
    if (!latest.length) return null;
    const files = latest.map(({ doc, analyses }) => ({ id: doc._id.toString(), name: doc.originalFilename, at: doc.createdAt, before: doc.before, after: doc.after ?? null,
        grade: doc.grade || null, rowHealth: doc.rowHealth ?? null, rows: doc.rows ?? null, serious: doc.serious || 0, analyses }));
    const cleaned = files.filter(file => file.after !== null);
    return {
        files: files.length, analyses: sum(files, file => file.analyses),
        averageBefore: Math.round(10 * sum(files, file => file.before) / files.length) / 10,
        averageAfter: cleaned.length ? Math.round(10 * sum(cleaned, file => file.after) / cleaned.length) / 10 : null,
        serious: sum(files, file => file.serious), list: files.slice(0, LISTED.files)
    };
}

async function auditPart(companyId, inPeriod) {
    const match = { companyId, auditVersion: { $exists: true }, ...(inPeriod ? { createdAt: inPeriod } : {}) };
    const [latest, recent, count] = await Promise.all([
        collection("businessAudits").findOne(match, { sort: { _id: -1 }, projection: { matches: 0, payments: 0, benford: 0, coverage: 0, groups: 0 } }),
        collection("businessAudits").find(match, { projection: { createdAt: 1, exposure: 1, "summary.findings": 1, review: 1, "files.name": 1 } }).sort({ _id: -1 }).limit(LISTED.audits).toArray(),
        collection("businessAudits").countDocuments(match)
    ]);
    if (!latest) return { part: null, findings: [] };
    const findings = latest.findings || [];
    const active = findings.filter(finding => !isClosed(finding));
    const byCheck = Object.entries(latest.summary.by_check || {}).map(([key, total]) => {
        const mine = findings.filter(finding => finding.check === key);
        return { key, label: CHECKS[key]?.label || key, severity: CHECKS[key]?.severity || "low", count: total, closed: mine.filter(isClosed).length,
            exposure: money(latest.summary.exposure_by_check?.[key]) };
    }).sort((a, b) => SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity) || b.count - a.count || b.exposure - a.exposure);
    const largest = active.slice().sort((a, b) => (b.exposure || 0) - (a.exposure || 0) || SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity));
    return {
        findings,
        part: {
            count, id: latest._id.toString(), at: latest.createdAt, by: latest.createdByName || null, asOf: latest.asOf || null, files: (latest.files || []).map(file => file.name),
            findings: latest.summary.findings, matchRate: latest.summary.match?.match_rate ?? null, invoiced: money(latest.summary.invoiced_total),
            review: { open: 0, confirmed: 0, dismissed: 0, resolved: 0, ...(latest.reviewCounts || {}) },
            exposure: money(latest.exposure), openExposure: money(Math.max(0, (latest.exposure || 0) - sum(findings.filter(isClosed), finding => finding.exposure))),
            openHigh: active.filter(finding => finding.severity === "high").length, byCheck,
            largest: largest.slice(0, LISTED.findings).map(item => ({ id: item.id, label: item.label, severity: item.severity, status: item.status || "open", message: item.message,
                vendor: item.vendor || null, reference: item.invoice || item.po || item.payment || null, exposure: money(item.exposure) })),
            history: recent.reverse().map(item => ({ id: item._id.toString(), at: item.createdAt, findings: item.summary?.findings?.total ?? null, exposure: money(item.exposure),
                saved: item.review ? money(item.review.amount) : null }))
        }
    };
}

async function savingsPart(companyId, inPeriod) {
    const [row] = await collection("businessAudits").aggregate([
        { $match: { companyId, "review.amount": { $type: "number" }, ...(inPeriod ? { "review.date": inPeriod } : {}) } },
        { $group: { _id: null, amount: { $sum: "$review.amount" }, audits: { $sum: 1 } } }
    ]).toArray();
    return { amount: money(row?.amount), audits: row?.audits || 0 };
}

async function riskPart(companyId, inPeriod) {
    const latest = task => collection("riskScores").findOne({ companyId, task, ...(inPeriod ? { createdAt: inPeriod } : {}) }, { sort: { _id: -1 }, projection: { newRows: 0 } });
    const [overall, vendorScore] = await Promise.all([latest("overall"), latest("vendor")]);
    const record = overall || await latest("transaction");
    const high = (record?.rows || []).filter(row => row.band === "high");
    const byVendor = new Map();
    for (const row of high) {
        const key = risk.vendorKey(row.vendor);
        if (!key) continue;
        const item = byVendor.get(key) || { key, vendor: row.vendor, lines: 0, amount: 0 };
        item.lines += 1;
        item.amount = money(item.amount + (row.amount || 0));
        byVendor.set(key, item);
    }
    const s = record?.summary;
    return {
        byVendor, vendorScore,
        part: record && {
            id: record._id.toString(), at: record.createdAt, by: record.createdByName || null, task: record.task, label: risk.TASKS[record.task].label, file: record.dataset?.name || null,
            span: s.span || null, rows: s.rows, bands: s.bands, amount: money(s.flagged_amount), expected: s.expected_irregular ?? null,
            allAgree: s.agreement?.["3"] ?? null, newKinds: s.new_kinds ?? null, engineTrainedAt: record.engine?.trainedAt || null,
            // Only the riskiest 1,000 rows are stored. With more high-risk lines than that, vendor counts are "at least".
            complete: high.length >= s.bands.high,
            vendors: [...byVendor.values()].sort((a, b) => b.lines - a.lines || b.amount - a.amount).slice(0, 10).map(({ key, ...item }) => item),
            top: high.slice(0, LISTED.lines).map(row => ({ rank: row.rank, score: row.score, vendor: row.vendor, invoice: row.invoice || null, item: row.item || null, date: row.date || null,
                amount: money(row.amount), row: row.row, reasons: (row.reasons || []).slice(0, 3).map(reason => reason.text) }))
        }
    };
}

/* Vendors that at least one check points at. Sorted by how many checks agree, then by the larger of the two amounts:
   the same invoice can be in both files, so the amounts are not added. */
async function vendorPart(companyId, { byVendor, vendorScore }, findings) {
    const registered = await collection("vendors").find({ companyId }, { projection: { name: 1, code: 1, status: 1 } }).toArray();
    const byKey = new Map(registered.map(vendor => [risk.vendorKey(vendor.name), vendor]));
    const items = new Map();
    const get = (key, name) => {
        if (!items.has(key)) {
            const known = byKey.get(key);
            items.set(key, { vendor: known?.name || name, code: known?.code || null, status: known?.status || null, highLines: 0, amount: 0, highFindings: 0, exposure: 0, risk: null, band: null });
        }
        return items.get(key);
    };
    for (const entry of byVendor.values()) Object.assign(get(entry.key, entry.vendor), { highLines: entry.lines, amount: entry.amount });
    for (const finding of findings) {
        const key = finding.vendor && !isClosed(finding) && finding.severity === "high" ? risk.vendorKey(finding.vendor) : null;
        if (!key) continue;
        const item = get(key, finding.vendor);
        item.highFindings += 1;
        item.exposure = money(item.exposure + (finding.exposure || 0));
    }
    for (const row of vendorScore?.rows || []) {
        const key = row.vendor_key || risk.vendorKey(row.vendor);
        if (key && (row.band === "high" || items.has(key))) Object.assign(get(key, row.vendor), { risk: row.score, band: row.band });
    }
    const list = [...items.values()].map(item => ({ ...item, checks: [item.highLines > 0, item.highFindings > 0, item.band === "high"].filter(Boolean).length }))
        .filter(item => item.checks > 0)
        .sort((a, b) => b.checks - a.checks || Math.max(b.amount, b.exposure) - Math.max(a.amount, a.exposure) || (b.risk || 0) - (a.risk || 0) || a.vendor.localeCompare(b.vendor));
    return { registered: registered.length, onHold: registered.filter(vendor => vendor.status !== "active").length, flagged: list.length,
        scoredAt: vendorScore?.createdAt || null, list: list.slice(0, LISTED.vendors) };
}

/* ---------- plain-English summary, most important first ---------- */

function buildMessages(o) {
    const out = [];
    const say = (level, message, href) => out.push({ level, text: message, href });
    const { audit: a, risk: r, quality: q, vendors: v, savings: s, company: { currency } } = o;
    if (a?.openHigh) say("high", `${plural(a.openHigh, "high-severity audit finding is", "high-severity audit findings are")} still open.`, `/audit.html?audit=${a.id}`);
    if (r?.bands.high) {
        say("high", `${plural(r.bands.high, "invoice line")} of ${text(r.rows)} in "${r.file}" ${r.bands.high === 1 ? "is" : "are"} high risk, together ${amount(r.amount, currency)}.`
            + (r.allAgree ? ` For ${text(r.allAgree)} of the lines all three checks agree: start there.` : ""), `/risk?score=${r.id}`);
    }
    const both = v.list.filter(item => item.checks >= 2);
    if (both.length) say("high", `${both.length === 1 ? "One vendor is" : `${text(both.length)} vendors are`} flagged by more than one check: ${both.slice(0, 3).map(item => item.vendor).join(", ")}${both.length > 3 ? " and others" : ""}.`, null);
    if (a?.openExposure) say("medium", `Potential exposure still to be reviewed: ${amount(a.openExposure, currency)}. It is not a proven loss until someone confirms it.`, `/audit.html?audit=${a.id}`);
    if (q) {
        const poor = q.list.filter(file => file.before < 80);
        if (poor.length) say("medium", `${plural(poor.length, "file scores", "files score")} below 80 for data quality. Lowest: "${poor[0].name}" (${poor[0].before.toFixed(1)}).`, null);
        else say("low", `All ${text(q.files)} analysed file(s) score 80 or more for data quality.`, null);
    }
    if (o.library.invalid) say("medium", `${plural(o.library.invalid, "file")} in the library could not be read.`, "/datasets");
    if (r?.newKinds) say("medium", `${plural(r.newKinds, "line looks", "lines look")} unusual but resemble no known problem. Most are harmless; a quick look is enough.`, `/risk?score=${r.id}`);
    if (s.amount) say("low", `Verified savings: ${amount(s.amount, currency)} from ${plural(s.audits, "reviewed audit")}.`, null);
    if (a && !a.findings.total) say("low", "The latest business audit found no problems.", `/audit.html?audit=${a.id}`);
    return out;
}

/* ---------- everything together ---------- */

async function buildOverview(companyId, periodKey, now = new Date()) {
    const { label, days } = PERIODS[periodKey];
    const from = days ? new Date(now.getTime() - days * DAY) : null;
    const inPeriod = from ? { $gte: from } : null;
    const has = async (name, filter = {}) => Boolean(await collection(name).findOne({ companyId, ...filter }, { projection: { _id: 1 } }));
    const [company, library, quality, auditResult, savings, riskResult, analysed, audited, scored, reported] = await Promise.all([
        collection("companies").findOne({ _id: companyId }), libraryPart(companyId, from), qualityPart(companyId, inPeriod), auditPart(companyId, inPeriod),
        savingsPart(companyId, inPeriod), riskPart(companyId, inPeriod),
        has("analysishistories"), has("businessAudits"), has("riskScores", { task: "overall" }), has("managementReports")
    ]);
    const overview = {
        generatedAt: now, period: { key: periodKey, label, from, to: now },
        company: { name: company?.name || "", currency: company?.currency || "INR" },
        library, quality, audit: auditResult.part, savings, risk: riskResult.part,
        vendors: await vendorPart(companyId, riskResult, auditResult.findings),
        setup: [
            { key: "upload", label: "Upload your files", done: library.files > 0, href: "/datasets" },
            { key: "analyse", label: "Check and clean a file", done: analysed, href: "/auditlens" },
            { key: "audit", label: "Run a business audit", done: audited, href: "/audit.html" },
            { key: "risk", label: "Score overall risk", done: scored, href: "/risk" },
            { key: "report", label: "Create a report", done: reported, href: "/reports" }
        ]
    };
    overview.hasData = Boolean(quality || overview.audit || overview.risk || savings.audits || overview.vendors.flagged);
    overview.messages = buildMessages(overview);
    return overview;
}

module.exports = { PERIODS, DEFAULT_PERIOD, validatePeriod, buildOverview };
