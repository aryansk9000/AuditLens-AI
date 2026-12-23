/* ==========================================================================
   report.js - Phase 4 analysis report (used by /auditlens and the history page)

   AL.renderReport(container, record, { title, subtitle, onRerun, fields })
   record = one analysis-history record (analyticsVersion 4)

   Tabs: Overview · Schema & mapping · Profile · Missing values · Duplicates ·
         Statistics · Cleaning · Findings
   Every number shown here comes from the Python analysis; nothing is invented.
   ========================================================================== */
(function () {
    "use strict";

    const TABS = [
        ["overview", "Overview"], ["schema", "Schema & mapping"], ["profile", "Profile"], ["missing", "Missing values"],
        ["duplicates", "Duplicates"], ["statistics", "Statistics"], ["cleaning", "Cleaning"], ["findings", "Findings"]
    ];
    const DIMENSIONS = [
        ["completeness", "Completeness", "Cells that are filled (placeholders such as N/A count as blank)."],
        ["validity", "Validity", "Filled cells that match their column type and business rules."],
        ["uniqueness", "Uniqueness", "Rows that are not exact copies; repeated document numbers with different details lower it too."],
        ["consistency", "Consistency", "One spelling/format per value, and amount = qty × price (+ tax − discount)."],
        ["plausibility", "Plausibility", "Numbers that are not extreme outliers (beyond 3 × IQR)."]
    ];
    const RULES = {
        type: "Wrong type", negative: "Negative value", percent_range: "Percent out of range", old_date: "Very old date", future_date: "Future date",
        whitespace: "Extra spaces", spelling: "Spelling variants", date_format: "Mixed date formats", number_format: "Formatted numbers",
        extreme_outlier: "Extreme outlier", missing: "Missing values", arithmetic: "Arithmetic mismatch", exact_duplicate: "Exact duplicate",
        conflicting_key: "Conflicting document number", near_duplicate: "Near duplicate", ambiguous_dates: "Ambiguous dates"
    };
    const FIX_LABELS = {
        trim_whitespace: "Fixed by “Trim spaces”", standardize_missing: "Fixed by “Standardize blanks”", fix_types: "Fixed by “Fix types”",
        standardize_categories: "Fixed by “Standardize spellings”", remove_duplicates: "Fixed by “Remove duplicates”",
        missing_numeric: "Can be filled (Missing numbers)", missing_text: "Can be filled (Missing text)", outliers: "Can be capped (Outliers)", review: "Needs human review"
    };
    const TYPE_LABELS = {
        identifier: "ID", integer: "Integer", decimal: "Decimal", currency: "Money", percent: "Percent", date: "Date", boolean: "Yes/No",
        category: "Category", text: "Text", email: "Email", phone: "Phone", url: "URL", empty: "Empty"
    };

    const esc = AL.escape;
    const num = AL.number;
    const pct = value => value == null ? "—" : `${num(value, 1)}%`;
    const gradeClass = grade => ({ A: "low", B: "low", C: "medium", D: "high", E: "high" })[grade] || "";
    const sevClass = severity => ({ high: "high", medium: "medium", low: "blue", info: "" })[severity] || "";
    const rowList = (rows, max = 12) => !rows || !rows.length ? "—"
        : `<span class="mono">${rows.slice(0, max).join(", ")}${rows.length > max ? ` … +${rows.length - max}` : ""}</span>`;
    const meter = (value, color) => `<span class="meter"><i><b style="width:${Math.max(0, Math.min(100, Number(value) || 0))}%;${color ? `background:${color}` : ""}"></b></i><span>${num(value, 1)}</span></span>`;
    const scoreColor = value => value >= 85 ? AL.colors.green : value >= 70 ? AL.colors.amber : AL.colors.red;
    const empty = text => `<div class="empty">${AL.icon("check", 16)} ${esc(text)}</div>`;
    const table = (head, rows, cls = "") => `<div class="table-wrap"><table class="${cls}"><thead><tr>${head.map(h => `<th>${h}</th>`).join("")}</tr></thead><tbody>${rows.join("")}</tbody></table></div>`;

    function kpi(icon, label, value, decimals, foot, color, suffix = "") {
        return `<div class="kpi reveal" style="--kpi-color:${color};cursor:default">
            <span class="kpi-top">${label}${AL.icon(icon, 18)}</span>
            <strong data-count="${value ?? ""}" data-dec="${decimals}" data-suffix="${suffix}">—</strong><small>${foot}</small></div>`;
    }

    function chart(container, canvas, config) {
        if (!AL.chartsReady() || !canvas) {
            if (canvas) canvas.parentElement.innerHTML = '<div class="chart-empty">Charts need an internet connection<br>(Chart.js loads from a CDN).</div>';
            return;
        }
        container._charts.push(new Chart(canvas, config));
    }

    /* ---------------- main entry ---------------- */
    AL.renderReport = function (container, record, { title, subtitle, onRerun = null, fields = [] } = {}) {
        (container._charts || []).forEach(item => item.destroy());
        container._charts = [];

        const before = record.quality?.before || {};
        const after = record.quality?.after || before;
        const dataset = record.dataset || {};
        const cleaning = record.cleaning || {};
        const missing = record.missing || {};
        const duplicates = record.duplicates || {};
        const anomalies = record.anomalies?.before || {};
        const delta = Number(after.overall_score || 0) - Number(before.overall_score || 0);
        const level = after.overall_score >= 85 ? "" : after.overall_score >= 70 ? "mid" : "low";
        const docType = record.mapping?.document_type || {};

        container.innerHTML = `
            <div class="result-head reveal">
                <div><span class="eyebrow">Data quality report · ${esc(docType.label || "General table")}</span><h2>${esc(title)}</h2><p>${esc(subtitle)}</p></div>
                <div class="result-actions">
                    ${record.report_url ? `<button class="btn btn-secondary" type="button" data-act="report">${AL.icon("download", 16)} Excel report</button>` : ""}
                    ${record.cleaned_file ? `<button class="btn btn-primary" type="button" data-act="cleaned">${AL.icon("download", 16)} Cleaned ${esc(String(record.cleaned_file.format || "file").toUpperCase())}</button>` : ""}
                </div>
            </div>
            <div class="interp ${level} reveal">${AL.icon(level ? "alert" : "shield", 20)}
                <strong>Grade ${esc(before.grade || "—")} → ${esc(after.grade || "—")}: ${esc(after.interpretation || "")}</strong>
                <span>Quality score ${num(before.overall_score, 2)} before cleaning → ${num(after.overall_score, 2)} after.
                ${before.metrics?.high_issues ? `${before.metrics.high_issues} serious issue(s) cap the grade at B until a person reviews them.` : ""}</span></div>
            <div class="kpi-grid">
                ${kpi("shield", "Quality score", after.overall_score, 1, `<span class="badge ${gradeClass(after.grade)}">Grade ${esc(after.grade)}</span> <span class="delta ${delta >= 0 ? "up" : "down"}">${delta >= 0 ? "▲" : "▼"} ${num(Math.abs(delta), 2)}</span>`, "#126b40")}
                ${kpi("check", "Row health", before.row_health, 1, `rows with no problem (before)`, "#1fa35f", "%")}
                ${kpi("rows", "Rows", dataset.rows, 0, `${num(dataset.cleaned_rows)} after cleaning`, "#2e6bd9")}
                ${kpi("columns", "Columns", dataset.columns, 0, `${record.mapping?.mapped ?? 0} mapped to business fields`, "#13253f")}
                ${kpi("alert", "Missing cells", missing.missing_pct, 2, `${num(missing.missing_cells)} cells · ${num(missing.disguised_cells)} disguised`, "#e0930f", "%")}
                ${kpi("wand", "Changes", cleaning.changes_total, 0, `${num(cleaning.rows_removed || 0)} row(s) removed`, "#d93a3a")}
            </div>
            <div class="card report-card reveal">
                <div class="tabs report-tabs" role="tablist">${TABS.map(([key, label], index) => `<button class="tab ${index ? "" : "active"}" type="button" role="tab" data-tab="${key}">${label}${tabCount(key, record)}</button>`).join("")}</div>
                ${TABS.map(([key], index) => `<div class="tab-panel ${index ? "hidden" : ""}" data-panel="${key}"></div>`).join("")}
            </div>`;

        container.querySelectorAll("[data-count]").forEach(element =>
            AL.countUp(element, element.dataset.count === "" ? null : Number(element.dataset.count), Number(element.dataset.dec), element.dataset.suffix));

        const rendered = new Set();
        const renderers = {
            overview: panel => renderOverview(container, panel, record),
            schema: panel => renderSchemaTab(panel, record, fields, onRerun),
            profile: panel => renderProfile(container, panel, record),
            missing: panel => renderMissing(container, panel, record),
            duplicates: panel => renderDuplicates(panel, record),
            statistics: panel => renderStatistics(panel, record),
            cleaning: panel => renderCleaning(panel, record, title),
            findings: panel => renderFindingsTab(panel, record, anomalies, title)
        };
        const open = key => {
            container.querySelectorAll(".report-tabs .tab").forEach(tab => tab.classList.toggle("active", tab.dataset.tab === key));
            container.querySelectorAll(".tab-panel").forEach(panel => panel.classList.toggle("hidden", panel.dataset.panel !== key));
            const panel = container.querySelector(`[data-panel="${key}"]`);
            if (!rendered.has(key)) {
                rendered.add(key);
                try { renderers[key](panel); } catch (error) {
                    console.error(error);
                    panel.innerHTML = `<div class="empty">${AL.icon("alert", 16)} This section could not be shown: ${esc(error.message)}</div>`;
                }
                AL.reveal(panel);
            }
        };
        container.querySelector(".report-tabs").onclick = event => {
            const tab = event.target.closest("[data-tab]");
            if (tab) open(tab.dataset.tab);
        };
        container._openTab = open;

        const download = (selector, url, filename, message) => {
            const button = container.querySelector(selector);
            if (!button) return;
            button.onclick = async () => {
                AL.setBusy(button, true);
                try {
                    await AL.downloadProtected(url, filename);
                    AL.toast(message, "success");
                } catch (error) {
                    if (!AL.handleAuthError(error)) AL.toast(error.message, "error");
                } finally {
                    AL.setBusy(button, false);
                }
            };
        };
        if (record.report_url) download('[data-act="report"]', record.report_url, record.reportFile?.filename || "quality_report.xlsx", "Excel quality report downloaded.");
        if (record.cleaned_file) download('[data-act="cleaned"]', record.cleaned_file.download_url, record.cleaned_file.filename, "Cleaned dataset downloaded.");

        open("overview");
        AL.reveal(container);
    };

    function tabCount(key, record) {
        const issues = record.quality?.before?.issues || [];
        const count = {
            overview: issues.filter(issue => issue.severity !== "info").length,
            duplicates: (record.duplicates?.exact?.extra_rows || 0) + (record.duplicates?.conflict_rows || 0),
            cleaning: record.cleaning?.changes_total,
            findings: record.anomalies?.before?.summary?.unique_findings
        }[key];
        return count ? ` <b class="tab-count">${num(count)}</b>` : "";
    }

    /* ---------------- 1. Overview ---------------- */
    function renderOverview(container, panel, record) {
        const before = record.quality.before;
        const after = record.quality.after || before;
        const issues = before.issues || [];
        const insights = record.insights || [];
        panel.innerHTML = `
            <div class="split report-split">
                <section><h4 class="panel-title">${AL.icon("info", 16)} Key insights</h4>
                    <ol class="insights">${insights.map(text => `<li>${esc(text)}</li>`).join("") || "<li>No insights.</li>"}</ol></section>
                <section><h4 class="panel-title">${AL.icon("shield", 16)} Quality dimensions</h4>
                    <div class="chart-box" style="height:250px"><canvas data-chart="dimensions" role="img" aria-label="Quality dimensions before and after cleaning"></canvas></div>
                    <div class="dim-legend">${DIMENSIONS.map(([key, label, help]) => `<span title="${esc(help)}"><b>${label}</b> ${num(before.dimensions?.[key], 1)} → ${num(after.dimensions?.[key], 1)} <em>(weight ${num((before.weights?.[key] || 0) * 100)}%)</em></span>`).join("")}</div>
                </section>
            </div>
            <h4 class="panel-title">${AL.icon("flag", 16)} Issues found before cleaning <span class="muted">(${issues.length})</span></h4>
            <div class="chips" data-filter>
                ${["all", "high", "medium", "low", "info"].map(level => {
                    const count = level === "all" ? issues.length : issues.filter(issue => issue.severity === level).length;
                    return `<button class="chip ${level === "all" ? "active" : ""}" type="button" data-level="${level}">${level === "all" ? "All" : level[0].toUpperCase() + level.slice(1)} <b>${count}</b></button>`;
                }).join("")}
            </div>
            <div data-issues></div>`;

        chart(container, panel.querySelector('[data-chart="dimensions"]'), {
            type: "bar",
            data: {
                labels: DIMENSIONS.map(item => item[1]),
                datasets: [
                    { label: "Before cleaning", data: DIMENSIONS.map(([key]) => before.dimensions?.[key] ?? 0), backgroundColor: AL.colors.navyLight, borderRadius: 6 },
                    { label: "After cleaning", data: DIMENSIONS.map(([key]) => after.dimensions?.[key] ?? 0), backgroundColor: AL.colors.green, borderRadius: 6 }
                ]
            },
            options: { maintainAspectRatio: false, scales: { y: { min: 0, max: 100, grid: { color: AL.colors.line } }, x: { grid: { display: false } } }, plugins: { legend: { position: "bottom" } } }
        });

        const draw = level => {
            const list = issues.filter(issue => level === "all" || issue.severity === level);
            panel.querySelector("[data-issues]").innerHTML = list.length ? table(
                ["Severity", "Issue", "Column", "Cells/rows", "What we found", "Rows", "Fix"],
                list.map(issue => `<tr>
                    <td><span class="badge ${sevClass(issue.severity)}">${esc(issue.severity)}</span></td>
                    <td><strong>${esc(RULES[issue.rule] || issue.rule)}</strong><br><small class="muted">${esc(issue.dimension)}</small></td>
                    <td>${esc(issue.column || "—")}</td>
                    <td class="mono">${num(issue.count)}</td>
                    <td class="wrap">${esc(issue.message)}</td>
                    <td>${rowList(issue.rows, 8)}</td>
                    <td><span class="badge ${issue.fix === "review" ? "medium" : "low"}">${esc(FIX_LABELS[issue.fix] || issue.fix)}</span></td></tr>`),
                "issue-table") : empty("No issues at this level.");
        };
        panel.querySelector("[data-filter]").onclick = event => {
            const chip = event.target.closest("[data-level]");
            if (!chip) return;
            panel.querySelectorAll("[data-level]").forEach(item => item.classList.toggle("active", item === chip));
            draw(chip.dataset.level);
        };
        draw("all");
    }

    /* ---------------- 2. Schema & mapping ---------------- */
    function renderSchemaTab(panel, record, fields, onRerun) {
        const schema = record.schema || [];
        const mapping = record.mapping || { columns: [] };
        const byColumn = Object.fromEntries(mapping.columns.map(item => [item.column, item]));
        const quality = Object.fromEntries((record.quality?.before?.columns || []).map(item => [item.column, item]));
        const editable = !!(onRerun && record.datasetId && AL.can("analysis:run"));
        const groups = [...new Set(fields.map(field => field.group))];
        const options = current => `<option value="">— not a business field —</option>${groups.map(group =>
            `<optgroup label="${esc(group)}">${fields.filter(field => field.group === group).map(field =>
                `<option value="${field.key}" ${field.key === current ? "selected" : ""}>${esc(field.label)}</option>`).join("")}</optgroup>`).join("")}`;
        const doc = mapping.document_type || {};

        panel.innerHTML = `
            <div class="notice">${AL.icon("info", 18)}<div><strong>Detected document type: ${esc(doc.label || "General table")}</strong>
                ${doc.evidence?.length ? ` — because the file has ${esc(doc.evidence.join(", "))}.` : ""}
                ${doc.alternatives?.length ? `<br><small>Other candidates: ${doc.alternatives.map(alt => `${esc(alt.label)} (${num(alt.score)})`).join(", ")}</small>` : ""}
                <br><small>Types are detected from the values (a type needs ≥ 80% of filled cells). Column names are matched to ${fields.length} standard business fields so later phases can compare files.</small></div></div>
            ${table(["Column", "Detected type", "Filled", "Invalid", "Business field", "Match", "Why"], schema.map(column => {
                const map = byColumn[column.name] || {};
                const q = quality[column.name] || {};
                return `<tr data-column="${esc(column.name)}">
                    <td><strong>${esc(column.name)}</strong><br><small class="muted">${(column.samples || []).slice(0, 3).map(esc).join(" · ")}</small></td>
                    <td><span class="badge blue">${esc(TYPE_LABELS[column.detected_type] || column.detected_type)}</span> <small class="muted">${pct((column.confidence || 0) * 100)}</small>
                        ${column.formats && Object.keys(column.formats).length > 1 ? `<br><small class="muted">${Object.keys(column.formats).length} formats</small>` : ""}
                        ${column.ambiguous_dates ? '<br><small class="muted">day/month ambiguous</small>' : ""}</td>
                    <td>${meter(q.completeness ?? 100)}</td>
                    <td>${column.invalid_count ? `<span class="badge high">${num(column.invalid_count)}</span><br><small class="muted">${column.invalid_examples.slice(0, 3).map(item => `row ${item.row}: “${esc(item.value)}”`).join("<br>")}</small>` : '<span class="muted">0</span>'}</td>
                    <td>${editable ? `<select class="select map-select" data-original="${esc(map.field || "")}" data-source="${esc(map.source || "none")}">${options(map.field)}</select>`
                        : map.field ? `<strong>${esc(map.label)}</strong><br><small class="muted">${esc(map.group)}</small>` : '<span class="muted">—</span>'}</td>
                    <td>${map.field ? `<span class="badge ${map.source === "user" ? "navy" : "low"}">${map.source === "user" ? "Set by user" : pct(map.confidence * 100)}</span>` : ""}</td>
                    <td class="wrap"><small>${esc(map.reason || "")}</small></td></tr>`;
            }), "schema-map")}
            ${editable ? `<div class="upload-actions">
                <button class="btn btn-primary" type="button" data-act="save-mapping"><span class="spinner"></span><span class="btn-label-idle">${AL.icon("check", 15)} Save mapping & re-run analysis</span><span class="btn-label-busy">Saving and re-running…</span></button>
                <span class="hint" data-map-hint>Change a business field to correct the automatic mapping. Your choice is saved with the dataset and wins over the automatic match next time.</span></div>` : ""}`;

        if (!editable) return;
        const button = panel.querySelector('[data-act="save-mapping"]');
        panel.addEventListener("change", event => {
            if (!event.target.matches(".map-select")) return;
            const changed = [...panel.querySelectorAll(".map-select")].filter(select => select.value !== select.dataset.original).length;
            panel.querySelector("[data-map-hint]").textContent = changed ? `${changed} column(s) changed. Save to re-run the analysis with your mapping.` : "No changes yet.";
        });
        button.onclick = async () => {
            const selects = [...panel.querySelectorAll(".map-select")];
            const chosen = {};
            selects.forEach(select => {
                if (select.value !== select.dataset.original || select.dataset.source === "user") {
                    chosen[select.closest("tr").dataset.column] = select.value || null;
                }
            });
            const used = selects.map(select => select.value).filter(Boolean);
            const duplicate = used.find((value, index) => used.indexOf(value) !== index);
            if (duplicate) return AL.toast(`Two columns are mapped to “${(fields.find(field => field.key === duplicate) || {}).label}”. Each business field can be used once.`, "error", 6000);
            if (!Object.keys(chosen).length) return AL.toast("Nothing changed. Pick a different business field first.", "info");
            AL.setBusy(button, true);
            try {
                await AL.api(`/api/datasets/${record.datasetId}/mapping`, AL.json("PUT", { mapping: chosen }));
                AL.toast("Mapping saved. Re-running the analysis…", "success");
                await onRerun(record.options);
            } catch (error) {
                if (!AL.handleAuthError(error)) AL.toast(error.message, "error", 7000);
            } finally {
                AL.setBusy(button, false);
            }
        };
    }

    /* ---------------- 3. Profile ---------------- */
    function renderProfile(container, panel, record) {
        const profile = record.profile || [];
        const summary = column => {
            if (column.mean != null) return `${num(column.min, 2)} … ${num(column.max, 2)} <small class="muted">(median ${num(column.median, 2)})</small>`;
            if (column.min != null) return `${esc(column.min)} … ${esc(column.max)}`;
            const top = (column.top_values || [])[0];
            return top ? `“${esc(top.value)}” <small class="muted">${pct(top.pct)}</small>` : "—";
        };
        panel.innerHTML = `
            <p class="muted">Click a column to see its distribution.</p>
            <div class="split profile-split">
                ${table(["Column", "Type", "Filled", "Unique", "Range / most common"], profile.map((column, index) => `<tr class="clickable ${index ? "" : "selected"}" data-index="${index}" tabindex="0">
                    <td><strong>${esc(column.name)}</strong></td><td><span class="badge blue">${esc(TYPE_LABELS[column.type] || column.type)}</span></td>
                    <td>${meter(100 - column.missing_pct)}</td><td class="mono">${num(column.unique)} <small class="muted">(${pct(column.unique_pct)})</small></td>
                    <td>${summary(column)}</td></tr>`), "profile-table")}
                <section class="profile-detail" data-detail></section>
            </div>`;

        const show = index => {
            const column = profile[index];
            panel.querySelectorAll("[data-index]").forEach(row => row.classList.toggle("selected", Number(row.dataset.index) === index));
            const detail = panel.querySelector("[data-detail]");
            container._charts = container._charts.filter(item => {
                if (item.canvas && detail.contains(item.canvas)) { item.destroy(); return false; }
                return true;
            });
            const hasHistogram = column.histogram && column.histogram.counts?.length;
            const hasMonths = column.by_month && column.by_month.length;
            detail.innerHTML = `<h4 class="panel-title">${esc(column.name)} <span class="badge blue">${esc(TYPE_LABELS[column.type] || column.type)}</span></h4>
                <div class="mini-stats">
                    <span><small>Filled</small><b>${num(column.filled)}</b></span><span><small>Missing</small><b>${num(column.missing)}</b></span>
                    <span><small>Unique</small><b>${num(column.unique)}</b></span>
                    ${column.mean != null ? `<span><small>Mean</small><b>${num(column.mean, 2)}</b></span>` : ""}
                    ${column.length ? `<span><small>Length</small><b>${num(column.length.min)}–${num(column.length.max)}</b></span>` : ""}
                </div>
                ${hasHistogram || hasMonths ? `<div class="chart-box" style="height:220px"><canvas data-chart="profile"></canvas></div>` : ""}
                ${(column.top_values || []).length ? `<h5 class="sub-title">Most common values</h5><div class="bars">${column.top_values.map(item =>
                    `<div class="bar-row"><span title="${esc(item.value)}">${esc(item.value)}</span><i><b style="width:${item.pct}%"></b></i><em>${num(item.count)} · ${pct(item.pct)}</em></div>`).join("")}</div>` : ""}`;
            const canvas = detail.querySelector('[data-chart="profile"]');
            if (hasHistogram) {
                const edges = column.histogram.edges;
                chart(container, canvas, {
                    type: "bar",
                    data: { labels: column.histogram.counts.map((_count, i) => `${num(edges[i], 1)}–${num(edges[i + 1], 1)}`), datasets: [{ label: "Rows", data: column.histogram.counts, backgroundColor: AL.colors.green, borderRadius: 4, barPercentage: 1, categoryPercentage: .95 }] },
                    options: { maintainAspectRatio: false, plugins: { legend: { display: false }, title: { display: true, text: "Distribution (histogram)" } }, scales: { y: { beginAtZero: true, ticks: { precision: 0 } }, x: { grid: { display: false } } } }
                });
            } else if (hasMonths) {
                chart(container, canvas, {
                    type: "line",
                    data: { labels: column.by_month.map(item => item.month), datasets: [{ label: "Rows", data: column.by_month.map(item => item.count), borderColor: AL.colors.green, backgroundColor: "rgba(31,163,95,.15)", fill: true, tension: .3 }] },
                    options: { maintainAspectRatio: false, plugins: { legend: { display: false }, title: { display: true, text: "Rows per month" } }, scales: { y: { beginAtZero: true, ticks: { precision: 0 } } } }
                });
            }
            AL.reveal(detail);
        };
        panel.querySelector(".profile-table").addEventListener("click", event => {
            const row = event.target.closest("[data-index]");
            if (row) show(Number(row.dataset.index));
        });
        panel.querySelector(".profile-table").addEventListener("keydown", event => {
            const row = event.target.closest("[data-index]");
            if (row && (event.key === "Enter" || event.key === " ")) { event.preventDefault(); show(Number(row.dataset.index)); }
        });
        if (profile.length) show(0);
    }

    /* ---------------- 4. Missing values ---------------- */
    function renderMissing(container, panel, record) {
        const missing = record.missing || {};
        const columns = (missing.columns || []).filter(item => item.missing > 0);
        panel.innerHTML = `
            <div class="mini-stats wide">
                <span><small>Missing cells</small><b>${num(missing.missing_cells)}</b><em>${pct(missing.missing_pct)} of ${num(missing.total_cells)}</em></span>
                <span><small>Disguised blanks</small><b>${num(missing.disguised_cells)}</b><em>N/A, “-”, null … counted as blank</em></span>
                <span><small>Complete rows</small><b>${num(missing.complete_rows)}</b><em>${pct(missing.complete_rows_pct)} of rows</em></span>
                <span><small>Empty columns</small><b>${num((missing.empty_columns || []).length)}</b><em>${esc((missing.empty_columns || []).join(", ") || "none")}</em></span>
            </div>
            ${columns.length ? `<div class="chart-box" style="height:${Math.max(160, columns.length * 34 + 40)}px"><canvas data-chart="missing"></canvas></div>
                ${table(["Column", "Missing", "Truly blank", "Disguised", "Placeholders seen", "Rows"], columns.map(item => `<tr>
                    <td><strong>${esc(item.column)}</strong></td><td>${meter(item.missing_pct, AL.colors.amber)}</td><td class="mono">${num(item.blank)}</td>
                    <td class="mono">${num(item.disguised)}</td><td>${(item.tokens || []).map(token => `<span class="badge">“${esc(token.token ?? token)}”${token.count ? ` × ${token.count}` : ""}</span>`).join(" ") || "—"}</td>
                    <td>${rowList(item.rows)}</td></tr>`))}`
                : empty("No missing values. Every cell is filled.")}
            ${(missing.patterns || []).length ? `<h4 class="panel-title">Columns that are blank together</h4>${table(["Blank columns", "Rows", "Share", "Example rows"],
                missing.patterns.map(item => `<tr><td>${item.columns.map(esc).join(" + ")}</td><td class="mono">${num(item.rows)}</td><td>${pct(item.pct)}</td><td>${rowList(item.examples)}</td></tr>`))}` : ""}
            ${(missing.worst_rows || []).length ? `<h4 class="panel-title">Rows with the most gaps</h4>${table(["Row", "Missing cells", "Columns"],
                missing.worst_rows.map(item => `<tr><td class="mono">${item.row}</td><td class="mono">${item.missing}</td><td>${item.columns.map(esc).join(", ")}</td></tr>`))}` : ""}`;
        if (columns.length) {
            chart(container, panel.querySelector('[data-chart="missing"]'), {
                type: "bar",
                data: {
                    labels: columns.map(item => item.column),
                    datasets: [
                        { label: "Truly blank", data: columns.map(item => item.blank), backgroundColor: AL.colors.amber, borderRadius: 4 },
                        { label: "Disguised (N/A, -, …)", data: columns.map(item => item.disguised), backgroundColor: AL.colors.red, borderRadius: 4 }
                    ]
                },
                options: { indexAxis: "y", maintainAspectRatio: false, scales: { x: { stacked: true, beginAtZero: true, ticks: { precision: 0 } }, y: { stacked: true, grid: { display: false } } }, plugins: { legend: { position: "bottom" } } }
            });
        }
    }

    /* ---------------- 5. Duplicates ---------------- */
    function renderDuplicates(panel, record) {
        const duplicates = record.duplicates || {};
        const exact = duplicates.exact || { extra_rows: 0, groups: [] };
        const near = duplicates.near || { extra_rows: 0, groups: [] };
        const keys = duplicates.keys || [];
        const KIND = { conflict: ["high", "Conflict: same number, different details"], exact_copy: ["medium", "Exact copy"], line_items: ["low", "Line items of one document"] };
        panel.innerHTML = `
            <div class="mini-stats wide">
                <span><small>Exact duplicate rows</small><b>${num(exact.extra_rows)}</b><em>extra copies (removed when cleaning is on)</em></span>
                <span><small>Near duplicates</small><b>${num(near.extra_rows)}</b><em>same after ignoring case/spaces (reported only)</em></span>
                <span><small>Conflicting key rows</small><b>${num(duplicates.conflict_rows)}</b><em>same document number, different details</em></span>
            </div>
            <h4 class="panel-title">Exact duplicate rows</h4>
            ${exact.groups.length ? table(["Rows (file row numbers)", "Copies"], exact.groups.map(group => `<tr><td>${rowList(group.rows)}</td><td class="mono">${group.size}</td></tr>`)) : empty("No row appears twice.")}
            <h4 class="panel-title">Near duplicates</h4>
            ${near.groups.length ? table(["Rows", "Copies"], near.groups.map(group => `<tr><td>${rowList(group.rows)}</td><td class="mono">${group.size}</td></tr>`)) : empty("No near duplicates.")}
            <h4 class="panel-title">Document numbers and other keys</h4>
            ${keys.length ? keys.map(key => `<div class="key-block">
                <div class="key-head"><strong>${esc(key.column)}</strong> ${key.label ? `<span class="badge navy">${esc(key.label)}</span>` : ""}
                    <span class="muted">${pct(key.unique_pct)} unique · ${num(key.repeated_values)} repeated value(s)</span>
                    ${key.conflicts ? `<span class="badge high">${key.conflicts} conflict(s)</span>` : ""}${key.exact_copies ? `<span class="badge medium">${key.exact_copies} exact copy group(s)</span>` : ""}${key.line_item_groups ? `<span class="badge low">${key.line_item_groups} line-item group(s)</span>` : ""}</div>
                ${(key.groups || []).length ? table(["Value", "Rows", "What it means"], key.groups.map(group => `<tr><td class="mono">${esc(group.value)}</td><td>${rowList(group.rows)}</td>
                    <td><span class="badge ${(KIND[group.kind] || [""])[0]}">${esc((KIND[group.kind] || ["", group.kind])[1])}</span></td></tr>`)) : '<p class="muted">Every value is unique.</p>'}</div>`).join("")
                : empty("No document-number or ID column was found to check.")}`;
    }

    /* ---------------- 6. Statistics ---------------- */
    function renderStatistics(panel, record) {
        const stats = record.statistics || {};
        const numeric = Object.entries(stats.numeric || {});
        const categorical = Object.entries(stats.categorical || {});
        const dates = Object.entries(stats.dates || {});
        const corr = stats.correlation || {};
        const heat = value => {
            if (value == null) return "transparent";
            const alpha = Math.min(1, Math.abs(value));
            return value >= 0 ? `rgba(31,163,95,${alpha * .85})` : `rgba(217,58,58,${alpha * .85})`;
        };
        panel.innerHTML = `
            <h4 class="panel-title">Numeric columns <span class="muted">(IDs are excluded)</span></h4>
            ${numeric.length ? table(["Column", "Count", "Mean", "Median", "Std dev", "Min", "Q1", "Q3", "Max", "Shape", "Outliers (IQR / z)", "Normal?"],
                numeric.map(([name, s]) => `<tr><td><strong>${esc(name)}</strong></td><td class="mono">${num(s.count)}</td><td class="mono">${num(s.mean, 2)}</td><td class="mono">${num(s.median, 2)}</td>
                    <td class="mono">${num(s.std, 2)}</td><td class="mono">${num(s.min, 2)}</td><td class="mono">${num(s.q1, 2)}</td><td class="mono">${num(s.q3, 2)}</td><td class="mono">${num(s.max, 2)}</td>
                    <td title="skewness ${num(s.skewness, 3)}, kurtosis ${num(s.kurtosis, 3)}"><small>${esc(s.shape || "—")}</small></td>
                    <td class="mono">${num(s.outliers_iqr)} / ${num(s.outliers_z)}</td>
                    <td>${s.normality ? `<span class="badge ${s.normality.normal ? "low" : ""}" title="${esc(s.normality.test)} p = ${s.normality.p_value}">${s.normality.normal ? "Yes" : "No"}</span>` : '<small class="muted">too few</small>'}</td></tr>`), "stats-table")
                : empty("No numeric columns.")}
            ${categorical.length ? `<h4 class="panel-title">Categories and text</h4>${table(["Column", "Filled", "Distinct", "Most common", "Share", "Evenness"],
                categorical.map(([name, s]) => `<tr><td><strong>${esc(name)}</strong></td><td class="mono">${num(s.count)}</td><td class="mono">${num(s.unique)}</td>
                    <td>${esc(s.top ?? "—")}</td><td>${pct(s.top_pct)}</td><td title="Entropy ${num(s.entropy, 3)} bits. 1 = every value equally common.">${meter((s.evenness || 0) * 100)}</td></tr>`))}` : ""}
            ${dates.length ? `<h4 class="panel-title">Dates</h4>${table(["Column", "Filled", "From", "To", "Span", "In the future", "Busiest weekday", "Weekend"],
                dates.map(([name, s]) => `<tr><td><strong>${esc(name)}</strong></td><td class="mono">${num(s.count)}</td><td class="mono">${esc(s.min)}</td><td class="mono">${esc(s.max)}</td>
                    <td class="mono">${num(s.span_days)} days</td><td>${s.future ? `<span class="badge high">${s.future}</span>` : "0"}</td><td>${esc(s.busiest_weekday || "—")}</td><td>${pct(s.weekend_pct)}</td></tr>`))}` : ""}
            ${(corr.columns || []).length > 1 ? `<h4 class="panel-title">Correlation (Pearson r)</h4>
                <p class="muted">Green = move together, red = move in opposite directions. Correlation is not causation.</p>
                <div class="table-wrap"><table class="heatmap"><thead><tr><th></th>${corr.columns.map(name => `<th>${esc(name)}</th>`).join("")}</tr></thead>
                <tbody>${corr.columns.map((name, i) => `<tr><th>${esc(name)}</th>${corr.pearson[i].map(value => `<td style="background:${heat(value)};color:${Math.abs(value || 0) > .55 ? "#fff" : "inherit"}">${value == null ? "—" : num(value, 2)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>
                ${(corr.pairs || []).length ? table(["Pair", "Pearson r", "Spearman ρ", "p-value", "Rows", "Strength"], corr.pairs.map(pair => `<tr>
                    <td>${esc(pair.a)} ↔ ${esc(pair.b)}</td><td class="mono">${num(pair.pearson, 3)}</td><td class="mono">${num(pair.spearman, 3)}</td>
                    <td class="mono">${pair.p_value < .0001 ? "&lt; 0.0001" : num(pair.p_value, 4)}</td><td class="mono">${num(pair.n)}</td>
                    <td><span class="badge ${pair.significant ? "low" : ""}">${esc(pair.strength)}${pair.significant ? "" : " (not significant)"}</span></td></tr>`)) : ""}` : ""}`;
    }

    /* ---------------- 7. Cleaning ---------------- */
    function renderCleaning(panel, record, title) {
        const cleaning = record.cleaning || {};
        const steps = cleaning.steps || [];
        const changes = cleaning.changes || [];
        const stepLabel = Object.fromEntries(steps.map(step => [step.key, step.label]));
        const options = cleaning.options || {};
        panel.innerHTML = `
            <div class="notice">${AL.icon("shield", 18)}<div><strong>The original file was not changed.</strong>
                The cleaned copy is a new file, and every change below is recorded with its row, column, old and new value.
                ${options.protect_financial ? "<br>Protected columns (money, quantities, IDs) are never filled in or capped: " + ((cleaning.protected_columns || []).map(item => `<span class="badge navy">${esc(item.column)}</span>`).join(" ") || "none") : ""}
                ${record.cleanedFile?.note ? `<br><small>${esc(record.cleanedFile.note)}</small>` : ""}</div></div>
            <h4 class="panel-title">Steps</h4>
            <ol class="timeline clean-steps">${steps.map(step => `<li class="tl-item ${step.enabled ? "" : "off"}">
                <strong>${esc(step.label)}</strong> ${step.enabled ? "" : '<span class="badge">off</span>'}${step.setting ? `<span class="badge blue">${esc(step.setting)}</span>` : ""}
                <span class="muted">${num(step.cells_changed)} cell(s) changed${step.rows_removed ? ` · ${num(step.rows_removed)} row(s) removed` : ""}${(step.columns_removed || []).length ? ` · removed ${step.columns_removed.map(esc).join(", ")}` : ""}</span>
                ${step.note ? `<br><small class="muted">${esc(step.note)}</small>` : ""}</li>`).join("")}</ol>
            ${(cleaning.removed_rows || []).length ? `<h4 class="panel-title">Removed rows</h4>${table(["Row", "Step", "Reason"], cleaning.removed_rows.map(item =>
                `<tr><td class="mono">${item.row}</td><td>${esc(stepLabel[item.step] || item.step)}</td><td>${esc(item.reason)}${item.duplicate_of ? ` (row ${item.duplicate_of})` : ""}</td></tr>`))}` : ""}
            <h4 class="panel-title">Change log <span class="muted">(${num(cleaning.changes_total)}${cleaning.changes_truncated ? `, first ${num(changes.length)} shown` : ""})</span></h4>
            <div class="toolbar">
                <select class="select" data-step aria-label="Filter by step"><option value="">All steps</option>${[...new Set(changes.map(item => item.step))].map(key => `<option value="${key}">${esc(stepLabel[key] || key)}</option>`).join("")}</select>
                <div class="search"><input class="input" type="search" data-search placeholder="Search column or value"></div>
                <button class="btn btn-secondary btn-sm" type="button" data-act="log-csv">${AL.icon("download", 15)} Change log CSV</button>
                <span class="count" data-count-label></span>
            </div>
            <div data-log></div>`;

        const draw = () => {
            const step = panel.querySelector("[data-step]").value;
            const term = panel.querySelector("[data-search]").value.trim().toLowerCase();
            const list = changes.filter(item => (!step || item.step === step) &&
                (!term || [item.column, item.old, item.new].some(value => String(value ?? "").toLowerCase().includes(term))));
            panel.querySelector("[data-count-label]").textContent = `${list.length} of ${changes.length}`;
            panel.querySelector("[data-log]").innerHTML = list.length ? table(["Row", "Column", "Step", "Before", "After"], list.slice(0, 300).map(item => `<tr>
                <td class="mono">${item.row}</td><td>${esc(item.column)}</td><td><small>${esc(stepLabel[item.step] || item.step)}</small></td>
                <td class="diff-old">${item.old === "" || item.old == null ? '<em class="muted">blank</em>' : esc(item.old)}</td>
                <td class="diff-new">${item.new === "" || item.new == null ? '<em class="muted">blank</em>' : esc(item.new)}</td></tr>`)) +
                (list.length > 300 ? `<p class="muted">Showing 300 of ${list.length}. Download the CSV or the Excel report for all of them.</p>` : "")
                : empty(changes.length ? "No change matches the filter." : "Nothing needed changing.");
        };
        let timer;
        panel.querySelector("[data-step]").onchange = draw;
        panel.querySelector("[data-search]").oninput = () => { clearTimeout(timer); timer = setTimeout(draw, 150); };
        panel.querySelector('[data-act="log-csv"]').onclick = () => {
            if (!changes.length) return AL.toast("There are no changes to export.", "info");
            const rows = changes.map(item => ({ row: item.row, column: item.column, step: stepLabel[item.step] || item.step, before: item.old, after: item.new }));
            AL.saveBlob(new Blob([AL.toCsv(rows, ["row", "column", "step", "before", "after"])], { type: "text/csv" }), `${String(title).replace(/\.[^.]+$/, "")}_change_log.csv`);
            AL.toast(`Exported ${rows.length} changes.`, "success");
        };
        draw();
    }

    /* ---------------- 8. Findings (anomaly explorer from Phase 1) ---------------- */
    function renderFindingsTab(panel, record, anomalies, title) {
        const summary = anomalies.summary || {};
        const findings = anomalies.findings || [];
        panel.innerHTML = `
            <div class="notice">${AL.icon("info", 18)}<div>Row-level findings from business rules, statistics (IQR, z-score) and AI pattern detection.
                ${summary.ml_status && summary.ml_status !== "completed" ? `<br><small>AI pattern detection: ${esc(summary.ml_status)} — ${esc(summary.ml_reason || "")}</small>` : ""}
                For risk scores learnt from audited history, use <a href="/risk">Risk intelligence</a>.</div></div>
            <div class="toolbar"><button class="btn btn-secondary btn-sm" type="button" data-act="findings-csv">${AL.icon("download", 15)} Findings CSV</button></div>
            <section data-findings></section>`;
        const explorer = AL.renderFindings
            ? AL.renderFindings(panel.querySelector("[data-findings]"), findings, record.remidiation?.suggestions || [])
            : { rows: [] };
        panel.querySelector('[data-act="findings-csv"]').onclick = () => {
            if (!explorer.rows.length) return AL.toast("There are no findings to export.", "info");
            const rows = explorer.rows.map(f => ({ row: f.row, column: f.column, issue: f.issues.join("; "), detected_by: f.methods.map(m => AL.methodLabel ? AL.methodLabel(m) : m).join("; "),
                severity: f.severity, confidence: f.confidence === null ? "" : Math.round(f.confidence * 100), reason: f.message }));
            AL.saveBlob(new Blob([AL.toCsv(rows, ["row", "column", "issue", "detected_by", "severity", "confidence", "reason"])], { type: "text/csv" }), `${String(title).replace(/\.[^.]+$/, "")}_findings.csv`);
            AL.toast(`Exported ${rows.length} findings.`, "success");
        };
    }
})();
