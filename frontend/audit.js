/* ==========================================================================
   audit.js - Business audit page (/audit.html), Phase 5

   1. Pick files from the dataset library and (optionally) say what each one is.
   2. Choose tolerances.  3. POST /api/business-audit -> Node runs
   mlservices/audit_files.py (child_process) and saves the result.
   Report tabs: Overview · Findings · Three-way match · Payments · Vendors · Benford · Files & coverage
   Reviewers (admin, finance manager) mark findings confirmed / dismissed / resolved
   and record verified savings with evidence. Every number comes from the Python audit.
   ========================================================================== */
(async function () {
    "use strict";

    const $ = AL.$;
    const esc = AL.escape;
    const num = AL.number;
    const OPTIONS_KEY = "auditlens_audit_options";
    const TABS = [["overview", "Overview"], ["findings", "Findings"], ["matching", "Three-way match"], ["payments", "Payments"],
        ["vendors", "Vendors"], ["benford", "Benford"], ["coverage", "Files & coverage"]];
    const DOC_TO_ROLE = { "Purchase orders": "purchase_order", "Goods receipts (GRN)": "goods_receipt", "Invoices": "invoice",
        "Payments": "payment", "Inventory / stock": "inventory", "Sales": "sales" };
    const STATUS_LABEL = { open: "Open", confirmed: "Confirmed", dismissed: "Dismissed", resolved: "Resolved" };
    const STATUS_CLASS = { open: "", confirmed: "high", dismissed: "blue", resolved: "low" };
    const SEV_CLASS = { high: "high", medium: "medium", low: "blue" };
    const MATCH_CLASS = { matched: "low", exception: "high", open: "medium" };
    const PAY_CLASS = { paid: "low", "part paid": "medium", unpaid: "medium", overpaid: "high" };

    // Only roles with "audit:run" may open this page (admin, analyst, finance manager).
    const user = await AL.requirePage("audit:run");
    if (!user) return;
    const canReview = AL.can("audit:review");

    AL.mountShell();
    AL.setActive("audit");
    AL.setTitle("Cross-file verification", "Business audit");
    document.querySelectorAll("[data-icon]").forEach(element => {
        const big = element.closest(".flow-step");
        element.outerHTML = big ? `<span class="${element.className}">${AL.icon(element.dataset.icon, 22)}</span>` : AL.icon(element.dataset.icon, 16);
    });

    let config = null;
    let datasets = [];
    const selected = new Map();       // dataset id -> role ("auto" or a role key)
    let current = null;               // the audit on screen
    let charts = [];

    /* ---------------- helpers ---------------- */
    const money = value => value == null ? "—" : num(value, 2);
    const badge = (text, cls = "") => `<span class="badge ${cls}">${esc(text)}</span>`;
    const empty = text => `<div class="empty">${AL.icon("check", 16)} ${esc(text)}</div>`;
    const table = (head, rows, cls = "") => `<div class="table-wrap"><table class="${cls}"><thead><tr>${head.map(h => `<th>${h}</th>`).join("")}</tr></thead><tbody>${rows.join("")}</tbody></table></div>`;
    const roleLabel = key => (config.roles.find(role => role.key === key) || {}).label || key;
    const checkSpec = key => config.checks.find(check => check.key === key) || { label: key, description: "" };
    const rowsText = rows => (rows || []).slice(0, 6).map(r => `${r.file} row ${r.row}`).join("; ") + ((rows || []).length > 6 ? ` … +${rows.length - 6}` : "");
    const docs = f => [["PO", f.po], ["GRN", f.grn], ["Invoice", f.invoice], ["Payment", f.payment], ["Item", f.item]]
        .filter(([, value]) => value).map(([label, value]) => `<small class="muted">${label}</small> <span class="mono">${esc(value)}</span>`).join("<br>") || "—";

    function kpi(icon, label, value, decimals, foot, color, suffix = "") {
        return `<div class="kpi reveal" style="--kpi-color:${color};cursor:default">
            <span class="kpi-top">${label}${AL.icon(icon, 18)}</span>
            <strong data-count="${value ?? ""}" data-dec="${decimals}" data-suffix="${suffix}">—</strong><small>${foot}</small></div>`;
    }

    function chart(canvas, settings) {
        if (!canvas) return;
        if (!AL.chartsReady()) {
            canvas.parentElement.innerHTML = '<div class="chart-empty">Charts need an internet connection<br>(Chart.js loads from a CDN).</div>';
            return;
        }
        charts.push(new Chart(canvas, settings));
    }

    function showError(error) {
        if (AL.handleAuthError(error)) return;
        $("status").textContent = error.message;
        AL.toast(error.message, "error", 8000);
    }

    /* ---------------- 1. dataset picker ---------------- */
    function renderPicks() {
        const term = $("pickSearch").value.trim().toLowerCase();
        const list = datasets.filter(item => !term || `${item.originalName} ${item.relativePath}`.toLowerCase().includes(term));
        $("pickCount").textContent = `${selected.size} selected · ${datasets.length} in library`;
        if (!datasets.length) {
            $("pickList").innerHTML = `<div class="empty">Your dataset library is empty. <a href="/datasets">Upload your purchase orders, receipts, invoices and payments</a> first.</div>`;
            return updateRunState();
        }
        $("pickList").innerHTML = list.map(item => {
            const invalid = item.status === "invalid";
            const chosen = selected.has(item.id);
            const detected = item.lastAnalysis?.documentType;
            const role = selected.get(item.id) || "auto";
            return `<div class="pick ${invalid ? "disabled" : ""} ${chosen ? "selected" : ""}" data-id="${item.id}" title="${invalid ? esc(item.mainIssue || "This file could not be read.") : ""}">
                <input type="checkbox" ${chosen ? "checked" : ""} ${invalid ? "disabled" : ""} aria-label="Use ${esc(item.originalName)}">
                <span class="file-badge">${esc(item.extension.replace(".", ""))}</span>
                <span class="pick-main"><strong>${esc(item.originalName)}</strong>
                    <small>${item.folder ? `${esc(item.folder)} · ` : ""}${num(item.rows)} rows × ${num(item.columns)} columns · ${detected ? `analysed as ${esc(detected)}` : "type detected when the audit runs"}</small></span>
                <span class="pick-side">${invalid ? badge("Unreadable", "high") : `<select class="select role-select" data-role="${item.id}" aria-label="File type">
                    <option value="auto">Auto${detected && DOC_TO_ROLE[detected] ? ` (${esc(detected)})` : ""}</option>
                    ${config.roles.map(r => `<option value="${r.key}" ${role === r.key ? "selected" : ""}>${esc(r.label)}</option>`).join("")}</select>`}</span>
            </div>`;
        }).join("") || '<div class="empty">No file matches your search.</div>';
        updateRunState();
    }

    $("pickList").addEventListener("click", event => {
        if (event.target.closest("select, a")) return;
        const row = event.target.closest(".pick");
        if (!row || row.classList.contains("disabled")) return;
        if (selected.has(row.dataset.id)) selected.delete(row.dataset.id);
        else selected.set(row.dataset.id, row.querySelector("select")?.value || "auto");
        renderPicks();
    });
    $("pickList").addEventListener("change", event => {
        const select = event.target.closest("[data-role]");
        if (!select) return;
        selected.set(select.dataset.role, select.value);
        renderPicks();
    });
    $("pickSearch").oninput = renderPicks;

    function updateRunState() {
        $("pickCount").textContent = `${selected.size} selected · ${datasets.length} in library`;
        $("run").disabled = selected.size < 2 || selected.size > (config?.limits.max_files || 12);
        const roles = [...selected.values()];
        let text = "";
        if (selected.size === 1) text = "Choose at least one more file: invoices plus orders, receipts or payments.";
        else if (selected.size > (config?.limits.max_files || 12)) text = `Choose at most ${config.limits.max_files} files.`;
        else if (roles.length && roles.every(role => role !== "auto") && !roles.includes("invoice")) text = "Include an invoice file.";
        $("status").textContent = text;
    }

    /* ---------------- 2. options ---------------- */
    function savedOptions() {
        try { return JSON.parse(localStorage.getItem(OPTIONS_KEY)) || {}; } catch (_error) { return {}; }
    }

    function renderOptions() {
        const saved = savedOptions();
        $("options").innerHTML = Object.entries(config.options).map(([key, spec]) => `
            <label class="field" title="${esc(spec.help)}"><span>${esc(spec.label)}</span>
                <input class="input" type="number" data-option="${key}" min="${spec.min}" max="${spec.max}" step="any" value="${esc(saved[key] ?? spec.default)}">
                <small class="muted">${esc(spec.help)}</small></label>`).join("");
    }

    function readOptions() {
        const options = {};
        for (const input of document.querySelectorAll("[data-option]")) {
            const spec = config.options[input.dataset.option];
            const value = Number(input.value);
            if (input.value === "" || !Number.isFinite(value) || value < spec.min || value > spec.max) {
                input.focus();
                throw new Error(`${spec.label} must be between ${spec.min} and ${spec.max}.`);
            }
            options[input.dataset.option] = value;
        }
        localStorage.setItem(OPTIONS_KEY, JSON.stringify(options));
        return options;
    }

    $("resetOptions").onclick = () => {
        localStorage.removeItem(OPTIONS_KEY);
        renderOptions();
        $("asOf").value = "";
        AL.toast("Tolerances reset to the defaults.", "success");
    };

    /* ---------------- 3. run ---------------- */
    $("run").onclick = async () => {
        const button = $("run");
        let timer = null;
        try {
            const options = readOptions();
            AL.setBusy(button, true);
            const started = Date.now();
            $("status").style.color = "var(--ink-2)";
            timer = setInterval(() => { $("status").textContent = `Python is matching your files… ${Math.round((Date.now() - started) / 1000)} s`; }, 500);
            const record = await AL.api("/api/business-audit", AL.json("POST", {
                files: [...selected].map(([datasetId, role]) => ({ datasetId, role })), options, asOf: $("asOf").value || null
            }));
            $("status").textContent = "";
            AL.toast(`Audit saved: ${record.summary.findings.total} finding(s), potential exposure ${money(record.summary.exposure)}.`, "success", 6000);
            showAudit(record);
            loadHistory();
        } catch (error) {
            $("status").style.color = "";
            showError(error);
        } finally {
            clearInterval(timer);
            AL.setBusy(button, false);
            updateRunState();
            $("status").style.color = "";
        }
    };

    /* ---------------- past audits ---------------- */
    async function loadHistory() {
        try {
            const { audits } = await AL.api("/api/business-audit");
            if (!audits.length) {
                $("history").innerHTML = empty("No audits yet. Choose files above and run your first audit.");
                return;
            }
            $("history").innerHTML = table(["Date", "By", "Files", "Findings", "Exposure", "Match rate", "Review", ""], audits.map(item => {
                const f = item.findings || {};
                const reviewed = item.reviewed ? item.reviewed.confirmed + item.reviewed.dismissed + item.reviewed.resolved : 0;
                return `<tr>
                    <td>${esc(AL.date(item.createdAt))}</td><td>${esc(item.createdByName || "—")}</td>
                    <td class="wrap">${item.legacy ? badge("Phase 1 audit") : item.files.map(file => `${esc(file.name)} <small class="muted">(${esc(file.roleLabel)})</small>`).join("<br>")}</td>
                    <td>${item.legacy ? num(f.total) : `${badge(`${f.high} high`, f.high ? "high" : "")} ${badge(`${f.medium} med`, f.medium ? "medium" : "")} ${badge(`${f.low} low`)}`}</td>
                    <td class="mono">${money(item.exposure)}</td><td>${item.matchRate == null ? "—" : `${num(item.matchRate, 1)}%`}</td>
                    <td>${item.review ? badge(`Savings ${money(item.review.amount)}`, "low") : item.legacy ? "—" : `${reviewed} of ${f.total} reviewed`}</td>
                    <td><button class="btn btn-ghost btn-sm" type="button" data-open="${item.id}">${AL.icon("eye", 15)} Open</button></td></tr>`;
            }));
        } catch (error) {
            if (!AL.handleAuthError(error)) $("history").innerHTML = `<div class="empty">${esc(error.message)}</div>`;
        }
    }

    $("history").onclick = async event => {
        const button = event.target.closest("[data-open]");
        if (!button) return;
        AL.setBusy(button, true);
        try {
            showAudit(await AL.api(`/api/business-audit/${button.dataset.open}`));
        } catch (error) {
            showError(error);
        } finally {
            AL.setBusy(button, false);
        }
    };

    /* ---------------- the report ---------------- */
    function showAudit(record) {
        current = record;
        charts.forEach(item => item.destroy());
        charts = [];
        history.replaceState(null, "", `?audit=${record.id}`);
        $("report").classList.remove("hidden");
        if (record.legacy) renderLegacy(record);
        else renderReport(record);
        AL.reveal($("report"));
        setTimeout(() => $("report").scrollIntoView({ behavior: AL.reducedMotion ? "auto" : "smooth", block: "start" }), 120);
    }

    function renderLegacy(record) {
        $("report").innerHTML = `
            <div class="result-head reveal"><div><span class="eyebrow">Phase 1 audit</span><h2>${num((record.findings || []).length)} discrepancies</h2>
                <p>Made with the old CSV audit on ${esc(AL.date(record.created))}. Run a new audit for the full Phase 5 report.</p></div></div>
            <div class="card reveal">${table(["Vendor", "Invoice", "PO", "Product", "Reason"], (record.findings || []).map(f =>
                `<tr><td>${esc(f.vendor || "—")}</td><td class="mono">${esc(f.invoice || "—")}</td><td class="mono">${esc(f.po || "—")}</td><td>${esc(f.product || "—")}</td><td class="wrap">${esc(f.reason)}</td></tr>`))}</div>`;
    }

    function renderReport(record) {
        const s = record.summary;
        const counts = record.reviewCounts || {};
        const level = s.findings.high ? "low" : s.findings.medium ? "mid" : "";
        const files = record.files.map(file => file.name).join(", ");
        $("report").innerHTML = `
            <div class="result-head reveal">
                <div><span class="eyebrow">Audit report · as of ${esc(s.as_of)}</span>
                    <h2>${num(s.findings.total)} findings · potential exposure ${money(s.exposure)}</h2>
                    <p>${num(s.files)} file(s): ${esc(files)} · by ${esc(record.createdByName || "—")}, ${esc(AL.date(record.createdAt))}</p></div>
                <div class="result-actions">
                    ${record.report_url ? `<button class="btn btn-primary" type="button" data-act="report">${AL.icon("download", 16)} Excel report</button>` : ""}
                    <button class="btn btn-secondary" type="button" data-act="csv-findings">${AL.icon("download", 16)} Findings CSV</button>
                    <button class="btn btn-secondary" type="button" data-act="csv-matches">${AL.icon("download", 16)} Match CSV</button>
                    <button class="btn btn-secondary" type="button" data-act="csv-vendors">${AL.icon("download", 16)} Vendors CSV</button>
                </div>
            </div>
            <div class="interp ${level} reveal">${AL.icon(level ? "alert" : "shield", 20)}
                <strong>${s.findings.high ? `${s.findings.high} high-severity finding(s) need attention first.` : s.findings.total ? "No high-severity findings." : "Everything matched."}</strong>
                <span>Exposure is money that MAY have been over-billed or wrongly paid. It is a lead to investigate, not a confirmed loss,
                    until a reviewer confirms it with evidence.</span></div>
            <div class="kpi-grid">
                ${kpi("flag", "Findings", s.findings.total, 0, `${s.findings.high} high · ${s.findings.medium} medium · ${s.findings.low} low`, "#d93a3a")}
                ${kpi("money", "Potential exposure", s.exposure, 2, `${Object.keys(s.exposure_by_check).length} kind(s) of over-billing`, "#e0930f")}
                ${kpi("columns", "Match rate", s.match.match_rate, 1, `${s.match.matched} of ${s.match.lines} PO lines clean`, "#1fa35f", s.match.match_rate == null ? "" : "%")}
                ${kpi("file", "Invoices", s.documents.invoices, 0, `${money(s.invoiced_total)} invoiced`, "#2e6bd9")}
                ${kpi("truck", "Vendors flagged", s.vendors.flagged, 0, `of ${s.vendors.total} · ${s.vendors.not_in_list} not in vendor list`, "#13253f")}
                ${kpi("shield", "Reviewed", (counts.confirmed || 0) + (counts.dismissed || 0) + (counts.resolved || 0), 0,
                    record.review ? `savings ${money(record.review.amount)} verified` : `of ${s.findings.total} findings`, "#126b40")}
            </div>
            ${record.findingsTruncated ? `<div class="notice reveal">${AL.icon("info", 16)} <span>Only the first ${num(record.findings.length)} findings are listed; the Excel report and the summary count all of them.</span></div>` : ""}
            <div class="card report-card reveal">
                <div class="tabs report-tabs" role="tablist">${TABS.map(([key, label], index) => `<button class="tab ${index ? "" : "active"}" type="button" role="tab" data-tab="${key}">${label}${tabCount(key, record)}</button>`).join("")}</div>
                ${TABS.map(([key], index) => `<div class="tab-panel ${index ? "hidden" : ""}" data-panel="${key}"></div>`).join("")}
            </div>`;

        $("report").querySelectorAll("[data-count]").forEach(element =>
            AL.countUp(element, element.dataset.count === "" ? null : Number(element.dataset.count), Number(element.dataset.dec), element.dataset.suffix));

        const drawn = new Set();
        const draw = key => {
            if (drawn.has(key)) return;
            drawn.add(key);
            ({ overview: drawOverview, findings: drawFindings, matching: drawMatching, payments: drawPayments,
                vendors: drawVendors, benford: drawBenford, coverage: drawCoverage })[key](panel(key), record);
        };
        $("report").querySelector(".report-tabs").onclick = event => {
            const tab = event.target.closest("[data-tab]");
            if (!tab) return;
            $("report").querySelectorAll(".report-tabs .tab").forEach(item => item.classList.toggle("active", item === tab));
            $("report").querySelectorAll(".tab-panel").forEach(item => item.classList.toggle("hidden", item.dataset.panel !== tab.dataset.tab));
            draw(tab.dataset.tab);
        };
        $("report").querySelector(".result-actions").onclick = event => {
            const action = event.target.closest("[data-act]")?.dataset.act;
            if (action) download(action, record);
        };
        draw("overview");
    }

    const panel = key => $("report").querySelector(`[data-panel="${key}"]`);

    function tabCount(key, record) {
        const count = { findings: record.findings.length, matching: record.matches.length, payments: record.payments.length, vendors: record.vendors.length }[key];
        return count ? ` <b class="tab-count">${num(count)}</b>` : "";
    }

    async function download(action, record) {
        try {
            if (action === "report") return await AL.downloadProtected(record.report_url, "audit_report.xlsx");
            const exports = {
                "csv-findings": [record.findings.map(f => ({ ...f, rows: rowsText(f.rows) })), ["id", "severity", "label", "vendor", "po", "grn", "invoice", "payment", "item", "amount", "exposure", "status", "note", "message", "rows"], "audit_findings.csv"],
                "csv-matches": [record.matches.map(m => ({ ...m, checks: m.checks.map(c => checkSpec(c).label).join("; ") })), ["po", "item", "vendor", "ordered", "received", "invoiced", "po_price", "invoice_price", "invoiced_amount", "grns", "invoices", "status", "checks"], "audit_three_way_match.csv"],
                "csv-vendors": [record.vendors, ["vendor", "in_vendor_list", "code", "status", "purchase_orders", "ordered_value", "invoices", "invoiced", "paid", "findings", "high", "medium", "low", "exposure", "deliveries", "late_deliveries", "on_time_pct", "flag_score", "flag_level"], "audit_vendors.csv"]
            }[action];
            AL.saveBlob(new Blob(["\ufeff" + AL.toCsv(exports[0], exports[1])], { type: "text/csv" }), exports[2]);
            AL.toast(`${exports[2]} downloaded (opens in Excel and Power BI).`, "success");
        } catch (error) {
            showError(error);
        }
    }

    /* ---- Overview ---- */
    function drawOverview(container, record) {
        const s = record.summary;
        const exposure = Object.entries(s.exposure_by_check).sort((a, b) => b[1] - a[1]);
        const groups = record.groups.filter(group => s.by_group[group.key]);
        container.innerHTML = `
            <div class="split report-split">
                <div><h4 class="panel-title">${AL.icon("info", 16)} What the audit found</h4>
                    <ol class="insights">${record.insights.map(note => `<li>${esc(note)}</li>`).join("")}</ol></div>
                <div>
                    <h4 class="panel-title">${AL.icon("money", 16)} Exposure by check</h4>
                    ${exposure.length ? `<div class="chart-box" style="height:${Math.max(160, 36 * exposure.length + 40)}px"><canvas id="exposureChart"></canvas></div>` : empty("No over-billing or overpayment found.")}
                    <h4 class="panel-title">${AL.icon("flag", 16)} Findings by area</h4>
                    ${groups.length ? '<div class="chart-box" style="height:220px"><canvas id="groupChart"></canvas></div>' : empty("No findings.")}
                </div>
            </div>
            <h4 class="panel-title">${AL.icon("shield", 16)} Verified savings</h4>
            <div id="savings"></div>`;
        if (exposure.length) chart(container.querySelector("#exposureChart"), {
            type: "bar",
            data: { labels: exposure.map(([key]) => checkSpec(key).label), datasets: [{ data: exposure.map(([, value]) => value), backgroundColor: AL.colors.amber, borderRadius: 6 }] },
            options: { indexAxis: "y", maintainAspectRatio: false, plugins: { legend: { display: false }, tooltip: { callbacks: { label: item => ` ${money(item.raw)}` } } } }
        });
        if (groups.length) chart(container.querySelector("#groupChart"), {
            type: "doughnut",
            data: { labels: groups.map(group => group.label), datasets: [{ data: groups.map(group => s.by_group[group.key]),
                backgroundColor: [AL.colors.red, AL.colors.amber, AL.colors.blue, AL.colors.navy, AL.colors.green, AL.colors.navyLight], borderWidth: 2 }] },
            options: { maintainAspectRatio: false, cutout: "62%", plugins: { legend: { position: "right" } } }
        });
        drawSavings(container.querySelector("#savings"), record);
    }

    function drawSavings(box, record) {
        if (record.review) {
            box.innerHTML = `<div class="review-done">${AL.icon("check", 18)} Verified savings of ${money(record.review.amount)} recorded by ${esc(record.review.byName || "a reviewer")}
                on ${esc(AL.date(record.review.date))} · evidence ${esc(record.review.evidence)}</div>`;
            return;
        }
        if (!canReview) {
            box.innerHTML = `<div class="review-done waiting">${AL.icon("info", 18)} Waiting for a finance manager or administrator to confirm what was recovered.</div>`;
            return;
        }
        box.innerHTML = `<p class="muted" style="margin-bottom:10px">After investigating, record what was actually recovered (credit notes, refunds). It can't exceed the potential exposure of ${money(record.exposure)}, and each audit is reviewed once.</p>
            <form class="review-form" id="savingsForm">
                <label class="field" style="margin:0"><span>Confirmed savings</span><input class="input" required type="number" min="0" step="0.01" max="${record.exposure}" id="savingsAmount" placeholder="0.00"></label>
                <label class="field" style="margin:0"><span>Credit note or evidence ID</span><input class="input" required maxlength="250" id="savingsEvidence" placeholder="e.g. CN-2026-0142"></label>
                <button class="btn btn-primary" type="submit"><span class="spinner"></span><span class="btn-label-idle">Record savings</span><span class="btn-label-busy">Saving…</span></button>
            </form>`;
        box.querySelector("#savingsForm").onsubmit = async event => {
            event.preventDefault();
            const amount = Number($("savingsAmount").value);
            const evidence = $("savingsEvidence").value.trim();
            if ($("savingsAmount").value === "" || !Number.isFinite(amount) || amount < 0) return AL.toast("Enter a confirmed amount of 0 or more.", "error");
            if (amount > record.exposure) return AL.toast(`Savings can't be more than the potential exposure (${money(record.exposure)}).`, "error");
            if (!evidence) return AL.toast("Enter the credit note or evidence ID.", "error");
            const button = event.target.querySelector("button");
            AL.setBusy(button, true);
            try {
                const saved = await AL.api(`/api/business-audit/${record.id}/review`, AL.json("PUT", { amount, evidence }));
                record.review = saved.review;
                drawSavings(box, record);
                loadHistory();
                AL.toast("Verified savings recorded.", "success");
            } catch (error) {
                showError(error);
            } finally {
                AL.setBusy(button, false);
            }
        };
    }

    /* ---- Findings ---- */
    function drawFindings(container, record) {
        const state = { severity: "all", group: "all", status: "all", search: "" };
        const severityCount = level => level === "all" ? record.findings.length : record.findings.filter(f => f.severity === level).length;
        container.innerHTML = `
            <div class="toolbar">
                <div class="search"><span>${AL.icon("search", 16)}</span><input class="input" type="search" data-search placeholder="Search vendor, PO, invoice, item or text"></div>
                <div class="chips" data-severity>${["all", "high", "medium", "low"].map(level => `<button class="chip ${level === "all" ? "active" : ""}" type="button" data-level="${level}">${level === "all" ? "All" : level[0].toUpperCase() + level.slice(1)} <b>${severityCount(level)}</b></button>`).join("")}</div>
                <select class="select" data-group aria-label="Area"><option value="all">All areas</option>${record.groups.map(g => `<option value="${g.key}">${esc(g.label)}</option>`).join("")}</select>
                <select class="select" data-status aria-label="Review status"><option value="all">Any status</option>${config.findingStatus.map(st => `<option value="${st}">${STATUS_LABEL[st]}</option>`).join("")}</select>
                <span class="count" data-count-label></span>
            </div>
            <div data-table></div>
            ${canReview ? "" : '<p class="muted" style="margin-top:10px;font-size:12.5px">Finance managers and administrators can mark findings confirmed, dismissed or resolved.</p>'}`;

        const render = () => {
            const term = state.search.toLowerCase();
            const list = record.findings.filter(f => (state.severity === "all" || f.severity === state.severity)
                && (state.group === "all" || f.group === state.group) && (state.status === "all" || (f.status || "open") === state.status)
                && (!term || [f.id, f.vendor, f.po, f.grn, f.invoice, f.payment, f.item, f.message, f.label].join(" ").toLowerCase().includes(term)));
            container.querySelector("[data-count-label]").textContent = `${list.length} of ${record.findings.length}`;
            container.querySelector("[data-table]").innerHTML = list.length ? table(["ID", "Severity", "Check", "Vendor", "Documents", "Amount", "Exposure", "What was found", "Where", "Status"], list.slice(0, 500).map(f => `
                <tr><td class="mono">${esc(f.id)}</td><td>${badge(f.severity, SEV_CLASS[f.severity])}</td>
                    <td title="${esc(checkSpec(f.check).description)}">${esc(f.label)}</td><td>${esc(f.vendor || "—")}</td><td>${docs(f)}</td>
                    <td class="mono">${money(f.amount)}</td><td class="mono">${f.exposure ? `<strong>${money(f.exposure)}</strong>` : "—"}</td>
                    <td class="wrap">${esc(f.message)}</td><td><span class="mono small" title="${esc(rowsText(f.rows))}">${esc(rowsText(f.rows)) || "—"}</span></td>
                    <td>${badge(STATUS_LABEL[f.status || "open"], STATUS_CLASS[f.status || "open"])}${f.note ? `<br><small class="muted" title="${esc(f.note)}">${esc(f.note.slice(0, 40))}${f.note.length > 40 ? "…" : ""}</small>` : ""}
                        ${canReview ? `<br><button class="btn btn-ghost btn-sm" type="button" data-review="${f.id}">${AL.icon("edit", 14)} Review</button>` : ""}</td></tr>`))
                + (list.length > 500 ? `<p class="muted" style="margin-top:8px">Showing the first 500. Narrow the filters or download the CSV for all.</p>` : "")
                : empty("No finding matches these filters.");
        };
        container.querySelector("[data-search]").oninput = event => { state.search = event.target.value.trim(); render(); };
        container.querySelector("[data-severity]").onclick = event => {
            const chip = event.target.closest("[data-level]");
            if (!chip) return;
            container.querySelectorAll("[data-level]").forEach(item => item.classList.toggle("active", item === chip));
            state.severity = chip.dataset.level;
            render();
        };
        container.querySelector("[data-group]").onchange = event => { state.group = event.target.value; render(); };
        container.querySelector("[data-status]").onchange = event => { state.status = event.target.value; render(); };
        container.querySelector("[data-table]").onclick = event => {
            const button = event.target.closest("[data-review]");
            if (button) reviewFinding(record, record.findings.find(f => f.id === button.dataset.review), render);
        };
        render();
    }

    function reviewFinding(record, finding, rerender) {
        const status = finding.status || "open";
        AL.openDrawer({
            title: `Review ${finding.id}`,
            subtitle: `${finding.label} · ${finding.vendor || "no vendor"}`,
            submitLabel: "Save review",
            body: `<p style="margin-bottom:14px">${esc(finding.message)}</p>
                <label class="field"><span>Status</span><select class="input" name="status">${config.findingStatus.map(st =>
                    `<option value="${st}" ${st === status ? "selected" : ""}>${STATUS_LABEL[st]}${{ open: " (not reviewed)", confirmed: " (a real problem)", dismissed: " (not a problem)", resolved: " (fixed or recovered)" }[st]}</option>`).join("")}</select></label>
                <label class="field"><span>Note (required when dismissed)</span><textarea class="input" name="note" rows="3" maxlength="500" placeholder="e.g. Vendor issued credit note CN-114">${esc(finding.note || "")}</textarea></label>`,
            onSubmit: async form => {
                const data = { status: form.status.value, note: form.note.value.trim() };
                if (data.status === "dismissed" && !data.note) throw new Error("Say why the finding is dismissed.");
                const saved = await AL.api(`/api/business-audit/${record.id}/findings/${finding.id}`, AL.json("PUT", data));
                Object.assign(finding, saved.finding);
                record.reviewCounts = saved.reviewCounts;
                rerender();
                loadHistory();
                AL.toast(`${finding.id} marked ${STATUS_LABEL[finding.status].toLowerCase()}.`, "success");
            }
        });
    }

    /* ---- Three-way match ---- */
    function drawMatching(container, record) {
        const s = record.summary.match;
        if (!record.matches.length) {
            container.innerHTML = empty("No three-way match: add purchase orders or goods receipts together with invoices.");
            return;
        }
        let filter = "all";
        container.innerHTML = `
            <div class="mini-stats"><span><small>Matched on</small><b>${esc(s.level)}</b></span><span><small>Documents</small><b>${esc(s.documents.join(" · "))}</b></span>
                <span><small>Clean</small><b>${num(s.matched)}</b></span><span><small>Exceptions</small><b>${num(s.exceptions)}</b></span><span><small>Open (to invoice / late)</small><b>${num(s.open)}</b></span></div>
            <div class="toolbar"><div class="chips">${["all", "exception", "open", "matched"].map(key => `<button class="chip ${key === "all" ? "active" : ""}" type="button" data-filter="${key}">${{ all: "All", exception: "Exceptions", open: "Open", matched: "Matched" }[key]} <b>${key === "all" ? record.matches.length : record.matches.filter(m => m.status === key).length}</b></button>`).join("")}</div></div>
            <div data-table></div>`;
        const render = () => {
            const list = record.matches.filter(m => filter === "all" || m.status === filter);
            container.querySelector("[data-table]").innerHTML = table(["PO", "Item", "Vendor", "Ordered", "Received", "Invoiced", "PO price", "Invoice price", "Invoiced amount", "Status", "Problems"], list.map(m => `
                <tr><td class="mono">${esc(m.po)}</td><td>${esc(m.item || "—")}</td><td>${esc(m.vendor || "—")}</td>
                    <td class="mono">${m.ordered ?? "—"}</td><td class="mono">${m.received ?? "—"}</td>
                    <td class="mono ${m.invoiced != null && m.received != null && m.invoiced > m.received ? "diff-old" : ""}">${m.invoiced ?? "—"}</td>
                    <td class="mono">${money(m.po_price)}</td><td class="mono ${m.invoice_price > m.po_price ? "diff-old" : ""}">${money(m.invoice_price)}</td>
                    <td class="mono">${money(m.invoiced_amount)}</td><td>${badge(m.status, MATCH_CLASS[m.status])}</td>
                    <td class="wrap">${m.checks.map(c => esc(checkSpec(c).label)).join(", ") || "—"}</td></tr>`));
        };
        container.querySelector(".chips").onclick = event => {
            const chip = event.target.closest("[data-filter]");
            if (!chip) return;
            container.querySelectorAll("[data-filter]").forEach(item => item.classList.toggle("active", item === chip));
            filter = chip.dataset.filter;
            render();
        };
        render();
    }

    /* ---- Payments ---- */
    function drawPayments(container, record) {
        if (!record.payments.length) {
            container.innerHTML = empty("No payments file was audited. Add one to check overpayments, double payments and late payments.");
            return;
        }
        const totals = record.payments.reduce((sum, p) => ({ total: sum.total + (p.total || 0), paid: sum.paid + (p.paid || 0), outstanding: sum.outstanding + (p.outstanding || 0) }), { total: 0, paid: 0, outstanding: 0 });
        const byStatus = status => record.payments.filter(p => p.status === status).length;
        container.innerHTML = `
            <div class="mini-stats wide"><span><small>Invoiced</small><b>${money(totals.total)}</b></span><span><small>Paid against invoices</small><b>${money(totals.paid)}</b></span>
                <span><small>Outstanding</small><b>${money(totals.outstanding)}</b></span>
                <span><small>Paid · part · unpaid · overpaid</small><b>${byStatus("paid")} · ${byStatus("part paid")} · ${byStatus("unpaid")} · ${byStatus("overpaid")}</b></span></div>
            ${table(["Invoice", "Vendor", "Invoice date", "Due date", "Invoice total", "Paid", "Outstanding", "Payments", "Last payment", "Status"], record.payments.map(p => `
                <tr><td class="mono">${esc(p.invoice)}</td><td>${esc(p.vendor || "—")}</td><td>${esc(p.invoice_date || "—")}</td><td>${esc(p.due_date || "—")}</td>
                    <td class="mono">${money(p.total)}</td><td class="mono">${money(p.paid)}</td><td class="mono">${money(p.outstanding)}</td>
                    <td>${p.payments}</td><td>${esc(p.last_payment || "—")}</td><td>${badge(p.status, PAY_CLASS[p.status])}</td></tr>`))}
            <p class="muted" style="margin-top:8px;font-size:12.5px">Payments that match no invoice are listed in Findings ("Payment without invoice").</p>`;
    }

    /* ---- Vendors ---- */
    function drawVendors(container, record) {
        const delivery = record.vendors.filter(v => v.on_time_pct != null);
        container.innerHTML = `
            ${table(["Vendor", "Vendor list", "POs", "Invoiced", "Paid", "Findings", "Exposure", "On time", "Flag score"], record.vendors.map(v => `
                <tr><td><strong>${esc(v.vendor)}</strong>${v.code ? `<br><small class="muted mono">${esc(v.code)}</small>` : ""}</td>
                    <td>${v.in_vendor_list == null ? badge("no list") : v.in_vendor_list ? badge(v.status === "active" ? "listed" : v.status.replace("_", " "), v.status === "active" ? "low" : "high") : badge("NOT listed", "high")}</td>
                    <td>${v.purchase_orders}</td><td class="mono">${money(v.invoiced)}</td><td class="mono">${money(v.paid)}</td>
                    <td>${v.findings ? `${badge(`${v.high} high`, v.high ? "high" : "")} ${badge(`${v.medium} med`, v.medium ? "medium" : "")} ${badge(`${v.low} low`)}` : "—"}</td>
                    <td class="mono">${v.exposure ? money(v.exposure) : "—"}</td>
                    <td>${v.on_time_pct == null ? "—" : `${num(v.on_time_pct, 1)}% <small class="muted">(${v.late_deliveries} late of ${v.deliveries})</small>`}</td>
                    <td><span class="meter"><i><b style="width:${v.flag_score}%;background:${v.flag_level === "high" ? AL.colors.red : v.flag_level === "medium" ? AL.colors.amber : AL.colors.green}"></b></i><span>${v.flag_score}</span></span></td></tr>`))}
            <p class="muted" style="margin:8px 0 0;font-size:12.5px">Flag score = 10 per high, 4 per medium and 1 per low finding (max 100). It summarises this audit only;
                for a forward-looking risk score per vendor, see <a href="/risk">Risk intelligence</a> or the Vendors page.</p>
            ${delivery.length ? `<h4 class="panel-title">${AL.icon("truck", 16)} On-time delivery (receipt date vs PO due date)</h4><div class="chart-box" style="height:${Math.max(160, 34 * delivery.length + 40)}px"><canvas id="deliveryChart"></canvas></div>` : ""}`;
        if (delivery.length) chart(container.querySelector("#deliveryChart"), {
            type: "bar",
            data: { labels: delivery.map(v => v.vendor), datasets: [{ label: "On time %", data: delivery.map(v => v.on_time_pct),
                backgroundColor: delivery.map(v => v.on_time_pct >= 90 ? AL.colors.green : v.on_time_pct >= 70 ? AL.colors.amber : AL.colors.red), borderRadius: 6 }] },
            options: { indexAxis: "y", maintainAspectRatio: false, scales: { x: { min: 0, max: 100 } }, plugins: { legend: { display: false } } }
        });
    }

    /* ---- Benford ---- */
    function drawBenford(container, record) {
        const b = record.benford;
        container.innerHTML = `
            <div class="interp ${b.conformity === "nonconformity" ? "low" : b.conformity === "marginal conformity" || b.status === "too_few" ? "mid" : ""}">${AL.icon("info", 20)}
                <strong>${esc(b.verdict)}</strong>
                <span>Benford's law: in many real financial datasets about 30% of amounts start with 1 and under 5% with 9. Invented amounts often don't.
                    It is a screening test (MAD with Nigrini's limits, plus a chi-square test) and never proves fraud on its own.</span></div>
            <div class="mini-stats"><span><small>Amounts</small><b>${num(b.n)}</b></span><span><small>MAD</small><b>${b.mad ?? "—"}</b></span>
                <span><small>Chi-square p</small><b>${b.p_value ?? "—"}</b></span><span><small>Result</small><b>${esc(b.conformity || (b.status === "too_few" ? "too few" : "—"))}</b></span></div>
            <div class="chart-box" style="height:260px"><canvas id="benfordChart"></canvas></div>`;
        chart(container.querySelector("#benfordChart"), {
            type: "bar",
            data: { labels: [1, 2, 3, 4, 5, 6, 7, 8, 9].map(String), datasets: [
                { type: "line", label: "Benford's law %", data: b.expected_pct, borderColor: AL.colors.navy, backgroundColor: AL.colors.navy, tension: .3, pointRadius: 3 },
                { label: "Invoice amounts %", data: b.observed_pct || b.observed.map(count => b.n ? Math.round(1000 * count / b.n) / 10 : 0), backgroundColor: AL.colors.green, borderRadius: 6 }] },
            options: { maintainAspectRatio: false, scales: { x: { title: { display: true, text: "First digit" } }, y: { title: { display: true, text: "% of amounts" } } } }
        });
    }

    /* ---- Files & coverage ---- */
    function drawCoverage(container, record) {
        const ran = record.coverage.filter(c => c.ran).length;
        container.innerHTML = `
            <h4 class="panel-title">${AL.icon("file", 16)} Files and how they were read</h4>
            ${table(["File", "Used as", "Detected", "Rows used", "Column mapping", "Notes"], record.files.map(f => `
                <tr><td><strong>${esc(f.name)}</strong></td><td>${badge(f.role_label, "low")}${f.chosen_role === "auto" ? '<br><small class="muted">auto</small>' : '<br><small class="muted">chosen by you</small>'}</td>
                    <td>${esc(f.detected.label)}</td><td>${num(f.rows_used)} of ${num(f.rows)}</td>
                    <td class="wrap">${f.mapping.filter(m => m.field).map(m => `${esc(m.column)} → <strong>${esc(m.label)}</strong>${m.source === "user" ? " ✓" : ""}`).join("<br>")}</td>
                    <td class="wrap">${f.notes.map(esc).join("<br>") || "—"}</td></tr>`))}
            <p class="muted" style="margin:8px 0 0;font-size:12.5px">A wrong mapping? Fix it on the <a href="/auditlens">Analyze data</a> page (Schema &amp; mapping tab) and run the audit again. ✓ = set by a user.</p>
            <h4 class="panel-title">${AL.icon("check", 16)} Checks: ${ran} of ${record.coverage.length} ran</h4>
            ${table(["Check", "Area", "Severity", "Result", "Why not"], record.coverage.map(c => `
                <tr><td title="${esc(checkSpec(c.check).description)}">${esc(c.label)}</td><td>${esc((record.groups.find(g => g.key === c.group) || {}).label || c.group)}</td>
                    <td>${badge(c.severity, SEV_CLASS[c.severity])}</td>
                    <td>${c.ran ? badge(record.summary.by_check[c.check] ? `${record.summary.by_check[c.check]} found` : "nothing found", record.summary.by_check[c.check] ? "medium" : "low") : badge("skipped")}</td>
                    <td class="wrap">${esc(c.reason || "")}</td></tr>`))}
            <h4 class="panel-title">${AL.icon("wand", 16)} Tolerances used</h4>
            <div class="mini-stats">${Object.entries(record.options).map(([key, value]) => `<span><small>${esc(config.options[key]?.label || key)}</small><b>${num(value, Number.isInteger(value) ? 0 : 2)}</b></span>`).join("")}</div>`;
    }

    /* ---------------- start ---------------- */
    try {
        const [settings, library] = await Promise.all([AL.api("/api/business-audit/config"), AL.api("/api/datasets?limit=500")]);
        config = settings;
        datasets = library.datasets;
        renderOptions();
        renderPicks();
        AL.reveal();
        loadHistory();
        const wanted = new URLSearchParams(location.search).get("audit");
        if (wanted) showAudit(await AL.api(`/api/business-audit/${encodeURIComponent(wanted)}`));
    } catch (error) {
        if (!AL.handleAuthError(error)) {
            $("pickList").innerHTML = `<div class="empty">${esc(error.message)}</div>`;
            AL.toast(error.message, "error");
        }
    }
})();
