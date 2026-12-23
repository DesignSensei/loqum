// tests/frontend/finance-dashboard.test.cjs

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = process.env.LOQUM_TEST_ROOT || path.resolve(__dirname, "../..");

const money = require(path.join(root, "utils/money"));
const ejs = require(path.join(root, "node_modules/ejs"));

/* ─────────────────────────────── FIXTURES ─────────────────────────────── */

const actor = {
  _id: "user-1",
  role: "professional",
};

const profile = {
  _id: "professional-1",
  user: actor._id,
};

/* ─────────────────────────────── TEST HELPERS ─────────────────────────────── */

// Load application source using explicitly mocked dependencies.
function loadWithMocks(file, mocks) {
  const module = {
    exports: {},
  };

  function resolveDependency(id) {
    if (Object.hasOwn(mocks, id)) {
      return mocks[id];
    }

    if (id === "../utils/money") {
      return money;
    }

    if (id === "../utils/statusHelper") {
      return require(path.join(root, "utils/statusHelper"));
    }

    if (id.endsWith("serviceErrorHelper")) {
      return require(path.join(root, "services/helpers/serviceErrorHelper"));
    }

    if (id === "crypto") {
      return require("node:crypto");
    }

    throw new Error(`Unexpected dependency ${id}`);
  }

  vm.runInNewContext(
    fs.readFileSync(path.join(root, file), "utf8"),

    {
      require: resolveDependency,
      module,
      exports: module.exports,
      Intl,
      Date,
    },

    {
      filename: file,
    }
  );

  return module.exports;
}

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

  for (const method of ["select", "sort", "limit", "skip", "populate", "session"]) {
    query[method] = () => query;
  }

  return query;
}

function createFinanceMocks() {
  return {
    "../models/ProfessionalProfile": {},
    "../models/Wallet": {},
    "../models/BankAccount": {},
    "../models/Transaction": {},
    "../models/ShiftOccurrence": {},

    // Used when resolving the parent shift's financial currency.
    "../models/Shift": {
      collection: {
        name: "shifts",
      },
    },

    "./bankProviderService": {},
    "./walletService": {},

    "./helpers/payoutBankAccountLock": {
      lockPayoutBankAccount: async () => {},
    },
  };
}

function loadFinanceService(mocks = createFinanceMocks()) {
  return loadWithMocks("services/professionalFinanceService.js", mocks);
}

function loadFinanceController(mocks) {
  return loadWithMocks(
    "controllers/professionalFinanceController.js",

    {
      // Prevent tests from writing application logs.
      "../utils/logger": {
        error() {},
      },

      ...mocks,
    }
  );
}

/* ─────────────────────────────── FINANCE ACCESS AND SUMMARY ─────────────────────────────── */

test("finance rejects cross-owner access before reading financial data", async () => {
  const service = loadFinanceService();

  await assert.rejects(
    service.getPageData({
      actorUser: actor,

      professionalProfile: {
        ...profile,
        user: "other",
      },
    }),

    {
      statusCode: 403,
    }
  );
});

test("finance separates ledger holds from approved unreleased earnings and scopes transactions", async () => {
  const mocks = createFinanceMocks();

  const wallet = {
    _id: "wallet-1",
    availableBalance: 120050,
    pendingBalance: 20000,
    currency: "NGN",
    status: "active",
  };

  let pendingPipeline;
  let earningsPipeline;
  let historyFilter;

  mocks["../models/Wallet"].findOne = (query) => {
    assert.equal(query.professional, profile._id);

    return mockQuery(wallet);
  };

  mocks["../models/BankAccount"].findOne = () => mockQuery(null);

  mocks["./bankProviderService"].getWithdrawalBankSetup = async () => ({
    banks: [],
  });

  mocks["../models/ShiftOccurrence"].aggregate = async (pipeline) => {
    pendingPipeline = pipeline;

    return [
      {
        _id: "NGN",
        total: 50000,
        invalidCount: 0,
      },
    ];
  };

  mocks["../models/Transaction"].aggregate = async (pipeline) => {
    earningsPipeline = pipeline;

    return [
      {
        total: 160050,
      },
    ];
  };

  mocks["../models/Transaction"].countDocuments = async (filter) => {
    historyFilter = filter;

    return 0;
  };

  mocks["../models/Transaction"].find = () => mockQuery([]);

  const service = loadFinanceService(mocks);

  const data = await service.getPageData({
    actorUser: actor,
    professionalProfile: profile,

    query: {
      filter: "withdrawals",
      page: "900",
    },
  });

  // Wallet balances and earnings must remain distinct.
  assert.equal(data.summary.available, "₦1,200.50");
  assert.equal(data.summary.held, "₦200.00");
  assert.equal(data.summary.pendingEarnings, "₦500.00");
  assert.equal(data.summary.earned, "₦1,600.50");

  // Pending earnings must belong to the current professional.
  assert.equal(pendingPipeline[0].$match.assignedProfessional, profile._id);

  const parentShiftLookup = pendingPipeline.find((stage) => stage.$lookup);

  assert.equal(parentShiftLookup.$lookup.from, "shifts");

  // Completed earnings must belong to the current wallet.
  assert.equal(earningsPipeline[0].$match.wallet, wallet._id);
  assert.equal(earningsPipeline[0].$match.type, "professional_payout");

  // Transaction history must respect ownership and filters.
  assert.equal(historyFilter.wallet, wallet._id);
  assert.equal(historyFilter.type, "withdrawal");

  assert.equal(data.pagination.page, 1);
  assert.equal(data.canWithdraw, false);
});

