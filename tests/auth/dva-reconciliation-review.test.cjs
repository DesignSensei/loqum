// tests/auth/dva-reconciliation-review.test.cjs

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function extract(file, start, end) {
  const source = fs.readFileSync(
    path.resolve(__dirname, "../..", file),
    "utf8"
  );

  const a = source.indexOf(start);

  const b = source.indexOf(
    end,
    a + start.length
  );

  assert.ok(
    a >= 0 && b > a,
    "Missing method boundaries: " + start
  );

  return source.slice(a, b);
}

const processorFile =
  "services/providerEventProcessorService.js";

const isolation = extract(
  processorFile,
  "  static async assertDVAReviewIsolation(",
  "  static async resolveDVAFundingRouting("
);

const funding = extract(
  processorFile,
  "  static async processEmployerWalletFundingEvent(",
  "  /* ───────────────────────────────"
);

const classification = extract(
  processorFile,
  "  static isManualDVAReviewFailure(",
  "  static isRetryableProcessingError("
);

const duplicate = extract(
  "services/providerEventService.js",
  "  static async hasOtherVerifiedCharge(",
  "  static async linkDVAFundingRouting("
);

const event = {
  _id: "event-a",

  providerFee: 10,

  netAmount: 990,
};

const payment = {
  providerReference: "ref-a",

  countryCode: "NG",

  currency: "NGN",

  mode: "test",

  amount: 1000,

  providerFee: 10,

  netAmount: 990,
};

const retired = {
  _id: "dva-a",

  employer: "business-a",

  status: "deactivated",

  paystackDedicatedAccountId: 12,

  accountNumber: "1234567890",

  paystackCustomerId: 5,

  paystackCustomerCode: "CUS_shared",
};

function fixture({
  duplicateFound = false,
  conflicts = [],
  active = false,
} = {}) {
  const observed = {
    duplicate: [],
    conflicts: [],
    linked: 0,
    credits: 0,
    obligations: 0,
  };

  const session = {};

  const dva = {
    ...retired,

    ...(active
      ? { status: "active" }
      : {}),
  };

  const wallet = {
    _id: "wallet-a",
  };

  const routing = {
    employer: dva.employer,
    dva: dva._id,
    wallet: wallet._id,
  };

  function query(value, entry) {
    return {
      session(s) {
        entry.session = s;

        return this;
      },

      then(resolve, reject) {
        return Promise.resolve(value).then(
          resolve,
          reject
        );
      },
    };
  }

  const context = {
    ProviderEvent: {
      exists(filter) {
        const entry = { filter };

        observed.duplicate.push(entry);

        return query(
          duplicateFound,
          entry
        );
      },
    },

    DVA: {
      exists(filter) {
        const entry = { filter };

        observed.conflicts.push(entry);

        return query(
          conflicts.shift() || null,
          entry
        );
      },
    },

    Transaction: {
      findOne() {
        return query(null, {});
      },
    },

    WalletFundingService: {
      buildFundingIdempotencyKey:
        () => "funding-key",

      async creditEmployerWalletFromDvaFunding(
        input
      ) {
        observed.credits++;

        observed.creditInput = input;

        return {
          wallet,

          transaction: {
            _id: "tx-a",
          },
        };
      },
    },

    FinancialObligationService: {
      async recordRetiredDVAFunding() {
        observed.obligations++;

        return {
          obligation: {
            _id: "obligation-a",

            type: "retired_dva_funding",
          },
        };
      },
    },

    event,
    payment,
    dva,
    wallet,
    routing,
    session,
    observed,

    module: {
      exports: {},
    },
  };

  vm.runInNewContext(
    [
      "class ProviderEventService {",

      duplicate,

      "static async linkDVAFundingRouting() { observed.linked++; return event; }",

      "static async runWithOptionalTransaction(options, fn) { return fn(session); }",

      "static async getProviderEventById() { return event; }",

      "static assertActiveProcessingClaim() {}",

      "static async markProcessed() { return { providerEvent: event }; }",

      "}",

      "class ProviderEventProcessorService {",

      isolation,

      funding,

      classification,

      "static createProcessingError(data) { return Object.assign(new Error(data.message), data); }",

      "static getOperationCurrentTime() { return new Date(); }",

      "static async verifyDVAFundingPayment() { return payment; }",

      "static async resolveDVAFundingRouting() { return { routing, dva, wallet }; }",

      "}",

      "module.exports = ProviderEventProcessorService;",
    ].join("\n"),

    context
  );

  return {
    service: context.module.exports,
    dva,
    session,
    observed,
  };
}

