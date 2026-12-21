const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "../..");
const Normalizer = require("../../services/paystackEventNormalizerService");
const Recovery = require("../../scripts/reconciliation/recover-dva-funding.cjs");

function load(file, mocks) {
  const module = { exports: {} };
  const source = fs.readFileSync(path.join(root, "services", file), "utf8");
  new vm.Script(source, { filename: file }).runInNewContext({
    module, exports: module.exports, Date, console,
    require(name) { return mocks[name] || {}; },
  });
  return module.exports;
}

function query(value, onSession = () => {}) {
  return {
    limit(n) { assert.equal(n, 2); return this; },
    session(s) { onSession(s); return this; },
    then(resolve, reject) { return Promise.resolve(value).then(resolve, reject); },
  };
}

function fixture() {
  const raw = {
    id: 9876543210, domain: "test", status: "success", reference: "demo-reference-001",
    amount: 500000, fees: 5000, currency: "NGN", channel: "dedicated_nuban",
    authorization: {
      channel: "dedicated_nuban", receiver_bank_account_number: "1000000002",
      receiver_bank: "Test Bank",
    },
    customer: {
      id: 7345, customer_code: "CUS_test", email: "test@example.invalid",
      metadata: { employerProfileId: "old-employer", walletId: "old-wallet" },
    },
  };
  const active = {
    _id: "new-dva", ownerUser: "user", employer: "new-employer", wallet: "new-wallet",
    provider: "paystack", countryCode: "NG", currency: "NGN", status: "active",
    paystackDedicatedAccountId: 456, accountNumber: "1000000002", bankId: 24,
    bankName: "Test Bank", bankSlug: "test-bank", providerSlug: "test-bank",
    paystackCustomerId: 7345, paystackCustomerCode: "CUS_test",
    metadata: { assignmentMode: "test" },
  };
  const old = {
    ...active, _id: "old-dva", employer: "old-employer", wallet: "old-wallet",
    paystackDedicatedAccountId: 123, accountNumber: "1000000001",
    status: "deactivated", retirementStartedAt: new Date("2026-01-01"),
  };
  const wallets = [active, old].map(dva => ({
    _id: dva.wallet, employer: dva.employer, ownerType: "employer",
    countryCode: "NG", currency: "NGN",
  }));
  const account = {
    id: active.paystackDedicatedAccountId, account_number: active.accountNumber,
    currency: "NGN", assigned: true, active: true,
    bank: { id: 24, name: "Test Bank", slug: "test-bank" },
    customer: { id: 7345, customer_code: "CUS_test" },
  };
  const state = {
    rows: [old, active], wallets, account, verifiedRaw: structuredClone(raw),
    fetches: 0, transaction: false, queries: [], reviewConflict: false,
  };
  const Paystack = {
    getMode: () => "test",
    async verifyTransaction(ref) {
      assert.equal(ref, raw.reference);
      const r = state.verifiedRaw;
      return { id: String(r.id), reference: r.reference, status: r.status,
        domain: r.domain, amount: r.amount, currency: r.currency, fees: r.fees, raw: r };
    },
    async fetchDedicatedVirtualAccount(id) {
      assert.equal(state.transaction, false, "provider fetch inside financial transaction");
      state.fetches++;
      assert.equal(id, state.account.id);
      return state.account;
    },
  };
  const matches = (row, predicate) => Object.entries(predicate)
    .every(([name, value]) => String(row[name]) === String(value));
  const DVA = {
    find(filter) {
      state.queries.push(filter);
      const rows = state.rows.filter(row =>
        matches(row, { provider: filter.provider, countryCode: filter.countryCode,
          currency: filter.currency }) && filter.$or.some(p => matches(row, p)));
      return query(rows.slice(0, 2));
    },
    exists() { return query(state.reviewConflict); },
  };
  const Wallet = { findById(id) { return query(state.wallets.find(w => w._id === id)); } };
  const actualEvents = load("providerEventService.js", {});
  const event = {
    ...Normalizer.normalize({ event: "charge.success", data: raw }, {}, { countryCode: "NG" }),
    _id: "event", status: "received", isVerified: true,
  };
  const counters = { credit: 0, obligation: 0, link: 0, mark: 0, writes: 0 };
  let funding = null;
  const session = {};
  const EventService = {
    assertMatchingDVAFundingEvidence: actualEvents.assertMatchingDVAFundingEvidence,
    async hasOtherVerifiedCharge() { return false; },
    async linkDVAFundingRouting({ routing }) {
      counters.link++;
      Object.assign(event, { employer: routing.employer, wallet: routing.wallet, dva: routing.dva });
      return event;
    },
    async runWithOptionalTransaction(_, fn) {
      state.transaction = true;
      try { return await fn(session); } finally { state.transaction = false; }
    },
    async getProviderEventById() { return event; },
    assertActiveProcessingClaim() {},
    async markProcessed(args) {
      counters.mark++;
      Object.assign(event, args, { status: "processed" });
      return { providerEvent: event };
    },
    async recordProviderEvent(args) {
      counters.writes++;
      assert.equal(args.isVerified, true);
      assert.equal(args.metadata.verificationSource, "paystack_transaction_verification");
      assert.equal(Object.keys(args.rawHeaders).length, 0);
      Object.assign(event, args);
      return { providerEvent: event };
    },
  };
  const Obligation = {
    async recordRetiredDVAFunding({ payment }) {
      counters.obligation++;
      assert.equal(payment.identity.paystackDedicatedAccountId, String(state.account.id));
      return { obligation: { _id: "obligation", type: "retired_dva_funding" } };
    },
  };
  const Tx = { findOne() { return query(funding); }, exists() { return query(false); } };
  const Money = { normalizeMinorUnitAmount(value) {
    assert.ok(Number.isSafeInteger(value) && value >= 0);
    return value;
  } };
  const Processor = load("providerEventProcessorService.js", {
    "../models/DVA": DVA, "../models/Wallet": Wallet, "../models/Transaction": Tx,
    "./paystackService": Paystack, "./paystackEventNormalizerService": Normalizer,
    "./providerEventService": EventService,
    "./financialObligationService": Obligation,
    "./walletFundingService": {
      buildFundingIdempotencyKey: () => "funding-key",
      async creditEmployerWalletFromDvaFunding(args) {
        assert.equal(state.transaction, true);
        assert.equal(args.amount, 500000);
        assert.equal(args.providerFee, 5000);
        assert.equal(args.netAmount, 495000);
        assert.equal(args.employerProfileId, active.employer);
        assert.equal(args.dvaId, active._id);
        const replay = Boolean(funding);
        if (!replay) { counters.credit++; funding = { _id: "funding-tx" }; }
        return { transaction: funding, wallet: wallets[0], idempotent: replay };
      },
    },
    "./helpers/serviceErrorHelper": { createServiceError(args) {
      return Object.assign(new Error(args.message), args);
    } },
    "../utils/money": Money,
  });

  const recoveryDeps = {
    mongoose: { connection: { name: "loqum_demo" }, Types: {
      ObjectId: class { toString() { return "check-id"; } },
    } },
    Paystack, Normalizer,
    ProviderEvent: { find() { return query(state.eventRows || []); } },
    Transaction: Tx, FinancialObligation: { exists() { return query(false); } },
    EventService, Processor, log() {},
  };
  return { raw, active, old, wallets, event, state, counters, Processor, recoveryDeps, actualEvents };
}

