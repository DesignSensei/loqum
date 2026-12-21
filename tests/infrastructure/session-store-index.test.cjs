// tests/infrastructure/session-store-index.test.cjs

const test = require("node:test");
const assert = require("node:assert/strict");

const {
  parseArgs,
  prepareSessionStore,
} = require("../../scripts/infrastructure/prepare-session-store.cjs");

const ttl = {
  name: "expires_1",
  key: { expires: 1 },
  expireAfterSeconds: 0,
};

const id = {
  name: "_id_",
  key: { _id: 1 },
};

const check = {
  database: "loqum_demo",
  prepare: false,
};

const prepare = {
  ...check,
  prepare: true,
};

function fixture(
  indexes,
  {
    missing = false,
    failure,
    noCreate = false,
  } = {}
) {
  let reads = 0;
  let writes = 0;
  let exists = !missing;

  const db = {
    databaseName: "loqum_demo",

    collection(name) {
      assert.equal(name, "sessions");

      return {
        async indexes() {
          reads++;

          if (failure) throw failure;

          if (!exists) {
            throw Object.assign(
              new Error("missing"),
              { code: 26 }
            );
          }

          return indexes;
        },

        async createIndex(key, options) {
          writes++;

          assert.deepEqual(key, {
            expires: 1,
          });

          assert.deepEqual(options, {
            name: "expires_1",
            expireAfterSeconds: 0,
          });

          exists = true;

          if (!noCreate) indexes.push(ttl);
        },
      };
    },
  };

  return {
    db,
    reads: () => reads,
    writes: () => writes,
  };
}

test("requires exactly one explicit database and mode", () => {
  assert.deepEqual(
    parseArgs(["--database=loqum_demo", "--check"]),
    check
  );

  assert.deepEqual(
    parseArgs(["--prepare", "--database=loqum_demo"]),
    prepare
  );

  for (const args of [
    [],
    ["--check"],
    ["--database=admin", "--prepare"],
    ["--database=loqum_demo", "--check", "--prepare"],
    ["--database=", "--check"],
  ]) {
    assert.throws(() => parseArgs(args));
  }
});

test("existing TTL index is verified without writing in either mode", async () => {
  const f = fixture([
    id,
    { ...ttl, background: true },
  ]);

  assert.equal(
    await prepareSessionStore(f.db, check),
    "verified"
  );

  assert.equal(
    await prepareSessionStore(f.db, prepare),
    "verified"
  );

  assert.equal(f.writes(), 0);
});

test("wrong database is rejected before reading or writing", async () => {
  const f = fixture([id]);

  await assert.rejects(
    prepareSessionStore(f.db, {
      ...prepare,
      database: "loqum",
    }),
    /does not match/
  );

  assert.equal(f.reads(), 0);
  assert.equal(f.writes(), 0);
});

test("check fails without writes if TTL or collection is missing", async () => {
  for (const f of [
    fixture([id]),
    fixture([], { missing: true }),
  ]) {
    await assert.rejects(
      prepareSessionStore(f.db, check),
      /index missing/
    );

    assert.equal(f.writes(), 0);
  }
});

test("prepare creates only the missing index and verifies it; repeat is read-only", async () => {
  for (const f of [
    fixture([id]),
    fixture([], { missing: true }),
  ]) {
    assert.equal(
      await prepareSessionStore(f.db, prepare),
      "created_and_verified"
    );

    assert.equal(f.reads(), 2);

    assert.equal(
      await prepareSessionStore(f.db, prepare),
      "verified"
    );

    assert.equal(f.writes(), 1);
  }
});

test("conflicting key, name, TTL or partial index is never changed", async () => {
  for (const index of [
    {
      name: "expires_1",
      key: { other: 1 },
    },
    {
      name: "expires_1",
      key: { expires: 1 },
    },
    {
      ...ttl,
      expireAfterSeconds: 60,
    },
    {
      ...ttl,
      partialFilterExpression: {
        active: true,
      },
    },
    {
      ...ttl,
      unique: true,
    },
    {
      ...ttl,
      key: { expires: -1 },
    },
  ]) {
    const f = fixture([id, index]);

    await assert.rejects(
      prepareSessionStore(f.db, prepare),
      /Conflicting/
    );

    assert.equal(f.writes(), 0);
  }
});

test("permission and connectivity errors are not treated as missing collections", async () => {
  const error = Object.assign(
    new Error("permission denied"),
    { code: 13 }
  );

  const f = fixture([], {
    failure: error,
  });

  await assert.rejects(
    prepareSessionStore(f.db, prepare),
    /permission denied/
  );

  assert.equal(f.writes(), 0);
});

test("prepare fails if post-creation verification fails", async () => {
  const f = fixture([id], {
    noCreate: true,
  });

  await assert.rejects(
    prepareSessionStore(f.db, prepare),
    /could not be verified/
  );

  assert.equal(f.writes(), 1);
});
