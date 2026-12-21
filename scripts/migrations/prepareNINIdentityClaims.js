// scripts/migrations/prepareNINIdentityClaims.js

require("dotenv").config();

const mongoose = require("mongoose");
const KYCVerification = require("../../models/KYCVerification");

const {
  COLLECTION,
  productionEvidenceFilter,
} = require("../../services/ninIdentityClaimService");

async function prepare() {
  try {
    if (!process.env.MONGO_URI) {
      throw new Error("MONGO_URI is required.");
    }

    await mongoose.connect(process.env.MONGO_URI, {
      autoIndex: false,
      autoCreate: false,
    });

    const db = mongoose.connection.db;
    const claims = db.collection(COLLECTION);
    const owners = new Map();

    /* ───────────────────── AUDIT EXISTING EVIDENCE ───────────────────── */

    // Audit before making any writes.
    // Never print original NINs or identity hashes.

    for await (const record of KYCVerification.collection.find(
      productionEvidenceFilter(),
      {
        projection: {
          user: 1,
          valueHash: 1,
        },
      }
    )) {
      if (
        !/^[a-f0-9]{64}$/.test(record.valueHash || "") ||
        !mongoose.isValidObjectId(record.user)
      ) {
        throw new Error(
          "Production NIN evidence requires controlled review."
        );
      }

      const prior = owners.get(record.valueHash);

      if (
        prior &&
        String(prior) !== String(record.user)
      ) {
        throw new Error(
          "Conflicting production NIN owners found. Resolve manually before proceeding."
        );
      }

      owners.set(record.valueHash, record.user);
    }

    /* ───────────────────── CHECK EXISTING CLAIMS ───────────────────── */

    for (const [hash, user] of owners) {
      const existing = await claims.findOne({
        _id: hash,
      });

      if (
        existing &&
        String(existing.user) !== String(user)
      ) {
        throw new Error(
          "Existing NIN reservation conflicts with production evidence."
        );
      }
    }

    console.log(
      "Production NIN ownership audit passed. Identifiers: " +
        owners.size
    );

    if (process.argv.includes("--check")) {
      return;
    }

    /* ───────────────────── CREATE CLAIMS COLLECTION ───────────────────── */

    if (
      !(await db.listCollections(
        { name: COLLECTION },
        { nameOnly: true }
      ).hasNext())
    ) {
      await db.createCollection(COLLECTION);
    }

    /* ───────────────────── BACKFILL OWNERSHIP ───────────────────── */

    for (const [hash, user] of owners) {
      await claims.updateOne(
        {
          _id: hash,
          user,
        },
        {
          $setOnInsert: {
            createdAt: new Date(),
          },
        },
        {
          upsert: true,
        }
      );
    }

    console.log(
      "Production NIN ownership reservations prepared. KYC history unchanged."
    );
  } catch (error) {
    // Database errors may contain sensitive identity hashes.

    console.error(
      "NIN ownership preparation failed.",
      error.code || error.name
    );

    if (!error.code && error.name === "Error") {
      console.error(error.message);
    }

    process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
  }
}

void prepare();