test("Paystack's real payload shape resolves only the new account and credits gross funding", async () => {
  const f = fixture();
  assert.equal(f.event.normalizedPayload.employerProfileId, null);
  const out = await f.Processor.processEmployerWalletFundingEvent(f.event, "claim");
  assert.equal(out.processed, true);
  assert.equal(out.wallet._id, f.active.wallet);
  assert.equal(f.counters.credit, 1);
  assert.equal(f.counters.obligation, 0);
  assert.equal(f.state.fetches, 1);
  assert.ok(f.state.queries.every(q => q.$or.every(p => !p.paystackCustomerId && !p.paystackCustomerCode)));
  assert.ok(f.state.queries.every(q => q.$or.some(p => p.accountNumber === f.active.accountNumber)));
});

test("case/spacing differences are not bank identity conflicts", async () => {
  const f = fixture();
  f.state.verifiedRaw.authorization.receiver_bank = " test   BANK ";
  f.state.account.bank.name = "TEST BANK";
  const result = await f.Processor.processEmployerWalletFundingEvent(f.event, "claim");
  assert.equal(result.processed, true);
});

test("conflicts within original raw evidence are not discarded", async () => {
  const f = fixture();
  f.raw.dedicated_account = { bank: { name: "Another Bank" } };
  const identity = Normalizer.getDVAFundingDetails(f.event.rawPayload);
  assert.ok(identity.identityConflicts.includes("receiving bank names"));
  await assert.rejects(f.Processor.verifyDVAFundingPayment(f.event),
    { code: "DVA_FUNDING_ORIGINAL_IDENTITY_INVALID" });
});

