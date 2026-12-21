// tests/infrastructure/model-infrastructure.test.cjs

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const {
  parseArgs,
  prepareInfrastructure,
  inspect,
} = require("../../scripts/infrastructure/prepare-model-infrastructure.cjs");

const id = {
  name: "_id_",
  key: { _id: 1 },
  v: 2,
};

const owner = {
  name: "open_owner",
  unique: true,
  partialFilterExpression: {
    status: {
      $in: ["active", "closing"],
    },
  },
};

const ttl = {
  name: "expires_1",
  expireAfterSeconds: 0,
};

const text = {
  name: "search",
  weights: {
    title: 5,
    description: 1,
  },
};

const check = {
  database: "loqum_demo",
  prepare: false,
};

const prepare = {
  ...check,
  prepare: true,
};

const definitions = new Map([
  ["employers", [[{ user: 1 }, owner]]],

  ["sessions", [[{ expires: 1 }, ttl]]],

  [
    "jobs",
    [
      [
        {
          title: "text",
          description: "text",
        },
        text,
      ],
    ],
  ],

  ["scheduler_leases", []],
]);

const quiet = () => {};

// ───────────────────── FIXTURES ─────────────────────

function fixture() {
  const stores = new Map([
    [
      "employers",
      [
        id,
        {
          key: { user: 1 },
          ...owner,
        },
      ],
    ],

    [
      "sessions",
      [
        id,
        {
          key: { expires: 1 },
          ...ttl,
          background: true,
        },
      ],
    ],

    [
      "jobs",
      [
        id,
        {
          key: {
            _fts: "text",
            _ftsx: 1,
          },

          ...text,

          default_language: "english",
          language_override: "language",
          textIndexVersion: 3,
        },
      ],
    ],

    ["scheduler_leases", [id]],
  ]);

  const writes = [];

  const db = {
    databaseName: "loqum_demo",

    listCollections: () => ({
      toArray: async () =>
        [...stores.keys()].map((name) => ({
          name,
          type: "collection",
          options: {},
        })),
    }),

    collection: (name) => ({
      indexes: async () => stores.get(name),

      createIndex: async (key, options) => {
        writes.push([name, options.name]);

        stores.get(name).push({
          key,
          ...options,
        });
      },
    }),

    createCollection: async (name) => {
      writes.push([name]);

      stores.set(name, [id]);
    },
  };

  return {
    db,
    stores,
    writes,
  };
}

const run = (f, opts = check, defs = definitions) => prepareInfrastructure(f.db, defs, opts, quiet);

// ───────────────────── TEST CASES ─────────────────────

test("explicit database, mode, and quiescence confirmation", () => {
  assert.deepEqual(parseArgs(["--database=loqum_demo", "--check"]), check);

  assert.deepEqual(
    parseArgs(["--database=loqum_demo", "--prepare", "--confirm-quiesced"]),
    prepare
  );

  for (const args of [
    [],

    ["--database=admin", "--check"],

    ["--database=loqum_demo", "--prepare"],

    ["--database=loqum_demo", "--check", "--prepare"],
  ]) {
    assert.throws(() => parseArgs(args));
  }
});

test("correct partial, TTL, text and _id indexes verify without writes", async () => {
  const f = fixture();

  assert.equal((await run(f)).verified, 3);

  await run(f, prepare);

  assert.equal(f.writes.length, 0);
});

test("wrong database and read-only missing collection never write", async () => {
  const f = fixture();

  f.stores.delete("sessions");

  await assert.rejects(
    run(f, {
      ...prepare,
      database: "loqum",
    }),
    /explicit target/
  );

  await assert.rejects(run(f), /Missing infrastructure/);

  assert.equal(f.writes.length, 0);
});

test("prepare creates only missing collection and index; repeat is idempotent", async () => {
  const f = fixture();

  f.stores.delete("sessions");

  await run(f, prepare);
  await run(f, prepare);

  assert.deepEqual(f.writes, [["sessions"], ["sessions", "expires_1"]]);
});

test("wrong uniqueness, partial filter, TTL or text weights block all writes", async () => {
  for (const [name, field, value] of [
    ["employers", "unique", false],

    ["employers", "partialFilterExpression", {}],

    ["sessions", "expireAfterSeconds", 60],

    [
      "jobs",
      "weights",
      {
        title: 1,
        description: 1,
      },
    ],
  ]) {
    const f = fixture();

    f.stores.delete("scheduler_leases");

    f.stores.get(name)[1] = {
      ...f.stores.get(name)[1],
      [field]: value,
    };

    await assert.rejects(run(f, prepare), /conflicts/);

    assert.equal(f.writes.length, 0);
  }
});

