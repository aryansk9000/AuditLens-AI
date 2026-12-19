/* ==========================================================================
   team.js - the Team & company page (/team), company administrators only

   1. Company profile (name, industry, country, currency)
   2. Team members: add, edit role / vendor / status, reset password
   3. Roles & permissions matrix (read from the server: /api/auth/roles)
   4. Activity log (who did what, when)
   ========================================================================== */
(async function () {
    "use strict";

    const $ = AL.$;
    const me = await AL.requirePage("users:manage");
    if (!me) return;
    AL.mountShell();
    AL.setActive("team");
    AL.setTitle("Management", "Team & company");

    const state = { users: [], vendors: [], roles: [], permissions: [], search: "", role: "", activityLimit: 30 };

    $("page").innerHTML = `
        <div class="hero hero-slim">
            <div>
                <span class="eyebrow">Company administration</span>
                <h2 id="companyHeading">${AL.escape(me.company.name)}</h2>
                <p>Invite your team, give each person the right role, and keep a full record of every change.
                    Everything here is private to your company.</p>
            </div>
            <button class="btn btn-light" type="button" id="addMember">${AL.icon("plus", 16)} Add team member</button>
        </div>
        <div class="kpi-grid kpi-4" id="teamKpis"></div>

        <section class="card reveal" style="margin-bottom:20px">
            <div class="section-head"><div><h3>Team members</h3><p>Accounts are disabled, never deleted, so the history always shows who did what.</p></div></div>
            <div class="toolbar">
                <div class="search">${AL.icon("search", 16)}<input class="input" id="memberSearch" type="search" placeholder="Search name or email"></div>
                <div class="chips" id="roleChips"></div>
            </div>
            <div class="table-wrap"><table>
                <thead><tr><th>Member</th><th>Role &amp; status</th><th class="nowrap">Last seen</th><th style="width:120px"></th></tr></thead>
                <tbody id="memberRows"><tr><td colspan="4"><div class="skeleton" style="height:120px"></div></td></tr></tbody>
            </table></div>
        </section>
        <div class="split" style="margin-bottom:20px">
            <section class="card reveal">
                <div class="section-head"><div><h3>Company profile</h3><p>Shown across the app and used for currency formatting.</p></div></div>
                <form id="companyForm" class="form-grid" novalidate>
                    <label class="field span-2"><span>Company name *</span><input class="input" name="name" required maxlength="120"></label>
                    <label class="field"><span>Industry</span><input class="input" name="industry" maxlength="80" placeholder="e.g. Retail"></label>
                    <label class="field"><span>Country</span><input class="input" name="country" maxlength="80" placeholder="e.g. India"></label>
                    <label class="field"><span>Currency</span><select class="select" name="currency">
                        ${["INR", "USD", "EUR", "GBP", "AED", "SGD", "JPY", "AUD", "CAD"].map(code => `<option>${code}</option>`).join("")}</select></label>
                    <div class="field"><span>&nbsp;</span><button class="btn btn-primary btn-block" type="submit" id="companySave"><span class="spinner"></span><span class="btn-label-idle">Save profile</span><span class="btn-label-busy">Saving…</span></button></div>
                </form>
            </section>
            <section class="card reveal">
                <div class="section-head">
                    <div><h3>Activity log</h3><p>The company's audit trail: sign-ins, team changes, vendor changes, audits and reviews.</p></div>
                    <button class="btn btn-secondary btn-sm" type="button" id="exportActivity">${AL.icon("download", 15)} Export CSV</button>
                </div>
                <div id="activity" class="activity-scroll"><div class="skeleton" style="height:160px"></div></div>
                <div class="more-row"><button class="btn btn-secondary btn-sm hidden" type="button" id="moreActivity">Show more</button></div>
            </section>
        </div>
        <section class="card reveal">
            <div class="section-head"><div><h3>Roles &amp; permissions</h3><p>What each role can do. The server checks these rules on every request.</p></div></div>
            <div class="table-wrap"><table class="matrix" id="matrix"></table></div>
        </section>`;

    /* ---------- loading ---------- */
    async function loadAll() {
        try {
            const [company, users, roles, vendors] = await Promise.all([
                AL.api("/api/company"),
                AL.api("/api/users"),
                AL.api("/api/auth/roles"),
                AL.api("/api/vendors")
            ]);
            state.users = users.users;
            state.roles = roles.roles;
            state.permissions = roles.permissions;
            state.vendors = vendors.vendors;
            drawCompany(company);
            drawKpis(company.stats);
            drawRoleChips();
            drawMembers();
            drawMatrix();
        } catch (error) {
            if (!AL.handleAuthError(error)) AL.toast(error.message, "error", 7000);
        }
        loadActivity();
    }

    async function reloadMembers() {
        const [users, company] = await Promise.all([AL.api("/api/users"), AL.api("/api/company")]);
        state.users = users.users;
        drawKpis(company.stats, true);
        drawRoleChips();
        drawMembers();
        loadActivity();
    }

    let activityItems = [];
    async function loadActivity() {
        try {
            const data = await AL.api(`/api/activity?limit=${state.activityLimit}`);
            activityItems = data.activity;
            $("activity").innerHTML = AL.activityList(activityItems);
            $("moreActivity").classList.toggle("hidden", activityItems.length < state.activityLimit || state.activityLimit >= 200);
        } catch (error) {
            if (!AL.handleAuthError(error)) $("activity").innerHTML = `<div class="empty">${AL.escape(error.message)}</div>`;
        }
    }

    /* ---------- drawing ---------- */
    function drawCompany({ company }) {
        const form = $("companyForm");
        form.name.value = company.name;
        form.industry.value = company.industry;
        form.country.value = company.country;
        if (![...form.currency.options].some(option => option.value === company.currency)) {
            form.currency.insertAdjacentHTML("beforeend", `<option>${AL.escape(company.currency)}</option>`);
        }
        form.currency.value = company.currency;
        $("companyHeading").textContent = company.name;
    }

    function drawKpis(stats, quiet = false) {
        const byRole = stats.usersByRole || {};
        const disabled = (stats.usersByStatus || {}).disabled || 0;
        const total = Object.values(byRole).reduce((sum, n) => sum + n, 0);
        const vendors = stats.vendorsByStatus || {};
        const card = (icon, label, value, foot, color) => `<div class="kpi ${quiet ? "" : "reveal"}" style="cursor:default;--kpi-color:${color}">
            <span class="kpi-top">${label}${AL.icon(icon, 18)}</span><strong data-count="${value}">${quiet ? AL.number(value) : "—"}</strong><small>${foot}</small></div>`;
        $("teamKpis").innerHTML =
            card("users", "Team members", total, `${disabled} disabled`, "#13253f") +
            card("shield", "Administrators", byRole.admin || 0, `${byRole.analyst || 0} analysts · ${byRole.finance || 0} finance`, "#1fa35f") +
            card("truck", "Vendors", Object.values(vendors).reduce((s, n) => s + n, 0), `${byRole.vendor || 0} vendor account(s)`, "#e0930f") +
            card("history", "Analyses & audits", (stats.analyses || 0) + (stats.audits || 0), `${stats.analyses || 0} analyses · ${stats.audits || 0} audits`, "#2e6bd9");
        if (!quiet) {
            $("teamKpis").querySelectorAll("[data-count]").forEach(el => AL.countUp(el, Number(el.dataset.count)));
            AL.reveal($("teamKpis"));
        }
    }

    function drawRoleChips() {
        const count = role => state.users.filter(user => !role || user.role === role).length;
        $("roleChips").innerHTML = [{ key: "", label: "All" }, ...state.roles]
            .map(role => `<button type="button" class="chip ${state.role === role.key ? "active" : ""}" data-role="${role.key}">${AL.escape(role.key ? role.label.replace("Company administrator", "Admin") : "All")} <b>${count(role.key)}</b></button>`).join("");
    }

    function drawMembers() {
        const term = state.search.toLowerCase();
        const list = state.users
            .filter(user => !state.role || user.role === state.role)
            .filter(user => !term || `${user.name} ${user.email}`.toLowerCase().includes(term));
        if (!list.length) {
            $("memberRows").innerHTML = '<tr><td colspan="4"><div class="empty">No team members match.</div></td></tr>';
            return;
        }
        $("memberRows").innerHTML = list.map((user, index) => {
            const isMe = user.id === me.id;
            return `<tr class="row-in" data-id="${user.id}" style="animation-delay:${Math.min(index, 14) * 25}ms">
                <td><div class="member"><span class="avatar sm">${AL.escape(AL.initials(user.name))}</span>
                    <span><strong>${AL.escape(user.name)}${isMe ? ' <span class="badge">you</span>' : ""}</strong><br><small class="muted">${AL.escape(user.email)}</small></span></div></td>
                <td><div class="chips">${AL.roleBadge(user.role, user.roleLabel)}${user.status === "active"
                    ? (user.mustChangePassword ? '<span class="badge medium">must set password</span>' : '<span class="badge low">active</span>')
                    : '<span class="badge">disabled</span>'}</div>${user.vendorName ? `<small class="muted">${AL.icon("truck", 12)} ${AL.escape(user.vendorName)}</small>` : ""}</td>
                <td class="nowrap"><span title="${AL.escape(AL.date(user.lastLoginAt))}">${AL.escape(AL.timeAgo(user.lastLoginAt))}</span></td>
                <td class="row-actions">${isMe ? '<a class="btn btn-ghost btn-sm" href="/account">My account</a>' : `
                    <button class="icon-btn" type="button" data-act="edit" title="Edit role and details" aria-label="Edit">${AL.icon("edit", 15)}</button>
                    <button class="icon-btn" type="button" data-act="reset" title="Reset password" aria-label="Reset password">${AL.icon("key", 15)}</button>
                    <button class="icon-btn ${user.status === "active" ? "danger" : ""}" type="button" data-act="toggle" title="${user.status === "active" ? "Disable account" : "Enable account"}" aria-label="${user.status === "active" ? "Disable" : "Enable"}">${AL.icon("power", 15)}</button>`}</td>
            </tr>`;
        }).join("");
    }

    function drawMatrix() {
        const roles = state.roles;
        $("matrix").innerHTML = `
            <thead><tr><th>Permission</th>${roles.map(role => `<th class="center" title="${AL.escape(role.label)}">${AL.roleBadge(role.key, AL.roleShort[role.key] || role.label)}</th>`).join("")}</tr></thead>
            <tbody>${state.permissions.map((permission, index) => `<tr class="row-in" style="animation-delay:${index * 30}ms">
                <td><strong>${AL.escape(permission.label)}</strong><br><small class="muted mono">${AL.escape(permission.key)}</small></td>
                ${roles.map(role => `<td class="center">${permission.roles.includes(role.key)
                    ? `<span class="yes" title="Allowed">${AL.icon("check", 16)}</span>`
                    : `<span class="no" title="Not allowed">${AL.icon("x", 14)}</span>`}</td>`).join("")}
            </tr>`).join("")}</tbody>`;
    }

    /* ---------- add / edit / reset / disable ---------- */
    const roleOptions = selected => state.roles.map(role =>
        `<option value="${role.key}" ${role.key === selected ? "selected" : ""}>${AL.escape(role.label)}</option>`).join("");
    const vendorOptions = selected => state.vendors.length
        ? '<option value="">Choose a vendor…</option>' + state.vendors.map(vendor =>
            `<option value="${vendor.id}" ${vendor.id === selected ? "selected" : ""}>${AL.escape(vendor.name)} (${AL.escape(vendor.code)})</option>`).join("")
        : '<option value="">No vendors yet: add one on the Vendors page first</option>';
    const roleHelp = key => (state.roles.find(role => role.key === key) || {}).description || "";

    // Show the vendor box only for the "vendor" role, and explain the chosen role.
    function wireRoleField(form) {
        const update = () => {
            form.querySelector("[data-vendor-field]").classList.toggle("hidden", form.role.value !== "vendor");
            form.querySelector("[data-role-help]").textContent = roleHelp(form.role.value);
        };
        form.role.onchange = update;
        update();
    }

    function passwordField() {
        return `<label class="field span-2"><span>Temporary password *</span>
            <div class="input-with-buttons">
                <input class="input mono" name="password" required minlength="8" maxlength="128" value="${AL.tempPassword()}">
                <button class="btn btn-secondary btn-sm" type="button" data-generate title="New random password">${AL.icon("refresh", 14)}</button>
                <button class="btn btn-secondary btn-sm" type="button" data-copy title="Copy">${AL.icon("copy", 14)}</button>
            </div>
            <small class="hint">Give this to the person privately. They must choose their own password at first sign-in.</small></label>`;
    }

    function wirePasswordField(form) {
        form.querySelector("[data-generate]").onclick = () => { form.password.value = AL.tempPassword(); };
        form.querySelector("[data-copy]").onclick = () => AL.copyText(form.password.value);
    }

    const json = (method, body) => ({ method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

    function openAddMember() {
        AL.openDrawer({
            title: "Add team member",
            subtitle: `They will join ${me.company.name}.`,
            body: `<div class="form-grid">
                <label class="field span-2"><span>Full name *</span><input class="input" name="name" required maxlength="80"></label>
                <label class="field span-2"><span>Email *</span><input class="input" name="email" type="email" required maxlength="160" placeholder="name@company.com"></label>
                <label class="field span-2"><span>Role *</span><select class="select" name="role">${roleOptions("analyst")}</select>
                    <small class="hint" data-role-help></small></label>
                <label class="field span-2 hidden" data-vendor-field><span>Vendor *</span><select class="select" name="vendorId">${vendorOptions("")}</select></label>
                ${passwordField()}
            </div>`,
            submitLabel: "Create account",
            busyLabel: "Creating…",
            onOpen: form => { wireRoleField(form); wirePasswordField(form); },
            onSubmit: async form => {
                const body = Object.fromEntries(new FormData(form).entries());
                if (body.role === "vendor" && !body.vendorId) throw new Error("Choose which vendor this account belongs to.");
                const data = await AL.api("/api/users", json("POST", body));
                AL.toast(`${data.user.name} added as ${data.user.roleLabel}. Share the temporary password with them.`, "success", 6000);
                await reloadMembers();
            }
        });
    }

    function openEditMember(user) {
        AL.openDrawer({
            title: `Edit ${user.name}`,
            subtitle: user.email,
            body: `<div class="form-grid">
                <label class="field span-2"><span>Full name *</span><input class="input" name="name" required maxlength="80" value="${AL.escape(user.name)}"></label>
                <label class="field span-2"><span>Role *</span><select class="select" name="role">${roleOptions(user.role)}</select>
                    <small class="hint" data-role-help></small></label>
                <label class="field span-2 hidden" data-vendor-field><span>Vendor *</span><select class="select" name="vendorId">${vendorOptions(user.vendorId)}</select></label>
                <p class="hint span-2">Changing the role signs this person out, so their next sign-in uses the new permissions.</p>
            </div>`,
            onOpen: wireRoleField,
            onSubmit: async form => {
                const body = Object.fromEntries(new FormData(form).entries());
                if (body.role === "vendor" && !body.vendorId) throw new Error("Choose which vendor this account belongs to.");
                await AL.api(`/api/users/${user.id}`, json("PATCH", body));
                AL.toast(`${body.name} updated.`, "success");
                await reloadMembers();
            }
        });
    }

    function openResetPassword(user) {
        AL.openDrawer({
            title: `Reset password for ${user.name}`,
            subtitle: "Their current sessions end immediately.",
            body: `<div class="form-grid">${passwordField()}</div>`,
            submitLabel: "Reset password",
            onOpen: wirePasswordField,
            onSubmit: async form => {
                await AL.api(`/api/users/${user.id}/reset-password`, json("POST", { password: form.password.value }));
                AL.toast(`Password reset. ${user.name} must choose a new one at next sign-in.`, "success", 6000);
                await reloadMembers();
            }
        });
    }

    async function toggleMember(user) {
        const disabling = user.status === "active";
        const ok = await AL.confirm({
            title: disabling ? `Disable ${user.name}?` : `Enable ${user.name}?`,
            message: disabling
                ? "They are signed out at once and cannot sign in until you enable the account again. Their history is kept."
                : "They will be able to sign in again with their current password.",
            confirmLabel: disabling ? "Disable account" : "Enable account",
            danger: disabling
        });
        if (!ok) return;
        try {
            await AL.api(`/api/users/${user.id}`, json("PATCH", { status: disabling ? "disabled" : "active" }));
            AL.toast(`${user.name} ${disabling ? "disabled" : "enabled"}.`, "success");
            await reloadMembers();
        } catch (error) {
            if (!AL.handleAuthError(error)) AL.toast(error.message, "error", 7000);
        }
    }

    /* ---------- events ---------- */
    $("addMember").onclick = openAddMember;
    $("memberSearch").oninput = event => { state.search = event.target.value.trim(); drawMembers(); };
    $("roleChips").onclick = event => {
        const chip = event.target.closest(".chip");
        if (!chip) return;
        state.role = chip.dataset.role;
        drawRoleChips();
        drawMembers();
    };
    $("memberRows").onclick = event => {
        const button = event.target.closest("[data-act]");
        if (!button) return;
        const user = state.users.find(u => u.id === button.closest("tr").dataset.id);
        if (button.dataset.act === "edit") openEditMember(user);
        if (button.dataset.act === "reset") openResetPassword(user);
        if (button.dataset.act === "toggle") toggleMember(user);
    };
    $("companyForm").onsubmit = async event => {
        event.preventDefault();
        AL.setBusy($("companySave"), true);
        try {
            const body = Object.fromEntries(new FormData($("companyForm")).entries());
            const data = await AL.api("/api/company", json("PUT", body));
            drawCompany(data);
            const stored = AL.user();
            stored.company = { ...stored.company, ...data.company };
            AL.saveSession(AL.token(), stored);
            const brand = document.querySelector(".brand small");
            if (brand) brand.textContent = data.company.name;
            AL.toast("Company profile saved.", "success");
            loadActivity();
        } catch (error) {
            if (!AL.handleAuthError(error)) AL.toast(error.message, "error", 7000);
        } finally {
            AL.setBusy($("companySave"), false);
        }
    };
    $("moreActivity").onclick = () => { state.activityLimit = Math.min(200, state.activityLimit + 50); loadActivity(); };
    $("exportActivity").onclick = () => {
        if (!activityItems.length) return AL.toast("No activity to export.", "info");
        const rows = activityItems.map(item => ({ time: new Date(item.at).toISOString(), person: item.actorName, role: item.actorRole, action: item.action, description: AL.describeActivity(item).text }));
        AL.saveBlob(new Blob([AL.toCsv(rows, ["time", "person", "role", "action", "description"])], { type: "text/csv" }), "activity_log.csv");
    };

    AL.reveal();
    loadAll();
})();
