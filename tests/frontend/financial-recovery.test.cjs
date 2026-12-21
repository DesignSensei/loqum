// tests/frontend/financial-recovery.test.cjs

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = process.env.LOQUM_TEST_ROOT || path.resolve(__dirname, "../..");

const ejs = require(path.join(root, "node_modules/ejs"));

/* ─────────────────────────────── FIXTURES ─────────────────────────────── */

const actor = {
  _id: "111111111111111111111111",
  role: "employer",
};

const profile = {
  _id: "222222222222222222222222",
  user: actor._id,
};

const employerContext = {
  canViewRefunds: true,
  canManageRefundActions: true,
};

const batchId = "333333333333333333333333";
const lineId = "444444444444444444444444";
const bankId = "555555555555555555555555";

/* ─────────────────────────────── TEST HELPERS ─────────────────────────────── */

// Simulate a Mongoose query without connecting to MongoDB.
function mockQuery(result) {
  const query = {
    then(resolve, reject) {
      return Promise.resolve(result).then(resolve, reject);
    },

    lean() {
      return Promise.resolve(result);
    },
  };

  for (const method of ["select", "sort", "limit", "skip", "session"]) {
    query[method] = () => query;
  }

  return query;
}

// Load application source using explicitly mocked dependencies.
function loadWithMocks(file, mocks) {
  const module = {
    exports: {},
  };

  function resolveDependency(name) {
    if (Object.hasOwn(mocks, name)) {
      return mocks[name];
    }

    if (name === "../utils/money" || name === "../utils/statusHelper") {
      return require(path.join(root, name.replace("../", "")));
    }

    if (name.endsWith("serviceErrorHelper")) {
      return require(path.join(root, "services/helpers/serviceErrorHelper"));
    }

    throw new Error(`Unexpected dependency: ${name}`);
  }

  vm.runInNewContext(
    fs.readFileSync(path.join(root, file), "utf8"),

    {
      module,
      exports: module.exports,
      Date,
      Intl,
      require: resolveDependency,
    },

    {
      filename: file,
    }
  );

  return module.exports;
}

function createRecoveryMocks() {
  return {
    "../models/EmployerRefundBatch": {},
    "../models/BankAccount": {},

    "../models/EmployerMember": {
      findOne: () => mockQuery(null),
    },

    "./employerBillingService": {
      getEmployerProfileForBillingView: async () => profile,
    },

    "./financialObligationRefundService": {
      assertAdmin: async () => {},
    },

    "./employerRefundBatchService": {
      getBatch: async () => ({
        _id: batchId,
        business: profile._id,

        lines: {
          id: () => ({
            _id: lineId,
          }),
        },
      }),

      assertEmployerUserOwnsBatch: async () => {},
    },
  };
}

function createBillingMocks() {
  const mocks = {};

  const models = [
    "EmployerProfile",
    "EmployerMember",
    "Transaction",
    "ShiftOccurrence",
    "BankAccount",
    "EmployerRefundBatch",
    "JobPublication",
    "Subscription",
    "SubscriptionPayment",
  ];

  const services = [
    "dvaService",
    "walletService",
    "bankProviderService",
    "employerDelinquencyService",
    "subscriptionService",
    "subscriptionJobLifecycleService",
  ];

  for (const model of models) {
    mocks[`../models/${model}`] = {};
  }

  for (const service of services) {
    mocks[`./${service}`] = {};
  }

  mocks["./helpers/payoutBankAccountLock"] = {
    lockPayoutBankAccount: async () => {},
  };

  return mocks;
}

function loadRecoveryService(mocks = createRecoveryMocks()) {
  return loadWithMocks("services/employerRefundRecoveryService.js", mocks);
}

function loadBillingService(mocks = createBillingMocks()) {
  return loadWithMocks("services/employerBillingService.js", mocks);
}

/* ─────────────────────────────── REFUND ACCESS CONTROL ─────────────────────────────── */

test("refund recovery rejects another business before invoking provider recovery", async () => {
  const mocks = createRecoveryMocks();

  mocks["./employerRefundBatchService"].getBatch = async () => ({
    business: "other",
  });

  const service = loadRecoveryService(mocks);

  await assert.rejects(
    service.retryRefund(
      {
        actorUser: actor,
        employerProfile: profile,
        employerContext,
      },

      {
        batchId,
        lineId,
      }
    ),

    {
      statusCode: 404,
    }
  );
});

test("delegated billing viewer cannot confirm or execute refund actions", async () => {
  const service = loadRecoveryService();

  await assert.rejects(
    service.retryRefund(
      {
        actorUser: {
          ...actor,
          _id: "other-member",
        },

        employerProfile: profile,
        employerContext,
      },

      {
        batchId,
        lineId,
      }
    ),

    {
      statusCode: 403,
    }
  );
});

