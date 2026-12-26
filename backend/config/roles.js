/* ==========================================================================
   config/roles.js - who is allowed to do what (role-based access control)

   Each PERMISSION lists the roles that have it. Routes ask for a permission,
   never for a role, e.g. requirePermission("vendors:write").
   To change the rules, edit this one file; the backend and the frontend
   (menus, buttons) both follow it.
   ========================================================================== */

const ROLES = {
    admin: { label: "Company administrator", description: "Manages the company profile, team members, vendors and every feature." },
    analyst: { label: "Data analyst", description: "Uploads and analyses datasets, runs business audits and risk scoring, reads vendors." },
    finance: { label: "Finance manager", description: "Uploads financial files, manages vendors, runs audits, confirms verified savings and scores data for risk." },
    vendor: { label: "Vendor", description: "Sees and updates only their own vendor profile." }
};

const PERMISSIONS = {
    "dashboard:read": { label: "See the company dashboard and download management reports", roles: ["admin", "analyst", "finance"] },
    "reports:create": { label: "Create management reports", roles: ["admin", "analyst", "finance"] },
    "analysis:run": { label: "Run data analysis on datasets", roles: ["admin", "analyst"] },
    "datasets:upload": { label: "Upload files and folders to the dataset library", roles: ["admin", "analyst", "finance"] },
    "datasets:read": { label: "Browse, preview and download uploaded datasets", roles: ["admin", "analyst", "finance"] },
    "datasets:delete": { label: "Delete uploaded datasets", roles: ["admin"] },
    "history:read": { label: "View the company's analysis history", roles: ["admin", "analyst", "finance"] },
    "audit:run": { label: "Run cross-file business audits and read their reports", roles: ["admin", "analyst", "finance"] },
    "audit:review": { label: "Review audit findings and record verified savings", roles: ["admin", "finance"] },
    "risk:use": { label: "Score datasets with the risk engines and see vendor risk", roles: ["admin", "analyst", "finance"] },
    "vendors:read": { label: "View vendors", roles: ["admin", "analyst", "finance"] },
    "vendors:write": { label: "Add and edit vendors", roles: ["admin", "finance"] },
    "vendors:delete": { label: "Delete vendors", roles: ["admin"] },
    "users:manage": { label: "Add team members, change roles, reset passwords", roles: ["admin"] },
    "company:manage": { label: "Edit the company profile", roles: ["admin"] },
    "activity:read": { label: "Read the company activity log", roles: ["admin"] },
    "portal:vendor": { label: "Use the vendor self-service profile", roles: ["vendor"] }
};

const isRole = role => Object.prototype.hasOwnProperty.call(ROLES, role);
const can = (role, permission) => Boolean(PERMISSIONS[permission] && PERMISSIONS[permission].roles.includes(role));
const permissionsFor = role => Object.keys(PERMISSIONS).filter(permission => can(role, permission));

module.exports = { ROLES, PERMISSIONS, isRole, can, permissionsFor };
