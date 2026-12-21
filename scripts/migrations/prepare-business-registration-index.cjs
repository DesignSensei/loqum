// scripts/migrations/prepare-business-registration-index.cjs

require("dotenv").config({ quiet: true });

const mongoose = require("mongoose");

const OPEN = ["active", "restricted", "suspended", "closing"];

const NAME = "unique_open_employer_owner";

const FILTER = {
  accountStatus: { $in: OPEN },
};

const apply = process.argv.includes("--prepare");

function sameKey(index, key) {
  return JSON.stringify(index?.key) === JSON.stringify(key);
}

function openFilter(index) {
  const filter = index?.partialFilterExpression;
  const statuses = filter?.accountStatus?.$in;

  return Boolean(
    filter &&
    Object.keys(filter).length === 1 &&
    Object.keys(filter.accountStatus || {}).length === 1 &&
    Array.isArray(statuses) &&
    statuses.length === OPEN.length &&
    OPEN.every((status) => statuses.includes(status))
  );
}

function validReplacement(index) {
  return (
    index?.name === NAME &&
    sameKey(index, { user: 1 }) &&
    index.unique === true &&
    index.sparse !== true &&
    openFilter(index)
  );
}

async function main() {
  if (!process.env.MONGO_URI) {
    throw new Error("MONGO_URI is not configured.");
  }

  if (!process.argv.includes("--database=loqum_demo")) {
    throw new Error(
      "This preparation script requires --database=loqum_demo."
    );
  }

  await mongoose.connect(process.env.MONGO_URI, {
    autoIndex: false,
    autoCreate: false,
    serverSelectionTimeoutMS: 10000,
  });

  const db = mongoose.connection.db;

  if (db.databaseName !== "loqum_demo") {
    throw new Error(
      "Connected database is not loqum_demo. No migration performed."
    );
  }

  const profiles = db.collection("employerprofiles");
  const indexes = await profiles.indexes();

  const legacy = indexes.find(
    (index) => index.name === "user_1"
  );

  const replacement = indexes.find(
    (index) => index.name === NAME
  );

  if (
    !sameKey(legacy, { user: 1 }) ||
    legacy.unique !== true ||
    legacy.sparse === true ||
    legacy.partialFilterExpression
  ) {
    throw new Error(
      "Unexpected legacy ownership index. No migration performed."
    );
  }

  const cac = indexes.find(
    (index) => index.name === "unique_open_cac_registration_scoped"
  );

  if (
    !sameKey(cac, {
      countryCode: 1,
      cacRegistrationNumber: 1,
      cacSandboxOwner: 1,
    }) ||
    cac.unique !== true ||
    cac.sparse === true ||
    !openFilter(cac)
  ) {
    throw new Error(
      "Unexpected sandbox CAC index. No migration performed."
    );
  }

  if (replacement && !validReplacement(replacement)) {
    throw new Error(
      "Replacement index exists with unexpected options."
    );
  }

  const invalid = await profiles.countDocuments({
    $or: [
      {
        accountStatus: {
          $nin: [...OPEN, "closed"],
        },
      },
      {
        $nor: [
          { user: { $type: "objectId" } },
        ],
      },
    ],
  });

  const duplicates = await profiles.aggregate([
    { $match: FILTER },
    {
      $group: {
        _id: "$user",
        count: { $sum: 1 },
      },
    },
    { $match: { count: { $gt: 1 } } },
    { $limit: 1 },
  ]).toArray();

  if (invalid || duplicates.length) {
    throw new Error(
      "Ownership records require reconciliation before migration."
    );
  }

  console.log("Database: " + db.databaseName);
  console.log("Legacy ownership index: verified");
  console.log("Scoped CAC uniqueness: verified");

  if (!replacement && apply) {
    await profiles.createIndex(
      { user: 1 },
      {
        name: NAME,
        unique: true,
        partialFilterExpression: FILTER,
      }
    );

    const confirmed = (await profiles.indexes()).find(
      (index) => index.name === NAME
    );

    if (!validReplacement(confirmed)) {
      throw new Error(
        "Unable to verify the replacement ownership index."
      );
    }

    console.log("Prepared and verified: " + NAME);
  } else {
    console.log(
      replacement
        ? "Replacement already verified."
        : "Replacement can be prepared."
    );
  }

  console.log("Legacy user_1 index retained.");
  console.log("No business records modified.");

  console.log(
    apply
      ? "Preparation completed."
      : "Read-only check completed."
  );
}

main()
  .catch((error) => {
    console.error("Preparation failed:", error.message);
    process.exitCode = 1;
  })
  .finally(async () => {
    await mongoose.disconnect();
  });
