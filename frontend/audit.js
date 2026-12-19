/* ==========================================================================
   audit.js - Business audit page (/audit.html)
   Sends orders/invoices (+ optional sales, inventory, history) CSV files to
   POST /api/business-audit, which runs mlservices/business_audit.py through
   Node's child_process and stores the result in MongoDB.
   ========================================================================== */
(async function () {
    "use strict";

    const $ = AL.$;
    const MAX_BYTES = 1500000;
    const SLOTS = [
        { name: "orders.csv", required: true, label: "Purchase orders", columns: "vendor,po,product,qty,price" },
        { name: "invoices.csv", required: true, label: "Invoices", columns: "vendor,invoice,po,product,qty,price" },
        { name: "sales.csv", required: false, label: "Sales (stock check)", columns: "product,qty" },
        { name: "inventory.csv", required: false, label: "Inventory (stock check)", columns: "product,opening,received,closing" },
        { name: "history.csv", required: false, label: "Past deliveries (risk)", columns: "vendor,product,price,late" }
    ];
    // Finding categories, worked out from the reason text produced by business_audit.py
    const CATEGORIES = [
        { key: "price", label: "Price mismatch", test: /Unit price/ },
        { key: "over", label: "Excess billing", test: /exceed/ },
        { key: "duplicate", label: "Duplicate invoice", test: /Repeated invoice/ },
        { key: "nopo", label: "No matching PO", test: /No matching order/ },
        { key: "outlier", label: "Unusual price", test: /historical/ },
        { key: "stock", label: "Inventory mismatch", test: /Expected closing|Missing inventory/ }
    ];

    // Only roles with "audit:run" may open this page (admin, analyst, finance manager).
    const user = await AL.requirePage("audit:run");
    if (!user) return;

    const selected = new Map(); // file name -> { file, rows }
    let audit = null;
    let category = "all";
    let riskChart = null;

    /* ---------- page setup ---------- */
    AL.mountShell();
    AL.setActive("audit");
    AL.setTitle("Cross-file verification", "Business audit");
    document.querySelectorAll("[data-icon]").forEach(element => {
        const size = element.classList.contains("drop-icon") ? 26 : element.closest(".flow-step") ? 22 : 16;
        element.outerHTML = element.classList.contains("drop-icon") || element.closest(".flow-step")
            ? `<span class="${element.className}">${AL.icon(element.dataset.icon, size)}</span>`
            : AL.icon(element.dataset.icon, size);
    });

    $("templates").innerHTML = SLOTS.map(slot => `
        <div class="template"><div><strong>${slot.name}</strong> <span class="badge ${slot.required ? "low" : ""}">${slot.required ? "required" : "optional"}</span>
            <code>${slot.columns}</code></div>
            <button class="btn btn-ghost btn-sm" type="button" data-template="${slot.name}">${AL.icon("download", 15)} Template</button></div>`).join("");
    $("templates").onclick = event => {
        const button = event.target.closest("[data-template]");
        if (!button) return;
        const slot = SLOTS.find(item => item.name === button.dataset.template);
        AL.saveBlob(new Blob([`${slot.columns}\r\n`], { type: "text/csv" }), slot.name);
        AL.toast(`${slot.name} template downloaded.`, "success");
    };

    /* ---------- choosing files ---------- */
    async function addFiles(fileList) {
        const ignored = [];
        for (const file of Array.from(fileList)) {
            const name = file.name.toLowerCase();
            if (!SLOTS.some(slot => slot.name === name)) { ignored.push(file.name); continue; }
            const text = await file.text();
            const rows = Math.max(0, text.split(/\r?\n/).filter(line => line.trim() !== "").length - 1);
            selected.set(name, { file, rows });
        }
        if (ignored.length) AL.toast(`Ignored ${ignored.length} file(s) with other names: ${ignored.slice(0, 4).join(", ")}${ignored.length > 4 ? "…" : ""}`, "info", 6000);
        $("files").value = "";
        $("folder").value = "";
        renderSlots();
    }

    function renderSlots() {
        $("slots").innerHTML = SLOTS.map(slot => {
            const item = selected.get(slot.name);
            return `<div class="slot ${item ? "ready" : ""}">
                <span class="tag">${slot.required ? "Required" : "Optional"}</span>
                <strong>${item ? AL.icon("check", 14) : AL.icon("file", 14)}${slot.name}</strong>
                <small>${item ? `${AL.number(item.rows)} rows · ${AL.bytes(item.file.size)}` : slot.label}</small></div>`;
        }).join("");
        const total = [...selected.values()].reduce((sum, item) => sum + item.file.size, 0);
        const hasRequired = selected.has("orders.csv") && selected.has("invoices.csv");
        const stockPair = selected.has("sales.csv") === selected.has("inventory.csv");
        $("run").disabled = !hasRequired;
        $("clearFiles").classList.toggle("hidden", selected.size === 0);
        let status = "";
        if (selected.size && !hasRequired) status = "Add both orders.csv and invoices.csv to run the audit.";
        else if (!stockPair) status = "For the stock check add both sales.csv and inventory.csv (or neither).";
        else if (total > MAX_BYTES) status = `These files total ${AL.bytes(total)}. The limit is 1.5 MB.`;
        $("status").textContent = status;
        $("status").style.color = "";
    }

    const drop = $("auditDrop");
    ["dragenter", "dragover"].forEach(type => drop.addEventListener(type, event => { event.preventDefault(); drop.classList.add("dragover"); }));
    drop.addEventListener("dragleave", event => { if (!drop.contains(event.relatedTarget)) drop.classList.remove("dragover"); });
    drop.addEventListener("drop", async event => {
        event.preventDefault();
        drop.classList.remove("dragover");
        const files = await filesFromDrop(event.dataTransfer);
        addFiles(files);
    });
    window.addEventListener("dragover", event => event.preventDefault());
    window.addEventListener("drop", event => event.preventDefault());
    drop.addEventListener("click", event => { if (!event.target.closest("button")) $("files").click(); });
    drop.addEventListener("keydown", event => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); $("files").click(); } });
    $("pickFiles").onclick = () => $("files").click();
    $("pickFolder").onclick = () => $("folder").click();
    $("files").onchange = event => addFiles(event.target.files);
    $("folder").onchange = event => addFiles(event.target.files);
    $("clearFiles").onclick = () => { selected.clear(); renderSlots(); };

    // A dropped folder is read entry by entry (works in Chrome, Edge and Firefox).
    async function filesFromDrop(dataTransfer) {
        const items = Array.from(dataTransfer.items || []);
        const entries = items.map(item => item.webkitGetAsEntry && item.webkitGetAsEntry()).filter(Boolean);
        if (!entries.length) return Array.from(dataTransfer.files || []);
        const files = [];
        const walk = entry => new Promise(resolve => {
            if (entry.isFile) return entry.file(file => { files.push(file); resolve(); }, () => resolve());
            if (!entry.isDirectory) return resolve();
            const reader = entry.createReader();
            const readAll = () => reader.readEntries(async batch => {
                if (!batch.length) return resolve();
                for (const child of batch) await walk(child);
                readAll();
            }, () => resolve());
            readAll();
        });
        for (const entry of entries) await walk(entry);
        return files;
    }

    /* ---------- talking to the backend ---------- */
    async function request(path, method, payload) {
        const response = await fetch(`/api/business-audit${path}`, {
            method,
            headers: { Authorization: `Bearer ${AL.token()}`, "Content-Type": "application/json" },
            body: payload === undefined ? undefined : JSON.stringify(payload)
        });
        const data = await response.json().catch(() => ({}));
        if (response.status === 401) {
            const error = new Error("Session ended.");
            error.status = 401;
            throw error;
        }
        if (!response.ok) throw new Error(data.detail || data.error || "Audit failed. Check the files and that the server is running.");
        if (!data._id) throw new Error("No saved audit yet. Run your first audit above.");
        return data;
    }

    async function execute(button, action, successMessage) {
        AL.setBusy(button, true);
        $("status").textContent = "";
        try {
            render(await action());
            if (successMessage) AL.toast(successMessage, "success");
            setTimeout(() => $("report").scrollIntoView({ behavior: AL.reducedMotion ? "auto" : "smooth", block: "start" }), 150);
        } catch (error) {
            if (!AL.handleAuthError(error)) {
                $("status").textContent = error.message;
                AL.toast(error.message, "error", 7000);
            }
        } finally {
            AL.setBusy(button, false);
            if (button === $("run")) renderSlots();
        }
    }

    $("run").onclick = () => execute($("run"), async () => {
        const total = [...selected.values()].reduce((sum, item) => sum + item.file.size, 0);
        if (total > MAX_BYTES) throw new Error("This batch is larger than 1.5 MB.");
        const files = {};
        for (const [name, item] of selected) files[name] = await item.file.text();
        return request("", "POST", { files });
    }, "Audit complete and saved.");

    $("latest").onclick = () => execute($("latest"), () => request("/latest", "GET"), "Latest audit loaded.");

    $("review").onsubmit = event => {
        event.preventDefault();
        const amount = Number($("amount").value);
        const evidence = $("evidence").value.trim();
        if (!Number.isFinite(amount) || amount < 0) return AL.toast("Enter a confirmed savings amount of 0 or more.", "error");
        if (amount > audit.exposure) return AL.toast(`Confirmed savings cannot be more than the potential excess billing (${AL.number(audit.exposure, 2)}).`, "error");
        if (!evidence) return AL.toast("Enter the credit note or evidence ID.", "error");
        execute($("reviewButton"), () => request(`/${audit._id}/review`, "PUT", { amount, evidence }), "Review recorded. Savings are now verified.");
    };

    /* ---------- showing the result ---------- */
    const categoriesOf = finding => CATEGORIES.filter(item => item.test.test(finding.reason || "")).map(item => item.key);

    function render(data) {
        audit = data;
        audit.findings.forEach(finding => { finding.categories = categoriesOf(finding); });
        $("report").classList.remove("hidden");
        $("summary").textContent = `${AL.number(data.lines)} invoice lines checked`;
        $("reportMeta").textContent = `Audit saved ${new Date(data.created).toLocaleString()}${data.createdByName ? ` by ${data.createdByName}` : ""} · stock check ${data.stockChecked ? "included" : "skipped"} · ID ${data._id}`;

        const verified = data.review ? data.review.amount : null;
        const kpi = (icon, label, value, decimals, foot, color) => `<div class="kpi reveal" style="cursor:default;--kpi-color:${color}">
            <span class="kpi-top">${label}${AL.icon(icon, 18)}</span><strong data-count="${value ?? ""}" data-dec="${decimals}">—</strong><small>${foot}</small></div>`;
        $("auditKpis").innerHTML =
            kpi("file", "Invoice lines", data.lines, 0, "checked against orders", "#1fa35f") +
            kpi("flag", "Discrepancies", data.findings.length, 0, `${CATEGORIES.filter(c => data.findings.some(f => f.categories.includes(c.key))).length} kinds of issue`, "#d93a3a") +
            kpi("money", "Potential excess billing", data.exposure, 2, "to investigate, not confirmed", "#e0930f") +
            kpi("shield", "Verified savings", verified, 2, data.review ? `evidence: ${AL.escape(data.review.evidence)}` : "awaiting reviewer", "#126b40") +
            kpi("truck", "Risk forecast error", data.brier, 4, data.brier === null || data.brier === undefined ? "needs delivery history" : `Brier score, ${data.evaluated} predictions`, "#2e6bd9");
        $("auditKpis").querySelectorAll("[data-count]").forEach(element =>
            AL.countUp(element, element.dataset.count === "" ? null : Number(element.dataset.count), Number(element.dataset.dec)));

        // review form or the recorded review
        $("review").reset();
        $("amount").max = data.exposure;
        const reviewed = !!data.review;
        const canReview = AL.can("audit:review"); // finance managers and company administrators
        const showForm = !reviewed && !!data.exposure && canReview;
        $("review").classList.toggle("hidden", !showForm);
        $("reviewDone").classList.toggle("hidden", showForm);
        $("reviewDone").classList.toggle("waiting", !reviewed && !!data.exposure && !canReview);
        $("reviewDone").innerHTML = reviewed
            ? `${AL.icon("check", 18)} Reviewed on ${new Date(data.review.date).toLocaleString()}${data.review.byName ? ` by ${AL.escape(data.review.byName)}` : ""}: ${AL.number(data.review.amount, 2)} confirmed (evidence ${AL.escape(data.review.evidence)}).`
            : !data.exposure
                ? `${AL.icon("check", 18)} No excess billing on matched orders, so there is nothing to confirm.`
                : `${AL.icon("lock", 18)} Waiting for review. Only a finance manager or the company administrator can record verified savings.`;

        // findings
        category = "all";
        $("findingSearch").value = "";
        $("categoryChips").innerHTML = [{ key: "all", label: "All" }, ...CATEGORIES]
            .map(item => ({ ...item, n: item.key === "all" ? data.findings.length : data.findings.filter(f => f.categories.includes(item.key)).length }))
            .filter(item => item.key === "all" || item.n > 0)
            .map(item => `<button type="button" class="chip ${item.key === "all" ? "active" : ""}" data-cat="${item.key}">${item.label} <b>${item.n}</b></button>`).join("");
        drawFindings();

        // risk
        $("score").textContent = data.brier === null || data.brier === undefined
            ? "Add history.csv with at least 6 deliveries per vendor to measure forecast accuracy."
            : `Walk-forward Brier score ${data.brier} across ${data.evaluated} predictions (lower is better).`;
        const risks = [...data.risks].sort((a, b) => (b.probability ?? -1) - (a.probability ?? -1));
        $("risks").innerHTML = risks.length ? risks.map((risk, index) => {
            const p = risk.probability;
            const level = p === null || p === undefined ? "" : p >= 0.5 ? "high" : p >= 0.25 ? "medium" : "low";
            return `<tr class="row-in" style="animation-delay:${Math.min(index, 12) * 30}ms"><td><strong>${AL.escape(risk.vendor)}</strong></td>
                <td class="mono">${AL.number(risk.orders)}</td><td class="mono">${AL.number(risk.late)}</td>
                <td>${p === null || p === undefined ? '<span class="badge">Not enough history</span>' : `<span class="badge ${level}">${AL.number(p * 100, 1)}%</span>`}</td></tr>`;
        }).join("") : `<tr><td colspan="4"><div class="empty">Add history.csv to score vendors.</div></td></tr>`;
        drawRiskChart(risks.filter(risk => risk.probability !== null && risk.probability !== undefined));

        // exports for Power BI
        $("exports").replaceChildren();
        exportButton("summary", [{ ...data, savings: data.review?.amount, evidence: data.review?.evidence }],
            ["created", "lines", "exposure", "savings", "evidence", "stockChecked", "brier", "evaluated"]);
        exportButton("findings", data.findings, ["vendor", "invoice", "po", "product", "reason"]);
        exportButton("risks", data.risks, ["vendor", "orders", "late", "probability"]);

        AL.reveal($("report"));
    }

    function drawFindings() {
        const term = $("findingSearch").value.trim().toLowerCase();
        const list = audit.findings
            .filter(finding => category === "all" || finding.categories.includes(category))
            .filter(finding => !term || ["vendor", "invoice", "po", "product", "reason"].some(key => String(finding[key] ?? "").toLowerCase().includes(term)));
        $("findingCount").textContent = `${list.length} of ${audit.findings.length}`;
        $("findings").innerHTML = !audit.findings.length
            ? `<tr><td colspan="6"><div class="empty">${AL.icon("check", 16)} No discrepancies found. Every invoice line matched its order.</div></td></tr>`
            : !list.length ? '<tr><td colspan="6"><div class="empty">No discrepancies match these filters.</div></td></tr>'
            : list.slice(0, 300).map((finding, index) => `<tr class="row-in" style="animation-delay:${Math.min(index, 12) * 25}ms">
                <td><strong>${AL.escape(finding.vendor ?? "—")}</strong></td><td class="mono">${AL.escape(finding.invoice ?? "—")}</td>
                <td class="mono">${AL.escape(finding.po ?? "—")}</td><td>${AL.escape(finding.product ?? "—")}</td>
                <td><div class="chips">${finding.categories.map(key => `<span class="badge ${key === "stock" ? "blue" : key === "over" || key === "duplicate" ? "high" : "medium"}">${CATEGORIES.find(c => c.key === key).label}</span>`).join("") || '<span class="badge">Other</span>'}</div></td>
                <td>${AL.escape(finding.reason).replaceAll(" | ", "<br>")}</td></tr>`).join("")
                + (list.length > 300 ? `<tr><td colspan="6"><div class="empty">Showing 300 of ${list.length}. Export findings.csv for all rows.</div></td></tr>` : "");
    }

    let searchTimer;
    $("findingSearch").oninput = () => { clearTimeout(searchTimer); searchTimer = setTimeout(drawFindings, 150); };
    $("categoryChips").onclick = event => {
        const chip = event.target.closest(".chip");
        if (!chip) return;
        category = chip.dataset.cat;
        $("categoryChips").querySelectorAll(".chip").forEach(item => item.classList.toggle("active", item === chip));
        drawFindings();
    };

    function drawRiskChart(risks) {
        if (riskChart) { riskChart.destroy(); riskChart = null; }
        const box = $("riskChart").parentElement;
        if (!AL.chartsReady()) {
            box.innerHTML = '<div class="chart-empty">Charts need an internet connection (Chart.js loads from a CDN).</div>';
            return;
        }
        if (!risks.length) {
            box.innerHTML = '<div class="chart-empty">No vendor has five or more past deliveries yet.</div>';
            return;
        }
        if (!box.querySelector("canvas")) box.innerHTML = '<canvas id="riskChart" aria-label="Vendor risk chart" role="img"></canvas>';
        const top = risks.slice(0, 12);
        riskChart = new Chart($("riskChart"), {
            type: "bar",
            data: {
                labels: top.map(risk => risk.vendor),
                datasets: [{
                    label: "Late-delivery probability (%)",
                    data: top.map(risk => Math.round(risk.probability * 1000) / 10),
                    backgroundColor: top.map(risk => risk.probability >= 0.5 ? AL.colors.red : risk.probability >= 0.25 ? AL.colors.amber : AL.colors.green),
                    borderRadius: 6
                }]
            },
            options: {
                indexAxis: "y",
                maintainAspectRatio: false,
                plugins: { legend: { display: false }, tooltip: { callbacks: { label: context => `${context.parsed.x}% chance of a late delivery` } } },
                scales: { x: { min: 0, max: 100, grid: { color: AL.colors.line }, ticks: { callback: value => `${value}%` } }, y: { grid: { display: false } } }
            }
        });
    }

    function exportButton(name, rows, columns) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "btn btn-secondary";
        button.innerHTML = `${AL.icon("download", 16)} ${name}.csv <span class="badge">${rows.length} rows</span>`;
        button.onclick = () => {
            const withId = rows.map(row => ({ auditId: audit._id, ...row }));
            AL.saveBlob(new Blob([AL.toCsv(withId, ["auditId", ...columns])], { type: "text/csv" }), `${name}.csv`);
            AL.toast(`${name}.csv downloaded.`, "success");
        };
        $("exports").append(button);
    }

    renderSlots();
    AL.reveal();
})();