/* ─────────────────────────────── PAYOUT BANK ACCOUNTS ─────────────────────────────── */

test("bank setup ignores submitted verification/name and saves provider-confirmed identity transactionally", async () => {
  const mocks = createFinanceMocks();

  let saved;

  function Bank(data) {
    Object.assign(this, data);

    this.save = async ({ session }) => {
      assert.equal(session, "txn");

      saved = this;
    };
  }

  Bank.findOne = () => mockQuery(null);

  mocks["../models/BankAccount"] = Bank;

  mocks["../models/ProfessionalProfile"].findOne = () => mockQuery(profile);

  mocks["./walletService"].runWithOptionalTransaction = (options, callback) => callback("txn");

  mocks["./bankProviderService"] = {
    getWithdrawalBankSetup: async () => ({
      banks: [
        {
          name: "Verified bank",
          value: "001",
          paystackBankCode: "001",
        },
      ],
    }),

    resolveAccountNumber: async () => ({
      accountName: "Verified owner",
      accountNumber: "0123456789",
    }),
  };

  const service = loadFinanceService(mocks);

  await service.saveBankAccount({
    actorUser: actor,
    professionalProfile: profile,

    data: {
      bank: "001",
      accountNumber: "0123456789",
      accountName: "Attacker",
      verificationStatus: "verified",
      professional: "other",
    },
  });

  assert.equal(saved.accountName, "Verified owner");
  assert.equal(saved.professional, profile._id);
  assert.equal(saved.verificationProvider, "paystack");
});

test("replacement locks the bank then rejects pending withdrawals without deactivating it", async () => {
  const mocks = createFinanceMocks();

  const order = [];

  const existing = {
    _id: "bank-1",
    professional: profile._id,
    isActive: true,

    save: async () => {
      throw new Error("Must not deactivate");
    },
  };

  mocks["../models/BankAccount"].findOne = () => mockQuery(existing);

  mocks["../models/ProfessionalProfile"].findOne = () => mockQuery(profile);

  mocks["./walletService"].runWithOptionalTransaction = (options, callback) => callback("txn");

  mocks["./helpers/payoutBankAccountLock"].lockPayoutBankAccount = async (bank, session) => {
    assert.equal(bank._id, "bank-1");
    assert.equal(session, "txn");

    order.push("lock");
  };

  mocks["../models/Transaction"].findOne = (query) => {
    assert.equal(query.bankAccount, "bank-1");
    assert.equal(query.type, "withdrawal");

    assert.equal(Array.from(query.status.$in).join(","), "pending,processing");

    order.push("check");

    return mockQuery({
      _id: "withdrawal-1",
    });
  };

  mocks["./bankProviderService"] = {
    getWithdrawalBankSetup: async () => ({
      banks: [
        {
          name: "Bank",
          value: "001",
          paystackBankCode: "001",
        },
      ],
    }),

    resolveAccountNumber: async () => ({
      accountName: "Owner",
      accountNumber: "0123456789",
    }),
  };

  const service = loadFinanceService(mocks);

  await assert.rejects(
    service.saveBankAccount({
      actorUser: actor,
      professionalProfile: profile,

      data: {
        bank: "001",
        accountNumber: "0123456789",
        replaceExisting: "yes",
      },
    }),

    {
      statusCode: 409,
    }
  );

  assert.deepEqual(order, ["lock", "check"]);
  assert.equal(existing.isActive, true);
});

