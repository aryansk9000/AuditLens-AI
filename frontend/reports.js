/* ==========================================================================
   reports.js - management reports (/reports), Phase 9
   Creates a report (POST /api/reports) and lists the saved ones as PDF and Excel downloads.
   ========================================================================== */
(async function () {
    "use strict";

    const $ = AL.$;
    const esc = AL.escape;
    const num = AL.number;

    const user = await AL.requirePage("dashboard:read");
    if (!user) return;
    AL.mountShell();
    AL.setActive("reports");
    AL.setTitle("Overview", "Reports");
    if (!AL.can("reports:create")) $("createCard").classList.add("hidden");
    let reports = [];

    function render() {
        $("list").innerHTML = reports.length
            ? `<div class="table-wrap"><table><thead><tr>${["Report", "Period", "Quality", "Findings", "Open exposure", "High-risk lines", "Verified savings", ""].map(h => `<th>${h}</th>`).join("")}</tr></thead><tbody>
                ${reports.map(r => `<tr><td class="wrap-any"><strong>${esc(r.title)}</strong><br><small class="muted">${esc(AL.date(r.createdAt))} · ${esc(r.createdByName)}</small></td>
                    <td>${esc(r.period.label)}</td><td>${num(r.headline.quality, 1)}</td><td>${num(r.headline.findings)}</td>
                    <td class="mono">${r.headline.openExposure === null ? "—" : `${esc(r.headline.currency)} ${num(r.headline.openExposure, 2)}`}</td><td>${num(r.headline.highRisk)}</td>
                    <td class="mono">${esc(r.headline.currency)} ${num(r.headline.savings, 2)}</td>
                    <td><div class="row-actions">${[["pdf", "PDF"], ["xlsx", "Excel"]].map(([format, label]) =>
                        `<button class="btn btn-secondary btn-sm" type="button" data-id="${r.id}" data-format="${format}" title="${esc(AL.bytes(r.files[format].sizeBytes))}">${AL.icon("download", 14)} ${label}</button>`).join("")}</div></td></tr>`).join("")}</tbody></table></div>`
            : `<div class="empty">${AL.icon("info", 16)} No reports yet. Create the first one above.</div>`;
    }

    async function download(report, format) {
        const file = report.files[format];
        await AL.downloadProtected(file.url, file.filename);
    }

    $("list").onclick = async event => {
        const button = event.target.closest("[data-format]");
        if (!button) return;
        AL.setBusy(button, true);
        try { await download(reports.find(r => r.id === button.dataset.id), button.dataset.format); }
        catch (error) { if (!AL.handleAuthError(error)) AL.toast(error.message, "error"); }
        finally { AL.setBusy(button, false); }
    };

    $("reportForm").onsubmit = async event => {
        event.preventDefault();
        AL.setBusy($("create"), true);
        $("createStatus").textContent = "";
        try {
            const report = await AL.api("/api/reports", AL.json("POST", { title: $("title").value, period: $("period").value }));
            reports.unshift(report);
            render();
            $("title").value = "";
            AL.toast("The report is ready. Download it as PDF or Excel.", "success", 6000);
        } catch (error) {
            if (!AL.handleAuthError(error)) $("createStatus").textContent = error.message;
        } finally {
            AL.setBusy($("create"), false);
        }
    };

    try {
        const data = await AL.api("/api/reports");
        reports = data.reports;
        const wanted = new URLSearchParams(location.search).get("period");
        const selected = data.periods.some(item => item.key === wanted) ? wanted : data.defaultPeriod;
        $("period").innerHTML = data.periods.map(item => `<option value="${item.key}" ${item.key === selected ? "selected" : ""}>${esc(item.label)}</option>`).join("");
        $("create").disabled = false;
        render();
    } catch (error) {
        if (!AL.handleAuthError(error)) $("list").innerHTML = `<div class="empty">${esc(error.message)}</div>`;
    }
})();