test(
  "reference conflicts stop processing before ownership is linked",

  async () => {
    const f = fixture({
      duplicateFound: true,
    });

    await assert.rejects(
      f.service.processEmployerWalletFundingEvent(
        event,
        "claim"
      ),

      {
        code:
          "DVA_FUNDING_DUPLICATE_CHARGE_REVIEW_REQUIRED",

        retryable: false,
      }
    );

    assert.equal(
      f.observed.linked,
      0
    );

    assert.equal(
      f.observed.credits,
      0
    );

    assert.equal(
      f.observed.duplicate[0].filter.providerReference,
      payment.providerReference
    );

    assert.equal(
      f.observed.duplicate[0].filter._id.$ne,
      event._id
    );
  }
);

test(
  "conflicting captured DVA evidence stops processing before any disposition",

  async () => {
    const f = fixture({
      conflicts: [
        { _id: "dva-b" },
      ],
    });

    await assert.rejects(
      f.service.processEmployerWalletFundingEvent(
        event,
        "claim"
      ),

      {
        code:
          "DVA_FUNDING_ASSIGNMENT_REVIEW_REQUIRED",

        retryable: false,
      }
    );

    assert.equal(f.observed.linked, 0);

    assert.equal(f.observed.obligations, 0);

    assert.equal(f.observed.credits, 0);
  }
);

test(
  "recheck inside financial transaction stops newly detected conflict",

  async () => {
    const f = fixture({
      conflicts: [
        null,
        { _id: "dva-b" },
      ],
    });

    await assert.rejects(
      f.service.processEmployerWalletFundingEvent(
        event,
        "claim"
      ),

      {
        code:
          "DVA_FUNDING_ASSIGNMENT_REVIEW_REQUIRED",
      }
    );

    assert.equal(f.observed.linked, 1);

    assert.equal(f.observed.credits, 0);

    assert.equal(f.observed.obligations, 0);

    assert.equal(
      f.observed.conflicts[1].session,
      f.session
    );

    assert.equal(
      f.observed.duplicate[1].session,
      f.session
    );
  }
);

test(
  "unambiguous retired payment retains existing obligation path without credit",

  async () => {
    const f = fixture();

    const result =
      await f.service.processEmployerWalletFundingEvent(
        event,
        "claim"
      );

    assert.equal(
      result.historicalFinancialObligation,
      true
    );

    assert.equal(
      f.observed.obligations,
      1
    );

    assert.equal(
      f.observed.credits,
      0
    );
  }
);

test(
  "retired account check includes captured account and unresolved shared customer",

  async () => {
    const f = fixture();

    await f.service.assertDVAReviewIsolation(
      event,
      payment,
      f.dva,
      f.session
    );

    const filter =
      f.observed.conflicts[0].filter;

    assert.equal(
      filter._id.$ne,
      f.dva._id
    );

    assert.equal(
      filter["metadata.assignmentMode"],
      "test"
    );

    assert.ok(
      filter.$or.some(
        condition =>
          condition[
            "metadata.customerReuseEvidence.accountId"
          ] === 12
      )
    );

    assert.ok(
      filter.$or.some(
        condition =>
          condition[
            "metadata.customerReuseEvidence.accountNumber"
          ] === f.dva.accountNumber
      )
    );

    const unresolved = filter.$or.find(
      condition => condition.status
    );

    assert.equal(
      unresolved["metadata.assignmentDispatchState"],
      "dispatch_started"
    );

    assert.ok(
      unresolved.$or.some(
        condition =>
          condition[
            "metadata.customerReuse.customerCode"
          ] === "CUS_shared"
      )
    );
  }
);

test(
  "an active account is not blocked by customer identity alone",

  async () => {
    const f = fixture({
      active: true,
    });

    const result =
      await f.service.processEmployerWalletFundingEvent(
        event,
        "claim"
      );

    assert.equal(
      result.processed,
      true
    );

    assert.ok(
      f.observed.conflicts[0].filter.$or.every(
        condition => !condition.status
      )
    );

    assert.equal(
      f.observed.credits,
      1
    );

    assert.equal(
      f.observed.creditInput.dvaId,
      f.dva._id
    );

    assert.equal(
      f.observed.creditInput.employerProfileId,
      f.dva.employer
    );

    assert.equal(
      f.observed.obligations,
      0
    );
  }
);

test(
  "immutable missing destination and reuse conflicts require manual review, not ordinary outages",

  () => {
    const { service } = fixture();

    assert.equal(
      service.isManualDVAReviewFailure(
        {
          eventCategory:
            "employer_wallet_funding",
        },

        {
          code:
            "DVA_FUNDING_DESTINATION_REQUIRED",
        }
      ),

      true
    );

    assert.equal(
      service.isManualDVAReviewFailure(
        {
          eventCategory: "dva_assignment",
        },

        {
          code:
            "DVA_CUSTOMER_REUSE_REVIEW_REQUIRED",
        }
      ),

      true
    );

    assert.equal(
      service.isManualDVAReviewFailure(
        {
          eventCategory:
            "employer_wallet_funding",
        },

        {
          code:
            "DVA_FUNDING_PROVIDER_SUCCESS_UNCONFIRMED",
        }
      ),

      false
    );
  }
);
