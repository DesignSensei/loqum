// scripts/bootstrap/bootstrapSuperAdmin.js

require("dotenv").config();

const mongoose = require("mongoose");

const AdminAccessService = require("../../services/adminAccessService");
const AdminAccessEvent = require("../../models/AdminAccessEvent");

async function main() {
  const args = process.argv.slice(2);

  const apply = args.includes("--apply");

  const values = args.filter((arg) => arg !== "--apply");

  if (values.length !== 1 || values[0].startsWith("-")) {
    throw new Error("Usage: node scripts/bootstrap/bootstrapSuperAdmin.js <existing-admin-email> [--apply]");
  }

  if (!process.env.MONGO_URI) {
    throw new Error("MONGO_URI is not configured.");
  }

  await mongoose.connect(process.env.MONGO_URI);

  console.log("Database:", mongoose.connection.name);

  if (apply) {
    // Ensure the audit collection exists before using transactions.
    await AdminAccessEvent.createCollection().catch((error) => {
      if (error.code !== 48) {
        throw error;
      }
    });
  }

  const result = await AdminAccessService.bootstrap(values[0], {
    apply,
  });

  console.log(
    apply ? "Super Admin bootstrap complete:" : "Eligible administrator (dry run):",
    result.email,
    result.id
  );

  if (apply) {
    console.log("Sign out and sign in again. The old administrator session has been invalidated.");
  } else {
    console.log("No changes made. Verify this database and email before running with --apply.");
  }
}

main()
  .catch((error) => {
    // Never print connection strings, tokens or unfiltered provider errors.
    console.error(
      error.statusCode
        ? error.message
        : "Bootstrap failed. Check configuration, database connectivity and transaction support."
    );

    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
