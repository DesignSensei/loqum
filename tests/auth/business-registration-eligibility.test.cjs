// tests/auth/business-registration-eligibility.test.cjs

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const userId = "507f1f77bcf86cd799439011";
const businessId = "507f1f77bcf86cd799439012";

const employer = {
  _id: userId,
  role: "employer",
  accountStatus: "active",
  isVerified: true,
  isOnboarded: true,
  employerProfile: businessId,
};

const closed = {
  _id: businessId,
  user: userId,
  accountStatus: "closed",
  closedAt: new Date(),
};

const removed = {
  user: userId,
  business: businessId,
  isCurrent: false,
  accountStatus: "removed",
  removedAt: new Date(),
};

function load({
  user = employer,
  businesses = [],
  members = [],
  expectedSession = null,
} = {}) {
  function matches(row, filter) {
    return Object.entries(filter).every(([key, value]) => {
      if (value && typeof value === "object") {
        if ("$ne" in value) {
          return row[key] !== value.$ne;
        }

        if (value.$type === "date") {
          return row[key] instanceof Date;
        }
      }

      return row[key] === value;
    });
  }

  function query(value) {
    let actualSession = null;

    return {
      select() {
        return this;
      },

      lean() {
        return this;
      },

      session(session) {
        actualSession = session;
        return this;
      },

      then(resolve, reject) {
        return Promise.resolve()
          .then(() => {
            assert.equal(actualSession, expectedSession);
            return value;
          })
          .then(resolve, reject);
      },
    };
  }

  const dependencies = {
    mongoose: {
      isValidObjectId: (id) => /^[a-f0-9]{24}$/.test(id),
    },

    "../models/User": {
      findById: (id) =>
        query(user?._id === id ? user : null),
    },

    "../models/EmployerProfile": {
      exists: (filter) =>
        query(
          businesses.find(
            (row) => matches(row, filter)
          ) || null
        ),
    },

    "../models/EmployerMember": {
      exists: (filter) =>
        query(
          members.find(
            (row) => matches(row, filter)
          ) || null
        ),
    },
  };

  const filename = path.resolve(
    __dirname,
    "../../services/businessRegistrationEligibilityService.js"
  );

  const module = { exports: {} };

  vm.runInNewContext(
    fs.readFileSync(filename, "utf8"),
    {
      module,

      require(name) {
        if (!(name in dependencies)) {
          throw new Error(
            "Unexpected dependency: " + name
          );
        }

        return dependencies[name];
      },
    },
    { filename }
  );

  return module.exports;
}

test("closed owner may register again without resetting onboarding", async () => {
  const result = await load({
    businesses: [closed],
  }).getEligibility(userId);

  assert.equal(result.canRegisterBusiness, true);
  assert.equal(result.registrationMode, "repeat");
  assert.equal(employer.isOnboarded, true);
});

test("former member with documented removal is eligible", async () => {
  const result = await load({
    members: [removed],
  }).getEligibility(userId);

  assert.equal(result.registrationMode, "repeat");
});

test("first-time verified employer is eligible", async () => {
  const user = {
    ...employer,
    isOnboarded: false,
    employerProfile: null,
  };

  const result = await load({
    user,
  }).getEligibility(userId);

  assert.equal(result.registrationMode, "initial");
});

for (const status of [
  "active",
  "restricted",
  "suspended",
  "closing",
]) {
  test("owner with " + status + " business is denied", async () => {
    const result = await load({
      businesses: [
        {
          ...closed,
          accountStatus: status,
        },
      ],
    }).getEligibility(userId);

    assert.equal(
      result.blockers[0].code,
      "OPEN_BUSINESS_EXISTS"
    );
  });
}

for (const status of [
  "active",
  "restricted",
  "suspended",
]) {
  test("current " + status + " member is denied even without a profile pointer", async () => {
    const result = await load({
      user: {
        ...employer,
        employerProfile: null,
      },

      members: [
        {
          ...removed,
          isCurrent: true,
          accountStatus: status,
        },
      ],
    }).getEligibility(userId);

    assert.equal(
      result.blockers[0].code,
      "CURRENT_MEMBERSHIP_EXISTS"
    );
  });
}

test("unresolved historical profile is denied", async () => {
  const result = await load().getEligibility(userId);

  assert.equal(
    result.blockers[0].code,
    "BUSINESS_HISTORY_UNRESOLVED"
  );
});

test("restricted or unverified account and professional are denied", async () => {
  for (const patch of [
    { accountStatus: "restricted" },
    { isVerified: false },
    { role: "professional" },
  ]) {
    const result = await load({
      user: {
        ...employer,
        ...patch,
      },
    }).getEligibility(userId);

    assert.equal(
      result.blockers[0].code,
      "ACCOUNT_INELIGIBLE"
    );
  }
});

test("inconsistent first-time history requires reconciliation", async () => {
  const result = await load({
    user: {
      ...employer,
      isOnboarded: false,
    },

    businesses: [closed],
  }).getEligibility(userId);

  assert.equal(
    result.blockers[0].code,
    "ONBOARDING_STATE_UNRESOLVED"
  );
});

test("all database reads use the supplied session", async () => {
  const session = {};

  const result = await load({
    businesses: [closed],
    expectedSession: session,
  }).getEligibility(userId, { session });

  assert.equal(result.canRegisterBusiness, true);
});
