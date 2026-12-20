/* ==========================================================================
   datasets.js - the Upload center (/datasets), Phase 3

   1. Choose files, choose a folder, or drag files/folders onto the drop zone.
   2. The browser checks every file first (format, size, empty, duplicate,
      system files) and shows a queue with a quick preview.
   3. "Upload" sends the files ONE PER REQUEST (3 at a time), so every file
      gets its own real progress bar and a bad file never stops the others.
   4. The server keeps each original unchanged, fingerprints it (SHA-256),
      and Python validates it. The result appears next to each file.
   5. The dataset library below lists everything the company has uploaded:
      search, filter, preview, download the original, analyse, delete.
   ========================================================================== */
(async function () {
    "use strict";

    const $ = AL.$;
    const user = await AL.requirePage("datasets:read");
    if (!user) return;
    AL.mountShell();
    AL.setActive("datasets");
    AL.setTitle("Workspace", "Upload center");

    const canUpload = AL.can("datasets:upload");
    const canAnalyze = AL.can("analysis:run");
    const canDelete = AL.can("datasets:delete");
    const PARALLEL_UPLOADS = 3;
    const SYSTEM_FILES = /^(\.|~\$)|^(thumbs\.db|desktop\.ini)$/i;   // hidden files, Excel lock files, Windows extras

    // Result of each file, as shown in the queue and the library.
    const STATUS = {
        ready: { label: "Ready", badge: "navy" },
        skipped: { label: "Skipped", badge: "" },
        uploading: { label: "Uploading", badge: "blue" },
        checking: { label: "Checking…", badge: "blue" },
        valid: { label: "Valid", badge: "low" },
        warning: { label: "Warnings", badge: "medium" },
        invalid: { label: "Unreadable", badge: "high" },
        unchecked: { label: "Not checked", badge: "medium" },
        duplicate: { label: "Already uploaded", badge: "blue" },
        failed: { label: "Failed", badge: "high" }
    };
    const badge = status => `<span class="badge ${STATUS[status]?.badge ?? ""}">${AL.escape(STATUS[status]?.label || status)}</span>`;

    let limits = { formats: {}, maxFileMb: 25, maxFiles: 50, maxBatchMb: 200 };
    const queue = { items: [], source: "files", label: "", uploading: false, finished: false };
    const library = { search: "", status: "", format: "", batchId: "", datasets: [], summary: null, batches: [] };

    /* ======================================================================
       Page layout
       ====================================================================== */
    $("page").innerHTML = `
        <div class="hero hero-slim">
            <div>
                <span class="eyebrow">Dataset library</span>
                <h2>Bring in one file, many files or a whole folder.</h2>
                <p>Every original is kept exactly as uploaded, fingerprinted with SHA-256 so the same file is never stored twice,
                    and checked by Python before anyone analyses it. Supports CSV, TSV, TXT, Excel, JSON, XML and Parquet.</p>
            </div>
            <span class="hero-badge"><span class="badge low">${AL.icon("shield", 15)} Originals preserved</span></span>
        </div>
        <div class="kpi-grid kpi-4" id="libraryKpis"></div>

        ${canUpload ? `
        <section class="card reveal" id="uploadCard" style="margin-bottom:20px">
            <div class="section-head">
                <div><h3>Upload files</h3><p id="limitText">Drag files or folders here, or use the buttons.</p></div>
            </div>
            <div class="dropzone multi" id="dropzone" tabindex="0" role="button" aria-label="Drop files or folders here">
                <span class="drop-icon">${AL.icon("upload", 30)}</span>
                <strong id="dropTitle">Drop files or folders here</strong>
                <small>Folders keep their structure, e.g. <span class="mono">Q1 Data/invoices/march.csv</span></small>
                <div class="drop-buttons">
                    <button class="btn btn-primary btn-sm" type="button" id="chooseFiles">${AL.icon("file", 15)} Choose files</button>
                    <button class="btn btn-secondary btn-sm" type="button" id="chooseFolder">${AL.icon("folder", 15)} Choose folder</button>
                </div>
                <span class="formats" id="formatChips"></span>
                <input id="pickFiles" type="file" multiple hidden>
                <input id="pickFolder" type="file" webkitdirectory directory multiple hidden>
            </div>

            <div id="queueBox" class="queue hidden">
                <div class="queue-head">
                    <div><strong id="queueTitle"></strong><small id="queueSub"></small></div>
                    <div class="chips" id="queueChips"></div>
                </div>
                <div class="table-wrap"><table class="queue-table">
                    <thead><tr><th>File</th><th>Size</th><th>Status</th><th style="width:96px"></th></tr></thead>
                    <tbody id="queueRows"></tbody>
                </table></div>
                <div class="progress-box" id="batchProgress">
                    <div class="progress-label"><span id="batchText">Ready to upload.</span><span id="batchValue" class="mono">0%</span></div>
                    <div class="progress"><i id="batchBar"></i></div>
                </div>
            </div>

            <div class="upload-actions">
                <button class="btn btn-primary" id="uploadButton" type="button" disabled>
                    <span class="spinner"></span><span class="btn-label-idle" id="uploadLabel">Upload files</span><span class="btn-label-busy">Uploading…</span>
                </button>
                <button class="btn btn-ghost hidden" id="clearQueue" type="button">Clear list</button>
                <span class="hint" id="uploadHint">Choose files or a folder to begin.</span>
            </div>
        </section>` : ""}

        <section class="card reveal" style="margin-bottom:20px">
            <div class="section-head">
                <div><h3>Dataset library</h3><p>Everything ${AL.escape(user.company.name)} has uploaded. Click a file for its validation report and preview.</p></div>
                <button class="btn btn-secondary btn-sm" type="button" id="exportLibrary">${AL.icon("download", 15)} Export list</button>
            </div>
            <div class="toolbar">
                <div class="search">${AL.icon("search", 16)}<input class="input" id="librarySearch" type="search" placeholder="Search file name or folder"></div>
                <div class="chips" id="statusChips"></div>
                <select class="select" id="formatFilter" aria-label="Filter by format"><option value="">All formats</option></select>
                <select class="select" id="batchFilter" aria-label="Filter by upload"><option value="">All uploads</option></select>
                <span class="count" id="libraryCount"></span>
            </div>
            <div class="table-wrap"><table class="library-table">
                <thead><tr><th>File</th><th>Size</th><th>Status</th><th>Uploaded</th><th style="width:118px"></th></tr></thead>
                <tbody id="libraryRows"><tr><td colspan="5"><div class="skeleton" style="height:120px"></div></td></tr></tbody>
            </table></div>
        </section>

        <section class="card reveal">
            <div class="section-head"><div><h3>Recent uploads</h3><p>Each upload action is one batch. Click one to show only its files.</p></div></div>
            <div id="batchList"><div class="skeleton" style="height:90px"></div></div>
        </section>`;

    /* ======================================================================
       Helpers
       ====================================================================== */
    const extensionOf = name => {
        const match = /\.([^./\\]+)$/.exec(name || "");
        return match ? `.${match[1].toLowerCase()}` : "";
    };
    const splitPath = relativePath => {
        const index = relativePath.lastIndexOf("/");
        return index < 0 ? { folder: "", name: relativePath } : { folder: relativePath.slice(0, index), name: relativePath.slice(index + 1) };
    };
    const BADGE_TEXT = { ".parquet": "PRQ", ".ndjson": "NDJ", ".jsonl": "JSNL" };
    const fileCell = (relativePath, ext) => {
        const { folder, name } = splitPath(relativePath);
        return `<div class="file-cell"><span class="file-badge sm">${AL.escape(BADGE_TEXT[ext] || (ext || "").replace(".", ""))}</span>
            <div><strong title="${AL.escape(relativePath)}">${AL.escape(name)}</strong>${folder ? `<small>${AL.icon("folder", 12)} ${AL.escape(folder)}</small>` : ""}</div></div>`;
    };
    const plural = (count, word) => `${AL.number(count)} ${word}${count === 1 ? "" : "s"}`;

    /* ======================================================================
       1. Collecting files (buttons, folder picker, drag and drop)
       ====================================================================== */
    // Reads every file inside a dropped folder (the browser gives at most 100 entries per call).
    async function readEntry(entry) {
        if (entry.isFile) {
            const file = await new Promise((resolve, reject) => entry.file(resolve, reject));
            return [{ file, relativePath: entry.fullPath.replace(/^\/+/, "") }];
        }
        if (!entry.isDirectory) return [];
        const reader = entry.createReader();
        const children = [];
        for (;;) {
            const batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
            if (!batch.length) break;
            children.push(...batch);
        }
        const nested = await Promise.all(children.map(readEntry));
        return nested.flat();
    }

    async function filesFromDrop(dataTransfer) {
        const entries = [...(dataTransfer.items || [])]
            .filter(item => item.kind === "file")
            .map(item => item.webkitGetAsEntry && item.webkitGetAsEntry())
            .filter(Boolean);
        if (!entries.length) {
            return { list: [...dataTransfer.files].map(file => ({ file, relativePath: file.name })), folders: [] };
        }
        const folders = entries.filter(entry => entry.isDirectory).map(entry => entry.name);
        const list = (await Promise.all(entries.map(readEntry))).flat();
        return { list, folders };
    }

    function setQueue(list, source, label) {
        if (queue.uploading) return AL.toast("Please wait until the current upload finishes.", "info");
        if (queue.finished) resetQueue();
        const seen = new Set(queue.items.map(item => item.relativePath.toLowerCase()));
        let readyCount = queue.items.filter(item => item.state === "ready").length;
        let readyBytes = queue.items.filter(item => item.state === "ready").reduce((sum, item) => sum + item.file.size, 0);

        for (const { file, relativePath } of list) {
            const ext = extensionOf(file.name);
            const item = { id: crypto.randomUUID(), file, relativePath: relativePath || file.name, ext, state: "ready", reason: "", loaded: 0, result: null };
            // The browser's own checks (the server checks again: never trust the browser alone).
            if (SYSTEM_FILES.test(file.name)) { item.state = "skipped"; item.reason = "System or temporary file"; }
            else if (!limits.formats[ext]) { item.state = "skipped"; item.reason = `${ext || "No extension"}: format not supported`; }
            else if (file.size === 0) { item.state = "skipped"; item.reason = "Empty file (0 bytes)"; }
            else if (file.size > limits.maxFileMb * 1024 * 1024) { item.state = "skipped"; item.reason = `Larger than ${limits.maxFileMb} MB`; }
            else if (seen.has(item.relativePath.toLowerCase())) { item.state = "skipped"; item.reason = "Same file chosen twice"; }
            else if (readyCount >= limits.maxFiles) { item.state = "skipped"; item.reason = `Over the ${limits.maxFiles}-file limit for one upload`; }
            else if (readyBytes + file.size > limits.maxBatchMb * 1024 * 1024) { item.state = "skipped"; item.reason = `Over the ${limits.maxBatchMb} MB limit for one upload`; }
            if (item.state === "ready") { readyCount++; readyBytes += file.size; }
            seen.add(item.relativePath.toLowerCase());
            queue.items.push(item);
        }
        // Remember how the files were chosen (stored with the batch).
        const readyItems = queue.items.filter(item => item.state === "ready");
        if (source === "folder" || queue.source === "folder") {
            queue.source = "folder";
            queue.label = label || queue.label;
        } else {
            queue.source = readyItems.length === 1 ? "single" : "files";
            queue.label = "";
        }
        drawQueue();
        if (!readyItems.length) AL.toast("None of these files can be uploaded. See the reasons in the list.", "error", 6000);
    }

    function resetQueue() {
        queue.items = [];
        queue.source = "files";
        queue.label = "";
        queue.finished = false;
        drawQueue();
    }

    function bindPicker() {
        if (!canUpload) return;
        const dropzone = $("dropzone");
        $("chooseFiles").onclick = event => { event.stopPropagation(); $("pickFiles").click(); };
        $("chooseFolder").onclick = event => { event.stopPropagation(); $("pickFolder").click(); };
        dropzone.onclick = event => { if (!event.target.closest("button")) $("pickFiles").click(); };
        dropzone.onkeydown = event => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); $("pickFiles").click(); } };

        $("pickFiles").onchange = () => {
            setQueue([...$("pickFiles").files].map(file => ({ file, relativePath: file.name })), "files");
            $("pickFiles").value = "";
        };
        $("pickFolder").onchange = () => {
            const files = [...$("pickFolder").files];
            if (!files.length) return;
            const top = (files[0].webkitRelativePath || "").split("/")[0];
            setQueue(files.map(file => ({ file, relativePath: file.webkitRelativePath || file.name })), "folder", top);
            $("pickFolder").value = "";
        };

        ["dragenter", "dragover"].forEach(type => dropzone.addEventListener(type, event => {
            event.preventDefault();
            dropzone.classList.add("dragover");
        }));
        dropzone.addEventListener("dragleave", event => {
            if (!dropzone.contains(event.relatedTarget)) dropzone.classList.remove("dragover");
        });
        dropzone.addEventListener("drop", async event => {
            event.preventDefault();
            dropzone.classList.remove("dragover");
            $("dropTitle").textContent = "Reading folders…";
            try {
                const { list, folders } = await filesFromDrop(event.dataTransfer);
                const label = folders.length === 1 ? folders[0] : folders.length > 1 ? `${folders.length} folders` : "";
                setQueue(list, folders.length ? "folder" : "files", label);
            } catch (_error) {
                AL.toast("This browser could not read the dropped folder. Use “Choose folder” instead.", "error");
            } finally {
                $("dropTitle").textContent = "Drop more files or folders here";
            }
        });
        // Stop the browser from opening a file dropped outside the drop zone.
        window.addEventListener("dragover", event => event.preventDefault());
        window.addEventListener("drop", event => event.preventDefault());

        $("clearQueue").onclick = resetQueue;
        $("uploadButton").onclick = uploadQueue;
        $("queueRows").onclick = event => {
            const row = event.target.closest("tr[data-id]");
            if (!row) return;
            const item = queue.items.find(entry => entry.id === row.dataset.id);
            if (!item) return;
            if (event.target.closest("[data-act=remove]")) {
                queue.items = queue.items.filter(entry => entry !== item);
                if (!queue.items.length) return resetQueue();
                return drawQueue();
            }
            if (event.target.closest("[data-act=preview]")) return previewLocal(item);
            if (event.target.closest("[data-act=report]") && item.result?.dataset) return openDetail(item.result.dataset.id);
            if (event.target.closest("[data-act=report]") && item.result?.duplicateOf) return openDetail(item.result.duplicateOf.id);
        };
        window.addEventListener("beforeunload", event => {
            if (queue.uploading) { event.preventDefault(); event.returnValue = ""; }
        });
    }

    /* ======================================================================
       2. The queue (what will be uploaded, and then what happened)
       ====================================================================== */
    function drawQueue() {
        if (!canUpload) return;
        const items = queue.items;
        $("queueBox").classList.toggle("hidden", !items.length);
        $("clearQueue").classList.toggle("hidden", !items.length || queue.uploading);
        const ready = items.filter(item => item.state === "ready");
        const readyBytes = ready.reduce((sum, item) => sum + item.file.size, 0);
        const skipped = items.filter(item => item.state === "skipped").length;

        if (!queue.finished) {
            $("queueTitle").textContent = queue.source === "folder"
                ? `Folder “${queue.label || "upload"}”: ${plural(items.length, "file")}`
                : plural(items.length, "file") + " chosen";
            $("queueSub").textContent = `${plural(ready.length, "file")} ready (${AL.bytes(readyBytes)})${skipped ? ` · ${skipped} skipped` : ""}`;
            $("uploadButton").disabled = !ready.length || queue.uploading;
            $("uploadLabel").textContent = ready.length ? `Upload ${plural(ready.length, "file")}` : "Upload files";
            $("uploadHint").textContent = !items.length ? "Choose files or a folder to begin."
                : ready.length ? "Check the list, remove anything you don't want, then upload." : "Nothing to upload: every file was skipped.";
        }
        const counts = items.reduce((map, item) => ({ ...map, [item.state]: (map[item.state] || 0) + 1 }), {});
        $("queueChips").innerHTML = Object.entries(counts).map(([state, count]) => `${badge(state).replace("</span>", ` · ${count}</span>`)}`).join("");

        $("queueRows").innerHTML = items.map(item => {
            const result = item.result || {};
            let detail = item.reason ? `<small class="reason">${AL.escape(item.reason)}</small>` : "";
            if (item.state === "uploading") {
                const pct = Math.round(100 * item.loaded / (item.file.size || 1));
                detail = `<div class="progress thin"><i style="width:${pct}%"></i></div><small class="mono">${pct}%</small>`;
            }
            if (item.state === "checking") detail = '<small class="reason">Saved. Python is validating it…</small>';
            if (["valid", "warning", "invalid", "unchecked"].includes(item.state) && result.dataset) {
                const d = result.dataset;
                detail = `<small class="reason">${d.rows != null ? `${AL.number(d.rows)} rows × ${AL.number(d.columns)} columns` : ""}${d.mainIssue ? ` · ${AL.escape(d.mainIssue)}` : ""}</small>`;
            }
            if (item.state === "duplicate" && result.duplicateOf) {
                detail = `<small class="reason">Same content as “${AL.escape(result.duplicateOf.relativePath)}” uploaded ${AL.escape(AL.timeAgo(result.duplicateOf.createdAt))}</small>`;
            }
            const before = !queue.uploading && !queue.finished;
            const canPreview = before && item.state === "ready";
            const hasReport = result.dataset || result.duplicateOf;
            return `<tr data-id="${item.id}" class="${item.state === "skipped" ? "dim" : ""}">
                <td>${fileCell(item.relativePath, item.ext)}</td>
                <td class="nowrap">${AL.bytes(item.file.size)}</td>
                <td>${badge(item.state)}${detail}</td>
                <td class="row-actions">
                    ${canPreview ? `<button class="icon-btn" type="button" data-act="preview" title="Quick preview" aria-label="Preview">${AL.icon("eye", 15)}</button>` : ""}
                    ${hasReport ? `<button class="btn btn-secondary btn-sm" type="button" data-act="report">Report</button>` : ""}
                    ${before ? `<button class="icon-btn" type="button" data-act="remove" title="Remove from the list" aria-label="Remove">${AL.icon("x", 15)}</button>` : ""}
                </td></tr>`;
        }).join("");
    }

    // A quick look inside text files before uploading (the server builds the real preview for every format).
    async function previewLocal(item) {
        let header = [];
        let rows = [];
        let note = "";
        try {
            if ([".csv", ".tsv", ".txt"].includes(item.ext)) {
                const text = (await item.file.slice(0, 64 * 1024).text()).replace(/^\uFEFF/, "");
                const lines = text.split(/\r?\n/).filter(line => line.trim());
                if (item.file.size > 64 * 1024) lines.pop();
                const first = lines[0] || "";
                const separator = item.ext === ".tsv" ? "\t" : [",", "\t", ";", "|"].sort((a, b) => first.split(b).length - first.split(a).length)[0];
                const split = line => line.split(separator).map(cell => cell.replace(/^"|"$/g, ""));
                header = split(first);
                rows = lines.slice(1, 11).map(split);
                note = `Separator looks like ${{ ",": "a comma", "\t": "a tab", ";": "a semicolon", "|": "a pipe" }[separator]}.`;
            } else if (item.ext === ".json" && item.file.size < 5 * 1024 * 1024) {
                const parsed = JSON.parse(await item.file.text());
                const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.data) ? parsed.data : null;
                if (list && typeof list[0] === "object") {
                    header = [...new Set(list.slice(0, 10).flatMap(record => Object.keys(record || {})))];
                    rows = list.slice(0, 10).map(record => header.map(key => typeof record[key] === "object" ? JSON.stringify(record[key]) : record[key]));
                }
            } else if ([".jsonl", ".ndjson"].includes(item.ext)) {
                const objects = (await item.file.slice(0, 64 * 1024).text()).split(/\r?\n/).filter(Boolean).slice(0, 10)
                    .map(line => { try { return JSON.parse(line); } catch (_error) { return null; } }).filter(Boolean);
                header = [...new Set(objects.flatMap(Object.keys))];
                rows = objects.map(record => header.map(key => record[key]));
            }
        } catch (_error) {
            note = "The browser could not read this file. The server will still check it after upload.";
        }
        if (!header.length && !note) note = `${limits.formats[item.ext] || "This"} files are read by Python on the server: the full preview appears after the upload.`;
        AL.openDrawer({
            title: splitPath(item.relativePath).name,
            subtitle: `Quick preview · ${AL.bytes(item.file.size)} · not uploaded yet`,
            wide: true,
            body: (header.length ? previewTable({ columns: header, rows }) : "") + (note ? `<p class="hint" style="margin-top:12px">${AL.icon("info", 14)} ${AL.escape(note)}</p>` : "")
        });
    }

    /* ======================================================================
       3. Uploading (one request per file, 3 at a time, real progress)
       ====================================================================== */
    function sendFile(batchId, item) {
        return new Promise(resolve => {
            const xhr = new XMLHttpRequest();
            xhr.open("POST", "/api/datasets/upload");
            xhr.setRequestHeader("Authorization", `Bearer ${AL.token()}`);
            xhr.timeout = 10 * 60 * 1000;
            xhr.upload.onprogress = event => {
                if (!event.lengthComputable) return;
                item.loaded = Math.min(item.file.size, item.file.size * event.loaded / event.total);
                drawProgress();
                drawQueueSoon();
            };
            xhr.upload.onload = () => { item.loaded = item.file.size; item.state = "checking"; drawProgress(); drawQueueSoon(); };
            const fail = (message, status, code) => { item.state = "failed"; item.reason = message; item.code = code; item.httpStatus = status; resolve(); };
            xhr.onload = () => {
                let data = {};
                try { data = JSON.parse(xhr.responseText || "{}"); } catch (_error) { data = {}; }
                if (xhr.status === 401) { AL.handleAuthError({ status: 401 }); return fail("Signed out", 401); }
                if (xhr.status >= 200 && xhr.status < 300) {
                    item.result = data;
                    item.state = data.status || "valid";
                    return resolve();
                }
                fail(data.error || `Upload failed (HTTP ${xhr.status}).`, xhr.status, data.code);
            };
            xhr.onerror = () => fail("Could not reach the server.");
            xhr.ontimeout = () => fail("The upload took too long.");
            const form = new FormData();
            form.append("batchId", batchId);              // text fields first, then the file
            form.append("relativePath", item.relativePath);
            form.append("file", item.file, item.file.name);
            item.state = "uploading";
            xhr.send(form);
        });
    }

    let drawTimer = null;
    function drawQueueSoon() {
        if (drawTimer) return;
        drawTimer = setTimeout(() => { drawTimer = null; drawQueue(); }, 120);
    }

    function drawProgress() {
        const sent = queue.items.filter(item => item.inBatch);
        const total = sent.reduce((sum, item) => sum + item.file.size, 0) || 1;
        const loaded = sent.reduce((sum, item) => sum + item.loaded, 0);
        const done = sent.filter(item => !["ready", "uploading", "checking"].includes(item.state)).length;
        const pct = Math.round(100 * loaded / total);
        $("batchBar").style.width = `${pct}%`;
        $("batchValue").textContent = `${pct}%`;
        if (queue.uploading) {
            $("batchText").textContent = pct < 100
                ? `Uploading ${AL.bytes(loaded)} of ${AL.bytes(total)} · ${done} of ${sent.length} files finished`
                : `All bytes sent · validating: ${done} of ${sent.length} files finished`;
        }
    }

    async function uploadQueue() {
        const ready = queue.items.filter(item => item.state === "ready");
        if (!ready.length || queue.uploading) return;
        queue.uploading = true;
        ready.forEach(item => { item.inBatch = true; item.loaded = 0; });
        AL.setBusy($("uploadButton"), true);
        $("clearQueue").classList.add("hidden");
        $("dropzone").classList.add("locked");
        $("batchProgress").classList.remove("done", "failed");

        let batch;
        try {
            const totalBytes = ready.reduce((sum, item) => sum + item.file.size, 0);
            batch = (await AL.api("/api/datasets/batches", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ source: queue.source, label: queue.label, fileCount: ready.length, totalBytes })
            })).batch;
        } catch (error) {
            queue.uploading = false;
            AL.setBusy($("uploadButton"), false);
            $("dropzone").classList.remove("locked");
            drawQueue();
            if (!AL.handleAuthError(error)) AL.toast(error.message, "error", 7000);
            return;
        }

        drawQueue();
        drawProgress();
        // A tiny "worker pool": 3 uploads run at the same time until the list is empty.
        const waiting = [...ready];
        const worker = async () => {
            while (waiting.length) await sendFile(batch.id, waiting.shift());
        };
        await Promise.all(Array.from({ length: Math.min(PARALLEL_UPLOADS, ready.length) }, worker));

        // Close the batch; tell the server about files that were never sent or were refused.
        const skipped = queue.items.filter(item => item.state === "skipped").length;
        const refused = queue.items.filter(item => item.state === "failed" && item.code !== "EMPTY_FILE").length;
        let summary = null;
        try {
            summary = await AL.api(`/api/datasets/batches/${batch.id}/complete`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ rejected: skipped + refused })
            });
        } catch (error) {
            AL.handleAuthError(error);
        }

        queue.uploading = false;
        queue.finished = true;
        AL.setBusy($("uploadButton"), false);
        $("dropzone").classList.remove("locked");
        const by = state => queue.items.filter(item => item.state === state).length;
        const stored = by("valid") + by("warning") + by("invalid") + by("unchecked");
        const problems = by("invalid") + by("failed");
        $("batchText").textContent = `Finished: ${plural(stored, "file")} stored${by("duplicate") ? `, ${by("duplicate")} already in the library` : ""}${by("failed") ? `, ${by("failed")} failed` : ""}${skipped ? `, ${skipped} skipped` : ""}.`;
        $("batchProgress").classList.add(problems ? "failed" : "done");
        $("uploadButton").disabled = true;
        $("uploadLabel").textContent = "Upload files";
        $("uploadHint").textContent = "Done. Drop or choose more files to start a new upload.";
        $("clearQueue").classList.remove("hidden");
        $("queueTitle").textContent = `Upload finished · ${queue.source === "folder" ? `folder “${queue.label}”` : plural(ready.length, "file")}`;
        $("queueSub").textContent = "Open a report to see each file's validation result and preview.";
        drawQueue();
        AL.toast(stored ? `${plural(stored, "file")} added to the dataset library.` : "No new files were stored.", stored ? "success" : "info", 5000);
        if (summary) library.batchId = "";
        await loadLibrary();
    }

    /* ======================================================================
       4. The dataset library
       ====================================================================== */
    async function loadLibrary() {
        const params = new URLSearchParams();
        if (library.search) params.set("search", library.search);
        if (library.status) params.set("status", library.status);
        if (library.format) params.set("format", library.format);
        if (library.batchId) params.set("batchId", library.batchId);
        try {
            const data = await AL.api(`/api/datasets?${params}`);
            Object.assign(library, { datasets: data.datasets, summary: data.summary, batches: data.batches });
            drawKpis();
            drawFilters();
            drawLibrary();
            drawBatches();
        } catch (error) {
            if (!AL.handleAuthError(error)) $("libraryRows").innerHTML = `<tr><td colspan="5"><div class="empty">${AL.escape(error.message)}</div></td></tr>`;
        }
    }

    let kpisDrawn = false;
    function drawKpis() {
        const s = library.summary;
        const card = (key, icon, label, value, foot, color) => `<button class="kpi ${kpisDrawn ? "" : "reveal"} ${library.status === key ? "selected" : ""}" type="button" data-status="${key}" style="--kpi-color:${color}">
            <span class="kpi-top">${label}${AL.icon(icon, 18)}</span><strong data-count="${value}">${kpisDrawn ? AL.number(value) : "—"}</strong><small>${foot}</small></button>`;
        $("libraryKpis").innerHTML =
            card("", "file", "Files in library", s.total, `${AL.bytes(s.totalBytes)} · ${AL.number(s.totalRows)} rows`, "#13253f") +
            card("valid", "check", "Ready", s.byStatus.valid, "passed every check", "#1fa35f") +
            card("warning", "alert", "Need attention", s.byStatus.warning, "readable, with warnings", "#e0930f") +
            card("invalid", "x", "Unreadable", s.byStatus.invalid + s.byStatus.unchecked, "must be fixed and re-uploaded", "#d93a3a");
        if (!kpisDrawn) {
            $("libraryKpis").querySelectorAll("[data-count]").forEach(el => AL.countUp(el, Number(el.dataset.count)));
            AL.reveal($("libraryKpis"));
            kpisDrawn = true;
        }
    }

    function drawFilters() {
        const s = library.summary;
        $("statusChips").innerHTML = [["", "All", s.total], ["valid", "Valid", s.byStatus.valid], ["warning", "Warnings", s.byStatus.warning], ["invalid", "Unreadable", s.byStatus.invalid]]
            .map(([key, label, count]) => `<button type="button" class="chip ${library.status === key ? "active" : ""}" data-status="${key}">${label} <b>${count}</b></button>`).join("");
        const families = [...new Set(Object.values(limits.formats))];
        $("formatFilter").innerHTML = '<option value="">All formats</option>' + families.map(family =>
            `<option value="${AL.escape(family)}" ${library.format === family ? "selected" : ""}>${AL.escape(family)} (${s.byFormat[family] || 0})</option>`).join("");
        $("batchFilter").innerHTML = '<option value="">All uploads</option>' + library.batches.map(batch =>
            `<option value="${batch.id}" ${library.batchId === batch.id ? "selected" : ""}>${AL.escape(batch.label)} · ${AL.escape(AL.timeAgo(batch.createdAt))}</option>`).join("");
    }

    function drawLibrary() {
        const list = library.datasets;
        const filtered = library.search || library.status || library.format || library.batchId;
        $("libraryCount").textContent = `${list.length} of ${library.summary.total}`;
        if (!list.length) {
            $("libraryRows").innerHTML = `<tr><td colspan="5"><div class="empty">${filtered ? "No files match these filters."
                : `The library is empty.${canUpload ? " Upload your first files above." : " Ask an analyst or finance manager to upload files."}`}</div></td></tr>`;
            return;
        }
        $("libraryRows").innerHTML = list.map((dataset, index) => `
            <tr class="row-in clickable" data-id="${dataset.id}" style="animation-delay:${Math.min(index, 14) * 25}ms">
                <td>${fileCell(dataset.relativePath, dataset.extension)}</td>
                <td>${dataset.status === "invalid" || dataset.rows == null ? '<span class="muted">—</span>' : `${AL.number(dataset.rows)} rows × ${AL.number(dataset.columns)}`}<br><small class="muted">${AL.escape(dataset.format)} · ${AL.bytes(dataset.sizeBytes)}</small></td>
                <td>${badge(dataset.status)}${dataset.mainIssue ? `<small class="reason" title="${AL.escape(dataset.mainIssue)}">${AL.escape(dataset.mainIssue)}</small>` : ""}
                    ${dataset.lastAnalysis ? `<small class="reason ok">${AL.icon("analyze", 12)} analysed ${AL.escape(AL.timeAgo(dataset.lastAnalysis.at))}</small>` : ""}</td>
                <td>${AL.escape(dataset.uploadedByName || "—")}<br><small class="muted" title="${AL.escape(AL.date(dataset.createdAt))}">${AL.escape(AL.timeAgo(dataset.createdAt))}</small></td>
                <td class="row-actions">
                    <button class="icon-btn" type="button" data-act="download" title="Download the original" aria-label="Download">${AL.icon("download", 15)}</button>
                    ${canAnalyze && dataset.status !== "invalid" ? `<button class="icon-btn" type="button" data-act="analyze" title="Run the analysis pipeline" aria-label="Analyze">${AL.icon("analyze", 15)}</button>` : ""}
                    ${canDelete ? `<button class="icon-btn danger" type="button" data-act="delete" title="Delete" aria-label="Delete">${AL.icon("trash", 15)}</button>` : ""}
                </td>
            </tr>`).join("");
    }

    function drawBatches() {
        if (!library.batches.length) {
            $("batchList").innerHTML = '<div class="empty">No uploads yet.</div>';
            return;
        }
        $("batchList").innerHTML = `<div class="batch-list">${library.batches.map(batch => {
            const c = batch.counts || {};
            const stored = (c.valid || 0) + (c.warning || 0) + (c.invalid || 0) + (c.unchecked || 0);
            return `<button type="button" class="batch ${library.batchId === batch.id ? "selected" : ""}" data-batch="${batch.id}">
                <span class="batch-icon">${AL.icon(batch.source === "folder" ? "folder" : "file", 18)}</span>
                <span class="batch-main"><strong>${AL.escape(batch.label)}</strong>
                    <small>${AL.escape(batch.createdByName || "—")} · ${AL.escape(AL.timeAgo(batch.createdAt))}${batch.status === "uploading" ? " · not finished" : ""}</small></span>
                <span class="chips">
                    <span class="badge low">${stored} stored</span>
                    ${c.warning ? `<span class="badge medium">${c.warning} warnings</span>` : ""}
                    ${c.invalid ? `<span class="badge high">${c.invalid} unreadable</span>` : ""}
                    ${c.duplicate ? `<span class="badge blue">${c.duplicate} duplicates</span>` : ""}
                    ${c.rejected ? `<span class="badge">${c.rejected} refused</span>` : ""}
                </span></button>`;
        }).join("")}</div>`;
    }

    function bindLibrary() {
        let timer;
        $("librarySearch").oninput = () => {
            clearTimeout(timer);
            timer = setTimeout(() => { library.search = $("librarySearch").value.trim(); loadLibrary(); }, 250);
        };
        $("statusChips").onclick = event => {
            const chip = event.target.closest("[data-status]");
            if (chip) { library.status = chip.dataset.status; loadLibrary(); }
        };
        $("libraryKpis").onclick = event => {
            const card = event.target.closest("[data-status]");
            if (card) { library.status = card.dataset.status === library.status ? "" : card.dataset.status; loadLibrary(); }
        };
        $("formatFilter").onchange = () => { library.format = $("formatFilter").value; loadLibrary(); };
        $("batchFilter").onchange = () => { library.batchId = $("batchFilter").value; loadLibrary(); };
        $("batchList").onclick = event => {
            const button = event.target.closest("[data-batch]");
            if (!button) return;
            library.batchId = library.batchId === button.dataset.batch ? "" : button.dataset.batch;
            loadLibrary();
            $("librarySearch").closest(".card").scrollIntoView({ behavior: AL.reducedMotion ? "auto" : "smooth", block: "start" });
        };
        $("exportLibrary").onclick = () => {
            if (!library.datasets.length) return AL.toast("Nothing to export.", "info");
            const rows = library.datasets.map(d => ({
                file: d.originalName, folder: d.folder, format: d.format, size_bytes: d.sizeBytes, rows: d.rows ?? "", columns: d.columns ?? "",
                status: d.status, main_issue: d.mainIssue || "", sha256: d.sha256, uploaded_by: d.uploadedByName, uploaded_at: d.createdAt
            }));
            AL.saveBlob(new Blob([AL.toCsv(rows, Object.keys(rows[0]))], { type: "text/csv" }), "auditlens_dataset_library.csv");
            AL.toast("Library list exported.", "success");
        };
        $("libraryRows").onclick = async event => {
            const row = event.target.closest("tr[data-id]");
            if (!row) return;
            const dataset = library.datasets.find(item => item.id === row.dataset.id);
            const action = event.target.closest("[data-act]");
            if (!action) return openDetail(dataset.id);
            if (action.dataset.act === "download") return download(dataset, action);
            if (action.dataset.act === "analyze") return analyze(dataset, action);
            if (action.dataset.act === "delete") return remove(dataset);
        };
    }

    /* ======================================================================
       5. Actions and the detail panel
       ====================================================================== */
    async function download(dataset, button) {
        if (button) AL.setBusy(button, true);
        try {
            await AL.downloadProtected(`/api/datasets/${dataset.id}/download`, dataset.originalName);
            AL.toast(`Original “${dataset.originalName}” downloaded.`, "success");
        } catch (error) {
            if (!AL.handleAuthError(error)) AL.toast(error.message, "error");
        } finally {
            if (button) AL.setBusy(button, false);
        }
    }

    async function analyze(dataset, button) {
        if (button) AL.setBusy(button, true);
        AL.toast(`Analysing “${dataset.originalName}”. This can take a little while…`, "info", 3000);
        try {
            const result = await AL.api(`/api/datasets/${dataset.id}/analyze`, { method: "POST" });
            AL.toast("Analysis complete. Opening the results…", "success");
            setTimeout(() => { location.href = `${AL.historyPath()}?open=${encodeURIComponent(result.history.id)}`; }, 700);
        } catch (error) {
            if (!AL.handleAuthError(error)) AL.toast(error.message, "error", 8000);
            if (button) AL.setBusy(button, false);
        }
    }

    async function remove(dataset, closeDrawer) {
        const ok = await AL.confirm({
            title: `Delete “${dataset.originalName}”?`,
            message: "The stored original and its validation report are removed for everyone in your company. Earlier analyses stay in the history. This cannot be undone.",
            confirmLabel: "Delete dataset",
            danger: true
        });
        if (!ok) return;
        try {
            await AL.api(`/api/datasets/${dataset.id}`, { method: "DELETE" });
            if (closeDrawer) closeDrawer();
            AL.toast(`“${dataset.originalName}” deleted.`, "success");
            loadLibrary();
        } catch (error) {
            if (!AL.handleAuthError(error)) AL.toast(error.message, "error");
        }
    }

    function previewTable(preview) {
        if (!preview.columns.length) return '<div class="empty">No preview rows.</div>';
        const cell = value => value === null || value === undefined ? '<span class="null">blank</span>' : AL.escape(value);
        return `<div class="preview"><div class="preview-title"><span>Preview · first ${preview.rows.length} row(s)</span><span>${preview.columns.length} columns</span></div>
            <div class="table-wrap"><table><thead><tr>${preview.columns.map(name => `<th>${AL.escape(name)}</th>`).join("")}</tr></thead>
            <tbody>${preview.rows.map(row => `<tr>${preview.columns.map((_name, index) => `<td title="${AL.escape(row[index] ?? "")}">${cell(row[index])}</td>`).join("")}</tr>`).join("")}</tbody></table></div></div>`;
    }

    const ISSUE_ICON = { error: "x", warning: "alert", info: "info" };

    async function openDetail(id) {
        let dataset;
        try {
            dataset = (await AL.api(`/api/datasets/${id}`)).dataset;
        } catch (error) {
            if (!AL.handleAuthError(error)) AL.toast(error.message, "error");
            return;
        }
        const v = dataset.validation;
        const fact = (label, value) => value === null || value === undefined || value === "" ? "" : `<div><small>${label}</small><span>${value}</span></div>`;
        const issues = v.issues.length
            ? `<ul class="issues">${v.issues.map(issue => `<li class="${issue.level}">${AL.icon(ISSUE_ICON[issue.level] || "info", 15)}<span>${AL.escape(issue.message)}</span></li>`).join("")}</ul>`
            : `<div class="empty">${AL.icon("check", 15)} No problems found.</div>`;
        const schema = dataset.schema.length ? `<div class="table-wrap"><table class="schema-table">
                <thead><tr><th>Column</th><th>Type</th><th>Blank</th><th>Unique</th><th>Examples</th></tr></thead>
                <tbody>${dataset.schema.map(column => `<tr><td><strong>${AL.escape(column.name)}</strong></td><td><span class="badge">${AL.escape(column.type)}</span></td>
                    <td class="nowrap ${column.missing ? "warn" : ""}">${AL.number(column.missing)} (${AL.number(column.missing_pct, 1)}%)</td><td>${AL.number(column.unique)}</td>
                    <td class="mono small">${column.samples.map(sample => AL.escape(sample)).join(", ")}</td></tr>`).join("")}</tbody></table></div>` : "";

        const { close } = AL.openDrawer({
            title: dataset.originalName,
            subtitle: `${dataset.relativePath} · ${dataset.format} · ${AL.bytes(dataset.sizeBytes)}`,
            wide: true,
            body: `
                <div class="detail-actions">
                    ${badge(dataset.status)}
                    <span class="grow"></span>
                    <button class="btn btn-secondary btn-sm" type="button" data-detail="download">${AL.icon("download", 15)} Download original</button>
                    ${canAnalyze && dataset.status !== "invalid" ? `<button class="btn btn-primary btn-sm" type="button" data-detail="analyze"><span class="spinner"></span><span class="btn-label-idle">${AL.icon("analyze", 15)} Analyze</span><span class="btn-label-busy">Analysing…</span></button>` : ""}
                    ${canDelete ? `<button class="icon-btn danger" type="button" data-detail="delete" title="Delete" aria-label="Delete">${AL.icon("trash", 15)}</button>` : ""}
                </div>
                <div class="detail-grid">
                    ${fact("Rows", dataset.rows != null ? AL.number(dataset.rows) : "—")}
                    ${fact("Columns", dataset.columns != null ? AL.number(dataset.columns) : "—")}
                    ${fact("Blank cells", `${AL.number(v.missingCells)} (${AL.number(v.missingPct, 1)}%)`)}
                    ${fact("Duplicate rows", AL.number(v.duplicateRows))}
                    ${fact("Encoding", AL.escape(v.encoding))}
                    ${fact("Separator", AL.escape(v.delimiter))}
                    ${fact("Sheet used", v.sheet ? `${AL.escape(v.sheet)}${v.sheets && v.sheets.length > 1 ? ` (of ${v.sheets.length})` : ""}` : "")}
                    ${fact("Uploaded by", `${AL.escape(dataset.uploadedByName)}<br><small class="muted">${AL.escape(AL.date(dataset.createdAt))}</small>`)}
                    ${fact("Checked in", v.readMs != null ? `${AL.number(v.readMs)} ms` : "")}
                    ${fact("Last analysis", dataset.lastAnalysis ? `<a class="link" href="${AL.historyPath()}?open=${encodeURIComponent(dataset.lastAnalysis.historyId)}">${AL.escape(AL.timeAgo(dataset.lastAnalysis.at))}${dataset.lastAnalysis.reliability != null ? ` · score ${AL.number(dataset.lastAnalysis.reliability, 1)}` : ""}</a>` : "Not analysed yet")}
                </div>
                <div class="hash"><small>SHA-256 fingerprint</small><code>${AL.escape(dataset.sha256)}</code>
                    <button class="icon-btn" type="button" data-detail="copy" title="Copy" aria-label="Copy fingerprint">${AL.icon("copy", 14)}</button></div>
                <h4 class="drawer-title">Validation report</h4>
                ${issues}
                ${schema ? `<h4 class="drawer-title">Columns</h4>${schema}` : ""}
                ${dataset.preview.columns.length ? `<h4 class="drawer-title">Data preview</h4>${previewTable(dataset.preview)}` : ""}`
        });
        const panel = document.querySelector(".drawer-backdrop:last-of-type .drawer-body");
        panel.onclick = event => {
            const button = event.target.closest("[data-detail]");
            if (!button) return;
            const action = button.dataset.detail;
            if (action === "download") download(dataset, button);
            if (action === "analyze") analyze(dataset, button);
            if (action === "delete") remove(dataset, close);
            if (action === "copy") AL.copyText(dataset.sha256);
        };
    }

    /* ======================================================================
       Start
       ====================================================================== */
    try {
        limits = await AL.api("/api/datasets/limits");
    } catch (error) {
        if (AL.handleAuthError(error)) return;
    }
    if (canUpload) {
        $("limitText").textContent = `Drag files or whole folders here, or use the buttons. Up to ${limits.maxFiles} files and ${limits.maxBatchMb} MB per upload, ${limits.maxFileMb} MB per file.`;
        $("formatChips").innerHTML = Object.keys(limits.formats).map(ext => `<span>${ext.slice(1).toUpperCase()}</span>`).join("");
        $("pickFiles").accept = Object.keys(limits.formats).join(",");
    }
    bindPicker();
    bindLibrary();
    AL.reveal($("page"));
    loadLibrary();
})();
