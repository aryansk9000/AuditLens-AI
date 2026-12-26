/* ==========================================================================
   shell.js - code shared by every AuditLens AI page
   - session helpers (login token + user saved in localStorage)
   - api(): a small wrapper around fetch that adds the login token
   - the dark navy sidebar and the top bar
   - toasts (pop-up messages), count-up numbers, scroll "reveal" animations
   - live status pills for the API, MongoDB and the Python ML service
   Everything is exposed on one global object: window.AL
   ========================================================================== */
(function () {
    "use strict";

    const TOKEN_KEY = "auditlens_token";
    const USER_KEY = "auditlens_user";

    // Simple line icons (24x24, drawn with strokes).
    const ICONS = {
        analyze: '<path d="M4 19V5"/><path d="M4 19h16"/><path d="M8 15l3-4 3 2 4-6"/>',
        dashboard: '<rect x="4" y="4" width="7" height="9" rx="1.5"/><rect x="13" y="4" width="7" height="5" rx="1.5"/><rect x="13" y="11" width="7" height="9" rx="1.5"/><rect x="4" y="15" width="7" height="5" rx="1.5"/>',
        history: '<circle cx="12" cy="12" r="8"/><path d="M12 8v4l3 2"/>',
        brain: '<path d="M9 4a3 3 0 0 0-3 3v.2A3 3 0 0 0 4 10a3 3 0 0 0 1 2.2A3 3 0 0 0 6 17a3 3 0 0 0 3 3h0a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2z"/><path d="M15 4a3 3 0 0 1 3 3v.2A3 3 0 0 1 20 10a3 3 0 0 1-1 2.2A3 3 0 0 1 18 17a3 3 0 0 1-3 3h0a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z"/>',
        audit: '<path d="M7 3h7l4 4v14H7z"/><path d="M14 3v4h4"/><path d="M10 12h5M10 16h5"/>',
        logout: '<path d="M15 4h4v16h-4"/><path d="M10 8l-4 4 4 4"/><path d="M6 12h10"/>',
        menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
        refresh: '<path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/>',
        download: '<path d="M12 4v11"/><path d="M7 10l5 5 5-5"/><path d="M5 20h14"/>',
        upload: '<path d="M12 20V9"/><path d="M7 13l5-5 5 5"/><path d="M5 4h14"/>',
        search: '<circle cx="11" cy="11" r="6"/><path d="M20 20l-4.5-4.5"/>',
        check: '<path d="M5 12l5 5 9-10"/>',
        alert: '<path d="M12 4l9 16H3z"/><path d="M12 10v4M12 17v.5"/>',
        info: '<circle cx="12" cy="12" r="8"/><path d="M12 11v5M12 8v.5"/>',
        file: '<path d="M7 3h7l4 4v14H7z"/><path d="M14 3v4h4"/>',
        folder: '<path d="M3 7h6l2 2h10v10H3z"/>',
        x: '<path d="M6 6l12 12M18 6L6 18"/>',
        eye: '<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
        eyeOff: '<path d="M3 3l18 18"/><path d="M10.6 6.1A10 10 0 0 1 12 6c6 0 10 6 10 6a17 17 0 0 1-3 3.6"/><path d="M6.6 7.6C3.9 9.4 2 12 2 12s4 7 10 7a9.6 9.6 0 0 0 4.4-1"/>',
        chevron: '<path d="M9 6l6 6-6 6"/>',
        back: '<path d="M15 6l-6 6 6 6"/>',
        copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V4H4v12h4"/>',
        lens: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.5 15.5L21 21"/><path d="M7.5 10.5h6"/>',
        rows: '<path d="M4 6h16M4 12h16M4 18h16"/>',
        columns: '<path d="M5 4v16M12 4v16M19 4v16"/>',
        flag: '<path d="M5 21V4"/><path d="M5 4h11l-2 4 2 4H5"/>',
        target: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3"/>',
        wand: '<path d="M4 20L16 8"/><path d="M15 3v3M19 7h3M18 4l2-2M14 9l1 1"/>',
        shield: '<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/><path d="M8.5 12l2.5 2.5 4.5-5"/>',
        user: '<circle cx="12" cy="8" r="4"/><path d="M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6"/>',
        mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 7l9 6 9-6"/>',
        lock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
        money: '<rect x="3" y="6" width="18" height="12" rx="2"/><circle cx="12" cy="12" r="2.5"/><path d="M7 9v.5M17 14.5v.5"/>',
        truck: '<path d="M3 6h11v10H3z"/><path d="M14 10h4l3 3v3h-7"/><circle cx="7" cy="18" r="2"/><circle cx="17" cy="18" r="2"/>',
        users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c1-3.5 3.5-5.5 6.5-5.5s5.5 2 6.5 5.5"/><path d="M16 4.6a3.5 3.5 0 0 1 0 6.8M18 14.8c1.8.8 3 2.6 3.5 5.2"/>',
        building: '<path d="M4 21V5l8-2v18"/><path d="M12 9h8v12"/><path d="M7.5 8h1M7.5 12h1M7.5 16h1M15.5 13h1M15.5 17h1"/><path d="M2 21h20"/>',
        plus: '<path d="M12 5v14M5 12h14"/>',
        edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/>',
        trash: '<path d="M4 7h16"/><path d="M9 7V4h6v3"/><path d="M6 7l1 13h10l1-13"/><path d="M10 11v5M14 11v5"/>',
        key: '<circle cx="8" cy="15" r="4"/><path d="M11 12l9-9"/><path d="M17 6l3 3"/>',
        power: '<path d="M12 3v8"/><path d="M6.3 7.3a8 8 0 1 0 11.4 0"/>',
        activity: '<path d="M3 12h4l3-8 4 16 3-8h4"/>',
        phone: '<path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2"/>',
        pin: '<path d="M12 21s-7-6.2-7-11.5a7 7 0 0 1 14 0C19 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/>'
    };

    const AL = (window.AL = {});

    AL.icon = (name, size = 18) =>
        `<svg class="icon" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ""}</svg>`;

    AL.logo = size =>
        `<span class="brand-logo" style="width:${size}px;height:${size}px">${AL.icon("lens", Math.round(size * 0.55))}</span>`;

    /* ---------- small helpers ---------- */
    AL.$ = id => document.getElementById(id);
    AL.token = () => localStorage.getItem(TOKEN_KEY);
    AL.user = () => {
        try { return JSON.parse(localStorage.getItem(USER_KEY) || "null"); } catch (_error) { return null; }
    };
    AL.saveSession = (token, user) => {
        localStorage.setItem(TOKEN_KEY, token);
        localStorage.setItem(USER_KEY, JSON.stringify(user));
    };
    AL.clearSession = () => {
        localStorage.removeItem(TOKEN_KEY);
        localStorage.removeItem(USER_KEY);
    };
    AL.logout = () => {
        AL.clearSession();
        location.href = "/auditlens";
    };

    AL.escape = value => String(value ?? "")
        .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;").replaceAll("'", "&#039;");

    AL.number = (value, decimals = 0) => {
        if (value === null || value === undefined || value === "" || Number.isNaN(Number(value))) return "—";
        return Number(value).toLocaleString(undefined, { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
    };

    AL.bytes = size => {
        if (!size && size !== 0) return "—";
        const units = ["B", "KB", "MB", "GB"];
        let value = size;
        let unit = 0;
        while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit++; }
        return `${value.toFixed(unit ? 1 : 0)} ${units[unit]}`;
    };

    AL.initials = name => String(name || "?").trim().split(/\s+/).slice(0, 2).map(part => part[0]).join("").toUpperCase();

    AL.reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    /* ---------- API calls ---------- */
    AL.api = async function (path, options = {}) {
        const headers = { ...(options.headers || {}) };
        if (AL.token()) headers.Authorization = `Bearer ${AL.token()}`;
        const response = await fetch(path, { ...options, headers });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
            const message = typeof data.detail === "string" ? data.detail : (data.error || `Request failed (${response.status}).`);
            const error = new Error(message);
            error.status = response.status;
            error.code = data.code;
            throw error;
        }
        return data;
    };

    // Expired or invalid login: forget it and go back to the sign-in screen.
    // Options for AL.api that send a JSON body: AL.api(url, AL.json("POST", { ... }))
    AL.json = (method, body) => ({ method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

    AL.handleAuthError = error => {
        if (error && error.status === 401) {
            AL.clearSession();
            AL.toast("Your session has ended. Please sign in again.", "error");
            setTimeout(() => { location.href = "/auditlens"; }, 900);
            return true;
        }
        return false;
    };

    /* ---------- toasts (small pop-up messages) ---------- */
    AL.toast = function (message, type = "info", timeout = 4200) {
        let stack = AL.$("toastStack");
        if (!stack) {
            stack = document.createElement("div");
            stack.id = "toastStack";
            stack.className = "toast-stack";
            stack.setAttribute("aria-live", "polite");
            document.body.append(stack);
        }
        const iconName = type === "success" ? "check" : type === "error" ? "alert" : "info";
        const toast = document.createElement("div");
        toast.className = `toast ${type}`;
        toast.innerHTML = `${AL.icon(iconName)}<span>${AL.escape(message)}</span>` +
            `<button class="toast-close" aria-label="Dismiss">${AL.icon("x", 14)}</button>` +
            `<i class="toast-timer" style="animation-duration:${timeout}ms"></i>`;
        const close = () => {
            if (!toast.isConnected) return;
            toast.classList.add("leaving");
            setTimeout(() => toast.remove(), 260);
        };
        toast.querySelector("button").onclick = close;
        stack.append(toast);
        setTimeout(close, timeout);
    };

    /* ---------- animated numbers ---------- */
    AL.countUp = function (element, target, decimals = 0, suffix = "") {
        if (!element) return;
        const value = Number(target);
        if (target === null || target === undefined || Number.isNaN(value)) {
            element.textContent = "—";
            return;
        }
        if (AL.reducedMotion) {
            element.textContent = AL.number(value, decimals) + suffix;
            return;
        }
        const start = performance.now();
        const duration = 900;
        const step = now => {
            const progress = Math.min(1, (now - start) / duration);
            const eased = 1 - Math.pow(1 - progress, 3);
            element.textContent = AL.number(value * eased, decimals) + suffix;
            if (progress < 1) requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
    };

    /* ---------- reveal-on-scroll animation ---------- */
    const observer = "IntersectionObserver" in window
        ? new IntersectionObserver(entries => {
            entries.forEach(entry => {
                if (entry.isIntersecting) {
                    entry.target.classList.add("in");
                    observer.unobserve(entry.target);
                }
            });
        }, { threshold: 0.06 })
        : null;

    AL.reveal = (root = document) => {
        root.querySelectorAll(".reveal:not(.in)").forEach((element, index) => {
            element.style.setProperty("--delay", `${Math.min(index, 8) * 60}ms`);
            if (observer) observer.observe(element);
            else element.classList.add("in");
        });
    };

    /* ---------- ripple effect on every .btn ---------- */
    document.addEventListener("pointerdown", event => {
        const button = event.target.closest(".btn");
        if (!button || button.disabled || AL.reducedMotion) return;
        const rect = button.getBoundingClientRect();
        const size = Math.max(rect.width, rect.height);
        const ripple = document.createElement("span");
        ripple.className = "ripple";
        ripple.style.width = ripple.style.height = `${size}px`;
        ripple.style.left = `${event.clientX - rect.left - size / 2}px`;
        ripple.style.top = `${event.clientY - rect.top - size / 2}px`;
        button.append(ripple);
        setTimeout(() => ripple.remove(), 600);
    });

    /* ---------- loading state for buttons ---------- */
    AL.setBusy = (button, busy) => {
        if (!button) return;
        button.disabled = busy;
        button.classList.toggle("loading", busy);
    };

    /* ---------- download a file that needs the login token ---------- */
    AL.downloadProtected = async function (url, filename) {
        const response = await fetch(url, { headers: { Authorization: `Bearer ${AL.token()}` } });
        if (!response.ok) {
            const data = await response.json().catch(() => ({}));
            const error = new Error(data.error || "Download failed.");
            error.status = response.status;
            throw error;
        }
        const blob = await response.blob();
        AL.saveBlob(blob, filename || "auditlens_download");
    };

    AL.saveBlob = (blob, filename) => {
        const link = document.createElement("a");
        link.href = URL.createObjectURL(blob);
        link.download = filename;
        document.body.append(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    };

    AL.toCsv = (rows, columns) => {
        const quote = value => `"${String(value ?? "").replaceAll('"', '""')}"`;
        return [columns.map(quote).join(","), ...rows.map(row => columns.map(key => quote(row[key])).join(","))].join("\r\n");
    };

    /* ---------- roles and permissions (the server decides; the UI only hides what you can't use) ---------- */
    // True when the signed-in user's role has the permission, e.g. AL.can("vendors:write").
    AL.can = permission => {
        const user = AL.user();
        return Boolean(user && Array.isArray(user.permissions) && user.permissions.includes(permission));
    };

    AL.historyPath = user => `/auditlens/${encodeURIComponent((user || AL.user() || {}).id || "me")}/history`;

    // The first page this user is allowed to open.
    AL.homePath = (user = AL.user()) => {
        const has = permission => Boolean(user && (user.permissions || []).includes(permission));
        if (has("dashboard:read")) return "/dashboard";
        if (has("analysis:run")) return "/auditlens";
        if (has("history:read")) return AL.historyPath(user);
        if (has("vendors:read") || has("portal:vendor")) return "/vendors";
        return "/account";
    };

    // Every page except the sign-in page starts with this. It refreshes the user's role from
    // the server and sends them elsewhere if they are signed out or not allowed on this page.
    AL.requirePage = async function (permissions) {
        const needed = [].concat(permissions || []);
        if (!AL.token()) {
            location.href = "/auditlens";
            return null;
        }
        try {
            const data = await AL.api("/api/auth/me");
            AL.saveSession(AL.token(), data.user);
        } catch (error) {
            if (error.status === 401) {
                AL.clearSession();
                location.href = "/auditlens";
            } else {
                document.body.innerHTML = '<p style="padding:40px;font:16px sans-serif">Could not reach the AuditLens AI server. Is the backend running? <a href="">Try again</a></p>';
            }
            return null;
        }
        const user = AL.user();
        if (user.mustChangePassword) {
            location.href = "/auditlens"; // the sign-in page asks for a new password first
            return null;
        }
        if (needed.length && !needed.some(AL.can)) {
            location.href = AL.homePath(user);
            return null;
        }
        return user;
    };

    AL.roleNames = { admin: "Company administrator", analyst: "Data analyst", finance: "Finance manager", vendor: "Vendor" };
    AL.roleShort = { admin: "Admin", analyst: "Analyst", finance: "Finance", vendor: "Vendor" };
    AL.roleBadge = (role, label) =>
        `<span class="role-badge role-${AL.escape(role)}">${AL.escape(label || AL.roleNames[role] || role)}</span>`;

    /* ---------- dates ---------- */
    AL.date = value => value ? new Date(value).toLocaleString() : "—";
    AL.timeAgo = value => {
        if (!value) return "never";
        const seconds = Math.round((Date.now() - new Date(value).getTime()) / 1000);
        if (seconds < 45) return "just now";
        const steps = [[60, "minute"], [3600, "hour"], [86400, "day"], [2592000, "month"], [31536000, "year"]];
        for (let i = steps.length - 1; i >= 0; i--) {
            const [size, unit] = steps[i];
            if (seconds >= size) {
                const count = Math.round(seconds / size);
                return `${count} ${unit}${count === 1 ? "" : "s"} ago`;
            }
        }
        return "just now";
    };

    /* ---------- side panel ("drawer") with a form ----------
       AL.openDrawer({ title, subtitle, body: "<html>", submitLabel, onSubmit: async form => {...} })
       If onSubmit throws, its message is shown inside the drawer and the drawer stays open. */
    AL.openDrawer = function ({ title, subtitle = "", body, submitLabel = "Save", busyLabel = "Saving…", onSubmit = null, onOpen = null, wide = false }) {
        const backdrop = document.createElement("div");
        backdrop.className = "drawer-backdrop";
        backdrop.innerHTML = `
            <aside class="drawer ${wide ? "wide" : ""}" role="dialog" aria-modal="true" aria-label="${AL.escape(title)}">
                <form class="drawer-form" novalidate>
                    <header class="drawer-head">
                        <div><h3>${AL.escape(title)}</h3>${subtitle ? `<p>${AL.escape(subtitle)}</p>` : ""}</div>
                        <button type="button" class="icon-btn" data-close aria-label="Close">${AL.icon("x", 16)}</button>
                    </header>
                    <div class="drawer-body">${body}<div class="message hidden" data-message role="alert"></div></div>
                    <footer class="drawer-foot">
                        <button type="button" class="btn btn-ghost" data-close>${onSubmit ? "Cancel" : "Close"}</button>
                        ${onSubmit ? `<button type="submit" class="btn btn-primary"><span class="spinner"></span><span class="btn-label-idle">${AL.escape(submitLabel)}</span><span class="btn-label-busy">${AL.escape(busyLabel)}</span></button>` : ""}
                    </footer>
                </form>
            </aside>`;
        document.body.append(backdrop);
        document.body.classList.add("drawer-open");
        const drawer = backdrop.querySelector(".drawer");
        const form = backdrop.querySelector("form");
        const message = backdrop.querySelector("[data-message]");

        const close = () => {
            backdrop.classList.add("leaving");
            document.removeEventListener("keydown", onKey);
            setTimeout(() => {
                backdrop.remove();
                if (!document.querySelector(".drawer-backdrop")) document.body.classList.remove("drawer-open");
            }, 260);
        };
        const onKey = event => { if (event.key === "Escape") close(); };
        document.addEventListener("keydown", onKey);
        backdrop.addEventListener("mousedown", event => { if (event.target === backdrop) close(); });
        backdrop.querySelectorAll("[data-close]").forEach(button => { button.onclick = close; });

        form.onsubmit = async event => {
            event.preventDefault();
            if (!onSubmit) return;
            const button = form.querySelector('button[type="submit"]');
            message.className = "message hidden";
            AL.setBusy(button, true);
            try {
                await onSubmit(form);
                close();
            } catch (error) {
                if (AL.handleAuthError(error)) return;
                message.textContent = error.message;
                message.className = "message error";
                drawer.classList.remove("shake");
                void drawer.offsetWidth;
                drawer.classList.add("shake");
            } finally {
                AL.setBusy(button, false);
            }
        };

        if (onOpen) onOpen(form, close);
        setTimeout(() => { const first = form.querySelector(".drawer-body input:not([type=hidden]), .drawer-body select, .drawer-body textarea"); if (first) first.focus(); }, 80);
        return { form, close };
    };

    /* ---------- confirm dialog: const ok = await AL.confirm({ title, message, confirmLabel, danger }) ---------- */
    AL.confirm = ({ title, message, confirmLabel = "Confirm", danger = false }) => new Promise(resolve => {
        const backdrop = document.createElement("div");
        backdrop.className = "modal-backdrop";
        backdrop.innerHTML = `
            <div class="modal" role="alertdialog" aria-modal="true">
                <span class="modal-icon ${danger ? "danger" : ""}">${AL.icon(danger ? "alert" : "info", 22)}</span>
                <h3>${AL.escape(title)}</h3>
                <p>${AL.escape(message)}</p>
                <div class="modal-actions">
                    <button type="button" class="btn btn-ghost" data-answer="no">Cancel</button>
                    <button type="button" class="btn ${danger ? "btn-danger" : "btn-primary"}" data-answer="yes">${AL.escape(confirmLabel)}</button>
                </div>
            </div>`;
        document.body.append(backdrop);
        const finish = answer => {
            document.removeEventListener("keydown", onKey);
            backdrop.classList.add("leaving");
            setTimeout(() => backdrop.remove(), 220);
            resolve(answer);
        };
        const onKey = event => { if (event.key === "Escape") finish(false); };
        document.addEventListener("keydown", onKey);
        backdrop.addEventListener("mousedown", event => { if (event.target === backdrop) finish(false); });
        backdrop.querySelector('[data-answer="no"]').onclick = () => finish(false);
        const yes = backdrop.querySelector('[data-answer="yes"]');
        yes.onclick = () => finish(true);
        setTimeout(() => yes.focus(), 50);
    });

    // A random temporary password, e.g. "Tmp-k7Qp-3xWz-9aLm" (uses the browser's secure random generator).
    AL.tempPassword = () => {
        const chars = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789";
        const random = crypto.getRandomValues(new Uint32Array(12));
        const part = offset => Array.from(random.slice(offset, offset + 4), value => chars[value % chars.length]).join("");
        return `Tmp-${part(0)}-${part(4)}-${part(8)}`;
    };

    AL.copyText = async text => {
        try {
            await navigator.clipboard.writeText(text);
            AL.toast("Copied to the clipboard.", "success", 2000);
        } catch (_error) {
            AL.toast("Could not copy automatically. Select the text and press Ctrl + C.", "info");
        }
    };

    // Human sentence for one activity-log entry.
    AL.describeActivity = item => {
        const label = item.target && item.target.label ? `“${item.target.label}”` : "";
        const details = item.details || {};
        const changed = Array.isArray(details.changed) && details.changed.length ? ` (${details.changed.join(", ")})` : "";
        const texts = {
            "company.created": ["building", `created the company ${label}`],
            "company.updated": ["building", `updated the company profile${changed}`],
            "auth.login": ["user", "signed in"],
            "auth.password_changed": ["key", "changed their password"],
            "user.created": ["users", `added ${label} as ${AL.roleNames[details.role] || "a member"}`],
            "user.updated": ["users", `updated ${label}${changed}`],
            "user.password_reset": ["key", `reset the password of ${label}`],
            "vendor.created": ["truck", `added vendor ${label}${details.code ? ` (${details.code})` : ""}`],
            "vendor.updated": ["edit", `edited vendor ${label}${changed}`],
            "vendor.deleted": ["trash", `deleted vendor ${label}`],
            "vendor.self_updated": ["truck", `updated their vendor contact details${changed}`],
            "audit.run": ["audit", `ran a business audit (${label}${details.findings !== undefined ? `, ${details.findings} finding(s)` : ""})`],
            "audit.finding": ["flag", `marked audit finding ${label} as ${details.status || "reviewed"}`],
            "datasets.uploaded": ["upload", `uploaded ${details.stored ?? 0} file(s) to the dataset library (${label})${details.duplicates ? `, ${details.duplicates} duplicate(s) skipped` : ""}${details.rejected ? `, ${details.rejected} refused` : ""}`],
            "dataset.analyzed": ["analyze", `analysed dataset ${label}`],
            "dataset.deleted": ["trash", `deleted dataset ${label}`],
            "risk.score": details.task === "pattern" ? ["brain", `checked ${label} for unusual patterns${details.high !== undefined ? ` (${details.high} very unusual of ${details.rows})` : ""}`] : ["brain", `scored the ${details.task === "overall" ? "overall " : ""}risk of ${label}${details.high !== undefined ? ` (${details.high} high risk of ${details.rows})` : ""}`],
            "report.created": ["download", `created the report ${label}${details.period ? ` (${details.period.toLowerCase()})` : ""}`],
            "audit.reviewed": ["shield", `recorded verified savings${details.amount !== undefined ? ` of ${AL.number(details.amount, 2)}` : ""} (evidence ${label})`]
        };
        const [icon, text] = texts[item.action] || ["activity", item.action];
        return { icon, text };
    };

    AL.activityList = items => items.length
        ? `<ul class="activity">${items.map((item, index) => {
            const { icon, text } = AL.describeActivity(item);
            return `<li style="animation-delay:${Math.min(index, 12) * 35}ms"><span class="activity-icon">${AL.icon(icon, 15)}</span>
                <div><p><strong>${AL.escape(item.actorName || "Someone")}</strong> ${AL.escape(text)}</p>
                <small title="${AL.escape(AL.date(item.at))}">${AL.escape(AL.timeAgo(item.at))}</small></div></li>`;
        }).join("")}</ul>`
        : '<div class="empty">No activity recorded yet.</div>';

    /* ---------- sidebar + top bar ---------- */
    // Each link appears only for roles that have its permission (perm: null = everyone).
    const NAV = [
        { section: "Overview" },
        { key: "dashboard", label: "Dashboard", icon: "dashboard", perm: "dashboard:read", href: () => "/dashboard" },
        { key: "reports", label: "Reports", icon: "download", perm: "dashboard:read", href: () => "/reports" },
        { section: "Workspace" },
        { key: "workspace", label: "Analyze data", icon: "analyze", perm: "analysis:run", href: () => "/auditlens" },
        { key: "datasets", label: "Upload center", icon: "upload", perm: "datasets:read", href: () => "/datasets" },
        { key: "history", label: "Analysis history", icon: "history", perm: "history:read", href: user => AL.historyPath(user) },
        { key: "audit", label: "Business audit", icon: "audit", perm: "audit:run", href: () => "/audit.html" },
        { key: "risk", label: "Risk intelligence", icon: "brain", perm: "risk:use", href: () => "/risk" },
        { section: "Management" },
        { key: "vendors", label: "Vendors", icon: "truck", perm: "vendors:read", href: () => "/vendors" },
        { key: "team", label: "Team & company", icon: "users", perm: "users:manage", href: () => "/team" },
        { section: "Vendor portal" },
        { key: "vendors", label: "My vendor profile", icon: "truck", perm: "portal:vendor", href: () => "/vendors" },
        { section: "Account" },
        { key: "account", label: "My account", icon: "user", perm: null, href: () => "/account" }
    ];

    function navHtml(user) {
        const visible = NAV.filter(item => item.section || !item.perm || AL.can(item.perm));
        // drop section titles that have no links under them
        const kept = visible.filter((item, index) => !item.section || (visible[index + 1] && !visible[index + 1].section));
        return kept.map(item => item.section
            ? `<span class="side-label">${item.section}</span>`
            : `<a class="side-link" data-nav="${item.key}" href="${item.href(user)}">${AL.icon(item.icon)}<span>${item.label}</span></a>`).join("");
    }

    AL.mountShell = function () {
        const sidebar = AL.$("sidebar");
        const topbar = AL.$("topbar");
        if (!sidebar || !topbar || sidebar.dataset.mounted) return;
        sidebar.dataset.mounted = "1";
        const user = AL.user() || {};
        const company = user.company || {};

        sidebar.innerHTML = `
            <a class="brand" href="${AL.homePath(user)}">${AL.logo(40)}<span><strong>AuditLens AI</strong><small>${AL.escape(company.name || "Audit intelligence platform")}</small></span></a>
            <nav class="side-nav" aria-label="Main">${navHtml(user)}</nav>
            <div class="side-note">
                <strong>Build progress</strong>
                Phase 9 of 11 complete: dashboard and reports.
                <div class="side-progress"><i style="width:${Math.round(900 / 11)}%"></i></div>
            </div>
            <div class="side-user">
                <a class="side-user-link" href="/account" title="My account">
                    <span class="avatar">${AL.escape(AL.initials(user.name))}</span>
                    <span class="who"><strong>${AL.escape(user.name || "Signed in")}</strong><small>${AL.escape(user.roleLabel || user.email || "")}</small></span>
                </a>
                <button class="icon-btn" id="logoutBtn" title="Log out" aria-label="Log out">${AL.icon("logout", 16)}</button>
            </div>`;

        topbar.innerHTML = `
            <button class="icon-btn menu-btn" id="menuBtn" aria-label="Open menu">${AL.icon("menu")}</button>
            <div class="crumbs"><small id="pageEyebrow">AuditLens AI</small><h1 id="pageTitle">Workspace</h1></div>
            <div class="health" id="healthPills" aria-live="polite"></div>
            <button class="icon-btn" id="healthBtn" title="Re-check system status" aria-label="Re-check system status">${AL.icon("refresh", 16)}</button>`;

        AL.$("logoutBtn").onclick = () => {
            AL.toast("Signing you out…", "info", 1200);
            setTimeout(AL.logout, 350);
        };
        AL.$("menuBtn").onclick = () => document.body.classList.toggle("nav-open");
        const scrim = AL.$("scrim");
        if (scrim) scrim.onclick = () => document.body.classList.remove("nav-open");
        AL.$("healthBtn").onclick = () => AL.checkHealth(true);

        // Pages can handle navigation without reloading (see app.js).
        sidebar.addEventListener("click", event => {
            const link = event.target.closest(".side-link");
            if (!link) return;
            document.body.classList.remove("nav-open");
            if (typeof AL.onNavigate === "function" && AL.onNavigate(link.dataset.nav, link.getAttribute("href"))) {
                event.preventDefault();
            }
        });

        AL.checkHealth();
        setInterval(() => AL.checkHealth(), 30000);
    };

    AL.setActive = key => {
        document.querySelectorAll(".side-link").forEach(link => link.classList.toggle("active", link.dataset.nav === key));
    };

    AL.setTitle = (eyebrow, title) => {
        if (AL.$("pageEyebrow")) AL.$("pageEyebrow").textContent = eyebrow;
        if (AL.$("pageTitle")) AL.$("pageTitle").textContent = title;
        document.title = `${title} · AuditLens AI`;
    };

    /* ---------- live system status ---------- */
    AL.checkHealth = async function (manual = false) {
        const box = AL.$("healthPills");
        const button = AL.$("healthBtn");
        if (!box) return;
        if (button) button.classList.add("spinning");
        let data = null;
        try {
            const response = await fetch("/api/health");
            data = await response.json();
        } catch (_error) {
            data = null;
        }
        const pill = (label, ok, title) =>
            `<span class="pill ${ok ? "ok" : "bad"}" title="${AL.escape(title)}"><i></i><span class="pill-label">${label}</span></span>`;
        box.innerHTML =
            pill("API", !!data, data ? "Backend is reachable" : "Backend is not reachable") +
            pill("Database", data && data.database === "connected", `MongoDB: ${data ? data.database : "unknown"}`) +
            pill("Python", data && data.python === "ready", `Python analytics (child_process): ${data ? data.python : "unknown"}`);
        if (button) setTimeout(() => button.classList.remove("spinning"), 400);
        if (manual) {
            const allOk = data && data.database === "connected" && data.python === "ready";
            AL.toast(allOk ? "All systems are running." : "Some services are not running. Hover the red pills for details.", allOk ? "success" : "error");
        }
    };

    /* ---------- Chart.js defaults (if Chart.js loaded) ---------- */
    AL.chartsReady = () => typeof window.Chart !== "undefined";
    if (AL.chartsReady()) {
        Chart.defaults.font.family = "'Plus Jakarta Sans', 'Segoe UI', sans-serif";
        Chart.defaults.font.size = 12;
        Chart.defaults.color = "#62748a";
        Chart.defaults.animation.duration = AL.reducedMotion ? 0 : 1000;
        Chart.defaults.animation.easing = "easeOutQuart";
        Chart.defaults.plugins.legend.labels.usePointStyle = true;
        Chart.defaults.plugins.legend.labels.boxWidth = 8;
        Chart.defaults.plugins.tooltip.backgroundColor = "#0c1a2e";
        Chart.defaults.plugins.tooltip.padding = 10;
        Chart.defaults.plugins.tooltip.cornerRadius = 8;
    }

    AL.colors = {
        green: "#1fa35f", greenDark: "#126b40", greenLight: "#b9ebcf",
        navy: "#13253f", navyLight: "#9fb2cc",
        red: "#d93a3a", amber: "#e0930f", blue: "#2e6bd9", line: "#e9f1eb"
    };
})();
