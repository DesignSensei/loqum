// scripts/infrastructure/prepare-session-store.cjs

const INDEX_NAME = "expires_1";

function parseArgs(args) {
  const databases = args.filter(arg =>
    arg.startsWith("--database=")
  );

  const modes = args.filter(arg =>
    arg === "--check" || arg === "--prepare"
  );

  if (
    args.length !== 2 ||
    databases.length !== 1 ||
    modes.length !== 1
  ) {
    throw new Error(
      "Use --database=<name> and exactly one of --check or --prepare."
    );
  }

  const database = databases[0].slice("--database=".length);

  if (
    !/^[A-Za-z0-9_-]+$/.test(database) ||
    /^(admin|local|config)$/i.test(database)
  ) {
    throw new Error(
      "Explicit application database name required."
    );
  }

  return {
    database,
    prepare: modes[0] === "--prepare",
  };
}

async function readIndexes(collection) {
  try {
    return await collection.indexes();
  } catch (error) {
    // Only NamespaceNotFound means a fresh, uncreated collection.
    if (error.code === 26) return [];

    throw error;
  }
}

function inspectIndexes(indexes) {
  const relevant = indexes.filter(index =>
    index.name === INDEX_NAME ||
    (
      Object.keys(index.key || {}).length === 1 &&
      Object.prototype.hasOwnProperty.call(index.key, "expires")
    )
  );

  if (relevant.length === 0) return false;

  const valid =
    relevant.length === 1 &&
    relevant.every(index =>
      Object.keys(index.key || {}).length === 1 &&
      index.key.expires === 1 &&
      index.expireAfterSeconds === 0 &&
      !index.partialFilterExpression &&
      index.unique !== true
    );

  if (!valid) {
    throw new Error(
      "Conflicting session expiration index; no index will be changed."
    );
  }

  return true;
}

async function prepareSessionStore(db, { database, prepare }) {
  if (db.databaseName !== database) {
    throw new Error(
      "Connected database does not match --database; refusing to continue."
    );
  }

  const collection = db.collection("sessions");

  if (inspectIndexes(await readIndexes(collection))) {
    return "verified";
  }

  if (!prepare) {
    throw new Error(
      "Session TTL index missing. Run --prepare before deployment."
    );
  }

  await collection.createIndex(
    { expires: 1 },
    {
      name: INDEX_NAME,
      expireAfterSeconds: 0,
    }
  );

  if (!inspectIndexes(await readIndexes(collection))) {
    throw new Error(
      "Session TTL index could not be verified after creation."
    );
  }

  return "created_and_verified";
}

async function main() {
  const options = parseArgs(process.argv.slice(2));

  require("dotenv").config();

  const mongoose = require("mongoose");

  if (!process.env.MONGO_URI) {
    throw new Error("MONGO_URI is required.");
  }

  try {
    // Do not override the database in the URI.
    // Validate the actual connection.

    await mongoose.connect(process.env.MONGO_URI, {
      autoIndex: false,
      autoCreate: false,
    });

    const result = await prepareSessionStore(
      mongoose.connection.db,
      options
    );

    console.log("Database: " + options.database);
    console.log("Session TTL index: " + result);
    console.log("sessions.expires: ascending, expireAfterSeconds: 0");

    console.log(
      options.prepare
        ? "Preparation complete."
        : "Read-only check passed."
    );
  } finally {
    await mongoose.disconnect();
  }
}

if (require.main === module) {
  main().catch(error => {
    console.error(
      "Session store preparation failed:",
      error.message
    );

    process.exitCode = 1;
  });
}

module.exports = {
  parseArgs,
  prepareSessionStore,
};
