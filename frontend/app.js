/* ==========================================================================
   app.js - the main AuditLens AI page (/auditlens)
   1. Setup and icons          5. Results dashboard (KPIs, charts)
   2. Sign in / create account 6. Findings explorer, schema, remediation
   3. Page routing             7. Analysis history
   4. Choose dataset, options  8. Start-up
      and run (Phase 4)
   Shared helpers (AL.api, AL.toast, AL.icon ...) come from shell.js.
   ========================================================================== */
(function () {
    "use strict";

    const $ = AL.$;
    const ALLOWED = ["csv", "tsv", "txt", "xlsx", "xls", "ods", "json", "jsonl", "ndjson", "xml", "parquet"];
    const MAX_MB = 25;
    const PAGE_SIZE = 25;
    const STAGES = ["Upload & validate", "Detect types", "Map columns", "Profile & statistics", "Score quality", "Clean & re-score", "Save report"];
    const SEVERITY_RANK = { high: 3, medium: 2, low: 1 };
    const METHOD_LABELS = { rule: "Business rule", iqr: "Statistical outlier", zscore: "Extreme value", isolation_forest: "Unusual pattern (AI)", overall_risk: "Overall risk (AI)" };

    let selectedFile = null;
    let previewToken = 0;
    let progressTimer = null;
    let shellReady = false;
    let historyRecords = [];
    let analyticsConfig = null;     // business fields + cleaning options (GET /api/analytics/config)
    let pickDatasets = [];          // the company's dataset library
    let selectedDatasetId = null;
    let currentSource = "library";  // "library" or "upload"
    let analysisRunning = false;

    /* ======================================================================
       1. Setup and icons
       ====================================================================== */
    function paintIcons() {
        document.querySelectorAll(".input-wrap[data-icon]").forEach(wrap => wrap.insertAdjacentHTML("afterbegin", AL.icon(wrap.dataset.icon, 17)));
        document.querySelectorAll("[data-toggle]").forEach(button => { button.innerHTML = AL.icon("eye", 17); });
        $("authBrand").innerHTML = `${AL.logo(42)}<span><strong>AuditLens AI</strong><small>Intelligent business data auditing</small></span>`;
        $("authPoints").innerHTML = [
            ["shield", "Schema-first profiling, validation and cleaning"],
            ["lens", "Business rules, statistics and AI pattern detection together"],
            ["history", "Every change and every analysis kept in your private history"]
        ].map(([icon, text]) => `<li>${AL.icon(icon, 16)}${text}</li>`).join("");
        [["flowIcon1", "columns"], ["flowIcon2", "analyze"], ["flowIcon3", "shield"], ["flowIcon4", "wand"]]
            .forEach(([id, icon]) => { $(id).innerHTML = AL.icon(icon, 22); });
        $("dropIcon").innerHTML = AL.icon("upload", 26);
        $("pickSearchIcon").outerHTML = AL.icon("search", 16);
        $("pickRefreshIcon").outerHTML = AL.icon("refresh", 15);
        $("historySearchIcon").outerHTML = AL.icon("search", 16);
        $("historyBack").innerHTML = `${AL.icon("back", 16)} Back to history`;
    }

    /* ======================================================================
       2. Sign in / create account
       ====================================================================== */
    // "login", "register" (create a company) or "force" (replace a temporary password)
    function setAuthMode(mode) {
        const headings = {
            login: ["Welcome back", "Sign in to continue to your audit workspace."],
            register: ["Create your company", "Set up a private workspace for your company. Its data is never visible to other companies."],
            force: ["Set your own password", "Your administrator created this account with a temporary password. Choose a new one to continue."]
        };
        if (mode !== "force") $("authSeg").dataset.active = mode;
        $("authSeg").classList.toggle("hidden", mode === "force");
        $("loginTab").classList.toggle("active", mode === "login");
        $("registerTab").classList.toggle("active", mode === "register");
        $("loginForm").classList.toggle("hidden", mode !== "login");
        $("registerForm").classList.toggle("hidden", mode !== "register");
        $("forceForm").classList.toggle("hidden", mode !== "force");
        [$("authHeading").textContent, $("authLead").textContent] = headings[mode];
        hideAuthMessage();
    }

    function showAuthMessage(message) {
        const box = $("authMessage");
        box.textContent = message;
        box.className = "message error";
        const card = document.querySelector(".auth-card");
        card.classList.remove("shake");
        void card.offsetWidth; // restart the animation
        card.classList.add("shake");
    }

    function hideAuthMessage() { $("authMessage").className = "message hidden"; }

    function passwordScore(value) {
        if (!value) return 0;
        let score = 0;
        if (value.length >= 8) score++;
        if (/[a-z]/.test(value) && /[A-Z]/.test(value)) score++;
        if (/\d/.test(value)) score++;
        if (/[^A-Za-z0-9]/.test(value) || value.length >= 14) score++;
        return value.length < 8 ? Math.min(score, 1) : score;
    }

    async function authenticate(path, body, button) {
        hideAuthMessage();
        AL.setBusy(button, true);
        try {
            const data = await AL.api(path, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(body)
            });
            AL.saveSession(data.token, data.user);
            if (data.user.mustChangePassword) return showForceChange();
            AL.toast(`Welcome, ${data.user.name}!`, "success");
            goHome();
        } catch (error) {
            showAuthMessage(error.message);
        } finally {
            AL.setBusy(button, false);
        }
    }

    function bindAuth() {
        $("loginTab").onclick = () => setAuthMode("login");
        $("registerTab").onclick = () => setAuthMode("register");

        document.querySelectorAll("[data-toggle]").forEach(button => {
            button.onclick = () => {
                const input = $(button.dataset.toggle);
                const show = input.type === "password";
                input.type = show ? "text" : "password";
                button.innerHTML = AL.icon(show ? "eyeOff" : "eye", 17);
                button.setAttribute("aria-label", show ? "Hide password" : "Show password");
            };
        });

        $("registerPassword").oninput = () => {
            const value = $("registerPassword").value;
            const score = passwordScore(value);
            $("strength").dataset.score = score;
            $("strengthLabel").textContent = !value ? "" : value.length < 8
                ? `Too short: ${8 - value.length} more character(s) needed`
                : ["", "Weak", "Fair", "Good", "Strong"][score];
        };

        $("forceNew").oninput = () => { $("forceStrength").dataset.score = passwordScore($("forceNew").value); };
        $("forceCancel").onclick = () => { AL.clearSession(); showAuth(); };
        $("forceForm").onsubmit = async event => {
            event.preventDefault();
            const currentPassword = $("forceCurrent").value;
            const newPassword = $("forceNew").value;
            if (!currentPassword) return showAuthMessage("Enter the temporary password you were given.");
            if (newPassword.length < 8) return showAuthMessage("The new password must contain at least 8 characters.");
            if (newPassword !== $("forceRepeat").value) return showAuthMessage("The two new passwords are not the same.");
            hideAuthMessage();
            AL.setBusy($("forceButton"), true);
            try {
                const data = await AL.api("/api/auth/change-password", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ currentPassword, newPassword })
                });
                AL.saveSession(data.token, data.user);
                $("forceForm").reset();
                AL.toast("Password saved. Welcome to AuditLens AI!", "success");
                goHome();
            } catch (error) {
                if (!AL.handleAuthError(error)) showAuthMessage(error.message);
            } finally {
                AL.setBusy($("forceButton"), false);
            }
        };

        $("loginForm").onsubmit = event => {
            event.preventDefault();
            const email = $("loginEmail").value.trim();
            const password = $("loginPassword").value;
            if (!email || !password) return showAuthMessage("Enter your email and password.");
            authenticate("/api/auth/login", { email, password }, $("loginButton"));
        };

        $("registerForm").onsubmit = event => {
            event.preventDefault();
            const name = $("registerName").value.trim();
            const companyName = $("registerCompany").value.trim();
            const industry = $("registerIndustry").value.trim();
            const email = $("registerEmail").value.trim();
            const password = $("registerPassword").value;
            if (name.length < 2) return showAuthMessage("Name must contain at least 2 characters.");
            if (companyName.length < 2) return showAuthMessage("Company name must contain at least 2 characters.");
            if (!/^\S+@\S+\.\S+$/.test(email)) return showAuthMessage("Enter a valid email address.");
            if (password.length < 8) return showAuthMessage("Password must contain at least 8 characters.");
            authenticate("/api/auth/register", { name, email, password, companyName, industry }, $("registerButton"));
        };
    }

    /* ======================================================================
       3. Page routing (no page reloads between workspace and history)
       ====================================================================== */
    function showAuth() {
        $("appShell").classList.add("hidden");
        $("authView").classList.remove("hidden");
        document.title = "Sign in · AuditLens AI";
        setAuthMode("login");
    }

    function showForceChange() {
        $("appShell").classList.add("hidden");
        $("authView").classList.remove("hidden");
        document.title = "Set your password · AuditLens AI";
        setAuthMode("force");
    }

    // Opens the first page this role may use (vendors and finance managers have no upload page).
    function goHome() {
        const home = AL.homePath();
        if (home === "/auditlens" || home === AL.historyPath()) {
            if (location.pathname !== home) history.pushState({}, "", home);
            route();
        } else {
            location.href = home;
        }
    }

    function showShell() {
        $("authView").classList.add("hidden");
        $("appShell").classList.remove("hidden");
        if (!shellReady) {
            AL.mountShell();
            shellReady = true;
        }
    }

    const isHistoryPath = () => /^\/auditlens\/[^/]+\/history\/?$/.test(location.pathname);

    function route() {
        const user = AL.user();
        if (!AL.token() || !user) return showAuth();
        if (user.mustChangePassword) return showForceChange();
        const page = isHistoryPath() ? "history:read" : "analysis:run";
        if (!AL.can(page)) {
            if (AL.homePath() === location.pathname) return showAuth(); // no page at all (should not happen)
            return goHome();
        }
        showShell();
        if (isHistoryPath()) openHistory();
        else openWorkspace();
    }

    AL.onNavigate = (key, href) => {
        if (key !== "workspace" && key !== "history") return false;
        if (location.pathname !== href) history.pushState({}, "", href);
        route();
        window.scrollTo({ top: 0, behavior: AL.reducedMotion ? "auto" : "smooth" });
        return true;
    };
    window.addEventListener("popstate", route);

    function openWorkspace() {
        $("historyView").classList.add("hidden");
        $("workspaceView").classList.remove("hidden");
        AL.setActive("workspace");
        AL.setTitle("Workspace", "Analyze & clean data");
        AL.reveal($("workspaceView"));
        loadAnalyticsConfig();
        // Links from the Upload center pre-select one dataset: /auditlens?dataset=<id>
        const wanted = new URLSearchParams(location.search).get("dataset");
        if (wanted) {
            history.replaceState({}, "", location.pathname);
            setSource("library");
            selectedDatasetId = wanted;
        }
        loadPickList();
    }

    /* ======================================================================
       4. Choose a dataset (library or new upload) + cleaning options + run
       ====================================================================== */
    const extensionOf = name => {
        const match = /\.([^.]+)$/.exec(name || "");
        return match ? match[1].toLowerCase() : "";
    };

    // Labels and help for the cleaning options (the allowed values come from the server).
    const OPTION_INFO = {
        trim_whitespace: ["Trim spaces", "Removes spaces at the start and end of text and repeated spaces inside it."],
        standardize_missing: ["Standardize blanks", "N/A, -, null, ? and similar placeholders become real blanks, so they are counted honestly."],
        fix_types: ["Fix types", "₹1,200 / (500) / 05-03-2026 become plain numbers and ISO dates (2026-03-05)."],
        standardize_categories: ["Standardize spellings", "“ACME traders” and “Acme Traders ” become the most common spelling."],
        drop_empty_rows: ["Remove empty rows", "Rows where every cell is blank."],
        drop_empty_columns: ["Remove empty columns", "Columns where every cell is blank."],
        protect_financial: ["Protect financial columns", "Amounts, prices, quantities, tax and IDs are never filled in or capped: a guessed invoice amount is worse than a blank."],
        remove_duplicates: ["Duplicate rows", "Only exact copies are removed. Near duplicates and repeated document numbers are reported for review.", { exact: "Remove exact copies", none: "Keep every row" }],
        missing_numeric: ["Missing numbers", "Only for columns that are not protected.", { leave: "Leave blank", median: "Fill with median", mean: "Fill with mean", zero: "Fill with 0" }],
        missing_text: ["Missing text", "Only for columns that are not protected.", { leave: "Leave blank", mode: "Most common value", unknown: "Write “Unknown”" }],
        outliers: ["Outliers", "Flagging keeps the value and reports it. Capping moves it to the 1.5 × IQR fence.", { flag: "Flag only (recommended)", cap: "Cap to the IQR fence" }],
        output_format: ["Cleaned file format", "The format of the new cleaned file.", { same: "Same as original", csv: "CSV", xlsx: "Excel (.xlsx)" }]
    };
    const OPTIONS_KEY = "auditlens_clean_options";

    async function loadAnalyticsConfig() {
        if (analyticsConfig) return analyticsConfig;
        try {
            analyticsConfig = await AL.api("/api/analytics/config");
            renderOptions(savedOptions());
        } catch (error) {
            if (!AL.handleAuthError(error)) $("cleanOptions").innerHTML = `<div class="empty">${AL.icon("alert", 16)} ${AL.escape(error.message)}</div>`;
        }
        return analyticsConfig;
    }

    function savedOptions() {
        try { return { ...analyticsConfig.cleaning.defaults, ...JSON.parse(localStorage.getItem(OPTIONS_KEY) || "{}") }; }
        catch (_error) { return { ...analyticsConfig.cleaning.defaults }; }
    }

    function renderOptions(values) {
        const { defaults, choices } = analyticsConfig.cleaning;
        const keys = Object.keys(defaults).filter(key => OPTION_INFO[key]);
        const toggles = keys.filter(key => !choices[key]);
        const selects = keys.filter(key => choices[key]);
        $("cleanOptions").innerHTML = `
            <div class="option-toggles">${toggles.map(key => `<label class="toggle-row" title="${AL.escape(OPTION_INFO[key][1])}">
                <input type="checkbox" data-option="${key}" ${values[key] ? "checked" : ""}><span class="switch"></span>
                <span><strong>${OPTION_INFO[key][0]}</strong><small>${AL.escape(OPTION_INFO[key][1])}</small></span></label>`).join("")}</div>
            <div class="option-selects">${selects.map(key => `<label class="field"><span>${OPTION_INFO[key][0]}</span>
                <select class="select" data-option="${key}">${choices[key].map(value => `<option value="${value}" ${values[key] === value ? "selected" : ""}>${AL.escape((OPTION_INFO[key][2] || {})[value] || value)}</option>`).join("")}</select>
                <small class="muted">${AL.escape(OPTION_INFO[key][1])}</small></label>`).join("")}</div>`;
    }

    function readOptions() {
        const options = {};
        $("cleanOptions").querySelectorAll("[data-option]").forEach(input => {
            options[input.dataset.option] = input.type === "checkbox" ? input.checked : input.value;
        });
        return options;
    }

    function setSource(source) {
        currentSource = source;
        $("sourceSeg").dataset.active = source;
        $("sourceSeg").querySelectorAll("[data-source]").forEach(button => button.classList.toggle("active", button.dataset.source === source));
        $("sourceLibrary").classList.toggle("hidden", source !== "library");
        $("sourceUpload").classList.toggle("hidden", source !== "upload");
        $("clearFileButton").classList.toggle("hidden", source !== "upload" || !selectedFile);
        updateRunState();
    }

    function updateRunState() {
        const dataset = pickDatasets.find(item => item.id === selectedDatasetId);
        let ready = false;
        if (currentSource === "library" && dataset) {
            ready = true;
            $("runSummary").innerHTML = `Ready to analyse <strong>${AL.escape(dataset.originalName)}</strong> (${AL.number(dataset.rows)} rows × ${AL.number(dataset.columns)} columns).`;
        } else if (currentSource === "upload" && selectedFile) {
            ready = true;
            $("runSummary").innerHTML = `<strong>${AL.escape(selectedFile.name)}</strong> will be uploaded, validated and stored first, then analysed.`;
        } else {
            $("runSummary").textContent = currentSource === "library" ? "Choose a dataset from your library." : "Choose a file to upload.";
        }
        $("analyzeButton").disabled = !ready || analysisRunning;
        $("uploadHint").textContent = ready ? "The original file is never changed: a cleaned copy and an Excel report are created." : "Choose a dataset to enable analysis.";
    }

    async function loadPickList() {
        $("pickList").innerHTML = '<div class="skeleton" style="height:60px"></div><div class="skeleton" style="height:60px;margin-top:8px"></div>';
        try {
            const data = await AL.api("/api/datasets?limit=500");
            pickDatasets = data.datasets || [];
            renderPickList();
        } catch (error) {
            if (!AL.handleAuthError(error)) $("pickList").innerHTML = `<div class="empty">${AL.icon("alert", 16)} ${AL.escape(error.message)}</div>`;
        }
    }

    function renderPickList() {
        const term = $("pickSearch").value.trim().toLowerCase();
        const list = pickDatasets.filter(item => !term || `${item.originalName} ${item.relativePath}`.toLowerCase().includes(term));
        $("pickCount").textContent = `${list.length} of ${pickDatasets.length}`;
        if (!pickDatasets.length) {
            $("pickList").innerHTML = `<div class="empty">${AL.icon("info", 16)} Your library is empty. Switch to “Upload new file”, or upload several files in the <a class="link" href="/datasets">Upload center</a>.</div>`;
            return updateRunState();
        }
        $("pickList").innerHTML = list.map(item => {
            const invalid = item.status === "invalid";
            const last = item.lastAnalysis;
            return `<label class="pick ${invalid ? "disabled" : ""} ${item.id === selectedDatasetId ? "selected" : ""}" title="${invalid ? AL.escape(item.mainIssue || "This file could not be read.") : ""}">
                <input type="radio" name="pickDataset" value="${item.id}" ${invalid ? "disabled" : ""} ${item.id === selectedDatasetId ? "checked" : ""}>
                <span class="file-badge">${AL.escape(item.extension.replace(".", ""))}</span>
                <span class="pick-main"><strong>${AL.escape(item.originalName)}</strong>
                    <small>${item.folder ? `${AL.escape(item.folder)} · ` : ""}${AL.number(item.rows)} rows × ${AL.number(item.columns)} columns · ${AL.bytes(item.sizeBytes)} · uploaded ${AL.escape(AL.timeAgo(item.createdAt))}</small></span>
                <span class="pick-side">${invalid ? '<span class="badge high">Unreadable</span>'
                    : last ? `<span class="badge ${last.grade ? "low" : ""}">${last.grade ? `Grade ${AL.escape(last.grade)} · ` : ""}${AL.number(last.reliability, 1)}</span><small>analysed ${AL.escape(AL.timeAgo(last.at))}</small>`
                    : '<span class="badge">Not analysed</span>'}</span></label>`;
        }).join("") || '<div class="empty">No dataset matches your search.</div>';
        const chosen = $("pickList").querySelector(".pick.selected");
        if (chosen) chosen.scrollIntoView({ block: "nearest" });
        updateRunState();
    }

    function bindUpload() {
        const dropzone = $("dropzone");
        ["dragenter", "dragover"].forEach(type => dropzone.addEventListener(type, event => {
            event.preventDefault();
            dropzone.classList.add("dragover");
        }));
        dropzone.addEventListener("dragleave", event => {
            if (!dropzone.contains(event.relatedTarget)) dropzone.classList.remove("dragover");
        });
        dropzone.addEventListener("drop", event => {
            event.preventDefault();
            dropzone.classList.remove("dragover");
            const files = event.dataTransfer.files;
            if (files.length > 1) AL.toast("Only one file can be analyzed at a time. Using the first one. (The Upload center takes many files.)", "info");
            if (files[0]) selectFile(files[0]);
        });
        // Stop the browser from opening a file dropped outside the drop zone.
        window.addEventListener("dragover", event => event.preventDefault());
        window.addEventListener("drop", event => event.preventDefault());

        $("dataset").onchange = () => {
            if ($("dataset").files[0]) selectFile($("dataset").files[0]);
        };
        $("clearFileButton").onclick = clearFile;
        $("analyzeButton").onclick = runAnalysis;
        $("sourceSeg").onclick = event => {
            const button = event.target.closest("[data-source]");
            if (button) setSource(button.dataset.source);
        };
        $("pickList").onchange = event => {
            if (event.target.name !== "pickDataset") return;
            selectedDatasetId = event.target.value;
            $("pickList").querySelectorAll(".pick").forEach(label => label.classList.toggle("selected", label.contains(event.target)));
            updateRunState();
        };
        let timer;
        $("pickSearch").oninput = () => { clearTimeout(timer); timer = setTimeout(renderPickList, 150); };
        $("pickRefresh").onclick = loadPickList;
        $("resetOptions").onclick = () => {
            if (!analyticsConfig) return;
            localStorage.removeItem(OPTIONS_KEY);
            renderOptions({ ...analyticsConfig.cleaning.defaults });
            AL.toast("Cleaning options reset to the safe defaults.", "info");
        };
        $("cleanOptions").onchange = () => localStorage.setItem(OPTIONS_KEY, JSON.stringify(readOptions()));
    }

    function rejectFile(message) {
        const dropzone = $("dropzone");
        dropzone.classList.remove("shake");
        void dropzone.offsetWidth;
        dropzone.classList.add("shake");
        $("dataset").value = "";
        AL.toast(message, "error", 6000);
    }

    function selectFile(file) {
        const extension = extensionOf(file.name);
        if (!ALLOWED.includes(extension)) return rejectFile(`".${extension || "?"}" files are not supported. Use one of: ${ALLOWED.join(", ")}.`);
        if (file.size === 0) return rejectFile("This file is empty.");
        if (file.size > MAX_MB * 1024 * 1024) return rejectFile(`This file is ${AL.bytes(file.size)}. The limit is ${MAX_MB} MB.`);

        selectedFile = file;
        $("fileCard").innerHTML = `
            <span class="file-badge">${AL.escape(extension)}</span>
            <div class="file-meta"><strong>${AL.escape(file.name)}</strong>
                <small>${AL.bytes(file.size)} · ${extension.toUpperCase()} · modified ${new Date(file.lastModified).toLocaleDateString()}</small></div>
            <span class="badge low">${AL.icon("check", 13)} Ready</span>`;
        $("fileCard").classList.remove("hidden");
        $("clearFileButton").classList.remove("hidden");
        $("progressBox").classList.add("hidden");
        $("dropTitle").textContent = "Drop another file to replace it";
        renderPreview(file, extension);
        updateRunState();
    }

    function clearFile() {
        selectedFile = null;
        previewToken++;
        $("dataset").value = "";
        ["fileCard", "previewBox", "progressBox", "clearFileButton"].forEach(id => $(id).classList.add("hidden"));
        $("dropTitle").textContent = "Drop your dataset here";
        updateRunState();
    }

    // Splits one CSV/TSV line, respecting "quoted, values".
    function splitLine(line, separator) {
        const cells = [];
        let current = "";
        let quoted = false;
        for (let i = 0; i < line.length; i++) {
            const char = line[i];
            if (quoted) {
                if (char === '"' && line[i + 1] === '"') { current += '"'; i++; }
                else if (char === '"') quoted = false;
                else current += char;
            } else if (char === '"') quoted = true;
            else if (char === separator) { cells.push(current); current = ""; }
            else current += char;
        }
        cells.push(current);
        return cells;
    }

    const cellText = value => value === null || value === undefined ? "" : typeof value === "object" ? JSON.stringify(value) : String(value);

    async function renderPreview(file, extension) {
        const token = ++previewToken;
        const box = $("previewBox");
        box.classList.add("hidden");
        let header = [];
        let rows = [];
        let note = "";
        const sliceSize = 128 * 1024;
        try {
            if (["csv", "tsv", "txt"].includes(extension)) {
                const text = await file.slice(0, sliceSize).text();
                const lines = text.replace(/^﻿/, "").split(/\r?\n/).filter(line => line.trim() !== "");
                if (file.size > sliceSize) lines.pop(); // the last line may be cut in half
                const separator = extension === "csv" ? "," : "\t";
                header = splitLine(lines[0] || "", separator);
                rows = lines.slice(1, 6).map(line => splitLine(line, separator));
            } else if (extension === "json") {
                if (file.size > 5 * 1024 * 1024) {
                    note = "Large JSON file: the preview is skipped, the server will read it.";
                } else {
                    const parsed = JSON.parse(await file.text());
                    const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed && parsed.data) ? parsed.data : null;
                    if (list && list.length && typeof list[0] === "object") {
                        header = [...new Set(list.slice(0, 5).flatMap(item => Object.keys(item || {})))];
                        rows = list.slice(0, 5).map(item => header.map(key => cellText(item && item[key])));
                    } else {
                        note = "Column-oriented JSON: the server will convert it into a table.";
                    }
                }
            } else if (extension === "jsonl" || extension === "ndjson") {
                const text = await file.slice(0, sliceSize).text();
                const objects = text.split(/\r?\n/).filter(Boolean).slice(0, 5)
                    .map(line => { try { return JSON.parse(line); } catch (_error) { return null; } })
                    .filter(item => item && typeof item === "object");
                header = [...new Set(objects.flatMap(Object.keys))];
                rows = objects.map(item => header.map(key => cellText(item[key])));
            } else {
                note = `${extension.toUpperCase()} files are read on the server, so their contents appear in the results.`;
            }
        } catch (_error) {
            note = "This file could not be previewed in the browser. The server will still validate it.";
        }
        if (token !== previewToken) return; // the user picked another file meanwhile
        if (!header.length && !note) note = "No rows were found at the start of the file.";

        box.innerHTML = header.length
            ? `<div class="preview-title"><span>Preview · first ${rows.length} row(s)</span><span>${header.length} columns detected</span></div>
               <div class="table-wrap"><table><thead><tr>${header.map(name => `<th>${AL.escape(name)}</th>`).join("")}</tr></thead>
               <tbody>${rows.map((row, index) => `<tr class="row-in" style="animation-delay:${index * 60}ms">${header.map((_name, col) => `<td title="${AL.escape(row[col])}">${AL.escape(row[col] ?? "")}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`
            : `<div class="empty">${AL.icon("info", 16)} ${AL.escape(note)}</div>`;
        box.classList.remove("hidden");
    }

    /* ----- progress bar: the upload % is real; the analysis shows elapsed time (no fake percentages) ----- */
    function setBar(fraction) {
        const percent = Math.round(Math.max(0, Math.min(1, fraction)) * 100);
        $("progressBar").firstElementChild.style.width = `${percent}%`;
        $("progressValue").textContent = `${percent}%`;
    }

    function startProgress(withUpload) {
        $("progressBox").classList.remove("hidden");
        $("progressBar").classList.remove("indeterminate");
        $("stages").innerHTML = STAGES.filter(stage => withUpload || stage !== "Upload & validate")
            .map(stage => `<span class="stage">${AL.icon("check", 12)}${stage}</span>`).join("");
        setBar(0);
        if (withUpload) $("progressText").textContent = "Uploading file…";
        else serverPhase();
    }

    function serverPhase() {
        if (progressTimer) return;
        if (currentSource === "upload") $("stages").firstElementChild.classList.add("on");
        $("progressBar").classList.add("indeterminate");
        $("progressText").textContent = "Python is profiling, scoring and cleaning your data…";
        const started = Date.now();
        $("progressValue").textContent = "0s";
        progressTimer = setInterval(() => {
            $("progressValue").textContent = `${Math.round((Date.now() - started) / 1000)}s`;
        }, 500);
    }

    function finishProgress(ok, message) {
        clearInterval(progressTimer);
        progressTimer = null;
        $("progressBar").classList.remove("indeterminate");
        if (ok) {
            const seconds = $("progressValue").textContent;
            setBar(1);
            document.querySelectorAll("#stages .stage").forEach((stage, index) => {
                setTimeout(() => stage.classList.add("on"), index * 90);
            });
            $("progressText").textContent = `Done in ${seconds}. Your report is below.`;
        } else {
            $("progressBar").firstElementChild.style.width = "0";
            $("progressValue").textContent = "—";
            $("progressText").textContent = `Failed: ${message}`;
        }
    }

    // Phase 3 upload API: open a batch, send the file with real upload progress, close the batch.
    async function uploadToLibrary(file) {
        const created = await AL.api("/api/datasets/batches", AL.json("POST", { source: "single", fileCount: 1, totalBytes: file.size, label: file.name }));
        const batchId = created.batch.id;
        const data = await new Promise((resolve, reject) => {
            const xhr = new XMLHttpRequest();
            xhr.open("POST", "/api/datasets/upload");
            xhr.setRequestHeader("Authorization", `Bearer ${AL.token()}`);
            xhr.timeout = 10 * 60 * 1000;
            xhr.upload.onprogress = event => { if (event.lengthComputable) setBar(event.loaded / event.total); };
            xhr.upload.onload = () => { $("progressText").textContent = "Validating the file…"; };
            xhr.onload = () => {
                let body = {};
                try { body = JSON.parse(xhr.responseText || "{}"); } catch (_error) { body = {}; }
                if (xhr.status >= 200 && xhr.status < 300) return resolve(body);
                const error = new Error(body.error || body.message || `Upload failed (HTTP ${xhr.status}).`);
                error.status = xhr.status;
                reject(error);
            };
            xhr.onerror = () => reject(new Error("Could not reach the server. Is the backend running?"));
            xhr.ontimeout = () => reject(new Error("The upload took too long and was stopped."));
            const form = new FormData();
            form.append("batchId", batchId);
            form.append("relativePath", file.name);
            form.append("file", file);
            xhr.send(form);
        });
        await AL.api(`/api/datasets/batches/${batchId}/complete`, AL.json("POST", { rejected: 0 })).catch(() => null);
        if (data.status === "duplicate") {
            if (!data.duplicateOf) throw new Error("This file was already uploaded.");
            AL.toast(`This exact file is already in your library as “${data.duplicateOf.originalName}”. Analysing that copy.`, "info", 6000);
            return data.duplicateOf.id;
        }
        if (data.status === "invalid") {
            const issue = (data.dataset.validation.issues || []).find(item => item.level === "error");
            throw new Error(`The file is stored, but it cannot be read: ${issue ? issue.message : "unknown problem"}`);
        }
        return data.dataset.id;
    }

    async function analyzeStored(datasetId, options) {
        const data = await AL.api(`/api/datasets/${encodeURIComponent(datasetId)}/analyze`, AL.json("POST", { options }));
        return data.history;
    }

    function showReport(container, record, subtitlePrefix) {
        AL.renderReport(container, record, {
            title: record.originalFilename,
            subtitle: `${subtitlePrefix} · ${String(record.format || "").toUpperCase()} · ${AL.number(record.dataset?.rows)} rows · took ${AL.number((record.processing?.durationMs || 0) / 1000, 1)} s · saved to your history`,
            fields: (analyticsConfig && analyticsConfig.fields) || [],
            onRerun: AL.can("analysis:run") && record.datasetId ? async options => {
                const fresh = await analyzeStored(record.datasetId, options || readOptions());
                showReport(container, fresh, "Re-analysed just now with your mapping");
                AL.toast(`Analysis updated: grade ${fresh.quality.after.grade}, score ${AL.number(fresh.quality.after.overall_score, 2)}.`, "success");
                container._openTab && container._openTab("schema");
            } : null
        });
    }

    async function runAnalysis() {
        if (analysisRunning) return;
        await loadAnalyticsConfig();
        const options = readOptions();
        const fromUpload = currentSource === "upload";
        if (fromUpload ? !selectedFile : !selectedDatasetId) return;
        analysisRunning = true;
        AL.setBusy($("analyzeButton"), true);
        $("clearFileButton").disabled = true;
        startProgress(fromUpload);
        try {
            let datasetId = selectedDatasetId;
            if (fromUpload) {
                datasetId = await uploadToLibrary(selectedFile);
                serverPhase();
            }
            const record = await analyzeStored(datasetId, options);
            finishProgress(true);
            AL.toast(`Analysis complete: grade ${record.quality.after.grade}, quality score ${AL.number(record.quality.after.overall_score, 2)}.`, "success");
            showReport($("resultArea"), record, "Analysed just now");
            if (fromUpload) {
                clearFile();
                selectedDatasetId = datasetId;
                setSource("library");
            }
            loadPickList();
            setTimeout(() => $("resultArea").scrollIntoView({ behavior: AL.reducedMotion ? "auto" : "smooth", block: "start" }), 200);
        } catch (error) {
            finishProgress(false, error.message);
            if (!AL.handleAuthError(error)) AL.toast(error.message, "error", 8000);
        } finally {
            analysisRunning = false;
            AL.setBusy($("analyzeButton"), false);
            $("clearFileButton").disabled = false;
            updateRunState();
        }
    }

    /* ======================================================================
       5. Results dashboard (used for new analyses AND for history records)
       ====================================================================== */
    const band = score => score >= 75 ? "good" : score >= 50 ? "mid" : "low";
    const prettify = text => String(text || "").replaceAll("_", " ");
    const methodLabel = method => METHOD_LABELS[method] || prettify(method);
    const methodClass = method => method === "rule" ? "navy" : ["isolation_forest", "overall_risk"].includes(method) ? "low" : "blue";

    function kpiCard(icon, label, value, decimals, foot, target, color) {
        return `<button class="kpi reveal" type="button" data-target="${target}" style="--kpi-color:${color}">
            <span class="kpi-top">${label}${AL.icon(icon, 18)}</span>
            <strong data-count="${value ?? ""}" data-dec="${decimals}">—</strong>
            <small>${foot}</small></button>`;
    }

    function chartCard(title, subtitle, key, withCenter) {
        return `<section class="card chart-card reveal"><h4>${title}</h4><p data-sub="${key}">${subtitle}</p>
            <div class="chart-box"><canvas data-chart="${key}" aria-label="${title} chart" role="img"></canvas>
            ${withCenter ? `<div class="chart-center" data-center="${key}"></div>` : ""}</div></section>`;
    }

    function renderDashboard(container, data, { title, subtitle }) {
        (container._charts || []).forEach(chart => chart.destroy());
        container._charts = [];

        const dataset = data.dataset || {};
        const before = (data.quality && data.quality.before) || {};
        const after = (data.quality && data.quality.after) || before;
        const anomaliesBefore = (data.anomalies && data.anomalies.before) || {};
        const summary = anomaliesBefore.summary || {};
        const findings = anomaliesBefore.findings || [];
        const schema = (data.schema && data.schema.columns) || [];
        const changes = (data.remidiation && data.remidiation.changes) || [];
        const suggestions = (data.remidiation && data.remidiation.suggestions) || [];
        const scoreAfter = Number(after.overall_score ?? 0);
        const scoreBefore = Number(before.overall_score ?? 0);
        const delta = scoreAfter - scoreBefore;
        const level = band(scoreAfter);
        const findingCount = summary.unique_findings ?? findings.length;
        const affectedShare = dataset.original_rows ? Number(summary.affected_rows || 0) / dataset.original_rows * 100 : null;

        container.innerHTML = `
            <div class="result-head reveal">
                <div><span class="eyebrow">Analysis result</span><h2>${AL.escape(title)}</h2><p>${AL.escape(subtitle)}</p></div>
                <div class="result-actions">
                    <button class="btn btn-secondary" type="button" data-act="export">${AL.icon("download", 16)} Findings CSV</button>
                    ${data.cleaned_file ? `<button class="btn btn-primary" type="button" data-act="download">${AL.icon("download", 16)} Cleaned ${AL.escape(String(data.cleaned_file.format || "file").toUpperCase())}</button>` : ""}
                </div>
            </div>
            <div class="interp ${level === "good" ? "" : level} reveal">${AL.icon(level === "good" ? "shield" : "alert", 20)}
                <strong>${AL.escape(after.interpretation || "Reliability scored")}</strong>
                <span>Reliability score ${AL.number(scoreBefore, 1)} before cleaning → ${AL.number(scoreAfter, 1)} after cleaning.</span></div>
            <div class="kpi-grid">
                ${kpiCard("rows", "Rows analysed", dataset.original_rows, 0, `${AL.number(dataset.cleaned_rows)} after cleaning`, "schema", "#1fa35f")}
                ${kpiCard("columns", "Columns", dataset.original_columns, 0, `${schema.length} profiled`, "schema", "#2e6bd9")}
                ${kpiCard("flag", "Findings", findingCount, 0, `${AL.number(summary.high_severity || 0)} high severity`, "findings", "#d93a3a")}
                ${kpiCard("target", "Affected rows", summary.affected_rows, 0, affectedShare === null ? "—" : `${AL.number(affectedShare, 1)}% of all rows`, "findings", "#e0930f")}
                ${kpiCard("wand", "Changes applied", dataset.changes_applied, 0, `${suggestions.length} need review`, "remediation", "#13253f")}
                ${kpiCard("shield", "Reliability", scoreAfter, 1, `<span class="delta ${delta >= 0 ? "up" : "down"}">${delta >= 0 ? "▲" : "▼"} ${AL.number(Math.abs(delta), 1)}</span> vs. before cleaning`, "charts", "#126b40")}
            </div>
            <div class="chart-grid" data-section="charts">
                ${chartCard("Reliability", "Overall score after cleaning (0–100)", "reliability", true)}
                ${chartCard("Quality dimensions", "Before vs after cleaning (0–100)", "dimensions")}
                ${chartCard("Findings by severity", "How serious the findings are", "severity")}
                ${chartCard("Evidence by method", summary.ml_status && summary.ml_status !== "completed" ? `AI pattern detection ${AL.escape(summary.ml_status)}: ${AL.escape(summary.ml_reason || "")}` : "Which detector produced the evidence", "methods")}
            </div>
            <section class="card reveal" data-section="findings"></section>
            <div class="split">
                <section class="card reveal" data-section="schema"></section>
                <section class="card reveal" data-section="remediation"></section>
            </div>`;

        container.querySelectorAll("[data-count]").forEach(element =>
            AL.countUp(element, element.dataset.count === "" ? null : Number(element.dataset.count), Number(element.dataset.dec)));

        // KPI cards jump to the section they summarise.
        container.querySelectorAll(".kpi").forEach(card => {
            card.onclick = () => {
                const section = container.querySelector(`[data-section="${card.dataset.target}"]`);
                if (section) section.scrollIntoView({ behavior: AL.reducedMotion ? "auto" : "smooth", block: "start" });
            };
        });

        const explorer = renderFindings(container.querySelector('[data-section="findings"]'), findings, suggestions);
        renderSchema(container.querySelector('[data-section="schema"]'), schema);
        renderRemediation(container.querySelector('[data-section="remediation"]'), changes, suggestions);

        container.querySelector('[data-act="export"]').onclick = () => {
            if (!explorer.rows.length) return AL.toast("There are no findings to export.", "info");
            const rows = explorer.rows.map(f => ({
                row: f.row, column: f.column, issue: f.issues.join("; "), detected_by: f.methods.map(methodLabel).join("; "),
                severity: f.severity, confidence: f.confidence === null ? "" : Math.round(f.confidence * 100), reason: f.message
            }));
            const csv = AL.toCsv(rows, ["row", "column", "issue", "detected_by", "severity", "confidence", "reason"]);
            AL.saveBlob(new Blob([csv], { type: "text/csv" }), `${String(title).replace(/\.[^.]+$/, "")}_findings.csv`);
            AL.toast(`Exported ${rows.length} findings.`, "success");
        };

        const downloadButton = container.querySelector('[data-act="download"]');
        if (downloadButton) {
            downloadButton.onclick = async () => {
                AL.setBusy(downloadButton, true);
                try {
                    await AL.downloadProtected(data.cleaned_file.download_url, data.cleaned_file.filename);
                    AL.toast("Cleaned dataset downloaded.", "success");
                } catch (error) {
                    if (!AL.handleAuthError(error)) AL.toast(error.message, "error");
                } finally {
                    AL.setBusy(downloadButton, false);
                }
            };
        }

        // Draw the charts when they scroll into view, so their animation is seen.
        const grid = container.querySelector(".chart-grid");
        const draw = () => drawCharts(container, { before, after, summary, scoreAfter });
        if ("IntersectionObserver" in window) {
            const watcher = new IntersectionObserver(entries => {
                if (entries.some(entry => entry.isIntersecting)) { watcher.disconnect(); draw(); }
            }, { threshold: 0.2 });
            watcher.observe(grid);
        } else {
            draw();
        }
        AL.reveal(container);
    }

    function drawCharts(container, { before, after, summary, scoreAfter }) {
        if (!AL.chartsReady()) {
            container.querySelectorAll(".chart-box").forEach(box => {
                box.innerHTML = '<div class="chart-empty">Charts need an internet connection<br>(Chart.js loads from a CDN).</div>';
            });
            return;
        }
        const C = AL.colors;
        const make = (key, config) => {
            const canvas = container.querySelector(`[data-chart="${key}"]`);
            if (canvas) container._charts.push(new Chart(canvas, config));
        };
        const empty = (key, message) => {
            const canvas = container.querySelector(`[data-chart="${key}"]`);
            if (canvas) canvas.parentElement.innerHTML = `<div class="chart-empty">${AL.icon("check", 22)}<br>${message}</div>`;
        };

        const scoreColor = scoreAfter >= 75 ? C.green : scoreAfter >= 50 ? C.amber : C.red;
        make("reliability", {
            type: "doughnut",
            data: { labels: ["Score", "Remaining"], datasets: [{ data: [scoreAfter, Math.max(0, 100 - scoreAfter)], backgroundColor: [scoreColor, C.line], borderWidth: 0, borderRadius: 8 }] },
            options: { maintainAspectRatio: false, cutout: "78%", rotation: -120, circumference: 240, plugins: { legend: { display: false }, tooltip: { enabled: false } } }
        });
        const center = container.querySelector('[data-center="reliability"]');
        if (center) {
            center.innerHTML = "<strong>0</strong><small>out of 100</small>";
            AL.countUp(center.querySelector("strong"), scoreAfter, 1);
        }

        const keys = ["completeness", "validity", "uniqueness", "anomaly_score"];
        const dimBefore = before.dimensions || {};
        const dimAfter = after.dimensions || {};
        make("dimensions", {
            type: "bar",
            data: {
                labels: ["Completeness", "Validity", "Uniqueness", "Anomaly-free"],
                datasets: [
                    { label: "Before", data: keys.map(key => dimBefore[key] ?? 0), backgroundColor: C.navyLight, borderRadius: 6 },
                    { label: "After", data: keys.map(key => dimAfter[key] ?? 0), backgroundColor: C.green, borderRadius: 6 }
                ]
            },
            options: { maintainAspectRatio: false, scales: { y: { min: 0, max: 100, grid: { color: C.line } }, x: { grid: { display: false } } }, plugins: { legend: { position: "bottom" } } }
        });

        const severity = [summary.high_severity || 0, summary.medium_severity || 0, summary.low_severity || 0];
        if (severity.every(value => value === 0)) empty("severity", "No findings, nothing to rank.");
        else make("severity", {
            type: "doughnut",
            data: { labels: ["High", "Medium", "Low"], datasets: [{ data: severity, backgroundColor: [C.red, C.amber, C.green], borderColor: "#fff", borderWidth: 3, hoverOffset: 10 }] },
            options: { maintainAspectRatio: false, cutout: "60%", plugins: { legend: { position: "bottom" } } }
        });

        const methods = [summary.rule_evidence || 0, summary.statistical_evidence || 0, summary.ml_evidence || 0];
        if (methods.every(value => value === 0)) empty("methods", "No evidence was produced.");
        else make("methods", {
            type: "bar",
            data: { labels: ["Business rules", "Statistics", "AI patterns"], datasets: [{ label: "Evidence", data: methods, backgroundColor: [C.navy, C.blue, C.green], borderRadius: 6 }] },
            options: { indexAxis: "y", maintainAspectRatio: false, plugins: { legend: { display: false } }, scales: { x: { beginAtZero: true, ticks: { precision: 0 }, grid: { color: C.line } }, y: { grid: { display: false } } } }
        });
    }

    /* ======================================================================
       6. Findings explorer, schema table, remediation timeline
       ====================================================================== */
    function renderFindings(card, findings, suggestions) {
        const rows = findings.map((finding, index) => ({
            index,
            row: finding.source_row ?? (finding.row_index != null ? finding.row_index + 2 : null),
            rowIndex: finding.row_index,
            column: finding.column || (finding.affected_columns || []).map(item => item.column || item).join(", ") || "Row-level",
            rawColumn: finding.column,
            issues: (finding.issue_types || [finding.issue_type]).filter(Boolean).map(prettify),
            methods: (finding.detection_methods || []).map(String),
            severity: String(finding.severity || "low").toLowerCase(),
            confidence: finding.confidence != null ? Number(finding.confidence) : null,
            value: finding.value,
            message: finding.message || "",
            evidence: finding.evidence || []
        }));
        const state = { search: "", severity: "all", method: "", sortKey: "severity", sortDir: -1, limit: PAGE_SIZE, open: new Set() };
        const count = level => rows.filter(row => level === "all" || row.severity === level).length;
        const allMethods = [...new Set(rows.flatMap(row => row.methods))];

        card.innerHTML = `
            <div class="section-head"><div><h3>Findings explorer</h3>
                <p>Every detected issue with its reason, detection method, severity and confidence. Click a row to see the evidence.</p></div></div>
            <div class="toolbar">
                <div class="search">${AL.icon("search", 16)}<input class="input" data-f="search" type="search" placeholder="Search column, issue, value or reason"></div>
                <div class="chips" data-f="severity">
                    ${["all", "high", "medium", "low"].map(level => `<button type="button" class="chip ${level === "all" ? "active" : ""}" data-level="${level}">${level === "all" ? "All" : level[0].toUpperCase() + level.slice(1)} <b>${count(level)}</b></button>`).join("")}
                </div>
                <select class="select" data-f="method" aria-label="Filter by method"><option value="">All methods</option>
                    ${allMethods.map(method => `<option value="${AL.escape(method)}">${AL.escape(methodLabel(method))}</option>`).join("")}</select>
                <span class="count" data-f="count"></span>
            </div>
            <div class="table-wrap"><table>
                <thead><tr><th style="width:36px"></th>
                    <th class="sortable" data-sort="row">Row</th><th>Column</th><th>Issue</th><th>Detected by</th>
                    <th class="sortable" data-sort="severity">Severity</th><th class="sortable" data-sort="confidence">Confidence</th></tr></thead>
                <tbody data-f="body"></tbody></table></div>
            <div class="more-row"><button type="button" class="btn btn-secondary btn-sm hidden" data-f="more">Show more</button></div>`;

        const body = card.querySelector('[data-f="body"]');
        const suggestionFor = row => suggestions.find(item => item.column === row.rawColumn && item.row_index === row.rowIndex);

        const meter = value => value === null ? "—"
            : `<div class="meter"><i><b style="width:${Math.round(value * 100)}%"></b></i><span>${Math.round(value * 100)}%</span></div>`;

        const evidenceItem = item => {
            const extras = [];
            if (item.expected_range != null) extras.push(`expected range ${AL.escape(Array.isArray(item.expected_range) ? item.expected_range.map(v => AL.number(v, 2)).join(" to ") : cellText(item.expected_range))}`);
            if (item.z_score != null) extras.push(`z-score ${AL.number(item.z_score, 2)}`);
            if (item.distance_ratio != null) extras.push(`distance ratio ${AL.number(item.distance_ratio, 2)}`);
            return `<li><span class="badge ${methodClass(item.detection_method)}">${AL.escape(methodLabel(item.detection_method || "evidence"))}</span>
                <span>${AL.escape(item.message || prettify(item.issue_type) || "")}${extras.length ? `<br><small class="muted">${extras.join(" · ")}</small>` : ""}</span></li>`;
        };

        function visibleRows() {
            const term = state.search.toLowerCase();
            return rows
                .filter(row => state.severity === "all" || row.severity === state.severity)
                .filter(row => !state.method || row.methods.includes(state.method))
                .filter(row => !term || [row.column, row.issues.join(" "), row.methods.join(" "), row.message, cellText(row.value), String(row.row)]
                    .some(text => String(text).toLowerCase().includes(term)))
                .sort((a, b) => {
                    const value = row => state.sortKey === "severity" ? SEVERITY_RANK[row.severity] || 0
                        : state.sortKey === "confidence" ? row.confidence ?? -1 : row.row ?? 0;
                    return (value(a) - value(b)) * state.sortDir || (a.row ?? 0) - (b.row ?? 0);
                });
        }

        function draw() {
            const list = visibleRows();
            const shown = list.slice(0, state.limit);
            card.querySelector('[data-f="count"]').textContent = `Showing ${shown.length} of ${list.length}`;
            if (!rows.length) {
                body.innerHTML = `<tr><td colspan="7"><div class="empty">${AL.icon("check", 16)} No anomalies were detected in this dataset.</div></td></tr>`;
            } else if (!list.length) {
                body.innerHTML = `<tr><td colspan="7"><div class="empty">No findings match these filters.</div></td></tr>`;
            } else {
                body.innerHTML = shown.map((row, position) => {
                    const open = state.open.has(row.index);
                    const suggestion = open ? suggestionFor(row) : null;
                    return `<tr class="finding-row row-in ${open ? "open" : ""}" data-i="${row.index}" style="animation-delay:${Math.min(position, 12) * 25}ms">
                        <td>${AL.icon("chevron", 16)}</td>
                        <td class="mono">${AL.escape(row.row ?? "—")}</td>
                        <td><strong>${AL.escape(row.column)}</strong></td>
                        <td>${AL.escape(row.issues.join(", ") || "—")}</td>
                        <td><div class="chips">${row.methods.map(method => `<span class="badge ${methodClass(method)}">${AL.escape(methodLabel(method))}</span>`).join("")}</div></td>
                        <td><span class="badge ${AL.escape(row.severity)}">${AL.escape(row.severity)}</span></td>
                        <td>${meter(row.confidence)}</td></tr>
                        ${open ? `<tr class="finding-detail"><td colspan="7"><div class="detail-inner">
                            <div class="detail-grid">
                                <div><small>Record</small><span>Row ${AL.escape(row.row ?? "—")}, column ${AL.escape(row.column)}</span></div>
                                <div><small>Value found</small><span class="mono">${AL.escape(cellText(row.value) || "(empty)")}</span></div>
                                <div><small>Severity · confidence</small><span>${AL.escape(row.severity)} · ${row.confidence === null ? "—" : Math.round(row.confidence * 100) + "%"}</span></div>
                                <div><small>Recommended action</small><span>${AL.escape(suggestion ? `${prettify(suggestion.action)}${suggestion.suggested_value != null ? `: ${cellText(suggestion.suggested_value)}` : ""}` : "Review the source record")}</span></div>
                            </div>
                            <strong>Why it was flagged</strong>
                            <p class="muted" style="margin:4px 0 10px">${AL.escape(row.message || "See the evidence below.")}</p>
                            <ul class="evidence">${row.evidence.map(evidenceItem).join("") || "<li>No extra evidence recorded.</li>"}</ul>
                            ${suggestion ? `<p class="muted" style="margin-top:10px">${AL.escape(suggestion.reason || "")}</p>` : ""}
                        </div></td></tr>` : ""}`;
                }).join("");
            }
            card.querySelector('[data-f="more"]').classList.toggle("hidden", list.length <= state.limit);
            card.querySelectorAll("th.sortable").forEach(th => {
                const arrow = th.dataset.sort === state.sortKey ? (state.sortDir < 0 ? " ↓" : " ↑") : "";
                th.textContent = th.textContent.replace(/ [↑↓]$/, "") + arrow;
            });
        }

        let searchTimer;
        card.querySelector('[data-f="search"]').oninput = event => {
            clearTimeout(searchTimer);
            searchTimer = setTimeout(() => { state.search = event.target.value; state.limit = PAGE_SIZE; draw(); }, 150);
        };
        card.querySelector('[data-f="severity"]').onclick = event => {
            const chip = event.target.closest(".chip");
            if (!chip) return;
            card.querySelectorAll('[data-f="severity"] .chip').forEach(item => item.classList.toggle("active", item === chip));
            state.severity = chip.dataset.level;
            state.limit = PAGE_SIZE;
            draw();
        };
        card.querySelector('[data-f="method"]').onchange = event => { state.method = event.target.value; state.limit = PAGE_SIZE; draw(); };
        card.querySelector('[data-f="more"]').onclick = () => { state.limit += PAGE_SIZE; draw(); };
        card.querySelectorAll("th.sortable").forEach(th => {
            th.onclick = () => {
                if (state.sortKey === th.dataset.sort) state.sortDir *= -1;
                else { state.sortKey = th.dataset.sort; state.sortDir = -1; }
                draw();
            };
        });
        body.onclick = event => {
            const tr = event.target.closest(".finding-row");
            if (!tr) return;
            const index = Number(tr.dataset.i);
            if (state.open.has(index)) state.open.delete(index); else state.open.add(index);
            draw();
        };

        draw();
        return { rows };
    }

    function renderSchema(card, schema) {
        card.innerHTML = `
            <div class="section-head"><div><h3>Detected schema</h3><p>${schema.length} columns · data type, business role and uniqueness</p></div>
                <div class="search">${AL.icon("search", 16)}<input class="input" type="search" placeholder="Find a column" data-s="search"></div></div>
            <div class="table-wrap"><table style="min-width:520px"><thead><tr><th>Column</th><th>Type</th><th>Role</th><th>Missing</th><th>Unique</th></tr></thead>
            <tbody data-s="body"></tbody></table></div>`;
        const body = card.querySelector('[data-s="body"]');
        const draw = term => {
            const list = schema.filter(column => !term || String(column.name).toLowerCase().includes(term.toLowerCase()));
            body.innerHTML = list.length ? list.map((column, index) => `<tr class="row-in" style="animation-delay:${Math.min(index, 12) * 25}ms">
                <td><strong>${AL.escape(column.name)}</strong></td>
                <td><span class="badge blue">${AL.escape(column.data_type || "—")}</span></td>
                <td>${AL.escape(prettify(column.semantic_role || "generic"))}</td>
                <td>${column.nullable ? '<span class="badge medium">Has gaps</span>' : '<span class="badge low">Complete</span>'}</td>
                <td>${column.unique_percentage == null ? "—" : `<div class="meter"><i><b style="width:${Math.min(100, Number(column.unique_percentage))}%"></b></i><span>${AL.number(column.unique_percentage, 0)}%</span></div>`}</td></tr>`).join("")
                : `<tr><td colspan="5"><div class="empty">No columns match.</div></td></tr>`;
        };
        card.querySelector('[data-s="search"]').oninput = event => draw(event.target.value);
        draw("");
    }

    function renderRemediation(card, changes, suggestions) {
        card.innerHTML = `
            <div class="section-head"><div><h3>Remediation &amp; audit trail</h3>
                <p>Safe fixes are applied automatically and logged. Everything else waits for a human decision.</p></div></div>
            <div class="tabs" role="tablist">
                <button type="button" class="tab active" data-tab="auto">Automatic changes (${changes.length})</button>
                <button type="button" class="tab" data-tab="review">Needs review (${suggestions.length})</button>
            </div>
            <div class="timeline" data-r="list"></div>`;
        const list = card.querySelector('[data-r="list"]');
        const LIMIT = 200;
        const draw = tab => {
            const items = tab === "auto" ? changes : suggestions;
            if (!items.length) {
                list.innerHTML = `<div class="empty">${tab === "auto" ? "No automatic changes were needed." : "Nothing is waiting for review."}</div>`;
                return;
            }
            list.innerHTML = items.slice(0, LIMIT).map((item, index) => {
                const delay = `style="animation-delay:${Math.min(index, 10) * 40}ms"`;
                if (tab === "auto") {
                    const hasDiff = item.old_value != null || item.new_value != null;
                    return `<div class="tl-item" ${delay}><strong>${AL.escape(prettify(item.action))}</strong>
                        <small>Row ${AL.escape(item.source_row ?? "—")} · ${AL.escape(item.column || "whole row")}</small>
                        <p>${AL.escape(item.reason || "")}</p>
                        ${hasDiff ? `<div class="diff"><del>${AL.escape(cellText(item.old_value) || "(empty)")}</del>→<ins>${AL.escape(cellText(item.new_value) || "(empty)")}</ins></div>` : ""}</div>`;
                }
                return `<div class="tl-item review" ${delay}><strong>${AL.escape(prettify(item.action))}</strong>
                    <small>Row ${AL.escape(item.row_index != null ? item.row_index + 2 : "—")} · ${AL.escape(item.column || "dataset")}${item.confidence != null ? ` · confidence ${Math.round(item.confidence * 100)}%` : ""}</small>
                    <p>${AL.escape(item.reason || "")}</p>
                    ${item.suggested_value != null ? `<div class="diff"><span>Suggested value</span><ins>${AL.escape(cellText(item.suggested_value))}</ins></div>` : ""}</div>`;
            }).join("") + (items.length > LIMIT ? `<div class="empty">Showing the first ${LIMIT} of ${items.length}.</div>` : "");
        };
        card.querySelectorAll(".tab").forEach(tab => {
            tab.onclick = () => {
                card.querySelectorAll(".tab").forEach(item => item.classList.toggle("active", item === tab));
                draw(tab.dataset.tab);
            };
        });
        draw("auto");
    }

    AL.renderFindings = renderFindings;   // reused by the Phase 4 report (report.js)
    AL.methodLabel = methodLabel;

    /* ======================================================================
       7. Analysis history
       ====================================================================== */
    function showHistoryList() {
        $("historyDetail").classList.add("hidden");
        $("historyListArea").classList.remove("hidden");
        AL.setTitle("Company history", "Analysis history");
    }

    async function openHistory() {
        $("workspaceView").classList.add("hidden");
        $("historyView").classList.remove("hidden");
        AL.setActive("history");
        showHistoryList();
        $("historyStats").innerHTML = "";
        $("historyList").innerHTML = `<div class="history-grid">${'<div class="skeleton" style="height:150px"></div>'.repeat(3)}</div>`;
        try {
            const data = await AL.api("/api/history?limit=100");
            historyRecords = data.history || [];
            renderHistoryStats();
            renderHistoryList();
            // Links from the Upload center open one analysis directly: .../history?open=<id>
            const openId = new URLSearchParams(location.search).get("open");
            if (openId) {
                history.replaceState({}, "", location.pathname);
                openHistoryItem(openId);
            }
        } catch (error) {
            if (!AL.handleAuthError(error)) $("historyList").innerHTML = `<div class="empty">${AL.icon("alert", 16)} ${AL.escape(error.message)}</div>`;
        }
    }

    const recordScore = record => Number(record.quality?.after?.overall_score ?? record.quality?.before?.overall_score ?? 0);

    function renderHistoryStats() {
        const total = historyRecords.length;
        const average = total ? historyRecords.reduce((sum, record) => sum + recordScore(record), 0) / total : null;
        const changes = historyRecords.reduce((sum, record) => sum + Number(record.dataset?.changesApplied || 0), 0);
        const stat = (icon, label, value, decimals, foot) => `<div class="kpi reveal" style="cursor:default">
            <span class="kpi-top">${label}${AL.icon(icon, 18)}</span><strong data-count="${value ?? ""}" data-dec="${decimals}">—</strong><small>${foot}</small></div>`;
        $("historyStats").innerHTML =
            stat("history", "Analyses", total, 0, `by everyone in ${(AL.user().company || {}).name || "your company"}`) +
            stat("shield", "Average quality score", average, 1, "after cleaning") +
            stat("wand", "Changes applied", changes, 0, "across all analyses");
        $("historyStats").querySelectorAll("[data-count]").forEach(element =>
            AL.countUp(element, element.dataset.count === "" ? null : Number(element.dataset.count), Number(element.dataset.dec)));
        AL.reveal($("historyStats"));
    }

    function renderHistoryList() {
        const term = $("historySearch").value.trim().toLowerCase();
        const sort = $("historySort").value;
        const list = historyRecords
            .filter(record => !term || String(record.originalFilename).toLowerCase().includes(term))
            .sort((a, b) => sort === "oldest" ? new Date(a.createdAt) - new Date(b.createdAt)
                : sort === "best" ? recordScore(b) - recordScore(a)
                : sort === "worst" ? recordScore(a) - recordScore(b)
                : new Date(b.createdAt) - new Date(a.createdAt));
        $("historyCount").textContent = `${list.length} of ${historyRecords.length}`;

        if (!historyRecords.length) {
            $("historyList").innerHTML = `<div class="empty">${AL.icon("info", 16)} No analyses yet.${AL.can("analysis:run") ? `<br><br>
                <button class="btn btn-primary btn-sm" type="button" data-go="workspace">${AL.icon("analyze", 15)} Analyze your first dataset</button>` : "<br>Data analysts and administrators can run analyses."}</div>`;
            return;
        }
        if (!list.length) {
            $("historyList").innerHTML = '<div class="empty">No analyses match your search.</div>';
            return;
        }
        $("historyList").innerHTML = `<div class="history-grid">${list.map(record => {
            const score = recordScore(record);
            const color = score >= 85 ? "#1fa35f" : score >= 70 ? "#e0930f" : "#d93a3a";
            const grade = record.quality?.after?.grade;
            const docType = record.mapping?.document_type?.label;
            return `<article class="h-card reveal">
                <div class="ring" style="--ring-color:${color}" data-p="${score}"><span>${AL.number(score, 0)}</span></div>
                <div style="min-width:0"><h4 title="${AL.escape(record.originalFilename)}">${AL.escape(record.originalFilename)}</h4>
                    <small>${new Date(record.createdAt).toLocaleString()} · by ${AL.escape(record.createdByName || "—")}</small>
                    <div class="chips"><span class="badge navy">${AL.escape(String(record.format || "").toUpperCase())}</span>
                        ${grade ? `<span class="badge ${["A", "B"].includes(grade) ? "low" : grade === "C" ? "medium" : "high"}">Grade ${AL.escape(grade)}</span>` : ""}
                        ${docType ? `<span class="badge blue">${AL.escape(docType)}</span>` : ""}
                        <span class="badge">${AL.number(record.dataset?.originalRows)} rows</span>
                        <span class="badge low">${AL.number(record.dataset?.changesApplied || 0)} changes</span></div></div>
                <div class="h-actions">
                    <button class="btn btn-primary btn-sm" type="button" data-open="${AL.escape(record._id)}">${AL.icon("eye", 15)} Open dashboard</button>
                    ${record.cleanedFile?.storageName ? `<button class="btn btn-secondary btn-sm" type="button" data-dl="${AL.escape(record._id)}">${AL.icon("download", 15)} Cleaned file</button>` : ""}
                </div></article>`;
        }).join("")}</div>`;
        // animate the score rings after the cards appear
        requestAnimationFrame(() => requestAnimationFrame(() => {
            $("historyList").querySelectorAll(".ring").forEach(ring => ring.style.setProperty("--p", ring.dataset.p));
        }));
        AL.reveal($("historyList"));
    }

    function historyToResult(record) {
        const cleaned = record.cleanedFile && record.cleanedFile.storageName ? record.cleanedFile : null;
        return {
            dataset: {
                original_rows: record.dataset?.originalRows,
                cleaned_rows: record.dataset?.cleanedRows,
                original_columns: record.dataset?.originalColumns,
                cleaned_columns: record.dataset?.cleanedColumns,
                changes_applied: record.dataset?.changesApplied
            },
            schema: {
                columns: (record.profile?.columns || []).map(column => ({
                    name: column.name,
                    data_type: column.data_type,
                    semantic_role: column.semantic_role,
                    nullable: Number(column.missing_count || 0) > 0,
                    unique_percentage: column.unique_percentage
                }))
            },
            quality: record.quality,
            anomalies: record.anomalies,
            remidiation: record.remidiation,
            cleaned_file: cleaned ? {
                download_url: `/api/download/${encodeURIComponent(cleaned.storageName)}`,
                filename: cleaned.filename || cleaned.storageName,
                format: cleaned.format || ""
            } : null
        };
    }

    async function openHistoryItem(id) {
        $("historyListArea").classList.add("hidden");
        $("historyDetail").classList.remove("hidden");
        $("historyDashboard").innerHTML = '<div class="skeleton" style="height:120px;margin-top:20px"></div><div class="skeleton" style="height:260px;margin-top:16px"></div>';
        window.scrollTo({ top: 0, behavior: AL.reducedMotion ? "auto" : "smooth" });
        try {
            const data = await AL.api(`/api/history/${encodeURIComponent(id)}`);
            const record = data.history;
            AL.setTitle("Analysis history", record.originalFilename);
            if (record.analyticsVersion >= 4) {
                // Phase 4 records: the tabbed data quality report
                await loadAnalyticsConfig();
                AL.renderReport($("historyDashboard"), record, {
                    title: record.originalFilename,
                    subtitle: `Analysed ${new Date(record.createdAt).toLocaleString()} by ${record.createdByName || "—"} · ${String(record.format || "").toUpperCase()} · ${AL.number(record.dataset?.rows)} rows · took ${AL.number((record.processing?.durationMs || 0) / 1000, 1)} s`,
                    fields: (analyticsConfig && analyticsConfig.fields) || []
                });
                return;
            }
            // Older records (Phases 1-3) keep their original dashboard.
            renderDashboard($("historyDashboard"), historyToResult(record), {
                title: record.originalFilename,
                subtitle: `Analyzed ${new Date(record.createdAt).toLocaleString()} by ${record.createdByName || "—"} · ${String(record.format || "").toUpperCase()} · took ${AL.number((record.processing?.durationMs || 0) / 1000, 1)} s`
            });
        } catch (error) {
            if (!AL.handleAuthError(error)) $("historyDashboard").innerHTML = `<div class="empty" style="margin-top:20px">${AL.icon("alert", 16)} ${AL.escape(error.message)}</div>`;
        }
    }

    function bindHistory() {
        let timer;
        $("historySearch").oninput = () => { clearTimeout(timer); timer = setTimeout(renderHistoryList, 150); };
        $("historySort").onchange = renderHistoryList;
        $("historyBack").onclick = () => {
            const container = $("historyDashboard");
            (container._charts || []).forEach(chart => chart.destroy());
            container._charts = [];
            showHistoryList();
        };
        $("historyList").onclick = async event => {
            const go = event.target.closest("[data-go]");
            if (go) return AL.onNavigate("workspace", "/auditlens");
            const open = event.target.closest("[data-open]");
            if (open) return openHistoryItem(open.dataset.open);
            const download = event.target.closest("[data-dl]");
            if (download) {
                const record = historyRecords.find(item => item._id === download.dataset.dl);
                if (!record) return;
                AL.setBusy(download, true);
                try {
                    await AL.downloadProtected(`/api/download/${encodeURIComponent(record.cleanedFile.storageName)}`, record.cleanedFile.filename || record.cleanedFile.storageName);
                    AL.toast("Cleaned dataset downloaded.", "success");
                } catch (error) {
                    if (!AL.handleAuthError(error)) AL.toast(error.message, "error");
                } finally {
                    AL.setBusy(download, false);
                }
            }
        };
    }

    /* ======================================================================
       8. Start-up
       ====================================================================== */
    paintIcons();
    bindAuth();
    bindUpload();
    bindHistory();

    (async function init() {
        if (!AL.token() || !AL.user()) return showAuth();
        try {
            const data = await AL.api("/api/auth/me");
            AL.saveSession(AL.token(), data.user);
            route();
        } catch (error) {
            AL.clearSession();
            showAuth();
            if (error.status !== 401) AL.toast("Could not reach the server. Is the backend running?", "error", 7000);
        }
    })();
})();
