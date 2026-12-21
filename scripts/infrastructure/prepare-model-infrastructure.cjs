// scripts/infrastructure/prepare-model-infrastructure.cjs

const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { isDeepStrictEqual } = require("node:util");

const rawCollections = {
  sessions: [
    [
      { expires: 1 },
      {
        name: "expires_1",
        expireAfterSeconds: 0,
      },
    ],
  ],

  sensitiveactionotps: [
    [
      { purgeAt: 1 },
      {
        name: "sensitive_action_otp_ttl",
        expireAfterSeconds: 0,
      },
    ],
  ],

  ninidentityclaims: [],
  scheduler_leases: [],
};

// ───────────────────── ARGUMENT VALIDATION ─────────────────────

function parseArgs(args) {
  const databases = args.filter((x) => x.startsWith("--database="));

  const modes = args.filter((x) => x === "--check" || x === "--prepare");

  const prepare = modes[0] === "--prepare";

  if (
    databases.length !== 1 ||
    modes.length !== 1 ||
    args.length !== (prepare ? 3 : 2) ||
    (prepare && !args.includes("--confirm-quiesced"))
  ) {
    throw new Error(
      "Use --database=<name> --check, or --database=<name> --prepare --confirm-quiesced."
    );
  }

  const database = databases[0].slice(11);

  assert(
    /^[A-Za-z0-9_-]+$/.test(database) && !/^(admin|local|config)$/i.test(database),
    "Explicit application database required"
  );

  return {
    database,
    prepare,
  };
}

// ───────────────────── INDEX NORMALIZATION ─────────────────────

function canonical(value) {
  if (Array.isArray(value)) {
    return value.map(canonical);
  }

  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((k) => [k, canonical(value[k])])
    );
  }

  return value;
}

function keyName(key) {
  return Object.entries(key)
    .map(([k, v]) => `${k}_${v}`)
    .join("_");
}

// The audited models use ordinary indexes, partial indexes,
// TTL, 2dsphere, and one named all-text index.
// Unknown features fail closed for review.

const schemaOptions = new Set([
  "name",
  "unique",
  "sparse",
  "partialFilterExpression",
  "expireAfterSeconds",
  "background",
  "weights",
  "default_language",
  "language_override",
  "textIndexVersion",
  "2dsphereIndexVersion",
  "hidden",
  "_autoIndex",
]);

const dbOptions = new Set([...schemaOptions, "v", "key", "ns"]);

function signature(key, options, actual = false) {
  const allowed = actual ? dbOptions : schemaOptions;

  for (const option of Object.keys(options)) {
    assert(allowed.has(option), `Unsupported index option: ${option}`);
  }

  assert(options._autoIndex !== false, "Explicitly excluded schema index requires review");

  const entries = Object.entries(key);

  assert(
    entries.length && entries.every(([, v]) => [1, -1, "2dsphere", "text"].includes(v)),
    "Unsupported index key"
  );

  const text = entries.some(([, v]) => v === "text");

  let keys = entries;
  let weights = null;

  if (text) {
    if (actual) {
      assert(
        isDeepStrictEqual(entries, [
          ["_fts", "text"],
          ["_ftsx", 1],
        ]) && options.weights,
        "Unsupported text index layout"
      );

      weights = options.weights;
    } else {
      assert(
        entries.every(([, v]) => v === "text") && options.name,
        "Text index requires explicit audited name and all-text fields"
      );

      weights = Object.fromEntries(entries.map(([k]) => [k, options.weights?.[k] ?? 1]));

      assert(
        Object.keys(options.weights || {}).every((k) => Object.hasOwn(weights, k)),
        "Unknown text weight field"
      );
    }

    keys = [
      ["_fts", "text"],
      ["_ftsx", 1],
    ];
  } else {
    assert(
      !options.weights &&
        !options.default_language &&
        !options.language_override &&
        options.textIndexVersion == null,
      "Text options on non-text index"
    );
  }

  return {
    keys,

    unique: options.unique === true,
    sparse: options.sparse === true,
    hidden: options.hidden === true,

    partial: canonical(options.partialFilterExpression ?? null),

    ttl: options.expireAfterSeconds ?? null,

    geoVersion: entries.some(([, v]) => v === "2dsphere")
      ? (options["2dsphereIndexVersion"] ?? 3)
      : null,

    text: text
      ? canonical({
          weights,

          default_language: options.default_language ?? "english",

          language_override: options.language_override ?? "language",

          textIndexVersion: options.textIndexVersion ?? 3,
        })
      : null,
  };
}

