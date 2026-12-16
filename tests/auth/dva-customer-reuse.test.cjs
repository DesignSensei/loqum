// tests/auth/dva-customer-reuse.test.cjs

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");

function load(file, deps) {
  const module = {
    exports: {},
  };

  vm.runInNewContext(
    fs.readFileSync(
      path.resolve(__dirname, "../../", file),
      "utf8"
    ),
    {
      module,
      Date,
      process,

      require(name) {
        if (!(name in deps)) {
          throw new Error(
            "Unexpected dependency: " + name
          );
        }

        return deps[name];
      },
    }
  );

  return module.exports;
}

const at = new Date("2026-01-01");

const oldMeta = {
  userId: "user",

  employerProfileId: "old",

  walletId: "wallet-old",

  countryCode: "NG",

  currency: "NGN",
};

const proof = {
  originDvaId: "old-dva",

  customerId: 10,

  customerCode: "CUS_test",
};

function fixture({
  mode = "test",
  conflict = false,
  foreign = false,
  assigned = null,
  noEvidence = false,
  wrongAccount = false,
} = {}) {
  const email = "owner@example.org";

  const customer = {
    id: 10,

    customer_code: "CUS_test",

    email,

    domain: mode,

    metadata: oldMeta,

    dedicated_account: assigned,
  };

  const old = {
    _id: "old-dva",

    ownerUser: foreign ? "other" : "user",

    employer: "old",

    wallet: "wallet-old",

    countryCode: "NG",

    currency: "NGN",

    status: "deactivated",

    paystackCustomerId: 10,

    paystackCustomerCode: "CUS_test",

    paystackDedicatedAccountId: 20,

    accountNumber: "1234567890",

    retirementStartedAt: at,

    retirementConfirmedAt: at,

    deactivatedAt: at,

    retirementResolution: "provider_unassigned",

    metadata: {
      assignmentEmail: email,

      assignmentMode: mode,

      requestedWith: oldMeta,

      retirementConfirmation: {
        assigned: false,
        mode,
      },
    },
  };

  const account = {
    id: 21,

    account_number: "9876543210",

    account_name: "Owner",

    currency: "NGN",

    assigned: true,

    active: true,

    bank: {
      id: 1,

      slug: "test-bank",

      name: "Bank",
    },

    customer,
  };

  const pending = {
    _id: "new-dva",

    ownerUser: "user",

    employer: "new",

    wallet: "wallet-new",

    countryCode: "NG",

    currency: "NGN",

    status: "pending",

    providerSlug: "test-bank",

    requestedAt: at,

    metadata: {
      assignmentEmail: email,

      assignmentMode: mode,

      requestedWith: {
        ...oldMeta,

        employerProfileId: "new",

        walletId: "wallet-new",

        email,
      },

      assignmentDispatchState: "dispatch_started",

      assignmentDispatchStartedAt: at,

      assignmentSubmissionOutcome: "acknowledged",

      assignmentAcknowledgedAt: at,

      customerReuse: proof,
    },
  };

  const writes = [];

  let fetched = 0;

  const service = load(
    "services/dvaService.js",

    {
      crypto: require("node:crypto"),

      "../models/DVA": {
        find: async () => [old],

        findById: async () => old,

        exists: async () => conflict,

        findOneAndUpdate: async (filter, update) => {
          writes.push({
            filter,
            update,
          });

          return {
            ...pending,
            ...update.$set,
          };
        },
      },

      "../models/KYCVerification": {},

      "../config/sandboxOnboarding": {},

      "../models/EmployerProfile": {
        exists: async () => true,
      },

      "../models/User": {},

      "../models/Wallet": {
        findOne: async () => ({
          _id: pending.wallet,
        }),
      },

      "./walletService": {},

      "../utils/logger": {},

      "./helpers/serviceErrorHelper": {
        createServiceError: data =>
          Object.assign(
            new Error(data.message),
            data
          ),
      },

      "./paystackService": {
        getMode: () => mode,

        fetchPaystackCustomer: async () => customer,

        fetchDedicatedVirtualAccount: async () => {
          fetched++;

          return wrongAccount
            ? {
                ...account,
                account_number: "0000000000",
              }
            : account;
        },
      },
    }
  );

  if (!noEvidence) {
    pending.metadata.customerReuseEvidence =
      service.reuseAccountEvidence(account);
  }

  return {
    service,

    pending,

    writes,

    old,

    get fetched() {
      return fetched;
    },
  };
}

const review = {
  code: "DVA_CUSTOMER_REUSE_REVIEW_REQUIRED",
};