test("bank lock requires a transaction, performs a real version write, and rejects deactivated banks", async () => {
  let writes = 0;

  const helper = loadWithMocks(
    "services/helpers/payoutBankAccountLock.js",

    {
      "../../models/BankAccount": {
        updateOne: async (query, update, options) => {
          assert.equal(query.isActive, true);
          assert.equal(query.ownerType, "professional");
          assert.equal(query.professional, profile._id);
          assert.equal(update.$inc.__v, 1);
          assert.equal(options.session.inTransaction(), true);

          writes += 1;

          return {
            matchedCount: writes === 1 ? 1 : 0,
          };
        },
      },
    }
  );

  const bank = {
    _id: "bank-1",
    ownerType: "professional",
    professional: profile._id,
  };

  // A bank account cannot be locked outside a transaction.
  await assert.rejects(helper.lockPayoutBankAccount(bank, null), /active transaction/);

  await helper.lockPayoutBankAccount(bank, {
    inTransaction: () => true,
  });

  // A bank account that is no longer active cannot be locked.
  await assert.rejects(
    helper.lockPayoutBankAccount(bank, {
      inTransaction: () => true,
    }),

    {
      statusCode: 409,
    }
  );

  assert.equal(writes, 2);
});

/* ─────────────────────────────── WITHDRAWAL REQUEST AND RECOVERY ─────────────────────────────── */

test("uncertain transfer rotates the new-request reference, recovers persisted withdrawals, and never reverses funds", async () => {
  let payload;

  const controller = loadFinanceController({
    "../services/professionalFinanceService": {
      assertOwner: async () => {},

      getPageData: async () => ({
        recoverableWithdrawals: [
          {
            id: "tx-1",
          },
        ],
      }),

      requestReference: () => "new-ref",
    },

    "../services/walletWithdrawalService": {
      createProfessionalWithdrawalRequest: async (input) => {
        payload = input;

        return {
          transaction: {
            _id: "tx-1",
          },
        };
      },
    },

    "../services/paystackTransferService": {
      initiateWithdrawalTransfer: async () => {
        throw new Error("timeout");
      },
    },
  });

  const req = {
    user: actor,
    professionalProfile: profile,

    query: {},

    session: {
      professionalWithdrawalReference: "ref-1",
    },

    body: {
      amount: "25.75",
      requestReference: "ref-1",
      professionalProfileId: "other",
    },
  };

  let status;
  let locals;

  const res = {
    set() {},

    status(code) {
      status = code;

      return this;
    },

    render(view, data) {
      locals = data;
    },
  };

  await controller.requestWithdrawal(req, res, (error) => {
    throw error;
  });

  assert.equal(status, 202);
  assert.equal(payload.amount, 2575);
  assert.equal(payload.professionalProfileId, profile._id);

  assert.equal(req.session.professionalWithdrawalReference, "new-ref");

  assert.equal(locals.recoverableWithdrawals[0].id, "tx-1");
});

test("withdrawal recovery is scoped to the current professional wallet and persisted transaction", async () => {
  const mocks = createFinanceMocks();

  const transactionId = "a".repeat(24);

  mocks["../models/Wallet"].findOne = (query) => {
    assert.equal(query.professional, profile._id);

    return mockQuery({
      _id: "wallet-1",
    });
  };

  mocks["../models/Transaction"].findOne = (query) => {
    assert.equal(query.wallet, "wallet-1");
    assert.equal(query.type, "withdrawal");
    assert.equal(query._id, transactionId);

    return mockQuery(null);
  };

  const service = loadFinanceService(mocks);

  await assert.rejects(
    service.getRecoverableWithdrawal({
      actorUser: actor,
      professionalProfile: profile,
      transactionId,
    }),

    {
      statusCode: 404,
    }
  );
});

test("after logout recovery ignores client amount/reference and never reserves funds a second time", async () => {
  const transactionId = "b".repeat(24);

  const controller = loadFinanceController({
    "../services/professionalFinanceService": {
      assertOwner: async () => {},

      requestReference: () => "next-reference",

      getRecoverableWithdrawal: async (input) => {
        assert.equal(input.actorUser, actor);
        assert.equal(input.professionalProfile, profile);
        assert.equal(input.transactionId, transactionId);

        return {
          _id: transactionId,
        };
      },
    },

    "../services/walletWithdrawalService": {
      createProfessionalWithdrawalRequest: async () => {
        throw new Error("Duplicate reservation");
      },
    },

    "../services/paystackTransferService": {
      initiateWithdrawalTransfer: async (input) => {
        assert.equal(input.withdrawalTransactionId, transactionId);
      },
    },
  });

  const req = {
    user: actor,
    professionalProfile: profile,

    session: {},

    body: {
      retryTransactionId: transactionId,
      amount: "999999",
      requestReference: "tampered",
    },
  };

  let redirectUrl;

  const res = {
    set(name, value) {
      assert.equal(name, "Cache-Control");
      assert.equal(value, "private, no-store");
    },

    redirect(status, url) {
      assert.equal(status, 303);

      redirectUrl = url;
    },
  };

  await controller.requestWithdrawal(req, res, (error) => {
    throw error;
  });

  assert.match(redirectUrl, /saved=withdrawal/);
});

