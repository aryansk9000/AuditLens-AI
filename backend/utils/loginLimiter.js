/* ==========================================================================
   utils/loginLimiter.js - slows down password guessing.

   After 5 wrong passwords for the same email from the same IP address within
   15 minutes, sign-in is blocked for the rest of those 15 minutes.
   A successful sign-in clears the counter. Kept in memory: no extra package,
   and the counters reset when the server restarts (fine for one server).
   ========================================================================== */
const AppError = require("./AppError");

const MAX_FAILURES = 5;
const WINDOW_MS = 15 * 60 * 1000;
const attempts = new Map(); // "ip|email" -> { count, firstAt }

const keyOf = (req, email) => `${req.ip}|${email}`;

function check(req, email) {
    const entry = attempts.get(keyOf(req, email));
    if (!entry) return;
    const age = Date.now() - entry.firstAt;
    if (age > WINDOW_MS) {
        attempts.delete(keyOf(req, email));
        return;
    }
    if (entry.count >= MAX_FAILURES) {
        const minutes = Math.ceil((WINDOW_MS - age) / 60000);
        throw new AppError(`Too many failed sign-in attempts. Try again in ${minutes} minute(s).`, 429, "TOO_MANY_ATTEMPTS");
    }
}

function fail(req, email) {
    const key = keyOf(req, email);
    const entry = attempts.get(key);
    if (!entry || Date.now() - entry.firstAt > WINDOW_MS) attempts.set(key, { count: 1, firstAt: Date.now() });
    else entry.count += 1;
}

function succeed(req, email) {
    attempts.delete(keyOf(req, email));
}

// Forget old entries every 10 minutes so the map cannot grow forever.
setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of attempts) if (now - entry.firstAt > WINDOW_MS) attempts.delete(key);
}, 10 * 60 * 1000).unref();

module.exports = { check, fail, succeed };
