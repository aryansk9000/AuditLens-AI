/* ==========================================================================
   npm run setup
   Creates every collection with its validation rules and indexes, and
   upgrades accounts from before Phase 2 (company + admin role).
   The server also does this on every start, so running it is optional,
   but it is a quick way to check that MongoDB is reachable.
   ========================================================================== */
require("dotenv").config();
const { connectDatabase, getDb, disconnectDatabase } = require("../services/db.service");

(async () => {
    try {
        await connectDatabase();
        const db = getDb();
        for (const name of ["companies", "users", "vendors", "analysishistories", "businessAudits", "activityLogs"]) {
            console.log(`  ${name.padEnd(18)} ${await db.collection(name).countDocuments()} document(s)`);
        }
        console.log("MongoDB setup finished.");
    } catch (error) {
        console.error("MongoDB setup failed:", error.message);
        process.exitCode = 1;
    } finally {
        await disconnectDatabase();
    }
})();
