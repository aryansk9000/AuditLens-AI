/* ==========================================================================
   dashboard.js - the company dashboard (/dashboard), Phase 9

   One request (GET /api/dashboard?period=...) brings everything. The management report uses the
   same numbers. Every chart has a table view, which is also used when Chart.js cannot load.
   No model or algorithm is named here.
   ========================================================================== */
(async function () {
    "use strict";

    const $ = AL.$;
    const esc = AL.escape;
    const num = AL.number;

    const user = await AL.requirePage("dashboard:read");
    if (!user) return;
    AL.mountShell();
    AL.setActive("dashboard");
    AL.setTitle("Overview", "Dashboard");
    $("greeting").textContent = `Hello, ${String(user.name || "").split(" ")[0]}`;
    $("reportLink").innerHTML = `${AL.icon("download", 16)} Create report`;

    const LEVELS = { high: ["Act first", AL.colors.red], medium: ["Review", AL.colors.amber], low: ["In order", AL.colors.green] };
    const SEVERITY = { high: AL.colors.red, medium: AL.colors.amber, low: AL.colors.green };
    let period = new URLSearchParams(location.search).get("period") || "90d";
    let charts = [];
    let requestNo = 0;

    const badge = (text, cls = "") => `<span class="badge ${cls}">${esc(text)}</span>`;
    const empty = text => `<div class="empty">${AL.icon("info", 16)} ${esc(text)}</div>`;
    const table = (head, rows) => `<div class="table-wrap"><table><thead><tr>${head.map(h => `<th>${esc(h)}</th>`).join("")}</tr></thead><tbody>${rows.join("")}</tbody></table></div>`;
    const day = value => value ? new Date(value).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "—";
    const riskPct = score => score >= 0.995 ? "99%+" : `${num(100 * score, 1)}%`;
    const short = (text, length = window.innerWidth < 680 ? 16 : 30) => String(text).length > length ? `${String(text).slice(0, length - 1)}…` : String(text);

    /* ---------------- tiles, messages, first steps ---------------- */
    function tile({ icon, label, value, decimals = 0, unit = "", foot, color, href }) {
        return `<a class="kpi reveal" style="--kpi-color:${color}" href="${esc(href)}">
            <span class="kpi-top">${esc(label)}${AL.icon(icon, 18)}</span>
            <strong>${unit ? `<span class="unit">${esc(unit)}</span> ` : ""}<span data-count="${value ?? ""}" data-dec="${decimals}">—</span></strong><small>${foot}</small></a>`;
    }

    function tiles(o) {
        const { audit: a, risk: r, quality: q, savings: s, library: l } = o;
        const currency = o.company.currency;
        const auditHref = a ? `/audit.html?audit=${a.id}` : "/audit.html";
        return `<div class="dash-tiles">
            ${tile({ icon: "rows", label: "Files in the library", value: l.files, foot: `${num(l.rows)} rows · ${num(l.added)} added in this period`, color: "#13253f", href: "/datasets" })}
            ${tile({ icon: "check", label: "Data quality", value: q?.averageBefore, decimals: 1, foot: q ? `average of ${num(q.files)} file(s), out of 100` : "no file analysed in this period", color: AL.colors.green, href: AL.historyPath(user) })}
            ${tile({ icon: "flag", label: "Audit findings", value: a?.findings.total, foot: a ? `${num(a.openHigh)} high-severity still open` : "no audit in this period", color: AL.colors.red, href: auditHref })}
            ${tile({ icon: "alert", label: "Open exposure", value: a?.openExposure, unit: a ? currency : "", foot: a ? "potential, still to be reviewed" : "no audit in this period", color: AL.colors.amber, href: auditHref })}
            ${tile({ icon: "brain", label: "High-risk invoice lines", value: r?.bands.high, foot: r ? `of ${num(r.rows)} · ${esc(currency)} ${num(r.amount)} on them` : "no file scored in this period", color: AL.colors.red, href: r ? `/risk?score=${r.id}` : "/risk" })}
            ${tile({ icon: "shield", label: "Verified savings", value: s.amount, unit: currency, foot: s.audits ? `from ${num(s.audits)} reviewed audit(s)` : "none recorded in this period", color: AL.colors.green, href: auditHref })}
        </div>`;
    }

    function messages(o) {
        return `<section class="card reveal"><div class="panel-head"><div><h3>What needs attention</h3><p>Most important first.</p></div></div>
            ${o.messages.length ? `<ul class="attention">${o.messages.map(item => `<li>${badge(LEVELS[item.level][0], item.level)}<span>${esc(item.text)}</span>
                ${item.href ? `<a href="${esc(item.href)}">Open</a>` : ""}</li>`).join("")}</ul>` : empty("Nothing to show for this period yet.")}</section>`;
    }

    function steps(o) {
        if (o.setup.every(step => step.done)) return "";
        const allowed = { "/auditlens": "analysis:run" };
        return `<section class="card reveal"><div class="panel-head"><div><h3>First steps</h3><p>${o.setup.filter(step => step.done).length} of ${o.setup.length} done. The dashboard fills up as you go.</p></div></div>
            <div class="steps">${o.setup.map((step, index) => {
                const inner = `<span class="num">${step.done ? AL.icon("check", 14) : index + 1}</span><span>${esc(step.label)}${step.done ? '<span class="sr-only"> (done)</span>' : ""}</span>`;
                return !allowed[step.href] || AL.can(allowed[step.href]) ? `<a class="step ${step.done ? "done" : ""}" href="${step.href}">${inner}</a>` : `<span class="step ${step.done ? "done" : ""}">${inner}</span>`;
            }).join("")}</div></section>`;
    }

    /* ---------------- charts (each with a table view) ---------------- */
    function chartCard(id, title, text, height, legend = "") {
        return `<section class="card reveal" data-chart="${id}"><div class="panel-head"><div><h3>${esc(title)}</h3><p>${esc(text)}</p></div>
            <button class="link-btn" type="button" data-toggle="${id}" aria-expanded="false">Show table</button></div>
            <div data-plot><div class="chart-box" style="height:${height}px"><canvas id="${id}" role="img" aria-label="${esc(title)}. Use Show table for the values."></canvas></div>${legend}</div>
            <div data-table class="hidden"></div></section>`;
    }
    const legend = items => `<div class="legend">${items.map(([label, color]) => `<span><i style="background:${color}"></i>${esc(label)}</span>`).join("")}</div>`;
    const barHeight = count => 34 * count + 34;

    // Value at the end of every bar.
    const endLabels = format => ({ id: "endLabels", afterDatasetsDraw(chart) {
        const { ctx } = chart;
        ctx.save();
        ctx.font = "600 12px 'Plus Jakarta Sans', sans-serif";
        ctx.fillStyle = "#2b3d55";
        ctx.textBaseline = "middle";
        chart.getDatasetMeta(0).data.forEach((bar, index) => ctx.fillText(format(chart.data.datasets[0].data[index]), bar.x + 6, bar.y));
        ctx.restore();
    } });

    function horizontalBars(id, labels, values, colors, { format = num, max, tooltip }) {
        charts.push(new Chart($(id), {
            type: "bar", plugins: [endLabels(format)],
            data: { labels: labels.map(label => short(label)), datasets: [{ data: values, backgroundColor: colors, maxBarThickness: 18, borderRadius: { topRight: 4, bottomRight: 4 }, borderSkipped: "start" }] },
            options: { indexAxis: "y", maintainAspectRatio: false, layout: { padding: { right: 46 } }, interaction: { mode: "nearest", axis: "y", intersect: false },
                plugins: { legend: { display: false }, tooltip: { displayColors: false, callbacks: { title: items => labels[items[0].dataIndex], label: item => tooltip(item.dataIndex) } } },
                scales: { x: { display: false, beginAtZero: true, max }, y: { grid: { display: false }, border: { color: "#d8e5dc" }, ticks: { color: "#2b3d55", autoSkip: false } } } }
        }));
    }

    function chartPanels(o) {
        const { audit: a, risk: r, quality: q } = o;
        const currency = o.company.currency;
        const panels = [];
        if (a?.byCheck.length) {
            const items = a.byCheck.slice(0, 8);
            panels.push({ id: "checkChart", title: "Audit findings by check", text: `Latest audit, ${day(a.at)}${a.byCheck.length > 8 ? ` · the 8 most serious of ${a.byCheck.length} checks` : ""}`, height: barHeight(items.length),
                legend: legend([["High severity", SEVERITY.high], ["Medium", SEVERITY.medium], ["Low", SEVERITY.low]]),
                draw: () => horizontalBars("checkChart", items.map(i => i.label), items.map(i => i.count), items.map(i => SEVERITY[i.severity]), {
                    tooltip: n => [`${num(items[n].count)} finding(s), ${items[n].severity} severity`, `Exposure ${currency} ${num(items[n].exposure, 2)}`] }),
                table: table(["Check", "Severity", "Findings", "Closed", `Exposure (${currency})`], a.byCheck.map(i => `<tr><td>${esc(i.label)}</td><td>${badge(i.severity, i.severity)}</td><td>${num(i.count)}</td><td>${num(i.closed)}</td><td class="mono">${num(i.exposure, 2)}</td></tr>`)) });
        }
        if (r?.vendors.length) {
            const items = r.vendors.slice(0, 8);
            panels.push({ id: "vendorChart", title: "High-risk lines by vendor", text: `${r.file}, scored ${day(r.at)}${r.complete ? "" : " · counted in the 1,000 riskiest lines"}`, height: barHeight(items.length),
                draw: () => horizontalBars("vendorChart", items.map(i => i.vendor), items.map(i => i.lines), AL.colors.blue, {
                    tooltip: n => [`${num(items[n].lines)} high-risk line(s)`, `${currency} ${num(items[n].amount, 2)}`] }),
                table: table(["Vendor", "High-risk lines", `Amount (${currency})`], r.vendors.map(i => `<tr><td>${esc(i.vendor)}</td><td>${num(i.lines)}</td><td class="mono">${num(i.amount, 2)}</td></tr>`)) });
        }
        if (q) {
            const items = q.list.slice(0, 8);
            panels.push({ id: "qualityChart", title: "Data quality by file", text: `Score out of 100 before cleaning, lowest first${q.files > 8 ? ` · 8 of ${q.files} files` : ""}`, height: barHeight(items.length),
                draw: () => horizontalBars("qualityChart", items.map(i => i.name), items.map(i => i.before), AL.colors.blue, { max: 100, format: value => num(value, 1),
                    tooltip: n => [`Before cleaning ${num(items[n].before, 1)}`, `After cleaning ${num(items[n].after, 1)}`, `Analysed ${day(items[n].at)}`] }),
                table: table(["File", "Before", "After", "Grade", "Analysed"], q.list.map(i => `<tr><td class="wrap-any">${esc(i.name)}</td><td>${num(i.before, 1)}</td><td>${num(i.after, 1)}</td><td>${esc(i.grade || "—")}</td><td>${esc(day(i.at))}</td></tr>`)) });
        }
        if (a && a.history.length > 1) {
            const items = a.history;
            const bars = (label, values, color) => ({ label, data: values, backgroundColor: color, barThickness: items.length > 8 ? 12 : 20, borderRadius: { topLeft: 4, topRight: 4 }, borderColor: "#fff", borderWidth: { left: 1, right: 1 } });
            panels.push({ id: "savingChart", title: "Exposure found and savings verified", text: `Each audit on its own (${currency}). Audits can cover the same invoices, so do not add them up.`, height: 260,
                legend: legend([["Potential exposure", AL.colors.blue], ["Verified savings", AL.colors.green]]),
                draw: () => charts.push(new Chart($("savingChart"), { type: "bar",
                    data: { labels: items.map(i => new Date(i.at).toLocaleDateString(undefined, { day: "numeric", month: "short" })),
                        datasets: [bars("Potential exposure", items.map(i => i.exposure), AL.colors.blue), bars("Verified savings", items.map(i => i.saved), AL.colors.green)] },
                    options: { maintainAspectRatio: false, interaction: { mode: "index", intersect: false },
                        plugins: { legend: { display: false }, tooltip: { callbacks: { label: item => `${item.dataset.label}: ${item.raw === null ? "not reviewed" : `${currency} ${num(item.raw, 2)}`}` } } },
                        scales: { x: { grid: { display: false } }, y: { beginAtZero: true, border: { display: false }, grid: { color: AL.colors.line }, ticks: { maxTicksLimit: 5, callback: value => Intl.NumberFormat(undefined, { notation: "compact" }).format(value) } } } } })),
                table: table(["Audit", "Findings", `Exposure (${currency})`, `Verified savings (${currency})`], items.map(i => `<tr><td>${esc(day(i.at))}</td><td>${num(i.findings)}</td><td class="mono">${num(i.exposure, 2)}</td><td class="mono">${i.saved === null ? "not reviewed" : num(i.saved, 2)}</td></tr>`)) });
        }
        return panels;
    }

    /* ---------------- lists ---------------- */
    function listCard(title, text, body, href, wide = false) {
        return `<section class="card reveal ${wide ? "wide" : ""}"><div class="panel-head"><div><h3>${esc(title)}</h3><p>${esc(text)}</p></div>${href ? `<a class="link-btn" href="${esc(href)}">Open</a>` : ""}</div>${body}</section>`;
    }

    function lists(o) {
        const { audit: a, risk: r, vendors: v } = o;
        const currency = o.company.currency;
        const out = [];
        if (r?.top.length) out.push(listCard("Riskiest invoice lines", `${r.label}, ${r.file}`, table(["Risk", "Invoice line", `Amount (${currency})`],
            r.top.slice(0, 6).map(i => `<tr><td>${badge(riskPct(i.score), "high")}</td><td class="wrap-any"><strong>${esc(i.vendor)}</strong> <small class="muted">${esc(i.invoice || `row ${i.row}`)}</small><small class="reason">${esc(i.reasons[0] || "")}</small></td><td class="mono">${num(i.amount, 2)}</td></tr>`)), `/risk?score=${r.id}`));
        if (a?.largest.length) out.push(listCard("Largest open findings", `Latest audit, ${day(a.at)}`, table(["Severity", "Finding", `Exposure (${currency})`],
            a.largest.slice(0, 6).map(i => `<tr><td>${badge(i.severity, i.severity)}</td><td class="wrap-any"><strong>${esc(i.label)}</strong><br><small>${esc(i.message)}</small></td><td class="mono">${num(i.exposure, 2)}</td></tr>`)), `/audit.html?audit=${a.id}`));
        if (v.list.length) out.push(listCard("Vendors to watch", `${num(v.flagged)} flagged. Sorted by how many checks agree, then by amount.`, table(
            ["Vendor", "Checks that agree", "High-risk lines", `Amount on them (${currency})`, "High findings", `Exposure (${currency})`, "Vendor risk"],
            v.list.slice(0, 8).map(i => `<tr><td><strong>${esc(i.vendor)}</strong>${i.status && i.status !== "active" ? ` ${badge(i.status.replace("_", " "), "medium")}` : ""}</td><td>${num(i.checks)} of 3</td><td>${num(i.highLines)}</td>
                <td class="mono">${num(i.amount, 2)}</td><td>${num(i.highFindings)}</td><td class="mono">${num(i.exposure, 2)}</td><td>${i.risk === null ? '<span class="muted">not scored</span>' : badge(riskPct(i.risk), i.band)}</td></tr>`)), "/vendors", true));
        if (AL.can("activity:read")) out.push(listCard("Recent activity", "The latest actions of your team, in any period", '<div id="activity"><div class="empty">Loading…</div></div>', "/team", true));
        return out.length ? `<div class="dash-grid">${out.join("")}</div>` : "";
    }

    async function loadActivity() {
        if (!$("activity")) return;
        try {
            const { activity } = await AL.api("/api/activity?limit=8");
            if ($("activity")) $("activity").innerHTML = AL.activityList(activity);
        } catch (error) {
            if (!AL.handleAuthError(error) && $("activity")) $("activity").innerHTML = empty(error.message);
        }
    }

    /* ---------------- draw ---------------- */
    function toggle(id, showTable) {
        const card = document.querySelector(`[data-chart="${id}"]`);
        card.querySelector("[data-plot]").classList.toggle("hidden", showTable);
        card.querySelector("[data-table]").classList.toggle("hidden", !showTable);
        const button = card.querySelector("[data-toggle]");
        button.textContent = showTable ? "Show chart" : "Show table";
        button.setAttribute("aria-expanded", String(showTable));
    }

    function render(o) {
        charts.forEach(chart => chart.destroy());
        charts = [];
        $("companyName").textContent = o.company.name;
        $("periodText").textContent = o.period.from ? `${o.period.label}: ${day(o.period.from)} to ${day(o.period.to)}` : `${o.period.label}, until ${day(o.period.to)}`;
        $("periods").innerHTML = o.periods.map(item => `<button class="chip ${item.key === o.period.key ? "active" : ""}" type="button" aria-pressed="${item.key === o.period.key}" data-period="${item.key}">${esc(item.label)}</button>`).join("");
        $("reportLink").href = `/reports?period=${o.period.key}`;
        const panels = chartPanels(o);
        $("dash").innerHTML = steps(o) + tiles(o) + messages(o)
            + (panels.length ? `<div class="dash-grid">${panels.map(p => chartCard(p.id, p.title, p.text, p.height, p.legend)).join("")}</div>` : "") + lists(o);
        for (const panel of panels) {
            document.querySelector(`[data-chart="${panel.id}"] [data-table]`).innerHTML = panel.table;
            if (AL.chartsReady()) panel.draw();
            else { toggle(panel.id, true); document.querySelector(`[data-toggle="${panel.id}"]`).classList.add("hidden"); }
        }
        $("dash").querySelectorAll("[data-count]").forEach(element =>
            AL.countUp(element, element.dataset.count === "" ? null : Number(element.dataset.count), Number(element.dataset.dec)));
        AL.reveal($("dash"));
        loadActivity();
    }

    async function load() {
        const mine = ++requestNo;                                  // a slow older answer must not replace a newer one
        try {
            const overview = await AL.api(`/api/dashboard?period=${encodeURIComponent(period)}`);
            if (mine === requestNo) render(overview);
        } catch (error) {
            if (mine !== requestNo || AL.handleAuthError(error)) return;
            if (error.code === "VALIDATION_ERROR" && period !== "90d") { period = "90d"; load(); return; }      // an old or mistyped link
            $("dash").innerHTML = empty(error.message);
            AL.toast(error.message, "error");
        }
    }

    $("periods").onclick = event => {
        const chip = event.target.closest("[data-period]");
        if (!chip || chip.dataset.period === period) return;
        period = chip.dataset.period;
        history.replaceState(null, "", `?period=${period}`);
        $("periods").querySelectorAll(".chip").forEach(item => item.classList.toggle("active", item === chip));
        load();
    };
    $("dash").onclick = event => {
        const button = event.target.closest("[data-toggle]");
        if (button) toggle(button.dataset.toggle, button.getAttribute("aria-expanded") !== "true");
    };

    load();
})();