test("verification bank name conflicts with original", async () => {
  const f = fixture();
  f.state.verifiedRaw.authorization.receiver_bank = "Another Bank";
  await assert.rejects(f.Processor.verifyDVAFundingPayment(f.event),
    { code: "DVA_FUNDING_PROVIDER_IDENTITY_MISMATCH" });
});

test("bank name missing from verification cannot enable fallback", async () => {
  const f = fixture();
  delete f.state.verifiedRaw.authorization.receiver_bank;
  await assert.rejects(f.Processor.processEmployerWalletFundingEvent(f.event, "claim"),
    { code: "DVA_FUNDING_ROUTING_IDENTITY_INCOMPLETE" });
  assert.equal(f.counters.link, 0);
});

test("receiver missing from verification cannot enable fallback", async () => {
  const f = fixture();
  delete f.state.verifiedRaw.authorization.receiver_bank_account_number;
  await assert.rejects(f.Processor.processEmployerWalletFundingEvent(f.event, "claim"),
    { code: "DVA_FUNDING_ROUTING_IDENTITY_INCOMPLETE" });
});

test("same customer and different historical account are distinct", async () => {
  const f = fixture();
  f.raw.authorization.receiver_bank_account_number = f.old.accountNumber;
  f.state.verifiedRaw.authorization.receiver_bank_account_number = f.old.accountNumber;
  f.event.normalizedPayload.accountNumber = f.old.accountNumber;
  f.state.account = { ...f.state.account, id: f.old.paystackDedicatedAccountId,
    account_number: f.old.accountNumber, assigned: false, customer: null };
  const out = await f.Processor.processEmployerWalletFundingEvent(f.event, "claim");
  assert.equal(out.historicalFinancialObligation, true);
  assert.equal(out.wallet._id, f.old.wallet);
  assert.equal(f.counters.obligation, 1);
  assert.equal(f.counters.credit, 0);
});

test("same receiving number across historical rows is ambiguous, even if one is active", async () => {
  const f = fixture();
  f.old.accountNumber = f.active.accountNumber;
  await assert.rejects(f.Processor.processEmployerWalletFundingEvent(f.event, "claim"),
    { code: "DVA_FUNDING_HISTORICAL_ACCOUNT_AMBIGUOUS" });
  assert.equal(f.state.fetches, 0);
  assert.equal(f.counters.link, 0);
});

