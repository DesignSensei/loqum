// tests/auth/dva-financial-routing.test.cjs

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const filename = path.resolve(
  __dirname,
  "../../services/providerEventProcessorService.js"
);

const source = fs.readFileSync(filename, "utf8");

const start = source.indexOf(
  "  static async resolveDVAFundingRouting("
);

const end = source.indexOf(
  "  /* ─────────────────────────────── EMPLOYER WALLET FUNDING",
  start
);

assert.ok(start >= 0);
assert.ok(end > start);

const method = source.slice(start, end);

const oldBusiness = {
  _id: "business-a",
};

const newBusiness = {
  _id: "business-b",
};

const oldWallet = {
  _id: "wallet-a",
  employer: oldBusiness._id,
  ownerType: "employer",
  countryCode: "NG",
  currency: "NGN",
  status: "closed",
};

const newWallet = {
  _id: "wallet-b",
  employer: newBusiness._id,
  ownerType: "employer",
  countryCode: "NG",
  currency: "NGN",
  status: "active",
};

const retiredDVA = {
  _id: "dva-a",
  employer: oldBusiness._id,
  wallet: oldWallet._id,
  ownerUser: "user-a",
  provider: "paystack",
  countryCode: "NG",
  currency: "NGN",

  paystackCustomerId: 100,
  paystackCustomerCode: "CUS_SHARED",

  paystackDedicatedAccountId: 200,
  accountNumber: "1234567890",
  bankId: 10,
  providerSlug: "wema-bank",

  status: "deactivated",

  retirementStartedAt: new Date(
    "2026-01-01T00:00:00Z"
  ),

  metadata: {
    assignmentMode: "test",
  },
};

const activeDVA = {
  ...retiredDVA,

  _id: "dva-b",
  employer: newBusiness._id,
  wallet: newWallet._id,

  paystackDedicatedAccountId: 201,
  accountNumber: "9876543210",

  status: "active",
  retirementStartedAt: null,
};

function matches(record, selector) {
  return Object.entries(selector).every(
    ([field, value]) => {
      if (field === "$or") {
        return value.some(
          (condition) => matches(record, condition)
        );
      }

      return String(record[field]) === String(value);
    }
  );
}

function query(result, observed) {
  let limit = Infinity;

  return {
    limit(value) {
      limit = value;
      return this;
    },

    session(value) {
      observed.push(value);
      return this;
    },

    then(resolve, reject) {
      const value = Array.isArray(result)
        ? result.slice(0, limit)
        : result;

      return Promise.resolve(value).then(
        resolve,
        reject
      );
    },
  };
}

function load(records = [retiredDVA, activeDVA]) {
  const observed = [];
  const filters = [];

  const context = {
    DVA: {
      find(filter) {
        filters.push(filter);

        return query(
          records.filter(
            (record) => matches(record, filter)
          ),
          observed
        );
      },
    },

    Wallet: {
      findById(id) {
        const wallet = [oldWallet, newWallet].find(
          (item) => item._id === id
        );

        return query(wallet, observed);
      },
    },

    module: {
      exports: {},
    },
  };

  vm.runInNewContext(
    [
      "class ProviderEventProcessorService {",

      "static createProcessingError(options) {",
      "return Object.assign(new Error(options.message), options);",
      "}",

      "static getNormalizedPayload(event) {",
      "return event.normalizedPayload || {};",
      "}",

      method,

      "}",

      "module.exports = ProviderEventProcessorService;",
    ].join("\n"),

    context,

    {
      filename,
    }
  );

  return {
    service: context.module.exports,
    observed,
    filters,
  };
}

function payment(dva = activeDVA, overrides = {}) {
  return {
    providerReference: "payment-reference-001",

    countryCode: "NG",
    currency: "NGN",
    mode: "test",

    identity: {
      paystackCustomerId: dva.paystackCustomerId,
      paystackCustomerCode: dva.paystackCustomerCode,

      paystackDedicatedAccountId:
        dva.paystackDedicatedAccountId,

      accountNumber: dva.accountNumber,
      bankId: dva.bankId,
      providerSlug: dva.providerSlug,

      ...overrides,
    },
  };
}

