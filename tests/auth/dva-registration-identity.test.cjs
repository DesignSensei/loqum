// tests/auth/dva-registration-identity.test.cjs

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const userId = "507f1f77bcf86cd799439011";
const first = "507f1f77bcf86cd799439012";
const second = "507f1f77bcf86cd799439013";

const email = "owner@example.org";

function load({
  mode = "test",
  sandbox = true,
  db = "loqum_demo",
  responses = [],
  customerLookup,
} = {}) {
  const queries = [];
  const session = {};

  const deps = {
    crypto: require("node:crypto"),

    mongoose: {
      connection: {
        name: db,
        host: "localhost",
      },
    },

    "../models/DVA": {
      exists(filter) {
        return {
          session(value) {
            queries.push({
              filter,
              session: value,
            });

            return Promise.resolve(
              responses.shift() || null
            );
          },
        };
      },
    },

    "../models/KYCVerification": {},
    "../models/EmployerProfile": {},
    "../models/User": {},
    "../models/Wallet": {},

    "../config/sandboxOnboarding": {
      isSandboxDatabaseConfigured: () => sandbox,
      isSandboxOnboardingAllowed: () => sandbox,
    },

    "./paystackService": {
      isTestMode: () => mode === "test",

      getMode: () => mode,

      normalizeEmail: (value) =>
        String(value).toLowerCase(),

      fetchPaystackCustomer: customerLookup,
    },

    "./walletService": {},

    "../utils/logger": {},

    "./helpers/serviceErrorHelper": {
      createServiceError: (options) =>
        Object.assign(
          new Error(options.message),
          options
        ),
    },
  };

  const module = { exports: {} };

  const file = path.join(
    __dirname,
    "../../services/dvaService.js"
  );

  vm.runInNewContext(
    fs.readFileSync(file, "utf8"),
    {
      module,

      process: {
        env: {
          APP_ENV: "demo",
        },
      },

      require(name) {
        if (!(name in deps)) {
          throw new Error(
            "Unexpected dependency: " + name
          );
        }

        return deps[name];
      },
    },
    { filename: file }
  );

  return {
    service: module.exports,
    queries,
    session,
  };
}

function choose(service, options = {}) {
  return service.chooseAssignmentIdentity({
    loginEmail: email,
    employerProfileId: second,
    hasHistory: true,
    ...options,
  });
}

test(
  "initial provisioning uses the actual account email",
  () => {
    for (const mode of ["test", "live"]) {
      const { service } = load({ mode });

      assert.equal(
        choose(service, {
          hasHistory: false,
        }).email,
        email
      );
    }
  }
);

test(
  "repeat payment identity selection is identical in test and live",
  () => {
    for (const options of [
      { mode: "test", sandbox: true },
      { mode: "test", sandbox: false },
      { mode: "live", sandbox: false },
      { mode: "live", sandbox: true },
    ]) {
      const { service } = load(options);

      const result = choose(service);

      assert.equal(result.email, email);

      assert.equal(
        result.kind,
        "legacy_login_email"
      );
    }
  }
);

test(
  "prepared real payment identities survive personal email changes",
  () => {
    const existing = {
      metadata: {
        assignmentEmail: email,
        assignmentIdentityKind: "legacy_login_email",
      },
    };

    for (const mode of ["test", "live"]) {
      const { service } = load({ mode });

      assert.equal(
        choose(service, {
          existing,
          loginEmail: "changed@example.org",
        }).email,
        email
      );
    }
  }
);

test(
  "previously prepared synthetic identities cannot be resubmitted",
  () => {
    for (const mode of ["test", "live"]) {
      const { service } = load({ mode });

      const existing = {
        metadata: {
          assignmentEmail:
            "loqum-dva-" + first + "@example.com",

          assignmentIdentityKind: "sandbox_business",
        },
      };

      assert.throws(
        () => choose(service, { existing }),
        {
          code:
            "DVA_ASSIGNMENT_LEGACY_IDENTITY_REVIEW_REQUIRED",
        }
      );
    }
  }
);

test(
  "unresolved prior DVA blocks preparation even after email change",
  async () => {
    const {
      service,
      queries,
      session,
    } = load({
      responses: [{ _id: first }],
    });

    await assert.rejects(
      service.assertHistoricalIdentityRetired(
        email,
        second,
        session,
        userId
      ),
      {
        code: "DVA_ASSIGNMENT_HISTORICAL_IDENTITY_CONFLICT",
      }
    );

    assert.equal(
      queries[0].session,
      session
    );

    assert.equal(
      queries[0].filter.$and[0].employer.$ne,
      second
    );

    assert.ok(
      queries[0].filter.$and[0].$or.some(
        (item) => item.ownerUser === userId
      )
    );
  }
);

test(
  "verified retired history is detected without changing the old record",
  async () => {
    const {
      service,
      queries,
      session,
    } = load({
      responses: [
        null,
        { _id: first },
      ],
    });

    assert.equal(
      await service.assertHistoricalIdentityRetired(
        email,
        second,
        session,
        userId
      ),
      true
    );

    assert.equal(queries.length, 2);

    assert.ok(
      queries.every(
        (item) => item.session === session
      )
    );
  }
);

test(
  "synthetic addresses without an identity marker are also rejected",
  () => {
    const { service } = load();

    const existing = {
      metadata: {
        assignmentEmail:
          "loqum-dva-" + second + "@example.com",
      },
    };

    assert.throws(
      () => choose(service, { existing }),
      {
        code:
          "DVA_ASSIGNMENT_LEGACY_IDENTITY_REVIEW_REQUIRED",
      }
    );
  }
);

function prepared(service) {
  const identity = choose(service);

  return {
    _id: "507f1f77bcf86cd799439014",
    ownerUser: userId,
    employer: second,
    wallet: "507f1f77bcf86cd799439015",
    countryCode: "NG",
    currency: "NGN",

    metadata: {
      assignmentEmail: identity.email,
      assignmentMode: "test",
    },
  };
}

test(
  "fresh provider identity accepts explicit customer absence only",
  async () => {
    const missing = Object.assign(
      new Error("Customer not found"),
      {
        providerStatusCode: 404,

        providerResponse: {
          status: false,
          message: "Customer not found",
        },
      }
    );

    const { service } = load({
      customerLookup: async () => {
        throw missing;
      },
    });

    await service.verifyFreshCustomerIdentity(
      prepared(service)
    );

    const uncertain = load({
      customerLookup: async () => {
        throw new Error("timeout");
      },
    }).service;

    await assert.rejects(
      uncertain.verifyFreshCustomerIdentity(
        prepared(uncertain)
      ),
      {
        code: "DVA_ASSIGNMENT_CUSTOMER_VERIFICATION_UNAVAILABLE",
      }
    );
  }
);

test(
  "an existing provider customer with conflicting metadata cannot be reused",
  async () => {
    const { service } = load({
      customerLookup: async (alias) => ({
        id: 123,
        customer_code: "CUS_OLD",
        email: alias,
        domain: "test",

        metadata: {
          userId,
          employerProfileId: first,
        },
      }),
    });

    await assert.rejects(
      service.verifyFreshCustomerIdentity(
        prepared(service)
      ),
      {
        code: "DVA_ASSIGNMENT_HISTORICAL_IDENTITY_CONFLICT",
      }
    );
  }
);
