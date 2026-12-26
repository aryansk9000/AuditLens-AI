/* ==========================================================================
   db/setup.js - creates the collections, their validation rules and indexes,
   and upgrades accounts created before Phase 2.
   Phase 3 adds: datasets (uploaded files) and uploadBatches (upload actions).
   Phase 9 adds: managementReports (the PDF and Excel files are in storage/management_reports).
   Phase 6 adds: riskScores (datasets scored by the risk engines; the engines are files in mlservices/models).

   Validation: MongoDB itself checks every new or changed document against a
   $jsonSchema below. Our controllers also validate, so this is a second safety
   net. "moderate" means documents that were already in the database before
   (older analyses) are not blocked.
   ========================================================================== */

const ROLES = Object.keys(require("../config/roles").ROLES); // admin, analyst, finance, vendor
const VENDOR_STATUS = ["active", "on_hold", "blocked"];
const { ALLOWED_EXTENSIONS } = require("../config/uploads");
// valid = ready · warning = readable with issues · invalid = cannot be read · unchecked = validation could not run
const DATASET_STATUS = ["valid", "warning", "invalid", "unchecked"];
const RISK_TASKS = Object.keys(require("../config/risk").TASKS);   // overall, transaction, vendor, pattern

const COLLECTIONS = {
    companies: {
        validator: {
            $jsonSchema: {
                bsonType: "object",
                required: ["name", "createdAt"],
                properties: {
                    name: { bsonType: "string", minLength: 2, maxLength: 120 },
                    industry: { bsonType: "string", maxLength: 80 },
                    country: { bsonType: "string", maxLength: 80 },
                    currency: { bsonType: "string", pattern: "^[A-Z]{3}$" },
                    vendorSeq: { bsonType: ["int", "long", "double"], minimum: 0 },
                    createdAt: { bsonType: "date" }
                }
            }
        },
        indexes: []
    },
    users: {
        validator: {
            $jsonSchema: {
                bsonType: "object",
                required: ["name", "email", "passwordHash", "role", "companyId", "status"],
                properties: {
                    name: { bsonType: "string", minLength: 2, maxLength: 80 },
                    email: { bsonType: "string", pattern: "^\\S+@\\S+\\.\\S+$" },
                    passwordHash: { bsonType: "string" },
                    role: { enum: ROLES },
                    status: { enum: ["active", "disabled"] },
                    companyId: { bsonType: "objectId" },
                    vendorId: { bsonType: ["objectId", "null"] },
                    mustChangePassword: { bsonType: "bool" }
                }
            }
        },
        indexes: [
            { key: { email: 1 }, options: { unique: true, name: "email_1" } },
            { key: { companyId: 1, role: 1 }, options: { name: "company_role" } }
        ]
    },
    vendors: {
        validator: {
            $jsonSchema: {
                bsonType: "object",
                required: ["companyId", "code", "name", "nameKey", "status", "createdAt"],
                properties: {
                    companyId: { bsonType: "objectId" },
                    code: { bsonType: "string", pattern: "^[A-Z0-9-]{2,20}$" },
                    name: { bsonType: "string", minLength: 2, maxLength: 120 },
                    nameKey: { bsonType: "string" },
                    status: { enum: VENDOR_STATUS },
                    paymentTermsDays: { bsonType: ["int", "long", "double"], minimum: 0, maximum: 365 },
                    createdAt: { bsonType: "date" }
                }
            }
        },
        indexes: [
            { key: { companyId: 1, code: 1 }, options: { unique: true, name: "company_code_unique" } },
            { key: { companyId: 1, nameKey: 1 }, options: { unique: true, name: "company_name_unique" } },
            { key: { companyId: 1, status: 1 }, options: { name: "company_status" } }
        ]
    },
    activityLogs: {
        validator: {
            $jsonSchema: {
                bsonType: "object",
                required: ["companyId", "action", "at"],
                properties: {
                    companyId: { bsonType: "objectId" },
                    action: { bsonType: "string" },
                    at: { bsonType: "date" }
                }
            }
        },
        indexes: [
            { key: { companyId: 1, at: -1 }, options: { name: "company_time" } },
            { key: { companyId: 1, "target.id": 1, at: -1 }, options: { name: "company_target_time" } }
        ]
    },
    analysishistories: {
        validator: {
            $jsonSchema: {
                bsonType: "object",
                required: ["originalFilename"],
                properties: { originalFilename: { bsonType: "string" } }
            }
        },
        indexes: [
            { key: { companyId: 1, createdAt: -1 }, options: { name: "company_time" } },
            { key: { "cleanedFile.storageName": 1 }, options: { name: "cleaned_file", sparse: true } },
            // Phase 4: "all analyses of this dataset", newest first
            { key: { companyId: 1, datasetId: 1, createdAt: -1 }, options: { name: "company_dataset_time" } }
        ]
    },
    // Phase 3: one document per uploaded file. The original file is kept unchanged in storage/originals.
    datasets: {
        validator: {
            $jsonSchema: {
                bsonType: "object",
                required: ["companyId", "batchId", "originalName", "extension", "sizeBytes", "sha256", "storageName", "status", "createdAt"],
                properties: {
                    companyId: { bsonType: "objectId" },
                    batchId: { bsonType: "objectId" },
                    originalName: { bsonType: "string", minLength: 1, maxLength: 255 },
                    relativePath: { bsonType: "string", maxLength: 500 },
                    extension: { enum: ALLOWED_EXTENSIONS },
                    sizeBytes: { bsonType: ["int", "long", "double"], minimum: 1 },
                    sha256: { bsonType: "string", pattern: "^[a-f0-9]{64}$" },
                    storageName: { bsonType: "string" },
                    status: { enum: DATASET_STATUS },
                    createdAt: { bsonType: "date" }
                }
            }
        },
        indexes: [
            { key: { companyId: 1, createdAt: -1 }, options: { name: "company_time" } },
            { key: { companyId: 1, batchId: 1 }, options: { name: "company_batch" } },
            // The same file content can be stored only once per company (duplicate upload protection).
            { key: { companyId: 1, sha256: 1 }, options: { unique: true, name: "company_sha256_unique" } }
        ]
    },
    // Phase 3: one document per upload action (a single file, several files, or a whole folder).
    uploadBatches: {
        validator: {
            $jsonSchema: {
                bsonType: "object",
                required: ["companyId", "source", "label", "fileCount", "status", "createdAt"],
                properties: {
                    companyId: { bsonType: "objectId" },
                    source: { enum: ["single", "files", "folder"] },
                    label: { bsonType: "string", maxLength: 200 },
                    fileCount: { bsonType: ["int", "long", "double"], minimum: 1 },
                    status: { enum: ["uploading", "completed"] },
                    createdAt: { bsonType: "date" }
                }
            }
        },
        indexes: [{ key: { companyId: 1, createdAt: -1 }, options: { name: "company_time" } }]
    },
    businessAudits: {
        validator: null,
        indexes: [{ key: { companyId: 1, _id: -1 }, options: { name: "company_latest" } }]
    },
    // Phase 6: datasets scored by a risk engine (top rows + a CSV of every row)
    riskScores: {
        validator: {
            $jsonSchema: {
                bsonType: "object",
                required: ["companyId", "task", "createdAt", "summary"],
                properties: {
                    companyId: { bsonType: "objectId" },
                    task: { enum: RISK_TASKS },
                    summary: { bsonType: "object" },
                    createdAt: { bsonType: "date" }
                }
            }
        },
        indexes: [{ key: { companyId: 1, _id: -1 }, options: { name: "company_latest" } },
            { key: { companyId: 1, task: 1, _id: -1 }, options: { name: "company_task_latest" } }]
    },
    // Phase 9: one document per management report (PDF + Excel)
    managementReports: {
        validator: {
            $jsonSchema: {
                bsonType: "object",
                required: ["companyId", "title", "period", "files", "createdAt"],
                properties: {
                    companyId: { bsonType: "objectId" },
                    title: { bsonType: "string", minLength: 1, maxLength: 120 },
                    period: { bsonType: "object" },
                    files: { bsonType: "object" },
                    createdAt: { bsonType: "date" }
                }
            }
        },
        indexes: [{ key: { companyId: 1, _id: -1 }, options: { name: "company_latest" } }]
    }
};