/* ─────────────────────────────── DASHBOARD ACCESS ─────────────────────────────── */

test("dashboard scopes all records to owner and rejects external notification URLs", async () => {
  const service = loadWithMocks(
    "services/professionalDashboardViewService.js",

    {
      "../models/JobApplication": {
        aggregate: async (pipeline) => {
          assert.equal(pipeline[0].$match.professional, profile._id);

          return [
            {
              _id: "submitted",
              count: 2,
            },
          ];
        },
      },

      "../models/Appointment": {
        find: (query) => {
          assert.equal(query.professional, profile._id);
          assert.equal(query.responseStatus.$ne, "declined");

          return mockQuery([]);
        },
      },

      "../models/ShiftOccurrence": {
        find: (query) => {
          assert.equal(query.assignedProfessional, profile._id);

          return mockQuery([]);
        },
      },

      "../models/Notification": {
        find: (query) => {
          assert.equal(query.recipientUser, actor._id);

          return mockQuery([
            {
              title: "Notice",
              message: "Text",
              actionUrl: "https://untrusted.invalid",
            },
          ]);
        },
      },

      "./professionalFinanceService": {
        getSummary: async () => ({}),
      },

      "./professionalVerificationService": {
        getLicenceValidityState: () => ({
          expired: true,
          withinGrace: true,
          graceEndsOn: "2026-12-01",
        }),
      },
    }
  );

  const data = await service.getActivity(profile, null);

  assert.equal(data.applicationCount, 2);
  assert.equal(data.notifications[0].url, null);

  assert.match(data.licenceMessage, /does not authorise clinical work/);
});

/* ─────────────────────────────── VIEW FIXTURES ─────────────────────────────── */

const emptyFinance = {
  summary: {
    available: "₦0.00",
    pendingEarnings: "₦0.00",
    held: "₦0.00",
    earned: "₦0.00",
    status: "not created",
    minimum: "₦0.00",
    currency: "NGN",
    hasWallet: false,
  },

  bank: null,

  bankSetup: {
    canResolveAccountName: false,

    banks: [
      {
        value: "Example Bank",
        name: "Example Bank",
      },
    ],
  },

  canWithdraw: false,

  transactions: [],

  pagination: {
    page: 1,
    pageCount: 1,
    count: 0,
  },

  filter: "all",
  csrfToken: "fixture-csrf",

  errorMessage: null,
  notice: null,

  requestReference: "fixture-ref",

  recoverableWithdrawals: [],
};

const activity = {
  earnings: emptyFinance.summary,

  licenceAttention: true,

  licenceMessage: "Licence renewal required. Grace does not authorise clinical work.",

  applicationCount: 0,
  applicationStatuses: [],

  interviews: [],
  shifts: [],
  notifications: [],
};

const appLocals = {
  title: "Earnings and wallet",
  csrfToken: "fixture-csrf",

  user: actor,
  currentUser: actor,

  userHome: "/professional/dashboard",
  userPhoto: null,
  userDisplayName: "Example Professional",
  userInitials: "EP",
  userEmail: "example@test.invalid",

  userRoleBadge: {
    className: "badge-light",
    label: "Professional",
  },

  userAccountUrl: "/professional/profile",
  currentPath: "/professional/billing",

  breadcrumbs: [],

  headerNotificationView: {
    hasUnread: false,
    hasItems: false,
    title: "Notifications",
    subtitle: "Recent activity",
    unreadBadgeText: "0 unread",
    emptyTitle: "You're up to date",
    emptyMessage: "No notifications",
  },
};

/* ─────────────────────────────── TEMPLATE RENDERING ─────────────────────────────── */

async function renderPreview(name, view, data) {
  const body = await ejs.renderFile(path.join(root, view), data);

  const html = await ejs.renderFile(
    path.join(root, "views/layouts/app-layout.ejs"),

    {
      ...appLocals,
      socialMetadata: require(path.join(root, "config/socialMetadata.js")),
      body,
    }
  );

  if (process.env.LOQUM_PREVIEW_DIR) {
    fs.writeFileSync(path.join(process.env.LOQUM_PREVIEW_DIR, `${name}.html`), html);
  }

  return html;
}

