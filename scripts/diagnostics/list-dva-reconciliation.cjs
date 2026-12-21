// scripts/diagnostics/list-dva-reconciliation.cjs

require("dotenv").config();

const mongoose = require("mongoose");

async function main() {
  const database = process.argv
    .find(
      arg => arg.startsWith("--database=")
    )
    ?.slice(11);

  const limit = Number(
    process.argv
      .find(arg => arg.startsWith("--limit="))
      ?.slice(8) || 50
  );

  if (
    !database ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 200
  ) {
    throw new Error(
      "Use --database=<expected database> [--limit=1..200]."
    );
  }

  if (!process.env.MONGO_URI) {
    throw new Error("MONGO_URI is required.");
  }

  await mongoose.connect(
    process.env.MONGO_URI,
    {
      autoIndex: false,
      autoCreate: false,
    }
  );

  if (mongoose.connection.name !== database) {
    throw new Error(
      "Connected database does not match --database."
    );
  }

  const db = mongoose.connection.db;

  const sections = [
    {
      label:
        "Payment and assignment events awaiting review or retry",

      collection: "providerevents",

      filter: {
        provider: "paystack",

        isVerified: true,

        status: "failed",

        eventCategory: {
          $in: [
            "employer_wallet_funding",
            "dva_assignment",
          ],
        },
      },

      projection: {
        eventCategory: 1,
        providerReference: 1,
        amount: 1,
        currency: 1,

        employer: 1,
        wallet: 1,
        dva: 1,

        failedAt: 1,
        retryCount: 1,
        nextRetryAt: 1,

        "metadata.errorCode": 1,

        "metadata.dvaFundingReviewRequired": 1,

        "metadata.dvaAssignmentReviewRequired": 1,

        "normalizedPayload.domain": 1,
      },

      sort: {
        failedAt: 1,
        _id: 1,
      },
    },

    {
      label:
        "Unresolved existing-customer assignments",

      collection: "dvas",

      filter: {
        provider: "paystack",

        status: {
          $in: [
            "pending",
            "retiring",
            "failed",
          ],
        },

        "metadata.customerReuse": {
          $type: "object",
        },
      },

      projection: {
        employer: 1,
        wallet: 1,
        status: 1,
        requestedAt: 1,

        "metadata.assignmentMode": 1,

        "metadata.assignmentSubmissionOutcome": 1,

        "metadata.customerReuseReviewRequired": 1,

        "metadata.reconciliationLastErrorCode": 1,

        "metadata.customerReuse.originDvaId": 1,
      },

      sort: {
        requestedAt: 1,
        _id: 1,
      },
    },

    {
      label:
        "Open retired-DVA financial obligations",

      collection: "financialobligations",

      filter: {
        type: "retired_dva_funding",

        provider: "paystack",

        status: "open",
      },

      projection: {
        employer: 1,
        wallet: 1,
        dva: 1,

        sourceProviderEvent: 1,

        providerReference: 1,
        providerMode: 1,

        amount: 1,
        currency: 1,
        verifiedAt: 1,
      },

      sort: {
        verifiedAt: 1,
        _id: 1,
      },
    },
  ];

  for (const section of sections) {
    const collection = db.collection(
      section.collection
    );

    const total = await collection.countDocuments(
      section.filter
    );

    const records = await collection
      .find(
        section.filter,
        {
          projection: section.projection,
        }
      )
      .sort(section.sort)
      .limit(limit)
      .toArray();

    console.log(
      "\n" +
      section.label +
      ": " +
      total +
      " (showing " +
      records.length +
      ")"
    );

    console.log(
      JSON.stringify(records, null, 2)
    );
  }

  console.log(
    "\nRead-only report. Amounts are in minor units. No funds moved."
  );
}

main()
  .catch(error => {
    console.error(
      "Reconciliation report failed:",
      error.message
    );

    process.exitCode = 1;
  })
  .finally(
    () => mongoose.disconnect()
  );
