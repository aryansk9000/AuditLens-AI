/* ==========================================================================
   npm run backup
   Copies every collection of your database (e.g. auditlens_ai) into a new
   database named like auditlens_ai_backup_20261218_2130.
   The original database is only read, never changed.
   To restore later, change MONGODB_URI in .env to the backup's name.
   ========================================================================== */
require("dotenv").config();
const { MongoClient } = require("mongodb");

(async () => {
    const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 8000 });
    try {
        await client.connect();
        const source = client.db();
        const stamp = new Date().toISOString().replace(/[-:]/g, "").replace("T", "_").slice(0, 13);
        const target = client.db(`${source.databaseName}_backup_${stamp}`);
        console.log(`Backing up "${source.databaseName}" -> "${target.databaseName}"`);

        for (const { name } of await source.listCollections({}, { nameOnly: true }).toArray()) {
            const documents = await source.collection(name).find().toArray();
            if (documents.length) await target.collection(name).insertMany(documents);
            console.log(`- ${name}: ${documents.length} document(s)`);
        }
        console.log("Backup finished. Your original database was not changed.");
    } catch (error) {
        console.error("Backup failed:", error.message);
        process.exitCode = 1;
    } finally {
        await client.close();
    }
})();