test("unknown same-key and undeclared unique/TTL indexes block; nonunique extras preserved", async () => {
  const f = fixture();

  f.stores.get("employers").push({
    key: { status: 1 },
    name: "legacy_status",
  });

  assert.deepEqual((await run(f, prepare)).extras, ["employers.legacy_status"]);

  assert.equal(f.writes.length, 0);

  f.stores.get("employers").push({
    key: { email: 1 },
    name: "legacy_unique",
    unique: true,
  });

  await assert.rejects(run(f, prepare), /conflicts/);

  f.stores.get("employers").pop();

  f.stores.set("sessions", [
    id,

    {
      key: { expires: 1 },
      name: "legacy_expires",
    },
  ]);

  await assert.rejects(run(f, prepare), /conflicts/);

  assert.equal(f.writes.length, 0);
});

test("declared same-key partial indexes with distinct names remain separate", async () => {
  const f = fixture();

  const defs = new Map(definitions);

  defs.set("employers", [
    ...defs.get("employers"),

    [
      { user: 1 },

      {
        name: "pending_owner",
        unique: true,

        partialFilterExpression: {
          status: "pending",
        },
      },
    ],
  ]);

  assert.equal((await inspect(f.db, defs)).indexes.length, 1);

  await run(f, prepare, defs);

  assert.deepEqual(f.writes, [["employers", "pending_owner"]]);
});

test("unaccounted collections and missing _id indexes prevent preparation", async () => {
  const f = fixture();

  f.stores.set("unknown", [id]);

  f.stores.set("scheduler_leases", []);

  await assert.rejects(run(f, prepare), /conflicts/);

  assert.equal(f.writes.length, 0);
});

test("read error is never interpreted as missing metadata", async () => {
  const f = fixture();

  f.db.listCollections = () => ({
    toArray: async () => {
      throw Error("denied");
    },
  });

  await assert.rejects(run(f, prepare), /denied/);

  assert.equal(f.writes.length, 0);
});

test("configuration enables explicit management only with exact opt-in", async () => {
  const src = fs.readFileSync(path.resolve(__dirname, "../../config/db.js"), "utf8");

  for (const enabled of [true, false]) {
    const calls = [];

    const module = {
      exports: {},
    };

    vm.runInNewContext(src, {
      module,

      process: {
        env: {
          MONGO_URI: "test",

          LOQUM_MANAGED_MODEL_INDEXES: enabled ? "true" : "false",
        },
      },

      require(name) {
        return name === "mongoose"
          ? {
              set: (...a) => calls.push(a),

              connect: async (...a) => calls.push(a),
            }
          : {
              info() {},
            };
      },
    });

    await module.exports();

    assert.equal(calls.length, enabled ? 3 : 1);

    if (enabled) {
      assert.deepEqual(calls[0], ["autoIndex", false]);

      assert.deepEqual(calls[1], ["autoCreate", false]);

      assert.equal(calls[2][1].autoIndex, false);

      assert.equal(calls[2][1].autoCreate, false);
    } else {
      assert.deepEqual(calls[0], ["test"]);
    }
  }
});

test("model discovery disables automatic initialization before loading models and rejects unaccounted ones", () => {
  const code = fs.readFileSync(
    path.resolve(__dirname, "../../scripts/infrastructure/prepare-model-infrastructure.cjs"),
    "utf8"
  );

  const module = {
    exports: {},
  };

  const calls = [];

  const m = {
    connection: {},

    set: (...args) => calls.push(args),

    modelNames: () => ["Employer"],
  };

  const model = {
    modelName: "Employer",

    db: m.connection,

    collection: {
      name: "employers",
    },

    schema: {
      options: {},

      indexes: () => [[{ user: 1 }, owner]],
    },
  };

  vm.runInNewContext(code, {
    module,

    __dirname: "/fixture",

    require(name) {
      if (name === "node:fs") {
        return {
          readdirSync: () => [
            {
              name: "Employer.js",
              isFile: () => true,
            },
          ],
        };
      }

      if (name === path.join("/models", "Employer.js")) {
        assert.deepEqual(calls, [
          ["autoIndex", false],
          ["autoCreate", false],
        ]);

        return model;
      }

      return require(name);
    },
  });

  const result = module.exports.loadDefinitions(m, "/models");

  assert.equal(result.size, 5);

  assert.equal(result.get("employers").length, 1);

  calls.length = 0;

  m.modelNames = () => ["Employer", "Unexpected"];

  assert.throws(() => module.exports.loadDefinitions(m, "/models"), /Unaccounted/);
});