test(
  "shared customer identity does not make separate DVAs ambiguous",
  async () => {
    const { service, filters } = load();

    const result =
      await service.resolveDVAFundingRouting(
        {},
        payment()
      );

    assert.equal(
      result.dva._id,
      activeDVA._id
    );

    assert.equal(
      result.wallet._id,
      newWallet._id
    );

    assert.ok(
      filters[0].$or.every(
        (condition) =>
          !Object.hasOwn(
            condition,
            "paystackCustomerId"
          ) &&
          !Object.hasOwn(
            condition,
            "paystackCustomerCode"
          )
      )
    );
  }
);

test(
  "late payment resolves to original retired DVA and wallet",
  async () => {
    const { service } = load();

    const result =
      await service.resolveDVAFundingRouting(
        {},
        payment(retiredDVA)
      );

    assert.equal(
      result.dva._id,
      retiredDVA._id
    );

    assert.equal(
      result.wallet._id,
      oldWallet._id
    );
  }
);

test(
  "customer identity alone cannot select a wallet",
  async () => {
    const { service } = load();

    await assert.rejects(
      service.resolveDVAFundingRouting(
        {},
        payment(activeDVA, {
          paystackDedicatedAccountId: null,
          accountNumber: null,
        })
      ),

      {
        code:
          "DVA_FUNDING_ROUTING_IDENTITY_INCOMPLETE",
      }
    );
  }
);

test(
  "receiving account without customer identity is insufficient",
  async () => {
    const { service } = load();

    await assert.rejects(
      service.resolveDVAFundingRouting(
        {},
        payment(activeDVA, {
          paystackCustomerId: null,
          paystackCustomerCode: null,
        })
      ),

      {
        code:
          "DVA_FUNDING_ROUTING_IDENTITY_INCOMPLETE",
      }
    );
  }
);

test(
  "conflicting customer cannot claim the receiving wallet",
  async () => {
    const { service } = load();

    await assert.rejects(
      service.resolveDVAFundingRouting(
        {},
        payment(activeDVA, {
          paystackCustomerId: 999,
          paystackCustomerCode: "CUS_OTHER",
        })
      ),

      {
        code:
          "DVA_FUNDING_HISTORICAL_IDENTITY_MISMATCH",
      }
    );
  }
);

test(
  "conflicting dedicated account ID and account number are rejected",
  async () => {
    const { service } = load();

    await assert.rejects(
      service.resolveDVAFundingRouting(
        {},
        payment(activeDVA, {
          accountNumber: retiredDVA.accountNumber,
        })
      ),

      {
        code:
          "DVA_FUNDING_HISTORICAL_ACCOUNT_AMBIGUOUS",
      }
    );
  }
);

test(
  "bank and account number can resolve the correct DVA",
  async () => {
    const { service } = load();

    const result =
      await service.resolveDVAFundingRouting(
        {},
        payment(activeDVA, {
          paystackDedicatedAccountId: null,
        })
      );

    assert.equal(
      result.dva._id,
      activeDVA._id
    );
  }
);

test(
  "previously linked ownership cannot change",
  async () => {
    const { service } = load();

    await assert.rejects(
      service.resolveDVAFundingRouting(
        {
          employer: oldBusiness._id,
          wallet: oldWallet._id,
          dva: retiredDVA._id,
        },

        payment()
      ),

      {
        code:
          "DVA_FUNDING_EXISTING_OWNERSHIP_MISMATCH",
      }
    );
  }
);

test(
  "test-mode DVA cannot receive live-mode payment",
  async () => {
    const { service } = load();

    await assert.rejects(
      service.resolveDVAFundingRouting(
        {},
        {
          ...payment(),
          mode: "live",
        }
      ),

      {
        code:
          "DVA_FUNDING_ACCOUNT_MODE_MISMATCH",
      }
    );
  }
);

test(
  "all historical routing reads use the supplied session",
  async () => {
    const { service, observed } = load();

    const session = {};

    await service.resolveDVAFundingRouting(
      {},
      payment(),
      { session }
    );

    assert.equal(observed.length, 2);

    assert.ok(
      observed.every(
        (value) => value === session
      )
    );
  }
);
