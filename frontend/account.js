/* ==========================================================================
   account.js - My account (/account), for every role
   Shows who you are, your company, what your role allows, and lets you
   change your password.
   ========================================================================== */
(async function () {
    "use strict";

    const $ = AL.$;
    const user = await AL.requirePage(null);
    if (!user) return;
    AL.mountShell();
    AL.setActive("account");
    AL.setTitle("Account", "My account");

    let permissionLabels = [];
    try {
        const roles = await AL.api("/api/auth/roles");
        permissionLabels = roles.permissions.filter(permission => user.permissions.includes(permission.key));
        const role = roles.roles.find(item => item.key === user.role);
        user.roleDescription = role ? role.description : "";
    } catch (_error) {
        permissionLabels = user.permissions.map(key => ({ key, label: key }));
    }

    $("page").innerHTML = `
        <div class="profile-hero reveal">
            <span class="avatar xl">${AL.escape(AL.initials(user.name))}</span>
            <div>
                <h2>${AL.escape(user.name)}</h2>
                <p>${AL.escape(user.email)}</p>
                <div class="chips">${AL.roleBadge(user.role, user.roleLabel)}<span class="badge navy">${AL.icon("building", 12)} ${AL.escape(user.company.name)}</span></div>
            </div>
        </div>
        <div class="split">
            <section class="card reveal">
                <div class="section-head"><div><h3>What your role can do</h3><p>${AL.escape(user.roleDescription || "")}</p></div></div>
                <ul class="perm-list">${permissionLabels.map((permission, index) =>
                    `<li style="animation-delay:${index * 50}ms">${AL.icon("check", 15)}<span>${AL.escape(permission.label)}</span></li>`).join("")}</ul>
                <p class="hint">Need more access? Ask your company administrator to change your role.</p>
            </section>
            <section class="card reveal">
                <div class="section-head"><div><h3>Change password</h3><p>You will stay signed in here; other devices are signed out.</p></div></div>
                <form id="passwordForm" novalidate>
                    <label class="field"><span>Current password</span><input class="input" id="currentPassword" type="password" autocomplete="current-password" required></label>
                    <label class="field"><span>New password</span><input class="input" id="newPassword" type="password" autocomplete="new-password" minlength="8" required placeholder="At least 8 characters">
                        <div class="strength" id="accountStrength" data-score="0"><i></i><i></i><i></i><i></i></div></label>
                    <label class="field"><span>Repeat new password</span><input class="input" id="repeatPassword" type="password" autocomplete="new-password" required></label>
                    <button class="btn btn-primary" type="submit" id="passwordSave"><span class="spinner"></span><span class="btn-label-idle">Change password</span><span class="btn-label-busy">Saving…</span></button>
                    <div class="message hidden" id="passwordMessage" role="alert"></div>
                </form>
            </section>
        </div>`;

    const score = value => {
        if (!value) return 0;
        let points = 0;
        if (value.length >= 8) points++;
        if (/[a-z]/.test(value) && /[A-Z]/.test(value)) points++;
        if (/\d/.test(value)) points++;
        if (/[^A-Za-z0-9]/.test(value) || value.length >= 14) points++;
        return value.length < 8 ? Math.min(points, 1) : points;
    };
    $("newPassword").oninput = () => { $("accountStrength").dataset.score = score($("newPassword").value); };

    const show = (text, type) => {
        $("passwordMessage").textContent = text;
        $("passwordMessage").className = `message ${type}`;
    };

    $("passwordForm").onsubmit = async event => {
        event.preventDefault();
        const currentPassword = $("currentPassword").value;
        const newPassword = $("newPassword").value;
        if (!currentPassword) return show("Enter your current password.", "error");
        if (newPassword.length < 8) return show("The new password must contain at least 8 characters.", "error");
        if (newPassword !== $("repeatPassword").value) return show("The two new passwords are not the same.", "error");
        AL.setBusy($("passwordSave"), true);
        try {
            const data = await AL.api("/api/auth/change-password", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ currentPassword, newPassword })
            });
            AL.saveSession(data.token, data.user);
            $("passwordForm").reset();
            $("accountStrength").dataset.score = 0;
            show("Password changed.", "success");
            AL.toast("Password changed.", "success");
        } catch (error) {
            if (!AL.handleAuthError(error)) show(error.message, "error");
        } finally {
            AL.setBusy($("passwordSave"), false);
        }
    };

    AL.reveal();
})();
