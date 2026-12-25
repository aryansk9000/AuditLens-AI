/* ==========================================================================
   risk.js - Risk intelligence page (/risk), Phases 6, 7 and 8

   The risk engines are trained in the IDE (mlservices) and run in the backend. This page shows what each engine has learnt (in plain language), scores a file
   from the library (POST /api/risk/scores) and shows every row's risk probability, band
   and reasons. "Unusual patterns" (Phase 7) shows how different a line is from normal
   business (0-100) instead of a probability. "Overall risk" (Phase 8) combines every check, shows which
   checks point at a line and lists possible new kinds of problems. No model or algorithm is named here.
   ========================================================================== */
(async function () {
    "use strict";

    const $ = AL.$;
    const esc = AL.escape;
    const num = AL.number;
    const GRADE_CLASS = { Excellent: "low", "Very good": "low", Good: "blue", Fair: "medium" };

    const user = await AL.requirePage("risk:use");
    if (!user) return;
    AL.mountShell();
    AL.setActive("risk");
    AL.setTitle("Risk intelligence", "Risk intelligence");
    document.querySelectorAll("[data-icon]").forEach(element => {
        const big = element.closest(".flow-step");
        element.outerHTML = big ? `<span class="${element.className}">${AL.icon(element.dataset.icon, 22)}</span>` : AL.icon(element.dataset.icon, 16);
    });

    let engines = [];
    let datasets = [];
    let task = "overall";
    let chart = null;

    const pct = (value, digits = 0) => value == null ? "—" : `${num(100 * value, digits)}%`;
    const badge = (text, cls = "") => `<span class="badge ${cls}">${esc(text)}</span>`;
    const empty = text => `<div class="empty">${AL.icon("info", 16)} ${esc(text)}</div>`;
    const table = (head, rows) => `<div class="table-wrap"><table><thead><tr>${head.map(h => `<th>${h}</th>`).join("")}</tr></thead><tbody>${rows.join("")}</tbody></table></div>`;
    const engineOf = key => engines.find(item => item.task === key);
    const reasonsHtml = reasons => (reasons || []).length
        ? `<ul class="reasons">${reasons.map(r => `<li>${esc(r.text)}</li>`).join("")}</ul>` : '<span class="muted">Nothing unusual</span>';
    // A calibrated probability is never truly certain, so the very top is shown as "99%+".
    const riskPct = score => score >= 0.995 ? "99%+" : pct(score, 1);
    // Unusual patterns: a degree of unusualness from 0 to 100, not a probability.
    const PATTERN_BANDS = { high: "Very unusual", medium: "Unusual", low: "Typical" };
    const points = score => score >= 0.995 ? "99+" : num(Math.round(100 * score));
    const percentile = value => value >= 0.9995 ? "all" : `${num(Math.floor(1000 * value) / 10, 1)}%`;
    const patternCell = r => `<div class="risk-score">${badge(PATTERN_BANDS[r.band], r.band)}<span class="mono">${points(r.score)}</span></div>
        <span class="score-bar" title="Unusualness ${points(r.score)} of 100"><i style="width:${Math.max(2, Math.min(100, 100 * r.score))}%"></i></span>
        ${r.band === "low" ? "" : `<small class="risk-more">more unusual than ${percentile(r.percentile)} ${r.percentile >= 0.9995 ? "normal lines on record" : "of normal lines"}</small>`}`;
    const riskCell = (score, band) => `<div class="risk-score">${badge(band, band)}<span class="mono">${riskPct(score)}</span></div>
        <span class="score-bar" title="Risk ${pct(score, 1)}"><i style="width:${Math.max(2, Math.min(100, 100 * score))}%"></i></span>`;

    // Overall risk: which independent checks point at a line.
    const CHECKS = { known: "Known problem", unusual: "Unusual", rules: "Audit rule" };
    const seenBy = r => (r.seen_by || []).length || r.new_kind
        ? `<div class="seen-by">${r.new_kind ? badge("Possible new kind", "blue") : ""}${(r.seen_by || []).map(key => badge(CHECKS[key] || key)).join("")}</div>` : "";

    function showError(error, statusId = "scoreStatus") {
        if (AL.handleAuthError(error)) return;
        if ($(statusId)) $(statusId).textContent = error.message;
        AL.toast(error.message, "error", 8000);
    }

    /* ---------------- engines ---------------- */
    function renderEngines() {
        $("engines").innerHTML = engines.map(item => {
            if (!item.ready) {
                return `<div class="engine-tile"><span class="eyebrow">${esc(item.label)}</span><strong>Not trained yet</strong>
                    <small>${esc(item.problem || `An analyst trains this engine from audited history in the IDE (see ${item.guide}). It appears here as soon as it is ready.`)}</small></div>`;
            }
            const t = item.test;
            const unit = item.task === "vendor" ? "vendors" : "invoice lines";
            if (!t) {                                     // unusual patterns, learnt without audited labels
                return `<div class="engine-tile ready"><span class="eyebrow">${esc(item.label)}</span><strong>Ready ${badge("Quality not measured", "blue")}</strong>
                    <small>${esc(item.short)}</small>
                    <small>Learnt from ${num(item.examples)} invoice lines without audited results · trained ${esc(AL.date(item.trainedAt))}</small></div>`;
            }
            return `<div class="engine-tile ready">
                <span class="eyebrow">${esc(item.label)}</span>
                <strong>${esc(item.quality.grade)} ${badge("Ready", "low")}</strong>
                <small>${esc(item.short)}</small>
                <div class="mini-stats">
                    <span><small>Caught</small><b>${pct(t.recall)}</b><em>of irregular ${unit}</em></span>
                    <span><small>Alerts right</small><b>${pct(t.precision)}</b><em>precision</em></span>
                    ${t.top ? `<span><small>Top ${t.top.share} %</small><b>${pct(t.top.recall)}</b><em>of problems found</em></span>` : ""}
                </div>
                <small>Learnt from ${item.task === "pattern" ? `${num(item.examples - item.irregularExamples)} normal invoice lines, without being shown any problem,`
                    : `${num(item.examples)} audited ${esc(item.unit)}s (${num(item.irregularExamples)} irregular),`} tested on ${num(t.rows)} it had never seen · trained ${esc(AL.date(item.trainedAt))}</small>
                ${item.signals.length ? `<div class="chips">${item.signals.map(s => `<span class="chip">${esc(s)}</span>`).join("")}</div>
                    <small class="muted">Signals it relies on most</small>` : ""}
            </div>`;
        }).join("");
    }

    /* ---------------- score form ---------------- */
    function renderTasks() {
        $("taskPick").innerHTML = engines.map(item => `
            <button class="task-option ${item.task === task ? "active" : ""}" type="button" role="radio" aria-checked="${item.task === task}" data-task="${item.task}" ${item.ready ? "" : "disabled"}>
                <strong>${esc(item.label)} ${item.ready ? "" : badge("Not trained yet", "medium")}</strong><small>${esc(item.short)}</small></button>`).join("");
        updateScoreState();
    }

    $("taskPick").onclick = event => {
        const button = event.target.closest("[data-task]");
        if (!button || button.disabled) return;
        task = button.dataset.task;
        renderTasks();
    };

    function renderDatasets(selected) {
        const usable = datasets.filter(item => item.status !== "invalid");
        $("scoreDataset").innerHTML = usable.length
            ? `<option value="">Choose a file…</option>` + usable.map(item => `<option value="${item.id}">${esc(item.originalName)} (${num(item.rows)} rows)</option>`).join("")
            : `<option value="">Your library is empty: upload a file first</option>`;
        if (selected && usable.some(item => item.id === selected)) $("scoreDataset").value = selected;
        updateScoreState();
    }

    function updateScoreState() {
        $("score").disabled = !engineOf(task)?.ready || !$("scoreDataset").value || $("score").classList.contains("loading");
    }

    $("scoreDataset").onchange = updateScoreState;

    $("score").onclick = async () => {
        const button = $("score");
        let timer = null;
        try {
            AL.setBusy(button, true);
            const started = Date.now();
            timer = setInterval(() => { $("scoreStatus").textContent = `Scoring every row… ${Math.round((Date.now() - started) / 1000)} s`; }, 500);
            const record = await AL.api("/api/risk/scores", AL.json("POST", { task, datasetId: $("scoreDataset").value }));
            $("scoreStatus").textContent = "";
            const unit = record.task === "vendor" ? "vendors" : "rows";
            AL.toast(`${num(record.summary.rows)} ${unit} scored: ${num(record.summary.bands.high)} ${record.task === "pattern" ? "very unusual" : "high risk"}.`, "success", 6000);
            showScore(record);
            loadHistory();
        } catch (error) {
            showError(error);
        } finally {
            clearInterval(timer);
            AL.setBusy(button, false);
            updateScoreState();
        }
    };

    /* ---------------- history ---------------- */
    async function loadHistory() {
        try {
            const { scores } = await AL.api("/api/risk/scores");
            $("history").innerHTML = scores.length ? table(["Date", "What", "File", "Scored", "High", "Medium", "Low", ""],
                scores.map(item => `<tr>
                    <td>${esc(AL.date(item.createdAt))}<br><small class="muted">${esc(item.createdByName || "")}</small></td>
                    <td>${esc(item.taskLabel)}</td><td class="wrap">${esc(item.dataset?.name || "—")}</td>
                    <td>${num(item.summary.rows)}</td><td>${badge(num(item.summary.bands.high), item.summary.bands.high ? "high" : "")}</td>
                    <td>${num(item.summary.bands.medium)}</td><td>${num(item.summary.bands.low)}</td>
                    <td><button class="btn btn-ghost btn-sm" type="button" data-open="${item.id}">${AL.icon("eye", 15)} Open</button></td></tr>`))
                : empty("No files scored yet.");
        } catch (error) {
            if (!AL.handleAuthError(error)) $("history").innerHTML = `<div class="empty">${esc(error.message)}</div>`;
        }
    }

    $("history").onclick = async event => {
        const open = event.target.closest("[data-open]");
        if (!open) return;
        AL.setBusy(open, true);
        try { showScore(await AL.api(`/api/risk/scores/${encodeURIComponent(open.dataset.open)}`)); } catch (error) { showError(error); } finally { AL.setBusy(open, false); }
    };

    /* ---------------- results ---------------- */
    function kpi(icon, label, value, decimals, foot, color) {
        return `<div class="kpi reveal" style="--kpi-color:${color};cursor:default">
            <span class="kpi-top">${label}${AL.icon(icon, 18)}</span>
            <strong data-count="${value ?? ""}" data-dec="${decimals}">—</strong><small>${foot}</small></div>`;
    }

    function showScore(record) {
        if (chart) { chart.destroy(); chart = null; }
        history.replaceState(null, "", `?score=${record.id}`);
        const s = record.summary;
        const isPattern = record.task === "pattern";
        const isTx = record.task !== "vendor";                     // one row per invoice line
        const unit = isTx ? "invoice lines" : "vendors";
        const threshold = s.threshold;
        const isOverall = record.task === "overall";
        const newRows = record.newRows || [];
        const watch = isPattern ? s.watch : threshold / 2;
        const bandName = b => isPattern ? PATTERN_BANDS[b] : b[0].toUpperCase() + b.slice(1);
        $("report").classList.remove("hidden");
        $("report").innerHTML = `
            <div class="result-head reveal">
                <div><span class="eyebrow">${esc(record.taskLabel)}</span>
                    <h2>${num(s.bands.high)} ${isPattern ? "very unusual" : "high-risk"} ${unit} of ${num(s.rows)}</h2>
                    <p>${esc(record.dataset?.name || "")} · scored by ${esc(record.createdByName)}, ${esc(AL.date(record.createdAt))}
                        · engine trained ${esc(AL.date(record.engine.trainedAt))} (${esc(record.engine.quality.grade.toLowerCase())})</p></div>
                <div class="result-actions">
                    ${record.csv_url ? `<button class="btn btn-primary" type="button" data-act="csv">${AL.icon("download", 16)} All scores (CSV)</button>` : ""}
                </div>
            </div>
            ${record.notes.length ? `<div class="notice reveal">${AL.icon("info", 16)}<span>${record.notes.map(esc).join("<br>")}</span></div>` : ""}
            <div class="kpi-grid ${isTx ? "kpi-5" : "kpi-4"}">
                ${kpi("rows", `${isTx ? "Invoice lines" : "Vendors"} scored`, s.rows, 0, isTx && s.span ? `${s.span[0]} to ${s.span[1]}` : `latest ${s.period || "period"}: ${s.latest_period || "—"}`, "#13253f")}
                ${kpi("flag", isPattern ? "Very unusual" : "High risk", s.bands.high, 0, isPattern ? `score ${points(threshold)} or more` : `probability ≥ ${pct(threshold)}`, "#d93a3a")}
                ${kpi("alert", isPattern ? "Unusual" : "Medium risk", s.bands.medium, 0, isPattern ? `score ${points(watch)} to ${points(threshold)}` : `probability ≥ ${pct(watch)}${isOverall ? ", a serious rule or a new kind" : ""}`, "#e0930f")}
                ${isPattern ? kpi("check", "Typical", s.bands.low, 0, "look like normal business", "#1fa35f") : kpi("check", "Expected problems", s.expected_irregular, 1, `sum of all probabilities`, "#1fa35f")}
                ${isTx ? kpi("money", isPattern ? "Amount on very unusual lines" : "Amount on high-risk lines", s.flagged_amount, 2, "to review first", "#2e6bd9") : ""}
            </div>
            <div class="card">
                <div class="split report-split">
                    <div><h4 class="panel-title">${AL.icon("activity", 16)} ${isPattern ? "How unusual the lines are" : "How risk is spread"}</h4><div class="chart-box tall"><canvas id="histChart"></canvas></div></div>
                    <div>${isTx ? `<h4 class="panel-title">${AL.icon("truck", 16)} Vendors with the most ${isPattern ? "very unusual" : "high-risk"} lines</h4>
                        ${(s.top_vendors || []).length ? table(["Vendor", isPattern ? "Very unusual lines" : "High-risk lines", "Amount", isPattern ? "Highest score" : "Highest risk"], s.top_vendors.map(v =>
                            `<tr><td>${esc(v.vendor)}</td><td>${num(v.lines)}</td><td class="mono">${num(v.amount, 2)}</td><td class="mono">${isPattern ? points(v.max_score) : riskPct(v.max_score)}</td></tr>`)) : empty(isPattern ? "No very unusual lines." : "No high-risk lines.")}`
                        : `<h4 class="panel-title">${AL.icon("info", 16)} What the risk means</h4>
                        <p>The probability that the vendor sends at least one irregular invoice line in the ${esc(s.period || "period")} after ${esc(s.latest_period || "its latest one")},
                            judged from how it invoiced in its latest ${esc(s.period || "period")}. The Vendors page shows these scores too.</p>
                        <p class="muted small">Probabilities are calibrated: of vendors rated 30 %, about 3 in 10 had a problem in the audited history.</p>`}</div>
                </div>
                ${isOverall ? `<div class="split report-split" id="checksCard">
                    <div><h4 class="panel-title">${AL.icon("shield", 16)} How many checks agree</h4>
                        ${table(["Checks that point at the line", "Invoice lines"], [["3", "All three: check these first"], ["2", "Two of three"], ["1", "Only one"]].map(([n, text]) =>
                            `<tr><td>${text}</td><td>${num(s.agreement?.[n] || 0)}</td></tr>`))}
                        <p class="muted small">The checks work independently: known problems, unusual patterns and audit rules.
                            ${s.new_kinds ? `${num(s.new_kinds)} line(s) look unusual but resemble no known problem: a possible new kind of problem.` : ""}</p></div>
                    <div><h4 class="panel-title">${AL.icon("audit", 16)} Audit rules broken</h4>
                        ${(s.rules || []).length ? table(["Rule", "Severity", "Invoice lines"], s.rules.map(rule => `<tr><td>${esc(rule.label)}</td><td>${badge(rule.severity, rule.severity)}</td><td>${num(rule.lines)}</td></tr>`))
                            : empty("No audit rule is broken.")}</div>
                </div>` : ""}
                <div class="toolbar"><h4 class="panel-title">${AL.icon("flag", 16)} ${isPattern ? "Most unusual invoice lines" : isTx ? "Riskiest invoice lines" : "Vendors by risk"}${s.listed < s.rows ? ` (top ${num(s.listed)})` : ""}</h4>
                    <div class="chips" id="bandFilter">${["all", "high", "medium", "low"].map(b => `<button class="chip ${b === "all" ? "active" : ""}" type="button" data-band="${b}">${b === "all" ? "All" : bandName(b)}</button>`).join("")}${newRows.length ? `<button class="chip" type="button" data-band="new">Possible new kinds (${num(s.new_kinds)})</button>` : ""}</div></div>
                <div id="scoreRows"></div>
            </div>`;

        const PAGE = 50;
        let band = "all";
        let shown = PAGE;
        const renderRows = () => {
            const rows = band === "new" ? newRows : record.rows.filter(r => band === "all" || r.band === band);
            $("scoreRows").innerHTML = rows.length ? table(["#", isPattern ? "Unusualness" : "Risk", isTx ? "Invoice line" : "Vendor", isTx ? "Amount" : "Spend", "Why"],
                rows.slice(0, shown).map(r => `<tr><td class="mono">${r.rank}</td><td>${isPattern ? patternCell(r) : riskCell(r.score, r.band)}</td>
                    ${isTx ? `<td class="line"><strong>${esc(r.vendor)}</strong><br><small class="muted">${esc(r.item || "—")} · ${esc(r.invoice || "no invoice no.")} · ${esc(r.date || "no date")} · row ${r.row}</small></td>
                        <td class="mono nowrap">${num(r.amount, 2)}</td>`
                        : `<td class="line"><strong>${esc(r.vendor)}</strong><br><small class="muted">${esc(r.period)} · ${num(r.lines)} line(s)</small></td>
                        <td class="mono nowrap">${num(r.spend, 2)}</td>`}
                    <td class="why">${reasonsHtml(r.reasons)}${isOverall ? seenBy(r) : ""}</td></tr>`))
                + (rows.length > shown ? `<div class="more-row"><span class="muted small">Showing ${num(shown)} of ${num(rows.length)}${s.listed < s.rows && band !== "new" ? ` (the ${isPattern ? "most unusual" : "riskiest"} ${num(s.listed)} are listed; the CSV has all ${num(s.rows)})` : ""}</span>
                    <button class="btn btn-secondary btn-sm" type="button" data-more>Show ${num(Math.min(PAGE, rows.length - shown))} more</button></div>` : "")
                : empty("No rows in this band.");
        };
        $("scoreRows").onclick = event => {
            if (!event.target.closest("[data-more]")) return;
            shown += PAGE;
            renderRows();
        };
        $("bandFilter").onclick = event => {
            const chip = event.target.closest("[data-band]");
            if (!chip) return;
            $("bandFilter").querySelectorAll(".chip").forEach(item => item.classList.toggle("active", item === chip));
            band = chip.dataset.band;
            shown = PAGE;
            renderRows();
        };
        renderRows();
        $("report").onclick = async event => {
            if (!event.target.closest("[data-act='csv']")) return;
            try { await AL.downloadProtected(record.csv_url, `risk_scores_${record.task}.csv`); } catch (error) { showError(error); }
        };

        const canvas = $("histChart");
        if (!AL.chartsReady()) {
            canvas.parentElement.innerHTML = '<div class="chart-empty">Charts need an internet connection<br>(Chart.js loads from a CDN).</div>';
        } else {
            chart = new Chart(canvas, {
                type: "bar",
                data: { labels: s.histogram.map((_, i) => `${i * 10}–${(i + 1) * 10}${isPattern ? "" : " %"}`),
                    datasets: [{ data: s.histogram, borderRadius: 4,
                        backgroundColor: s.histogram.map((_, i) => (i + 0.5) / 10 >= threshold ? AL.colors.red : (i + 0.5) / 10 >= watch ? AL.colors.amber : AL.colors.green) }] },
                options: { maintainAspectRatio: false, plugins: { legend: { display: false } },
                    scales: { x: { title: { display: true, text: isPattern ? "Unusualness (0 to 100)" : "Risk probability" } }, y: { title: { display: true, text: unit } } } }
            });
        }
        $("report").querySelectorAll("[data-count]").forEach(element =>
            AL.countUp(element, element.dataset.count === "" ? null : Number(element.dataset.count), Number(element.dataset.dec)));
        AL.reveal($("report"));
        setTimeout(() => $("report").scrollIntoView({ behavior: AL.reducedMotion ? "auto" : "smooth", block: "start" }), 120);
    }

    /* ---------------- start ---------------- */
    try {
        const params = new URLSearchParams(location.search);
        const [status, library] = await Promise.all([AL.api("/api/risk/status"), AL.api("/api/datasets?limit=500")]);
        engines = status.engines;
        datasets = library.datasets;
        if (!engineOf(task)?.ready) task = engines.find(item => item.ready)?.task || task;
        renderEngines();
        renderTasks();
        renderDatasets(params.get("dataset"));
        AL.reveal();
        loadHistory();
        if (params.get("score")) showScore(await AL.api(`/api/risk/scores/${encodeURIComponent(params.get("score"))}`));
    } catch (error) {
        if (!AL.handleAuthError(error)) {
            $("engines").innerHTML = `<div class="empty">${esc(error.message)}</div>`;
            AL.toast(error.message, "error");
        }
    }
})();