test("existing provider account mismatches block credit before ownership linking", async () => {
  const cases = [
    a => { a.account_number = "9999999999"; },
    a => { a.customer.id = 999; },
    a => { a.customer.customer_code = "CUS_other"; },
    a => { a.customer = {}; },
    a => { a.bank.name = "Another Bank"; },
    a => { a.bank.id = 999; },
    a => { a.domain = "live"; },
  ];
  for (const modify of cases) {
    const f = fixture();
    modify(f.state.account);
    await assert.rejects(f.Processor.processEmployerWalletFundingEvent(f.event, "claim"),
      { code: "DVA_FUNDING_PROVIDER_ACCOUNT_MISMATCH" });
    assert.equal(f.counters.link, 0);
    assert.equal(f.counters.credit, 0);
  }
});

test("unassigned active DVA does not credit or link", async () => {
  const f = fixture();
  f.state.account.assigned = false;
  await assert.rejects(f.Processor.processEmployerWalletFundingEvent(f.event, "claim"),
    { code: "DVA_FUNDING_PROVIDER_ACCOUNT_UNCONFIRMED" });
  assert.equal(f.counters.link, 0);
});

test("wrong local mode, customer, bank and pre-linked wallet fail before credit", async () => {
  const cases = [
    [f => { f.active.metadata.assignmentMode = "live"; }, "DVA_FUNDING_ACCOUNT_MODE_MISMATCH"],
    [f => { f.active.paystackCustomerId = 999; }, "DVA_FUNDING_HISTORICAL_IDENTITY_MISMATCH"],
    [f => { f.active.bankName = "Other Bank"; }, "DVA_FUNDING_HISTORICAL_IDENTITY_MISMATCH"],
    [f => { f.event.wallet = f.old.wallet; }, "DVA_FUNDING_EXISTING_OWNERSHIP_MISMATCH"],
  ];
  for (const [modify, code] of cases) {
    const f = fixture();
    modify(f);
    await assert.rejects(f.Processor.processEmployerWalletFundingEvent(f.event, "claim"), { code });
    assert.equal(f.counters.credit, 0);
    assert.equal(f.state.fetches, 0);
  }
});

test("transactional lookup rechecks ambiguity after independently fetching the provider account", async () => {
  const f = fixture();
  const fetch = f.recoveryDeps.Paystack.fetchDedicatedVirtualAccount;
  f.recoveryDeps.Paystack.fetchDedicatedVirtualAccount = async id => {
    const account = await fetch(id);
    f.old.accountNumber = f.active.accountNumber;
    return account;
  };
  await assert.rejects(f.Processor.processEmployerWalletFundingEvent(f.event, "claim"),
    { code: "DVA_FUNDING_HISTORICAL_ACCOUNT_AMBIGUOUS" });
  assert.equal(f.counters.credit, 0);
});

test("unresolved alternate assignment evidence still requires review", async () => {
  const f = fixture();
  f.state.reviewConflict = true;
  await assert.rejects(f.Processor.processEmployerWalletFundingEvent(f.event, "claim"),
    { code: "DVA_FUNDING_ASSIGNMENT_REVIEW_REQUIRED" });
  assert.equal(f.counters.link, 0);
});

test("strong receiving account ID continues without an extra lookup", async () => {
  const f = fixture();
  f.raw.dedicated_account_id = f.active.paystackDedicatedAccountId;
  f.state.verifiedRaw.dedicated_account_id = f.active.paystackDedicatedAccountId;
  f.event.normalizedPayload.paystackDedicatedAccountId = String(f.active.paystackDedicatedAccountId);
  await f.Processor.processEmployerWalletFundingEvent(f.event, "claim");
  assert.equal(f.state.fetches, 0);
  assert.equal(f.counters.credit, 1);
});

test("duplicate delivery rejects inconsistent receiving bank names", () => {
  const f = fixture();
  assert.doesNotThrow(() => f.actualEvents.assertMatchingDVAFundingEvidence(f.event, {
    dvaFundingEvidence: { ...f.event.normalizedPayload, bankName: " TEST BANK " },
  }));
  assert.throws(() => f.actualEvents.assertMatchingDVAFundingEvidence(f.event, {
    dvaFundingEvidence: { ...f.event.normalizedPayload, bankName: "Another Bank" },
  }), /conflicting bankName/);
});

