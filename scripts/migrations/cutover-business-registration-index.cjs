// scripts/migrations/cutover-business-registration-index.cjs

require("dotenv").config();

const mongoose = require("mongoose");
const assert = require("node:assert/strict");

const OPEN = [
  "active",
  "restricted",
  "suspended",
  "closing",
];

const ALL = [...OPEN, "closed"];

const partial = {
  accountStatus: {
    $in: OPEN,
  },
};

const legacyName = "user_1";

const replacementName =
  "unique_open_employer_owner";

// ───────────────────── INDEX VALIDATION ─────────────────────

function canonical(value) {
  if (Array.isArray(value)) {
    return value.map(canonical);
  }

  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map(key => [
          key,
          canonical(value[key]),
        ])
    );
  }

  return value;
}

function sameKey(a, b) {
  return (
    JSON.stringify(Object.entries(a)) ===
    JSON.stringify(Object.entries(b))
  );
}

function samePartial(a, b) {
  return (
    JSON.stringify(canonical(a ?? null)) ===
    JSON.stringify(canonical(b ?? null))
  );
}

function requireUnique(
  indexes,
  key,
  filter = null,
  name = null
) {
  const index = indexes.find(item =>
    (!name || item.name === name) &&
    sameKey(item.key, key) &&
    samePartial(
      item.partialFilterExpression,
      filter
    )
  );

  assert.ok(
    index &&
      index.unique === true &&
      !index.sparse &&
      !index.hidden &&
      index.expireAfterSeconds == null &&
      (
        !index.collation ||
        index.collation.locale === "simple"
      ),

    "Missing or unexpected unique index: " +
      (name || JSON.stringify(key))
  );

  return index;
}

async function indexes(db, name) {
  return db
    .collection(name)
    .listIndexes()
    .toArray();
}

// ───────────────────── DATA INTEGRITY VALIDATION ─────────────────────

async function assertNoRows(
  collection,
  filter,
  label
) {
  const count =
    await collection.countDocuments(filter);

  console.log(label + ": " + count);

  assert.equal(
    count,
    0,
    label + " must be zero before cutover."
  );
}

async function assertNoAggregationRows(
  collection,
  pipeline,
  label
) {
  const rows = await collection
    .aggregate([
      ...pipeline,
      { $limit: 1 },
    ])
    .toArray();

  assert.equal(
    rows.length,
    0,
    label + " detected; reconcile before cutover."
  );

  console.log(label + ": none");
}

async function verifyData(db) {
  const profiles =
    db.collection("employerprofiles");

  const members =
    db.collection("employermembers");

  // Validate the status and owner fields on which
  // the replacement partial index depends.

  await assertNoRows(
    profiles,

    {
      $expr: {
        $or: [
          {
            $ne: [
              { $type: "$user" },
              "objectId",
            ],
          },
          {
            $ne: [
              { $type: "$accountStatus" },
              "string",
            ],
          },
          {
            $not: [
              {
                $in: [
                  "$accountStatus",
                  ALL,
                ],
              },
            ],
          },
        ],
      },
    },

    "Malformed business ownership/status records"
  );

  // Historical businesses require documented closure.

  await assertNoRows(
    profiles,

    {
      accountStatus: "closed",

      $expr: {
        $ne: [
          { $type: "$closedAt" },
          "date",
        ],
      },
    },

    "Closed profiles without closure timestamp"
  );

  // Ensure that no user owns multiple open businesses.

  await assertNoAggregationRows(
    profiles,

    [
      {
        $match: {
          accountStatus: {
            $in: OPEN,
          },
        },
      },
      {
        $group: {
          _id: "$user",
          count: {
            $sum: 1,
          },
        },
      },
      {
        $match: {
          count: {
            $gt: 1,
          },
        },
      },
    ],

    "Duplicate open business owners"
  );

  // Membership flags and historical removal records
  // must be internally consistent.

  await assertNoRows(
    members,

    {
      $expr: {
        $or: [
          {
            $ne: [
              { $type: "$user" },
              "objectId",
            ],
          },
          {
            $ne: [
              { $type: "$business" },
              "objectId",
            ],
          },
          {
            $ne: [
              { $type: "$isCurrent" },
              "bool",
            ],
          },
          {
            $not: [
              {
                $in: [
                  "$accountStatus",
                  [
                    "active",
                    "restricted",
                    "suspended",
                    "removed",
                  ],
                ],
              },
            ],
          },
          {
            $ne: [
              "$isCurrent",
              {
                $ne: [
                  "$accountStatus",
                  "removed",
                ],
              },
            ],
          },
          {
            $and: [
              {
                $eq: [
                  "$accountStatus",
                  "removed",
                ],
              },
              {
                $ne: [
                  { $type: "$removedAt" },
                  "date",
                ],
              },
            ],
          },
        ],
      },
    },

    "Inconsistent membership records"
  );

  await assertNoAggregationRows(
    members,

    [
      {
        $match: {
          isCurrent: true,
        },
      },
      {
        $group: {
          _id: "$user",
          count: {
            $sum: 1,
          },
        },
      },
      {
        $match: {
          count: {
            $gt: 1,
          },
        },
      },
    ],

    "Duplicate current memberships"
  );

  // Current memberships must reference an open business.

  await assertNoAggregationRows(
    members,

    [
      {
        $match: {
          isCurrent: true,
        },
      },
      {
        $lookup: {
          from: "employerprofiles",
          localField: "business",
          foreignField: "_id",
          as: "target",
        },
      },
      {
        $match: {
          "target.accountStatus": {
            $nin: OPEN,
          },
        },
      },
    ],

    "Current memberships without an open business"
  );

  // A user must not own an open business while holding
  // current membership in another business.

  await assertNoAggregationRows(
    profiles,

    [
      {
        $match: {
          accountStatus: {
            $in: OPEN,
          },
        },
      },
      {
        $lookup: {
          from: "employermembers",
          localField: "user",
          foreignField: "user",
          as: "memberships",
        },
      },
      {
        $unwind: "$memberships",
      },
      {
        $match: {
          "memberships.isCurrent": true,

          $expr: {
            $ne: [
              "$memberships.business",
              "$_id",
            ],
          },
        },
      },
    ],

    "Owners with current membership in a different business"
  );
}