function expectedIndexes(definitions) {
  const result = new Map();

  for (const [key, options = {}] of definitions) {
    const name = options.name || keyName(key);

    assert(name !== "_id_", "Explicit _id index requires review");

    const sig = signature(key, options);

    const { _autoIndex, background, ...createOptions } = options;

    const entry = {
      key,

      options: {
        ...createOptions,
        name,
      },

      sig,
    };

    if (result.has(name)) {
      assert(isDeepStrictEqual(result.get(name).sig, sig), `Conflicting schema index: ${name}`);
    } else {
      result.set(name, entry);
    }
  }

  return result;
}

// ───────────────────── MODEL DISCOVERY ─────────────────────

function loadDefinitions(mongoose, directory = path.join(__dirname, "../../models")) {
  // Set before model compilation, not merely before connecting.

  mongoose.set("autoIndex", false);
  mongoose.set("autoCreate", false);

  const modelFiles = fs
    .readdirSync(directory, {
      withFileTypes: true,
    })
    .filter((x) => x.isFile() && x.name.endsWith(".js"))
    .map((x) => x.name)
    .sort();

  assert(modelFiles.length > 0, "No model files discovered");

  const result = new Map(Object.entries(rawCollections));

  const models = new Set();

  for (const file of modelFiles) {
    const model = require(path.join(directory, file));

    assert(
      model?.modelName && model.schema && model.db === mongoose.connection,
      `Unrecognised model export: ${file}`
    );

    assert(!models.has(model.modelName), `Duplicate model: ${model.modelName}`);

    models.add(model.modelName);

    const options = model.schema.options;

    const searchIndexes =
      typeof model.schema.searchIndexes === "function"
        ? model.schema.searchIndexes()
        : (model.schema.searchIndexes ?? model.schema._searchIndexes ?? []);

    assert(
      !options.capped &&
        !options.timeseries &&
        !options.collation &&
        !options.clusteredIndex &&
        !Object.keys(options.collectionOptions || {}).length &&
        options.autoIndex !== true &&
        options.autoCreate !== true &&
        !options.autoSearchIndex &&
        Array.isArray(searchIndexes) &&
        !searchIndexes.length,
      `Special collection/index options require review: ${model.modelName}`
    );

    const name = model.collection.name;

    assert(name && !result.has(name), `Unexpected shared collection: ${name}`);

    result.set(name, model.schema.indexes());
  }

  assert(
    mongoose.modelNames().every((name) => models.has(name)),
    "Unaccounted registered model"
  );

  return result;
}

// ───────────────────── DATABASE INSPECTION ─────────────────────

