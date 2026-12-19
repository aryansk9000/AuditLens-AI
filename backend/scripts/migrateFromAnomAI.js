/**
 * migrateFromAnomAI.js  (Phase 1)
 * Copies every collection from the old database (default "anomai") into the
 * database named in MONGODB_URI (auditlens_ai), using the OFFICIAL MongoDB driver.
 * The old database is NOT modified or deleted - original data is preserved.
 * Safe to run again: collections that already contain documents are skipped.
 *
 * Run: npm run migrate
 */
require("dotenv").config();
const { MongoClient } = require("mongodb");

const SOURCE_DB = process.env.LEGACY_DB_NAME || "anomai";

async function migrate() {
    const uri = process.env.MONGODB_URI;
    if (!uri) throw new Error("MONGODB_URI is missing in backend/.env");

    const client = new MongoClient(uri, { serverSelectionTimeoutMS: 8000 });
    await client.connect();

    try {
        const target = client.db();            // name comes from MONGODB_URI
        const source = client.db(SOURCE_DB);

        if (target.databaseName === SOURCE_DB) {
            throw new Error(`MONGODB_URI still points to "${SOURCE_DB}". Change it to .../auditlens_ai first.`);
        }
        console.log(`Copying "${SOURCE_DB}" -> "${target.databaseName}"`);

        const collections = await source.listCollections({}, { nameOnly: true }).toArray();
        if (collections.length === 0) {
            console.log(`Nothing to copy: "${SOURCE_DB}" has no collections.`);
            return;
        }

        for (const { name } of collections) {
            if (name.startsWith("system.")) continue;

            const existing = await target.collection(name).countDocuments();
            if (existing > 0) {
                console.log(`- ${name}: skipped (already has ${existing} documents)`);
                continue;
            }

            const documents = await source.collection(name).find().toArray();
            if (documents.length > 0) {
                await target.collection(name).insertMany(documents, { ordered: true });
            }

            // Copy indexes too (for example the unique index on users.email).
            const indexes = await source.collection(name).indexes();
            for (const { key, name: indexName, v, ns, background, ...options } of indexes) {
                if (indexName === "_id_") continue;
                await target.collection(name).createIndex(key, { name: indexName, ...options });
            }
            console.log(`- ${name}: copied ${documents.length} documents`);
        }
        console.log("Migration finished. The old database was left untouched.");
    } finally {
        await client.close();
    }
}

migrate().catch(error => {
    console.error("Migration failed:", error.message);
    process.exitCode = 1;
});
