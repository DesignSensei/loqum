// tests/frontend/financial-recovery.test.cjs

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const root = process.env.LOQUM_TEST_ROOT || path.resolve(__dirname, "../..");
const ejs = require(path.join(root, "node_modules/ejs"));
const actor = { _id: "111111111111111111111111", role: "employer" };
const profile = { _id: "222222222222222222222222", user: actor._id };
const employerContext = { canViewRefunds: true, canManageRefundActions: true };
const batchId = "333333333333333333333333";
const lineId = "444444444444444444444444";
const bankId = "555555555555555555555555";
const chain = (result) => {
  const query = { then: (resolve, reject) => Promise.resolve(result).then(resolve, reject) };
  ["select", "sort", "limit", "skip", "session"].forEach((method) => {
    query[method] = () => query;
  });
  query.lean = () => Promise.resolve(result);
  return query;
};
function load(file, mocks) {
  const exports = {};
  const module = { exports };
  vm.runInNewContext(
    fs.readFileSync(path.join(root, file), "utf8"),
    {
      module,
      exports,
      Date,
      Intl,
      require(name) {
        if (name in mocks) return mocks[name];
        if (name === "../utils/money" || name === "../utils/statusHelper")
          return require(path.join(root, name.replace("../", "")));
        if (name.endsWith("serviceErrorHelper"))
          return require(path.join(root, "services/helpers/serviceErrorHelper"));
        throw new Error("Unexpected dependency: " + name);
      },
    },
    { filename: file }
  );
  return module.exports;
}
function recoveryMocks() {
  return {
    "../models/EmployerRefundBatch": {},
    "../models/BankAccount": {},
    "../models/EmployerMember": { findOne: () => chain(null) },
    "./employerBillingService": { getEmployerProfileForBillingView: async () => profile },
    "./financialObligationRefundService": { assertAdmin: async () => {} },
    "./employerRefundBatchService": {
      getBatch: async () => ({
        _id: batchId,
        business: profile._id,
        lines: { id: () => ({ _id: lineId }) },
      }),
      assertEmployerUserOwnsBatch: async () => {},
    },
  };
}

test("refund recovery rejects another business before invoking provider recovery", async () => {
  const mocks = recoveryMocks();
  mocks["./employerRefundBatchService"].getBatch = async () => ({ business: "other" });
  const service = load("services/employerRefundRecoveryService.js", mocks);
  await assert.rejects(
    service.retryRefund(
      { actorUser: actor, employerProfile: profile, employerContext },
      { batchId, lineId }
    ),
    { statusCode: 404 }
  );
});

test("delegated billing viewer cannot confirm or execute refund actions", async () => {
  const mocks = recoveryMocks();
  const service = load("services/employerRefundRecoveryService.js", mocks);
  await assert.rejects(
    service.retryRefund(
      { actorUser: { ...actor, _id: "other-member" }, employerProfile: profile, employerContext },
      { batchId, lineId }
    ),
    { statusCode: 403 }
  );
});

test("branch managers cannot read business refunds even when they can view the wallet", async () => {
  const mocks = recoveryMocks();
  mocks["./employerBillingService"].getEmployerProfileForBillingView = async () => {
    throw new Error("Unauthorized refund request reached billing lookup");
  };
  const service = load("services/employerRefundRecoveryService.js", mocks);
  const context = {
    actorUser: { ...actor, _id: "branch-manager" },
    employerProfile: profile,
    employerContext: { canViewWallet: true, canViewRefunds: false, canManageRefundActions: false },
  };
  await assert.rejects(service.getPageData(context), { statusCode: 403 });
});

test("current business admin may retry persisted refunds but cannot provide owner bank consent", async () => {
  const mocks = recoveryMocks();
  let retried = false;
  mocks["../models/EmployerMember"].findOne = (filter) => {
    assert.equal(filter.business, profile._id);
    assert.equal(filter.user, "business-admin");
    assert.equal(filter.role, "admin");
    assert.equal(filter.accountStatus, "active");
    assert.equal(filter.isCurrent, true);
    return chain({ _id: "member" });
  };
  mocks["./employerRefundBatchService"].assertEmployerUserOwnsBatch = async () => {
    throw new Error("Business admin is not the primary owner");
  };
  mocks["./employerRefundBatchService"].executePaystackRetryRefund = async (payload) => {
    assert.deepEqual(Object.keys(payload).sort(), ["batchId", "lineId"]);
    retried = true;
  };
  const service = load("services/employerRefundRecoveryService.js", mocks);
  const context = {
    actorUser: { ...actor, _id: "business-admin" },
    employerProfile: profile,
    employerContext,
  };
  await service.retryRefund(context, { batchId, lineId, amount: 99999, bankAccountId: "attacker" });
  assert.equal(retried, true);
  await assert.rejects(
    service.confirmBankConsent(context, {
      batchId,
      lineId,
      bankAccountId: bankId,
      confirmed: "yes",
    }),
    { statusCode: 403 }
  );
  mocks["./employerRefundBatchService"].getBatch = async () => ({ business: "another-business" });
  await assert.rejects(service.retryRefund(context, { batchId, lineId }), { statusCode: 404 });
  context.employerContext = { ...employerContext, canManageRefundActions: false };
  await assert.rejects(service.retryRefund(context, { batchId, lineId }), { statusCode: 403 });
});