test("historical obligation validates fallback's independently confirmed ID and bank name", () => {
  const f = fixture();
  const Obligation = load("financialObligationService.js", {});
  const payment = {
    mode: "test", countryCode: "NG", currency: "NGN", bankNameFallback: true,
    identity: { paystackCustomerId: String(f.old.paystackCustomerId),
      paystackDedicatedAccountId: String(f.old.paystackDedicatedAccountId),
      accountNumber: f.old.accountNumber, bankName: f.old.bankName },
  };
  assert.doesNotThrow(() => Obligation.assertHistoricalDVA({
    dva: f.old, wallet: f.wallets[1], payment,
  }));
  assert.throws(() => Obligation.assertHistoricalDVA({
    dva: f.old, wallet: f.wallets[1],
    payment: { ...payment, identity: { ...payment.identity, bankName: "Another Bank" } },
  }), { code: "FINANCIAL_OBLIGATION_DVA_IDENTITY_MISMATCH" });
});

test("recovery requires explicit database, reference and mode", () => {
  assert.throws(() => Recovery.parseArgs(["--check"]));
  assert.throws(() => Recovery.parseArgs(["--database=x", "--reference=y", "--check", "--recover"]));
  assert.equal(Recovery.parseArgs(["--database=loqum_demo", "--reference=y", "--check"]).recover, false);
});

test("recovery check is read-only; rejects live or wrong database before provider calls", async () => {
  const f = fixture();
  const args = { database: "loqum_demo", reference: f.raw.reference, recover: false };
  let verifyCalls = 0;
  const verify = f.recoveryDeps.Paystack.verifyTransaction;
  f.recoveryDeps.Paystack.verifyTransaction = async ref => { verifyCalls++; return verify(ref); };
  await assert.rejects(Recovery.run({ ...args, database: "wrong" }, f.recoveryDeps), /Wrong database/);
  f.recoveryDeps.Paystack.getMode = () => "live";
  await assert.rejects(Recovery.run(args, f.recoveryDeps), /test mode/);
  assert.equal(verifyCalls, 0);
  f.recoveryDeps.Paystack.getMode = () => "test";
  const result = await Recovery.run(args, f.recoveryDeps);
  assert.equal(result.checked, true);
  assert.equal(f.counters.writes, 0);
  assert.equal(f.counters.credit, 0);
  assert.equal(f.counters.link, 0);
});

test("recovery imports verified API evidence only if missing; repeated processed record is skipped", async () => {
  const f = fixture();
  f.recoveryDeps.Processor.processProviderEvent = async () => {
    const result = await f.Processor.processEmployerWalletFundingEvent(f.event, "claim");
    f.state.eventRows = [f.event];
    return result;
  };
  const args = { database: "loqum_demo", reference: f.raw.reference, recover: true };
  const result = await Recovery.run(args, f.recoveryDeps);
  assert.equal(result.processed, true);
  assert.equal(f.counters.writes, 1);
  assert.equal(f.counters.credit, 1);
  const again = await Recovery.run(args, f.recoveryDeps);
  assert.equal(again.skipped, true);
  assert.equal(f.counters.writes, 1);
  assert.equal(f.counters.credit, 1);
});

test("recovery will not override failed terminal or in-flight records", async () => {
  for (const status of ["failed", "processing"]) {
    const f = fixture();
    f.event.status = status;
    f.state.eventRows = [f.event];
    const result = await Recovery.run(
      { database: "loqum_demo", reference: f.raw.reference, recover: true }, f.recoveryDeps);
    assert.equal(result.skipped, true);
    assert.equal(f.counters.writes, 0);
    assert.equal(f.counters.credit, 0);
  }
});