test("branch managers cannot read business refunds even when they can view the wallet", async () => {
  const mocks = createRecoveryMocks();

  mocks["./employerBillingService"].getEmployerProfileForBillingView = async () => {
    throw new Error("Unauthorized refund request reached billing lookup");
  };

  const service = loadRecoveryService(mocks);

  const context = {
    actorUser: {
      ...actor,
      _id: "branch-manager",
    },

    employerProfile: profile,

    employerContext: {
      canViewWallet: true,
      canViewRefunds: false,
      canManageRefundActions: false,
    },
  };

  await assert.rejects(
    service.getPageData(context),

    {
      statusCode: 403,
    }
  );
});

/* ─────────────────────────────── REFUND RECOVERY PERMISSIONS ─────────────────────────────── */

test("current business admin may retry persisted refunds but cannot provide owner bank consent", async () => {
  const mocks = createRecoveryMocks();

  let retried = false;

  mocks["../models/EmployerMember"].findOne = (filter) => {
    assert.equal(filter.business, profile._id);
    assert.equal(filter.user, "business-admin");
    assert.equal(filter.role, "admin");
    assert.equal(filter.accountStatus, "active");
    assert.equal(filter.isCurrent, true);

    return mockQuery({
      _id: "member",
    });
  };

  mocks["./employerRefundBatchService"].assertEmployerUserOwnsBatch = async () => {
    throw new Error("Business admin is not the primary owner");
  };

  mocks["./employerRefundBatchService"].executePaystackRetryRefund = async (payload) => {
    assert.deepEqual(Object.keys(payload).sort(), ["batchId", "lineId"]);

    retried = true;
  };

  const service = loadRecoveryService(mocks);

  const context = {
    actorUser: {
      ...actor,
      _id: "business-admin",
    },

    employerProfile: profile,
    employerContext,
  };

  // A business admin may retry an existing refund.
  // Submitted replacement amounts and accounts must be ignored.
  await service.retryRefund(context, {
    batchId,
    lineId,
    amount: 99999,
    bankAccountId: "attacker",
  });

  assert.equal(retried, true);

  // Only the business owner may consent to the refund bank account.
  await assert.rejects(
    service.confirmBankConsent(context, {
      batchId,
      lineId,
      bankAccountId: bankId,
      confirmed: "yes",
    }),

    {
      statusCode: 403,
    }
  );

  // An admin cannot retry another business's refund.
  mocks["./employerRefundBatchService"].getBatch = async () => ({
    business: "another-business",
  });

  await assert.rejects(
    service.retryRefund(context, {
      batchId,
      lineId,
    }),

    {
      statusCode: 404,
    }
  );

  // Removing refund management permission must prevent recovery.
  context.employerContext = {
    ...employerContext,
    canManageRefundActions: false,
  };

  await assert.rejects(
    service.retryRefund(context, {
      batchId,
      lineId,
    }),

    {
      statusCode: 403,
    }
  );
});

test("admin can retry existing instruction but cannot supply employer bank consent", async () => {
  const mocks = createRecoveryMocks();

  let verifiedAdmin = false;

  mocks["./financialObligationRefundService"].assertAdmin = async () => {
    verifiedAdmin = true;
  };

  mocks["./employerRefundBatchService"].executePaystackRetryRefund = async (payload) => {
    assert.deepEqual(Object.keys(payload).sort(), ["batchId", "lineId"]);

    assert.equal(payload.batchId, batchId);

    return {
      completed: false,
    };
  };

  const service = loadRecoveryService(mocks);

  const context = {
    actorUser: {
      ...actor,
      role: "admin",
    },
  };

  await assert.rejects(
    service.confirmBankConsent(context, {
      batchId,
      lineId,
      bankAccountId: bankId,
      confirmed: "yes",
    }),

    {
      statusCode: 403,
    }
  );

  await service.retryRefund(context, {
    batchId,
    lineId,
    amount: 999999,
    bankAccountId: "attacker",
  });

  assert.equal(verifiedAdmin, true);
});

/* ─────────────────────────────── OWNER BANK CONSENT ─────────────────────────────── */

test("owner consent is explicit and binds to the displayed payout account", async () => {
  const mocks = createRecoveryMocks();

  let consent;

  mocks["./employerRefundBatchService"].confirmRefundBankConsent = async (payload) => {
    consent = payload;
  };

  const service = loadRecoveryService(mocks);

  const context = {
    actorUser: actor,
    employerProfile: profile,
    employerContext,
  };

  // Consent cannot be inferred from the bank account alone.
  await assert.rejects(
    service.confirmBankConsent(context, {
      batchId,
      lineId,
      bankAccountId: bankId,
    }),

    {
      statusCode: 400,
    }
  );

  // Explicit consent must remain bound to the displayed account.
  await service.confirmBankConsent(context, {
    batchId,
    lineId,
    bankAccountId: bankId,
    confirmed: "yes",
    amount: 999999,
  });

  assert.equal(consent.bankAccountId, bankId);
  assert.equal(consent.userId, actor._id);
  assert.equal(consent.amount, undefined);
});

