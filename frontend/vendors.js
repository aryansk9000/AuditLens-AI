/* ==========================================================================
   vendors.js - the Vendors page (/vendors)

   Staff (admin, analyst, finance): vendor list with search, filters, export,
   add / edit / delete (buttons appear only if the role is allowed) and a
   detail panel with linked accounts and change history.
   Vendor users: their own "My vendor profile" page instead.
   ========================================================================== */
(async function () {
    "use strict";

    const $ = AL.$;
    const STATUS = {
        active: { label: "Active", badge: "low" },
        on_hold: { label: "On hold", badge: "medium" },
        blocked: { label: "Blocked", badge: "high" }
    };
    const statusBadge = status => `<span class="badge ${(STATUS[status] || {}).badge || ""}">${AL.escape((STATUS[status] || {}).label || status)}</span>`;

    const user = await AL.requirePage(["vendors:read", "portal:vendor"]);
    if (!user) return;
    AL.mountShell();
    AL.setActive("vendors");

    if (AL.can("portal:vendor")) return renderPortal();

    /* ======================================================================
       Staff view
       ====================================================================== */
    AL.setTitle("Management", "Vendors");
    const state = { search: "", status: "", category: "", vendors: [], summary: {}, categories: [] };
    const canWrite = AL.can("vendors:write");
    const canDelete = AL.can("vendors:delete");
    const canRisk = AL.can("risk:use");
    const columns = canRisk ? 7 : 6;

    $("page").innerHTML = `
        <div class="hero hero-slim">
            <div>
                <span class="eyebrow">Vendor master data</span>
                <h2>Every supplier of ${AL.escape(user.company.name)} in one place.</h2>
                <p>Keep vendor codes, contacts and payment terms correct. Later phases link invoices, delivery risk
                    and scorecards to these records, so clean vendor data means better audits.</p>
            </div>
            ${canWrite ? `<button class="btn btn-light" type="button" id="addVendor">${AL.icon("plus", 16)} Add vendor</button>` : ""}
        </div>
        <div class="kpi-grid kpi-4" id="vendorKpis"></div>
        <section class="card reveal">
            <div class="section-head">
                <div><h3>Vendor list</h3><p id="listCaption">Click a vendor to see its details and change history.</p></div>
                <button class="btn btn-secondary btn-sm" type="button" id="exportVendors">${AL.icon("download", 15)} Export CSV</button>
            </div>
            <div class="toolbar">
                <div class="search">${AL.icon("search", 16)}<input class="input" id="vendorSearch" type="search" placeholder="Search name, code, contact, city, tax ID"></div>
                <div class="chips" id="statusChips"></div>
                <select class="select" id="categoryFilter" aria-label="Filter by category"><option value="">All categories</option></select>
                <span class="count" id="vendorCount"></span>
            </div>
            <div class="table-wrap"><table>
                <thead><tr><th>Code</th><th>Vendor</th><th>Contact</th><th>Location</th>${canRisk ? '<th title="From the latest vendor risk scoring">Risk next period</th>' : ""}<th>Status</th><th style="width:84px"></th></tr></thead>
                <tbody id="vendorRows"><tr><td colspan="${columns}"><div class="skeleton" style="height:120px"></div></td></tr></tbody>
            </table></div>
        </section>`;

    // Phase 6: each vendor's latest risk (from the most recent vendor risk scoring), if this role may see it.
    async function loadRisk() {
        if (!canRisk) return;
        try {
            state.risk = await AL.api("/api/risk/vendors");
            if (state.vendors) drawRows();
        } catch (_error) {
            state.risk = null;
        }
    }

    function riskCell(vendor) {
        const item = state.risk?.vendors?.[vendor.id];
        if (!state.risk?.scoredAt) return '<td><small class="muted">Not scored yet</small></td>';
        if (!item) return '<td><small class="muted">No recent invoices</small></td>';
        return `<td class="risk-cell" title="${AL.escape(item.reasons.join(" · "))}">
            <span><span class="badge ${item.band}">${AL.escape(item.band)}</span> <span class="mono">${item.score >= 0.995 ? "99%+" : item.score < 0.01 ? "<1%" : `${AL.number(100 * item.score, 0)}%`}</span></span>
            <small>${AL.escape(item.band === "low" ? "nothing unusual" : item.reasons[0] || "nothing unusual")}</small></td>`;
    }

    async function load() {
        const params = new URLSearchParams();
        if (state.search) params.set("search", state.search);
        if (state.status) params.set("status", state.status);
        if (state.category) params.set("category", state.category);
        try {
            const data = await AL.api(`/api/vendors?${params}`);
            Object.assign(state, { vendors: data.vendors, summary: data.summary, categories: data.categories });
            drawKpis();
            drawFilters();
            drawRows();
        } catch (error) {
            if (!AL.handleAuthError(error)) $("vendorRows").innerHTML = `<tr><td colspan="${columns}"><div class="empty">${AL.escape(error.message)}</div></td></tr>`;
        }
    }

    let kpisDrawn = false;
    function drawKpis() {
        const s = state.summary;
        const card = (key, icon, label, value, foot, color) => `<button class="kpi ${kpisDrawn ? "" : "reveal"} ${state.status === key ? "selected" : ""}" type="button" data-status="${key}" style="--kpi-color:${color}">
            <span class="kpi-top">${label}${AL.icon(icon, 18)}</span><strong data-count="${value}">${kpisDrawn ? AL.number(value) : "—"}</strong><small>${foot}</small></button>`;
        $("vendorKpis").innerHTML =
            card("", "truck", "All vendors", s.total || 0, "click a card to filter", "#13253f") +
            card("active", "check", "Active", s.active || 0, "can receive orders", "#1fa35f") +
            card("on_hold", "alert", "On hold", s.on_hold || 0, "orders paused for review", "#e0930f") +
            card("blocked", "x", "Blocked", s.blocked || 0, "must not be used", "#d93a3a");
        if (!kpisDrawn) {
            $("vendorKpis").querySelectorAll("[data-count]").forEach(el => AL.countUp(el, Number(el.dataset.count)));
            AL.reveal($("vendorKpis"));
            kpisDrawn = true;
        }
    }

    function drawFilters() {
        $("statusChips").innerHTML = [["", "All"], ["active", "Active"], ["on_hold", "On hold"], ["blocked", "Blocked"]]
            .map(([key, label]) => `<button type="button" class="chip ${state.status === key ? "active" : ""}" data-status="${key}">${label}</button>`).join("");
        const select = $("categoryFilter");
        const current = state.category;
        select.innerHTML = '<option value="">All categories</option>' +
            state.categories.map(category => `<option ${category === current ? "selected" : ""}>${AL.escape(category)}</option>`).join("");
    }

    function drawRows() {
        const list = state.vendors;
        const filtered = state.search || state.status || state.category;
        $("vendorCount").textContent = `${list.length} of ${state.summary.total || 0}`;
        if (!list.length) {
            $("vendorRows").innerHTML = `<tr><td colspan="${columns}"><div class="empty">${filtered
                ? "No vendors match these filters."
                : `No vendors yet.${canWrite ? '<br><br><button class="btn btn-primary btn-sm" type="button" data-act="add">' + AL.icon("plus", 15) + " Add your first vendor</button>" : ""}`}</div></td></tr>`;
            return;
        }
        $("vendorRows").innerHTML = list.map((vendor, index) => `
            <tr class="row-in clickable" data-id="${vendor.id}" style="animation-delay:${Math.min(index, 14) * 25}ms">
                <td class="mono nowrap">${AL.escape(vendor.code)}</td>
                <td><strong>${AL.escape(vendor.name)}</strong><br><small class="muted">${AL.escape(vendor.category || "No category")}${vendor.paymentTermsDays == null ? "" : ` · ${vendor.paymentTermsDays}-day terms`}</small>
                    ${vendor.userCount ? `<span class="badge blue" title="Vendor user accounts">${AL.icon("user", 12)} ${vendor.userCount}</span>` : ""}</td>
                <td>${AL.escape(vendor.contactName || "—")}<br><small class="muted">${AL.escape(vendor.email || vendor.phone || "")}</small></td>
                <td>${AL.escape([vendor.city, vendor.country].filter(Boolean).join(", ") || "—")}</td>
                ${canRisk ? riskCell(vendor) : ""}
                <td class="nowrap">${statusBadge(vendor.status)}</td>
                <td class="row-actions">
                    ${canWrite ? `<button class="icon-btn" type="button" data-act="edit" title="Edit ${AL.escape(vendor.name)}" aria-label="Edit">${AL.icon("edit", 15)}</button>` : ""}
                    ${canDelete ? `<button class="icon-btn danger" type="button" data-act="delete" title="Delete ${AL.escape(vendor.name)}" aria-label="Delete">${AL.icon("trash", 15)}</button>` : ""}
                </td>
            </tr>`).join("");
    }

    /* ----- form used for both "Add vendor" and "Edit vendor" ----- */
    function vendorForm(vendor = {}) {
        const value = key => AL.escape(vendor[key] ?? "");
        return `
            <div class="form-grid">
                <label class="field span-2"><span>Vendor name *</span><input class="input" name="name" required maxlength="120" value="${value("name")}" placeholder="e.g. Acme Supplies Pvt Ltd"></label>
                <label class="field"><span>Vendor code</span><input class="input mono" name="code" maxlength="20" value="${value("code")}" placeholder="Automatic (VEN-0001)"></label>
                <label class="field"><span>Status</span><select class="select" name="status">
                    ${Object.entries(STATUS).map(([key, s]) => `<option value="${key}" ${(vendor.status || "active") === key ? "selected" : ""}>${s.label}</option>`).join("")}</select></label>
                <label class="field"><span>Category</span><input class="input" name="category" maxlength="60" list="categoryList" value="${value("category")}" placeholder="e.g. Raw materials">
                    <datalist id="categoryList">${state.categories.map(c => `<option value="${AL.escape(c)}">`).join("")}</datalist></label>
                <label class="field"><span>Payment terms (days)</span><input class="input" name="paymentTermsDays" type="number" min="0" max="365" step="1" value="${vendor.paymentTermsDays ?? 30}"></label>
                <h4 class="form-section span-2">Contact</h4>
                <label class="field"><span>Contact person</span><input class="input" name="contactName" maxlength="80" value="${value("contactName")}"></label>
                <label class="field"><span>Email</span><input class="input" name="email" type="email" maxlength="160" value="${value("email")}" placeholder="orders@vendor.com"></label>
                <label class="field"><span>Phone</span><input class="input" name="phone" maxlength="30" value="${value("phone")}" placeholder="+91 98765 43210"></label>
                <label class="field"><span>Tax ID (GSTIN / VAT)</span><input class="input mono" name="taxId" maxlength="30" value="${value("taxId")}"></label>
                <label class="field"><span>City</span><input class="input" name="city" maxlength="60" value="${value("city")}"></label>
                <label class="field"><span>Country</span><input class="input" name="country" maxlength="60" value="${value("country")}"></label>
                <label class="field span-2"><span>Notes</span><textarea class="input" name="notes" rows="3" maxlength="1000">${value("notes")}</textarea></label>
            </div>`;
    }

    const formData = form => Object.fromEntries(new FormData(form).entries());

    function openVendorForm(vendor = null) {
        AL.openDrawer({
            title: vendor ? `Edit ${vendor.name}` : "Add vendor",
            subtitle: vendor ? `Code ${vendor.code}` : "Fields marked * are required. Leave the code empty to get the next number.",
            body: vendorForm(vendor || {}),
            submitLabel: vendor ? "Save changes" : "Add vendor",
            onSubmit: async form => {
                const body = formData(form);
                if (body.name.trim().length < 2) throw new Error("Vendor name must contain at least 2 characters.");
                const data = await AL.api(vendor ? `/api/vendors/${vendor.id}` : "/api/vendors", {
                    method: vendor ? "PUT" : "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify(body)
                });
                AL.toast(vendor
                    ? (data.changed && data.changed.length ? `Saved: ${data.changed.join(", ")}.` : "Nothing changed.")
                    : `${data.vendor.name} added as ${data.vendor.code}.`, "success");
                await load();
            }
        });
    }

    async function deleteVendor(vendor) {
        const ok = await AL.confirm({
            title: `Delete ${vendor.name}?`,
            message: `Vendor ${vendor.code} will be removed permanently. The deletion is recorded in the activity log.`,
            confirmLabel: "Delete vendor",
            danger: true
        });
        if (!ok) return;
        try {
            await AL.api(`/api/vendors/${vendor.id}`, { method: "DELETE" });
            AL.toast(`${vendor.name} deleted.`, "success");
            await load();
        } catch (error) {
            if (!AL.handleAuthError(error)) AL.toast(error.message, "error", 7000);
        }
    }

    async function openDetail(vendor) {
        const drawer = AL.openDrawer({
            title: vendor.name,
            subtitle: `${vendor.code} · ${(STATUS[vendor.status] || {}).label || vendor.status}`,
            body: '<div class="skeleton" style="height:200px"></div>',
            wide: true
        });
        try {
            const data = await AL.api(`/api/vendors/${vendor.id}`);
            const v = data.vendor;
            const item = (label, value, mono) => `<div><small>${label}</small><span class="${mono ? "mono" : ""}">${AL.escape(value || "—")}</span></div>`;
            const body = drawer.form.querySelector(".drawer-body");
            body.innerHTML = `
                <div class="detail-grid">
                    ${item("Vendor code", v.code, true)}${item("Status", (STATUS[v.status] || {}).label)}
                    ${item("Category", v.category)}${item("Payment terms", v.paymentTermsDays == null ? "" : `${v.paymentTermsDays} days`)}
                    ${item("Contact person", v.contactName)}${item("Email", v.email)}
                    ${item("Phone", v.phone)}${item("Tax ID", v.taxId, true)}
                    ${item("City", v.city)}${item("Country", v.country)}
                    ${item("Added", AL.date(v.createdAt))}${item("Last change", AL.date(v.updatedAt))}
                </div>
                ${v.notes ? `<h4 class="form-section">Notes</h4><p class="note-box">${AL.escape(v.notes)}</p>` : ""}
                <h4 class="form-section">Vendor user accounts</h4>
                ${data.users.length ? `<ul class="mini-list">${data.users.map(u => `<li>${AL.icon("user", 14)} <strong>${AL.escape(u.name)}</strong> <span class="muted">${AL.escape(u.email)}</span> ${u.status === "active" ? '<span class="badge low">active</span>' : '<span class="badge">disabled</span>'}</li>`).join("")}</ul>`
                    : `<p class="muted">No vendor accounts. ${AL.can("users:manage") ? 'Create one on the <a href="/team">Team page</a> with the role "Vendor".' : ""}</p>`}
                <h4 class="form-section">Change history</h4>
                ${AL.activityList(data.activity)}
                ${canWrite ? `<div class="drawer-inline-actions"><button class="btn btn-secondary btn-sm" type="button" data-edit>${AL.icon("edit", 15)} Edit vendor</button></div>` : ""}`;
            const editButton = body.querySelector("[data-edit]");
            if (editButton) editButton.onclick = () => { drawer.close(); openVendorForm(v); };
        } catch (error) {
            if (!AL.handleAuthError(error)) drawer.form.querySelector(".drawer-body").innerHTML = `<div class="empty">${AL.escape(error.message)}</div>`;
        }
    }

    /* ----- events ----- */
    let timer;
    $("vendorSearch").oninput = event => {
        clearTimeout(timer);
        timer = setTimeout(() => { state.search = event.target.value.trim(); load(); }, 250);
    };
    $("statusChips").onclick = event => {
        const chip = event.target.closest(".chip");
        if (!chip) return;
        state.status = chip.dataset.status;
        load();
    };
    $("vendorKpis").onclick = event => {
        const card = event.target.closest(".kpi");
        if (!card) return;
        state.status = card.dataset.status;
        $("vendorKpis").querySelectorAll(".kpi").forEach(k => k.classList.toggle("selected", k === card && state.status !== ""));
        load();
    };
    $("categoryFilter").onchange = event => { state.category = event.target.value; load(); };
    if ($("addVendor")) $("addVendor").onclick = () => openVendorForm();
    $("exportVendors").onclick = () => {
        if (!state.vendors.length) return AL.toast("There are no vendors to export.", "info");
        const columns = ["code", "name", "category", "status", "contactName", "email", "phone", "taxId", "city", "country", "paymentTermsDays", "notes"];
        AL.saveBlob(new Blob([AL.toCsv(state.vendors, columns)], { type: "text/csv" }), "vendors.csv");
        AL.toast(`Exported ${state.vendors.length} vendors.`, "success");
    };
    $("vendorRows").onclick = event => {
        if (event.target.closest('[data-act="add"]')) return openVendorForm();
        const row = event.target.closest("tr[data-id]");
        if (!row) return;
        const vendor = state.vendors.find(v => v.id === row.dataset.id);
        const action = event.target.closest("[data-act]");
        if (action && action.dataset.act === "edit") return openVendorForm(vendor);
        if (action && action.dataset.act === "delete") return deleteVendor(vendor);
        openDetail(vendor);
    };

    AL.reveal();
    load();
    loadRisk();

    /* ======================================================================
       Vendor self-service view ("My vendor profile")
       ====================================================================== */
    async function renderPortal() {
        AL.setTitle("Vendor portal", "My vendor profile");
        let data;
        try {
            data = await AL.api("/api/vendors/me");
        } catch (error) {
            if (!AL.handleAuthError(error)) $("page").innerHTML = `<div class="empty">${AL.icon("alert", 16)} ${AL.escape(error.message)}</div>`;
            return;
        }
        const v = data.vendor;
        const item = (label, value, mono) => `<div><small>${label}</small><span class="${mono ? "mono" : ""}">${AL.escape(value || "—")}</span></div>`;
        $("page").innerHTML = `
            <div class="hero hero-slim">
                <div>
                    <span class="eyebrow">Supplier profile at ${AL.escape(data.companyName)}</span>
                    <h2>${AL.escape(v.name)}</h2>
                    <p>Keep your contact details up to date so ${AL.escape(data.companyName)} can reach you about orders, invoices and payments.</p>
                </div>
                <div class="hero-badge">${statusBadge(v.status)}</div>
            </div>
            <div class="split">
                <section class="card reveal">
                    <div class="section-head"><div><h3>Account details</h3><p>Managed by ${AL.escape(data.companyName)}. Ask them to change these.</p></div></div>
                    <div class="detail-grid">
                        ${item("Vendor code", v.code, true)}${item("Status", (STATUS[v.status] || {}).label)}
                        ${item("Category", v.category)}${item("Payment terms", v.paymentTermsDays == null ? "" : `${v.paymentTermsDays} days`)}
                        ${item("Tax ID", v.taxId, true)}${item("Last change", AL.date(v.updatedAt))}
                    </div>
                </section>
                <section class="card reveal">
                    <div class="section-head"><div><h3>Contact details</h3><p>You can update these yourself.</p></div></div>
                    <form id="portalForm" class="form-grid" novalidate>
                        <label class="field span-2"><span>Contact person</span><input class="input" name="contactName" maxlength="80" value="${AL.escape(v.contactName)}"></label>
                        <label class="field"><span>Email</span><input class="input" name="email" type="email" maxlength="160" value="${AL.escape(v.email)}"></label>
                        <label class="field"><span>Phone</span><input class="input" name="phone" maxlength="30" value="${AL.escape(v.phone)}"></label>
                        <label class="field"><span>City</span><input class="input" name="city" maxlength="60" value="${AL.escape(v.city)}"></label>
                        <label class="field"><span>Country</span><input class="input" name="country" maxlength="60" value="${AL.escape(v.country)}"></label>
                        <div class="span-2"><button class="btn btn-primary" type="submit" id="portalSave"><span class="spinner"></span><span class="btn-label-idle">Save contact details</span><span class="btn-label-busy">Saving…</span></button></div>
                    </form>
                </section>
            </div>`;
        $("portalForm").onsubmit = async event => {
            event.preventDefault();
            AL.setBusy($("portalSave"), true);
            try {
                const result = await AL.api("/api/vendors/me", {
                    method: "PUT",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify(Object.fromEntries(new FormData($("portalForm")).entries()))
                });
                AL.toast(result.changed.length ? `Saved: ${result.changed.join(", ")}.` : "Nothing changed.", "success");
            } catch (error) {
                if (!AL.handleAuthError(error)) AL.toast(error.message, "error", 7000);
            } finally {
                AL.setBusy($("portalSave"), false);
            }
        };
        AL.reveal();
    }
})();