// ───────────────────── MIGRATION EXECUTION ─────────────────────

async function main() {
  const args = process.argv.slice(2);

  const dbArgs = args.filter(
    arg => arg.startsWith("--database=")
  );

  const database =
    dbArgs[0]?.slice(11);

  const cutover =
    args.includes("--cutover");

  const check =
    args.includes("--check");

  const allowed = new Set([
    "--check",
    "--cutover",
    "--confirm-quiesced",
  ]);

  assert.ok(
    database &&
      dbArgs.length === 1 &&
      check !== cutover &&
      args.every(
        arg =>
          allowed.has(arg) ||
          arg.startsWith("--database=")
      ),

    "Use --database=<expected database> --check OR --cutover --confirm-quiesced."
  );

  assert.ok(
    !cutover ||
      args.includes("--confirm-quiesced"),

    "Stop ALL app instances/workers accessing this database before cutover."
  );

  assert.ok(
    process.env.MONGO_URI,
    "MONGO_URI is required."
  );

  // Prevent automatic index creation during migration.

  mongoose.set("autoIndex", false);
  mongoose.set("autoCreate", false);

  await mongoose.connect(
    process.env.MONGO_URI,

    {
      autoIndex: false,
      autoCreate: false,
    }
  );

  assert.equal(
    mongoose.connection.name,
    database,
    "Unexpected connected database."
  );

  const db = mongoose.connection.db;

  console.log("Database: " + database);

  // ───────────────────── SCHEMA VALIDATION ─────────────────────

  const EmployerProfile =
    require("../../models/EmployerProfile");

  const Registration =
    require("../../services/businessRegistrationService");

  assert.equal(
    Registration.isRepeatRegistrationEnabled(),
    false,

    "Repeat registration must remain disabled during migration."
  );

  const declared =
    EmployerProfile.schema.indexes().map(
      ([key, opts]) => ({
        ...opts,
        key,
      })
    );

  requireUnique(
    declared,
    { user: 1 },
    partial,
    replacementName
  );

  assert.ok(
    !declared.some(
      i =>
        sameKey(i.key, { user: 1 }) &&
        i.unique &&
        !i.partialFilterExpression
    ),

    "Legacy schema uniqueness still declared."
  );

  // Validate the appropriate CAC constraint for the
  // application's configured environment.

  const cac = declared.find(
    i =>
      [
        "unique_open_cac_registration",
        "unique_open_cac_registration_scoped",
      ].includes(i.name)
  );

  assert.ok(
    cac &&
      cac.unique &&
      samePartial(
        cac.partialFilterExpression,
        partial
      ),

    "Expected open CAC constraint not declared."
  );

  const expectedCACKey =
    cac.name ===
      "unique_open_cac_registration_scoped"

      ? {
          countryCode: 1,
          cacRegistrationNumber: 1,
          cacSandboxOwner: 1,
        }

      : {
          countryCode: 1,
          cacRegistrationNumber: 1,
        };

  assert.ok(
    sameKey(cac.key, expectedCACKey),

    "Unexpected CAC index key."
  );

  // ───────────────────── DATABASE INDEX VALIDATION ─────────────────────

  const collections = [
    "employerprofiles",
    "employermembers",
    "wallets",
    "dvas",
    "providerevents",
    "transactions",
  ];

  // Preserve every index in the inspected collections,
  // not just the unique indexes.

  const before = {};

  for (const name of collections) {
    before[name] =
      await indexes(db, name);
  }

  const owners =
    before.employerprofiles;

  requireUnique(
    owners,
    { user: 1 },
    partial,
    replacementName
  );

  requireUnique(
    owners,
    expectedCACKey,
    partial,
    cac.name
  );

  const legacy = owners.find(
    i => i.name === legacyName
  );

  if (legacy) {
    requireUnique(
      owners,
      { user: 1 },
      null,
      legacyName
    );
  }

  assert.ok(
    !owners.some(
      i =>
        i.name !== legacyName &&
        sameKey(i.key, { user: 1 }) &&
        i.unique &&
        !i.partialFilterExpression
    ),

    "Unexpected lifetime ownership constraint."
  );

  console.log(
    "Replacement ownership index and CAC index verified."
  );

  // Current employer membership.

  requireUnique(
    before.employermembers,
    { user: 1 },
    { isCurrent: true }
  );

  // Independent employer wallet ownership.

  requireUnique(
    before.wallets,

    {
      employer: 1,
      countryCode: 1,
      currency: 1,
    },

    {
      ownerType: "employer",

      employer: {
        $type: "objectId",
      },
    }
  );

  // One DVA per wallet, provider, country and currency.

  requireUnique(
    before.dvas,

    {
      wallet: 1,
      provider: 1,
      countryCode: 1,
      currency: 1,
    }
  );

  // Permanent historical dedicated account identity.

  requireUnique(
    before.dvas,

    {
      provider: 1,
      paystackDedicatedAccountId: 1,
    },

    {
      paystackDedicatedAccountId: {
        $type: "number",
      },
    }
  );

  // Permanent historical bank account identity.

  requireUnique(
    before.dvas,

    {
      provider: 1,
      bankId: 1,
      accountNumber: 1,
    },

    {
      bankId: {
        $type: "number",
      },

      accountNumber: {
        $type: "string",
      },
    }
  );

  requireUnique(
    before.dvas,

    {
      provider: 1,
      providerSlug: 1,
      accountNumber: 1,
    },

    {
      providerSlug: {
        $type: "string",
      },

      accountNumber: {
        $type: "string",
      },
    }
  );

  // Provider event and payment deduplication.

  requireUnique(
    before.providerevents,

    {
      eventKey: 1,
    }
  );

  requireUnique(
    before.transactions,

    {
      paystackReference: 1,
    },

    {
      paystackReference: {
        $type: "string",
      },
    }
  );

  requireUnique(
    before.transactions,

    {
      idempotencyKey: 1,
    },

    {
      idempotencyKey: {
        $type: "string",
      },
    }
  );

  console.log(
    "Membership, wallet, DVA and payment idempotency indexes verified."
  );

  await verifyData(db);

  // ───────────────────── READ-ONLY MODE ─────────────────────

  if (check) {
    console.log(
      legacy

        ? "Read-only check passed. Legacy user_1 still exists."

        : "Read-only check passed. Legacy user_1 already absent."
    );

    return;
  }

  // ───────────────────── EXPLICIT INDEX REMOVAL ─────────────────────

  if (legacy) {
    // Only this exact index in this exact
    // collection may be removed.

    await db
      .collection("employerprofiles")
      .dropIndex(legacyName);

    console.log(
      "Dropped employerprofiles.user_1."
    );
  } else {
    console.log(
      "Legacy index already absent; verifying completed cutover."
    );
  }

  // ───────────────────── POST-CUTOVER VALIDATION ─────────────────────

  for (const name of collections) {
    const expected = before[name].filter(
      i =>
        !(
          name === "employerprofiles" &&
          i.name === legacyName
        )
    );

    const actual =
      await indexes(db, name);

    const sorted = list =>
      list.slice().sort(
        (a, b) =>
          a.name.localeCompare(b.name)
      );

    assert.deepEqual(
      canonical(sorted(actual)),
      canonical(sorted(expected)),

      "Unexpected post-cutover index change in " +
        name +
        "."
    );
  }

  await verifyData(db);

  console.log(
    "Cutover verified. All other inspected indexes retained."
  );

  console.log(
    "No business or financial documents modified. Repeat registration remains disabled."
  );
}

main()
  .catch(error => {
    console.error(
      "Cutover failed:",
      error.message
    );

    console.error(
      "Keep application instances stopped. Re-run --check to establish actual index state."
    );

    process.exitCode = 1;
  })
  .finally(
    () => mongoose.disconnect()
  );
