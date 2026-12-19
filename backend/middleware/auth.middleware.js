/* ==========================================================================
   auth.middleware.js
   requireAuth             - the request must carry a valid login token (JWT)
   requirePermission(...)  - the signed-in user's role must have the permission

   The user is read from MongoDB on every request, so a role change or a
   disabled account takes effect immediately, even for tokens already issued.
   ========================================================================== */
const jwt = require("jsonwebtoken");
const AppError = require("../utils/AppError");
const { collection, toObjectId } = require("../services/db.service");
const { ROLES, can } = require("../config/roles");

async function requireAuth(req, _res, next) {
    const header = req.headers.authorization || "";
    const [scheme, token] = header.split(" ");
    if (scheme !== "Bearer" || !token) {
        return next(new AppError("Authentication required.", 401, "AUTH_REQUIRED"));
    }

    let payload;
    try {
        payload = jwt.verify(token, process.env.JWT_SECRET);
    } catch (_error) {
        return next(new AppError("Invalid or expired authentication token.", 401, "INVALID_TOKEN"));
    }

    try {
        const userId = toObjectId(payload.sub);
        const user = userId && await collection("users").findOne(
            { _id: userId },
            { projection: { passwordHash: 0 } }
        );
        if (!user) return next(new AppError("User account no longer exists.", 401, "USER_NOT_FOUND"));
        if (user.status !== "active") {
            return next(new AppError("This account has been disabled by your company administrator.", 401, "ACCOUNT_DISABLED"));
        }
        // A password change or reset signs out every older session.
        if (user.passwordChangedAt && payload.iat * 1000 < user.passwordChangedAt.getTime() - 1000) {
            return next(new AppError("Your account changed (password, role or status). Please sign in again.", 401, "TOKEN_REVOKED"));
        }
        req.user = user;
        next();
    } catch (error) {
        next(error);
    }
}

function requirePermission(...permissions) {
    return (req, _res, next) => {
        if (!req.user) return next(new AppError("Authentication required.", 401, "AUTH_REQUIRED"));
        if (req.user.mustChangePassword) {
            return next(new AppError("Set a new password before continuing.", 403, "PASSWORD_CHANGE_REQUIRED"));
        }
        const allowed = permissions.some(permission => can(req.user.role, permission));
        if (!allowed) {
            const roleLabel = ROLES[req.user.role] ? ROLES[req.user.role].label : req.user.role;
            return next(new AppError(`Your role (${roleLabel}) is not allowed to do this.`, 403, "FORBIDDEN"));
        }
        next();
    };
}

module.exports = { requireAuth, requirePermission };