test("finance empty, populated, error, and pending-retry pages render inside the real app layout", async () => {
  // Empty wallet.
  const html = await renderPreview(
    "finance-empty",
    "views/professional/finance/index.ejs",
    emptyFinance
  );

  assert.match(html, /No transactions recorded yet/);

  // Funded wallet with a verified payout account.
  const populated = {
    ...emptyFinance,

    summary: {
      ...emptyFinance.summary,

      hasWallet: true,
      available: "₦25,000.00",
      pendingEarnings: "₦12,500.00",
      held: "₦5,000.00",
      earned: "₦60,000.00",
      status: "active",
      minimumInput: 100,
      maximumInput: 25000,
    },

    bankSetup: {
      canResolveAccountName: true,

      banks: [
        {
          value: "001",
          name: "Example Bank",
        },
      ],
    },

    bank: {
      name: "Example Bank",
      accountName: "Example Professional",
      maskedNumber: "••••••1234",
      status: "verified",
    },

    canWithdraw: true,

    transactions: [
      {
        reference: "WD-EXAMPLE",
        date: "29 Nov 2026",
        type: "withdrawal",
        amount: "₦5,000.00",
        direction: "debit",
        status: "processing",
        detail: "Transfer awaiting provider confirmation",
      },
    ],
  };

  assert.match(
    await renderPreview("finance-populated", "views/professional/finance/index.ejs", populated),

    /Request withdrawal/
  );

  // Withdrawal awaiting provider confirmation.
  assert.match(
    await renderPreview(
      "finance-retry",
      "views/professional/finance/index.ejs",

      {
        ...populated,

        canWithdraw: false,

        recoverableWithdrawals: [
          {
            id: "tx-1",
            reference: "WD-EXAMPLE",
            amount: "₦5,000.00",
            status: "processing",
          },
        ],

        errorMessage: "Confirmation pending",
      }
    ),

    /Retry withdrawal confirmation/
  );
});

test("dashboard empty and populated data render with real shared partials", async () => {
  const service = loadWithMocks(
    "services/professionalService.js",

    {
      mongoose: {},

      "../models/ProfessionalProfile": {},
      "../models/ShiftOccurrence": {},
      "../models/ShiftApplication": {},
      "../models/Wallet": {},
      "../models/BankAccount": {},

      "./professionalVerificationService": {},
      "./professionalDashboardViewService": {},

      "../constants/shiftApplication": {
        PROFESSIONAL_UNAVAILABLE_STATUSES: [],
      },

      "../utils/statusHelper": {
        badgeClass: {},
        formatStatus: (text) => text,
      },
    }
  );

  const dashboardView = service.buildDashboardView({
    professionalKycStatus: {
      items: [],
      title: "Profile verification",
      pendingMessage: "Review your verification details",
    },

    payoutReadiness: {
      items: [],
      isEligible: false,
      pendingMessage: "Add a bank account",
      title: "Payout setup",
    },

    walletReadiness: {
      items: [
        {
          status: "active",
        },
      ],
    },

    walletBalance: 2500000,

    verificationReady: false,
    canApplyForShifts: false,
  });

  const data = {
    dashboardView,
    activity,

    stats: {
      applicationsSubmitted: 0,
      pendingApplications: 0,
      upcomingShifts: 0,
    },

    recentApplications: [],
  };

  // Dashboard without interviews or applications.
  assert.match(
    await renderPreview("dashboard-empty", "views/professional/dashboard/index.ejs", data),

    /No upcoming interviews/
  );

  // Dashboard with recruitment and shift activity.
  const populatedActivity = {
    ...activity,

    applicationCount: 2,

    applicationStatuses: [
      {
        label: "interview",
        count: 2,
      },
    ],

    interviews: [
      {
        title: "Pharmacist interview",
        date: "30 Nov 2026, 10:00",
        timeZone: "Africa/Lagos",
        url: "/professional/job-appointments/fixture",
      },
    ],

    shifts: [
      {
        title: "Community pharmacist",
        date: "30 Nov 2026, 08:00",
        url: "/professional/shifts/fixture",
      },
    ],

    notifications: [
      {
        title: "Interview invitation",
        message: "Please confirm your interview.",
        url: "/professional/job-appointments/fixture",
      },
    ],
  };

  assert.match(
    await renderPreview(
      "dashboard-populated",
      "views/professional/dashboard/index.ejs",

      {
        ...data,
        activity: populatedActivity,
      }
    ),

    /Pharmacist interview/
  );
});
