// scripts/migrations/migrateSandboxCACIndex.js

require("dotenv").config();

const mongoose = require("mongoose");

const {
  isSandboxDatabaseConfigured,
  isSandboxOnboardingAllowed,
} = require("../../config/sandboxOnboarding");

const OLD_INDEX = "unique_open_cac_registration";
const NEW_INDEX = "unique_open_cac_registration_scoped";

const statuses = [
  "active",
  "restricted",
  "suspended",
  "closing",
];

async function migrate() {
  try {
    if (!isSandboxDatabaseConfigured()) {
      throw new Error(
        "Migration requires an authorised sandbox database configuration."
      );
    }

    await mongoose.connect(process.env.MONGO_URI, {
      autoIndex: false,
      autoCreate: false,
    });

    if (!isSandboxOnboardingAllowed("staging", "cac")) {
      throw new Error(
        "Sandbox CAC migration is not authorised."
      );
    }

    const collection =
      mongoose.connection.collection("employerprofiles");

    const indexes = await collection.indexes();

    const oldIndex = indexes.find(
      (index) => index.name === OLD_INDEX
    );

    const newIndex = indexes.find(
      (index) => index.name === NEW_INDEX
    );

    function matches(index, scoped) {
      const key = scoped
        ? {
            countryCode: 1,
            cacRegistrationNumber: 1,
            cacSandboxOwner: 1,
          }
        : {
            countryCode: 1,
            cacRegistrationNumber: 1,
          };

      const filter = index.partialFilterExpression;
      const actual = filter?.accountStatus?.$in;

      return (
        index.unique === true &&
        JSON.stringify(index.key) === JSON.stringify(key) &&
        Object.keys(filter || {}).length === 1 &&
        Object.keys(filter.accountStatus || {}).length === 1 &&
        Array.isArray(actual) &&
        actual.length === statuses.length &&
        statuses.every((status) => actual.includes(status))
      );
    }

    if (oldIndex && !matches(oldIndex, false)) {
      throw new Error("Unexpected legacy CAC index definition.");
    }

    if (newIndex && !matches(newIndex, true)) {
      throw new Error("Unexpected scoped CAC index definition.");
    }

    // Create the replacement index before removing the old index.

    if (!newIndex) {
      await collection.createIndex(
        {
          countryCode: 1,
          cacRegistrationNumber: 1,
          cacSandboxOwner: 1,
        },
        {
          name: NEW_INDEX,
          unique: true,

          partialFilterExpression: {
            accountStatus: {
              $in: statuses,
            },
          },
        }
      );
    }

    console.log("Index ensured: " + NEW_INDEX);

    if (oldIndex) {
      await collection.dropIndex(OLD_INDEX);

      console.log("Legacy index removed: " + OLD_INDEX);
    }

    console.log(
      "Sandbox CAC index migration completed. No employer documents modified."
    );
  } catch (error) {
    console.error("Migration failed:", error.message);

    process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
  }
}

void migrate();