async function ensureSchema(db) {
    const existing = new Set((await db.listCollections({}, { nameOnly: true }).toArray()).map(item => item.name));

    for (const [name, spec] of Object.entries(COLLECTIONS)) {
        const validation = spec.validator
            ? { validator: spec.validator, validationLevel: "moderate", validationAction: "error" }
            : {};
        if (!existing.has(name)) {
            await db.createCollection(name, validation);
        } else if (spec.validator) {
            await db.command({ collMod: name, ...validation });
        }

        for (const index of spec.indexes) {
            try {
                await db.collection(name).createIndex(index.key, index.options);
            } catch (error) {
                // 85/86 = an index with the same keys already exists with other options (e.g. made by Mongoose). Keep it.
                if (error.code !== 85 && error.code !== 86) throw error;
            }
        }
    }
    return Object.keys(COLLECTIONS);
}

// Accounts created before Phase 2 have no company and no role.
// Each one gets its own company, becomes that company's admin, and its old
// analyses and audits are moved into that company. Safe to run many times.
async function upgradeLegacyData(db) {
    const users = db.collection("users");
    const legacy = await users.find({ companyId: { $exists: false } }).toArray();

    for (const user of legacy) {
        const now = new Date();
        const { insertedId: companyId } = await db.collection("companies").insertOne({
            name: `${user.name}'s company`.slice(0, 120),
            industry: "",
            country: "",
            currency: "INR",
            vendorSeq: 0,
            createdAt: user.createdAt || now,
            updatedAt: now,
            upgradedFromPhase1: true
        });
        await users.updateOne(
            { _id: user._id, companyId: { $exists: false } },
            { $set: { companyId, role: "admin", status: "active", vendorId: null, mustChangePassword: false, updatedAt: now } }
        );
        await db.collection("analysishistories").updateMany(
            { user: user._id, companyId: { $exists: false } },
            { $set: { companyId } }
        );
        await db.collection("businessAudits").updateMany(
            { owner: user._id, companyId: { $exists: false } },
            { $set: { companyId, createdBy: user._id } }
        );
    }
    return legacy.length;
}

module.exports = { ensureSchema, upgradeLegacyData, ROLES, VENDOR_STATUS, DATASET_STATUS };
