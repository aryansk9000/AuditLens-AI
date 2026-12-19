/* ==========================================================================
   db.service.js - one shared connection to MongoDB (official MongoDB driver)

   connectDatabase()  connects once when the server starts
   collection(name)   returns a MongoDB collection, e.g. collection("vendors")
   toObjectId(id)     turns a 24-character id string into an ObjectId (or null)
   ========================================================================== */
const { MongoClient, ObjectId } = require("mongodb");
const { ensureSchema, upgradeLegacyData } = require("../db/setup");

let client = null;
let db = null;

async function connectDatabase() {
    const uri = process.env.MONGODB_URI;
    if (!uri) throw new Error("MONGODB_URI is not configured in backend/.env.");

    client = new MongoClient(uri, {
        serverSelectionTimeoutMS: 8000,
        maxPoolSize: 10,
        minPoolSize: 1
    });
    await client.connect();
    db = client.db(); // the database name comes from the URI (.../auditlens_ai)
    await db.command({ ping: 1 });

    const ready = await ensureSchema(db);
    const upgraded = await upgradeLegacyData(db);

    console.log(`[AuditLens AI] MongoDB connected: ${db.databaseName}`);
    console.log(`[AuditLens AI] Collections ready: ${ready.join(", ")}`);
    if (upgraded > 0) {
        console.log(`[AuditLens AI] Upgraded ${upgraded} older account(s): each now has its own company and the admin role.`);
    }
    return db;
}

function getDb() {
    if (!db) throw new Error("The database is not connected yet.");
    return db;
}

const collection = name => getDb().collection(name);

// Used by GET /api/health. True when MongoDB answers a ping.
async function isDatabaseUp() {
    if (!db) return false;
    try {
        await db.command({ ping: 1 });
        return true;
    } catch (_error) {
        return false;
    }
}

// "65f0c2…" (24 hex characters) -> ObjectId. Anything else -> null.
function toObjectId(value) {
    const text = String(value || "");
    return /^[a-f0-9]{24}$/i.test(text) ? new ObjectId(text) : null;
}

async function disconnectDatabase() {
    if (client) {
        await client.close();
        client = null;
        db = null;
    }
}

module.exports = { connectDatabase, disconnectDatabase, getDb, collection, isDatabaseUp, toObjectId, ObjectId };