test("admin can retry existing instruction but cannot supply employer bank consent", async () => {
  const mocks = recoveryMocks();
  let verifiedAdmin = false;
  mocks["./financialObligationRefundService"].assertAdmin = async () => {
    verifiedAdmin = true;
  };
  mocks["./employerRefundBatchService"].executePaystackRetryRefund = async (payload) => {
    assert.deepEqual(Object.keys(payload).sort(), ["batchId", "lineId"]);
    assert.equal(payload.batchId, batchId);
    return { completed: false };
  };
  const service = load("services/employerRefundRecoveryService.js", mocks);
  const context = { actorUser: { ...actor, role: "admin" } };
  await assert.rejects(
    service.confirmBankConsent(context, {
      batchId,
      lineId,
      bankAccountId: bankId,
      confirmed: "yes",
    }),
    { statusCode: 403 }
  );
  await service.retryRefund(context, {
    batchId,
    lineId,
    amount: 999999,
    bankAccountId: "attacker",
  });
  assert.equal(verifiedAdmin, true);
});

test("owner consent is explicit and binds to the displayed payout account", async () => {
  const mocks = recoveryMocks();
  let consent;
  mocks["./employerRefundBatchService"].confirmRefundBankConsent = async (payload) => {
    consent = payload;
  };
  const service = load("services/employerRefundRecoveryService.js", mocks);
  const context = { actorUser: actor, employerProfile: profile, employerContext };
  await assert.rejects(
    service.confirmBankConsent(context, { batchId, lineId, bankAccountId: bankId }),
    { statusCode: 400 }
  );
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

function billingMocks() {
  const mocks = {};
  [
    "EmployerProfile",
    "EmployerMember",
    "Transaction",
    "ShiftOccurrence",
    "BankAccount",
    "EmployerRefundBatch",
    "JobPublication",
    "Subscription",
    "SubscriptionPayment",
  ].forEach((name) => {
    mocks["../models/" + name] = {};
  });
  [
    "dvaService",
    "walletService",
    "bankProviderService",
    "employerDelinquencyService",
    "subscriptionService",
    "subscriptionJobLifecycleService",
  ].forEach((name) => {
    mocks["./" + name] = {};
  });
  mocks["./helpers/payoutBankAccountLock"] = { lockPayoutBankAccount: async () => {} };
  return mocks;
}

test("employer bank-change guard locks before checking pending withdrawals and consent-pinned refunds", async () => {
  const mocks = billingMocks();
  const order = [];
  mocks["./helpers/payoutBankAccountLock"].lockPayoutBankAccount = async (bank, session) => {
    assert.equal(session, "txn");
    order.push("lock");
  };
  mocks["../models/Transaction"].findOne = (query) => {
    assert.equal(query.bankAccount, bankId);
    assert.equal(query.status.$in.join(","), "pending,processing");
    order.push("withdrawal");
    return chain(null);
  };
  mocks["../models/EmployerRefundBatch"].findOne = (query) => {
    assert.equal(query.business, profile._id);
    assert.equal(query.lines.$elemMatch["bankConsent.bankAccount"], bankId);
    order.push("refund");
    return chain({ _id: batchId });
  };
  const service = load("services/employerBillingService.js", mocks);
  await assert.rejects(
    service.assertWithdrawalAccountCanChange({ _id: bankId, employer: profile._id }, "txn"),
    { statusCode: 409 }
  );
  assert.deepEqual(order, ["lock", "withdrawal", "refund"]);
});

test("employer replace and remove both run the pin guard in their transaction before deactivation", async () => {
  const mocks = billingMocks();
  mocks["./walletService"].runWithOptionalTransaction = (_, callback) => callback("transaction");
  const service = load("services/employerBillingService.js", mocks);
  service.getEmployerProfileForUser = async () => profile;
  service.getActiveEmployerBankAccount = async (id, options) => {
    assert.equal(options.session, "transaction");
    return { _id: bankId };
  };
  let guarded = 0;
  service.assertWithdrawalAccountCanChange = async (bank, session) => {
    assert.equal(session, "transaction");
    guarded += 1;
    throw Object.assign(new Error("pending"), { statusCode: 409 });
  };
  await assert.rejects(
    service.removeEmployerWithdrawalAccount({ userId: actor._id, employerProfile: profile }),
    { statusCode: 409 }
  );
  await assert.rejects(
    service.saveEmployerWithdrawalAccount({
      userId: actor._id,
      employerProfile: profile,
      bankName: "Bank",
      accountName: "Owner",
      accountNumber: "0123456789",
      replaceExisting: true,
    }),
    { statusCode: 409 }
  );
  assert.equal(guarded, 2);
});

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
    pagination: { page: 1, pageCount: 1 },
  };
  assert.match(await ejs.renderFile(view, { recovery, csrfToken: "fixture" }), /No refund batches/);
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
  const html = await ejs.renderFile(view, { recovery, csrfToken: "fixture" });
  assert.match(html, /Confirm refund bank details/);
  assert.doesNotMatch(html, /0123456789/);
  assert.match(html, /name="bankAccountId"/);
});