async function inspect(db, definitions) {
  const collections = await db.listCollections().toArray();

  const metadata = new Map(collections.map((x) => [x.name, x]));

  const plan = {
    collections: [],
    indexes: [],
    conflicts: [],
    extras: [],
    verified: 0,
  };

  for (const [name, declarations] of definitions) {
    const required = expectedIndexes(declarations);

    const meta = metadata.get(name);

    if (!meta) {
      plan.collections.push(name);

      for (const entry of required.values()) {
        plan.indexes.push({
          collection: name,
          ...entry,
        });
      }

      continue;
    }

    if (meta.type !== "collection" || Object.keys(meta.options || {}).length) {
      plan.conflicts.push(`${name}: nonstandard collection type/options`);

      continue;
    }

    const indexes = await db.collection(name).indexes();

    const byName = new Map(indexes.map((x) => [x.name, x]));

    const id = byName.get("_id_");

    if (!id || !isDeepStrictEqual(Object.entries(id.key), [["_id", 1]])) {
      plan.conflicts.push(`${name}: missing or invalid built-in _id index`);
    }

    for (const [indexName, entry] of required) {
      const found = byName.get(indexName);

      if (found) {
        try {
          if (!isDeepStrictEqual(entry.sig, signature(found.key, found, true))) {
            plan.conflicts.push(`${name}.${indexName}: index definition mismatch`);
          } else {
            plan.verified++;
          }
        } catch (error) {
          plan.conflicts.push(`${name}.${indexName}: ${error.message}`);
        }

        continue;
      }

      // Multiple deliberately named partial indexes on identical
      // keys are allowed only when every existing same-key
      // index is also declared.

      const competing = indexes.find(
        (i) =>
          !required.has(i.name) &&
          (isDeepStrictEqual(Object.entries(i.key), entry.sig.keys) ||
            (entry.sig.text && i.key._fts === "text"))
      );

      if (competing) {
        plan.conflicts.push(
          `${name}.${indexName}: existing undeclared same-key index ${competing.name}`
        );
      } else {
        plan.indexes.push({
          collection: name,
          ...entry,
        });
      }
    }

    for (const index of indexes) {
      if (index.name === "_id_" || required.has(index.name)) {
        continue;
      }

      plan.extras.push(`${name}.${index.name}`);

      if (index.unique || index.expireAfterSeconds != null) {
        plan.conflicts.push(
          `${name}.${index.name}: undeclared uniqueness/TTL constraint; review separately`
        );
      }
    }
  }

  for (const name of metadata.keys()) {
    if (!definitions.has(name)) {
      plan.conflicts.push(`${name}: unaccounted collection; review separately`);
    }
  }

  return plan;
}

// ───────────────────── REPORTING ─────────────────────

function report(plan) {
  for (const name of plan.collections) {
    console.log(`MISSING COLLECTION ${name}`);
  }

  for (const index of plan.indexes) {
    console.log(`MISSING INDEX ${index.collection}.${index.options.name}`);
  }

  for (const extra of plan.extras) {
    console.log(`PRESERVED EXTRA INDEX ${extra}`);
  }

  for (const conflict of plan.conflicts) {
    console.log(`CONFLICT ${conflict}`);
  }

  console.log(
    `Verified indexes (excluding _id): ${plan.verified}; ` +
      `missing collections: ${plan.collections.length}; ` +
      `missing indexes: ${plan.indexes.length}; ` +
      `conflicts: ${plan.conflicts.length}; ` +
      `extras: ${plan.extras.length}`
  );
}

// ───────────────────── INFRASTRUCTURE PREPARATION ─────────────────────

async function prepareInfrastructure(db, definitions, options, print = report) {
  assert.equal(
    db.databaseName,
    options.database,
    "Connected database differs from explicit target"
  );

  const before = await inspect(db, definitions);

  print(before);

  if (before.conflicts.length) {
    throw new Error("Infrastructure conflicts require review; no changes made.");
  }

  if (!options.prepare) {
    if (before.collections.length || before.indexes.length) {
      throw new Error("Missing infrastructure; run preparation after reviewing the plan.");
    }

    return before;
  }

  for (const name of before.collections) {
    await db.createCollection(name);
  }

  for (const entry of before.indexes) {
    await db.collection(entry.collection).createIndex(entry.key, entry.options);
  }

  const after = await inspect(db, definitions);

  print(after);

  assert(
    !after.conflicts.length && !after.collections.length && !after.indexes.length,
    "Post-preparation verification failed"
  );

  return after;
}

// ───────────────────── EXECUTION ─────────────────────

async function main() {
  const options = parseArgs(process.argv.slice(2));

  require("dotenv").config();

  const mongoose = require("mongoose");

  assert(process.env.MONGO_URI, "MONGO_URI is required");

  try {
    const definitions = loadDefinitions(mongoose);

    console.log(`Expected collections: ${definitions.size}`);

    await mongoose.connect(process.env.MONGO_URI, {
      autoIndex: false,
      autoCreate: false,
    });

    console.log(`Database: ${mongoose.connection.name}`);

    await prepareInfrastructure(mongoose.connection.db, definitions, options);

    console.log(
      options.prepare
        ? "Model infrastructure prepared and verified."
        : "Read-only model infrastructure check passed."
    );
  } finally {
    await mongoose.disconnect();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error("Model infrastructure preparation failed:", error.message);

    process.exitCode = 1;
  });
}

module.exports = {
  parseArgs,
  loadDefinitions,
  inspect,
  prepareInfrastructure,
  expectedIndexes,
  signature,
};
