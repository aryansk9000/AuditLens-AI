const express = require("express");
const cors = require("cors");
const path = require("path");

const notFoundMiddleware = require("./middleware/notFound.middleware");
const errorMiddleware = require("./middleware/error.middleware");

const app = express();
const frontendPath = path.join(__dirname, "..", "frontend");

app.disable("x-powered-by");
app.use(cors());
app.use(express.json({ limit: "2mb" }));
app.use(express.urlencoded({ extended: true, limit: "2mb" }));

// Basic browser security headers.
app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");   // don't guess file types
    res.setHeader("X-Frame-Options", "DENY");             // the app can't be put inside another site's frame
    res.setHeader("Referrer-Policy", "same-origin");
    next();
});

/* ---------- REST API ---------- */
app.use("/api/health", require("./routes/health.routes"));
app.use("/api/auth", require("./routes/auth.routes"));
app.use("/api/users", require("./routes/users.routes"));
app.use("/api/vendors", require("./routes/vendors.routes"));
app.use("/api/datasets", require("./routes/datasets.routes"));
app.use("/api/history", require("./routes/history.routes"));
app.use("/api/business-audit", require("./routes/businessAudit"));
app.use("/api/risk", require("./routes/risk.routes"));
app.use("/api", require("./routes/dashboard.routes")); // /api/dashboard, /api/reports
app.use("/api", require("./routes/company.routes"));   // /api/company, /api/activity
app.use("/api", require("./routes/analysis"));         // /api/analytics/config, /api/download/:file

/* ---------- web pages ---------- */
app.use(express.static(frontendPath));
const page = file => (_req, res) => res.sendFile(path.join(frontendPath, file));
app.get("/auditlens", page("index.html"));
app.get("/auditlens/:userId/history", page("index.html"));
app.get("/datasets", page("datasets.html"));
app.get("/vendors", page("vendors.html"));
app.get("/team", page("team.html"));
app.get("/account", page("account.html"));
app.get("/risk", page("risk.html"));
app.get("/dashboard", page("dashboard.html"));
app.get("/reports", page("reports.html"));

app.use(notFoundMiddleware);
app.use(errorMiddleware);

module.exports = app;
