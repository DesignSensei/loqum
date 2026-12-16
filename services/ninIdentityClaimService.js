// services/ninIdentityClaimService.js

const mongoose = require("mongoose");
const KYCVerification = require("../models/KYCVerification");

const COLLECTION = "ninidentityclaims";

/* ───────────────────── PRODUCTION EVIDENCE ───────────────────── */

// Only committed production onboarding provenance or verified
// production NIN evidence establishes an identity reservation.
// Failed or incomplete lookups do not establish ownership.

function productionEvidenceFilter() {
  return {
    type: "nin",
    ownerType: "professional",
    providerEnvironment: "production",

    $or: [
      {
        "metadata.verificationSource": "pre_onboarding",
        "metadata.legalNameSource": "nin_registry",
        "metadata.stagingOnly": false,
      },
      {
        status: "verified",
      },
    ],
  };
}

/* ───────────────────── ERRORS ───────────────────── */

function conflict() {
  return Object.assign(
    new Error(
      "This NIN cannot be registered to another account. Please contact support."
    ),
    {
      name: "OnboardingServiceError",
      code: "ONBOARDING_NIN_ALREADY_REGISTERED",
      statusCode: 409,
    }
  );
}

/* ───────────────────── IDENTITY RESERVATION ───────────────────── */

async function reserve({ userId, valueHash, session }) {
  if (
    !session?.inTransaction() ||
    !mongoose.isValidObjectId(userId) ||
    !/^[a-f0-9]{64}$/.test(valueHash || "")
  ) {
    throw new Error("Invalid NIN ownership reservation.");
  }

  const user = new mongoose.Types.ObjectId(String(userId));

  // Protect existing production evidence, including records
  // that have not yet been backfilled into the claims collection.

  const other = await KYCVerification.exists({
    ...productionEvidenceFilter(),
    valueHash,
    user: { $ne: user },
  }).session(session);

  if (other) {
    throw conflict();
  }

  // MongoDB's built-in unique _id index prevents different
  // users from reserving the same NIN hash concurrently.
  //
  // The same user can reserve the identifier again without
  // preventing legitimate additional verification history.
  //
  // The original NIN is never stored.

  try {
    await mongoose.connection.db.collection(COLLECTION).updateOne(
      {
        _id: valueHash,
        user,
      },
      {
        $setOnInsert: {
          createdAt: new Date(),
        },
      },
      {
        upsert: true,
        session,
      }
    );
  } catch (error) {
    if (error.code === 11000) {
      throw conflict();
    }

    throw error;
  }
}

module.exports = {
  COLLECTION,
  productionEvidenceFilter,
  reserve,
};