test(
  "reuse uses the existing verified customer in both modes",
  async () => {
    for (const mode of ["test", "live"]) {
      const {
        service,
        pending,
      } = fixture({ mode });

      const actual =
        await service.findReusableCustomer(
          pending,
          "owner@example.org"
        );

      assert.equal(
        actual.customerCode,
        proof.customerCode
      );

      assert.equal(
        actual.originDvaId,
        proof.originDvaId
      );
    }
  }
);

test(
  "other account owner cannot reuse customer",
  async () => {
    const {
      service,
      pending,
    } = fixture({
      foreign: true,
    });

    await assert.rejects(
      service.findReusableCustomer(
        pending,
        "owner@example.org"
      ),
      review
    );
  }
);

test(
  "assigned previous provider account blocks new request",
  async () => {
    const {
      service,
      pending,
    } = fixture({
      assigned: {
        id: 20,
        assigned: true,
      },
    });

    await assert.rejects(
      service.findReusableCustomer(
        pending,
        "owner@example.org"
      ),
      review
    );
  }
);

test(
  "known unassigned historical provider account permits request",
  async () => {
    const {
      service,
      pending,
    } = fixture({
      assigned: {
        id: 20,
        assigned: false,
      },
    });

    assert.equal(
      (
        await service.findReusableCustomer(
          pending,
          "owner@example.org"
        )
      ).customerId,
      10
    );
  }
);

test(
  "activation uses the exact captured account and original new wallet",
  async () => {
    const {
      service,
      pending,
      writes,
      old,
    } = fixture();

    const result =
      await service.reconcileReusedCustomerDVA(
        pending
      );

    assert.equal(
      result.status,
      "active"
    );

    assert.equal(
      result.paystackDedicatedAccountId,
      21
    );

    assert.equal(
      writes[0].filter.wallet,
      "wallet-new"
    );

    assert.equal(
      old.status,
      "deactivated"
    );

    assert.equal(
      old.accountNumber,
      "1234567890"
    );
  }
);

test(
  "historical account conflict prevents any activation write",
  async () => {
    const {
      service,
      pending,
      writes,
    } = fixture({
      conflict: true,
    });

    await assert.rejects(
      service.reconcileReusedCustomerDVA(
        pending
      ),
      review
    );

    assert.equal(
      writes.length,
      0
    );
  }
);

test(
  "timeout without captured account cannot be recovered by customer alone",
  async () => {
    const f = fixture({
      noEvidence: true,
    });

    await assert.rejects(
      f.service.reconcileReusedCustomerDVA(
        f.pending
      ),
      review
    );

    assert.equal(
      f.fetched,
      0
    );

    assert.equal(
      f.writes.length,
      0
    );
  }
);

test(
  "mismatched independent provider read blocks activation",
  async () => {
    const f = fixture({
      wrongAccount: true,
    });

    await assert.rejects(
      f.service.reconcileReusedCustomerDVA(
        f.pending
      ),
      review
    );

    assert.equal(
      f.writes.length,
      0
    );
  }
);

test(
  "retiring account recovery does not reactivate it",
  async () => {
    const f = fixture();

    f.pending.status = "retiring";

    f.pending.retirementStartedAt = at;

    await f.service.reconcileReusedCustomerDVA(
      f.pending
    );

    assert.equal(
      f.writes[0].filter.status,
      "retiring"
    );

    assert.equal(
      f.writes[0].update.$set.status,
      undefined
    );

    assert.ok(
      f.writes[0].update.$set[
        "metadata.retirementAssignmentReconciledAt"
      ]
    );
  }
);

test(
  "shared customer webhook cannot drive legacy assignment mutation",
  async () => {
    const f = fixture({
      conflict: true,
    });

    await assert.rejects(
      f.service.resolveAssignmentDVA({
        normalizedPayload: {
          paystackCustomerId: 10,
        },
      }),
      review
    );

    assert.equal(
      f.writes.length,
      0
    );
  }
);

test(
  "existing-customer endpoint does not send replacement customer metadata",
  async () => {
    const service = load(
      "services/paystackService.js",
      {
        axios: {},
      }
    );

    service.getPreferredDVABank =
      () => "test-bank";

    let request;

    service.request = async input => {
      request = input;

      return {
        data: {
          id: 21,
        },
      };
    };

    assert.equal(
      (
        await service.createDVAForExistingCustomer({
          customerCode: "CUS_test",
        })
      ).id,
      21
    );

    assert.equal(
      request.path,
      "/dedicated_account"
    );

    assert.equal(
      request.method,
      "post"
    );

    assert.equal(
      request.data.customer,
      "CUS_test"
    );

    assert.deepEqual(
      Object.keys(request.data).sort(),
      [
        "customer",
        "preferred_bank",
      ]
    );
  }
);