/* ─────────────────────────────── PAYOUT ACCOUNT SAFEGUARDS ─────────────────────────────── */

test("employer bank-change guard locks before checking pending withdrawals and consent-pinned refunds", async () => {
  const mocks = createBillingMocks();

  const order = [];

  mocks["./helpers/payoutBankAccountLock"].lockPayoutBankAccount = async (bank, session) => {
    assert.equal(session, "txn");

    order.push("lock");
  };

  mocks["../models/Transaction"].findOne = (query) => {
    assert.equal(query.bankAccount, bankId);

    assert.equal(query.status.$in.join(","), "pending,processing");

    order.push("withdrawal");

    return mockQuery(null);
  };

  mocks["../models/EmployerRefundBatch"].findOne = (query) => {
    assert.equal(query.business, profile._id);

    assert.equal(query.lines.$elemMatch["bankConsent.bankAccount"], bankId);

    order.push("refund");

    return mockQuery({
      _id: batchId,
    });
  };

  const service = loadBillingService(mocks);

  await assert.rejects(
    service.assertWithdrawalAccountCanChange(
      {
        _id: bankId,
        employer: profile._id,
      },

      "txn"
    ),

    {
      statusCode: 409,
    }
  );

  assert.deepEqual(order, ["lock", "withdrawal", "refund"]);
});

test("employer replace and remove both run the pin guard in their transaction before deactivation", async () => {
  const mocks = createBillingMocks();

  mocks["./walletService"].runWithOptionalTransaction = (options, callback) =>
    callback("transaction");

  const service = loadBillingService(mocks);

  service.getEmployerProfileForUser = async () => profile;

  service.getActiveEmployerBankAccount = async (id, options) => {
    assert.equal(options.session, "transaction");

    return {
      _id: bankId,
    };
  };

  let guarded = 0;

  service.assertWithdrawalAccountCanChange = async (bank, session) => {
    assert.equal(session, "transaction");

    guarded += 1;

    throw Object.assign(
      new Error("pending"),

      {
        statusCode: 409,
      }
    );
  };

  // Removing the existing account must run the financial guard.
  await assert.rejects(
    service.removeEmployerWithdrawalAccount({
      userId: actor._id,
      employerProfile: profile,
    }),

    {
      statusCode: 409,
    }
  );

  // Replacing the existing account must run the same guard.
  await assert.rejects(
    service.saveEmployerWithdrawalAccount({
      userId: actor._id,
      employerProfile: profile,
      bankName: "Bank",
      accountName: "Owner",
      accountNumber: "0123456789",
      replaceExisting: true,
    }),

    {
      statusCode: 409,
    }
  );

  assert.equal(guarded, 2);
});

/* ─────────────────────────────── TEMPLATE RENDERING ─────────────────────────────── */

test("recovery view renders empty history and owner consent without raw account numbers", async () => {
  const view = path.join(root, "views/employer/billing/refund-recovery.ejs");

  const recovery = {
    isAdmin: false,
    isOwner: true,

    bank: {
      id: bankId,
      bankName: "Bank",
      accountName: "Owner",
      maskedNumber: "••••••6789",
      status: "Verified",
      usable: true,
    },

    batches: [],

    pagination: {
      page: 1,
      pageCount: 1,
    },
  };

  // Empty refund history.
  const emptyHtml = await ejs.renderFile(view, {
    recovery,
    csrfToken: "fixture",
  });

  assert.match(emptyHtml, /No refund batches/);

  // Refund requiring explicit owner consent.
  recovery.batches.push({
    reference: "REFUND-001",
    amount: "₦500.00",
    status: "Awaiting action",

    lines: [
      {
        id: lineId,
        amount: "₦500.00",
        method: "Paystack checkout",
        status: "Awaiting action",

        providerStatus: "Needs attention",
        consentStatus: "Awaiting consent",
        retryStatus: "Queued",

        needsOwner: true,
        canConfirm: true,
        canRetry: false,

        consentUrl: "/employer/billing/refund-recovery/consent",
      },
    ],
  });

  const html = await ejs.renderFile(view, {
    recovery,
    csrfToken: "fixture",
  });

  // Match the actual button label used in the template.
  assert.match(html, /Confirm Refund Bank Details/);

  // The full bank account number must never appear.
  assert.doesNotMatch(html, /0123456789/);

  // Consent must identify the selected payout account.
  assert.match(html, /name="bankAccountId"/);
});
