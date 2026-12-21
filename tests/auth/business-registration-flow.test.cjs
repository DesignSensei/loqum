// tests/auth/business-registration-flow.test.cjs

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function load(relative, dependencies, enable = false) {
  const filename = path.resolve(
    __dirname,
    "../..",
    relative
  );

  const source = fs.readFileSync(filename, "utf8");

  const module = { exports: {} };

  vm.runInNewContext(source, {
      process: {
        env: enable == null ? {} : {
          LOQUM_REPEAT_BUSINESS_REGISTRATION_ENABLED: String(enable)
        },
      },
      module,
      Date,

      require(name) {
        if (!(name in dependencies)) {
          throw new Error("Missing dependency: " + name);
        }

        return dependencies[name];
      },
    },
    { filename }
  );

  return module.exports;
}

const session = {};

const id = "507f1f77bcf86cd799439011";

function policy({
  mode = "repeat",
  owned = false,
  member = false,
  enabled = false,
} = {}) {
  return load(
    "services/businessRegistrationService.js",
    {
      "./businessRegistrationEligibilityService": {
        async getEligibility() {
          return {
            canRegisterBusiness: mode !== null,
            registrationMode: mode,
            blockers: [],
          };
        },
      },

      "../models/EmployerProfile": {
        exists(filter) {
          assert.equal(filter.user, id);
          assert.equal(filter.accountStatus, "closed");
          assert.ok(filter.closedAt.$gte instanceof Date);

          return {
            session(s) {
              assert.equal(s, session);
              return owned;
            },
          };
        },
      },

      "../models/EmployerMember": {
        exists(filter) {
          assert.equal(filter.isCurrent, false);
          assert.equal(filter.accountStatus, "removed");
          assert.ok(filter.removedAt.$gte instanceof Date);

          return {
            session(s) {
              assert.equal(s, session);
              return member;
            },
          };
        },
      },

      "./helpers/serviceErrorHelper": {
        createServiceError(data) {
          return Object.assign(
            new Error(data.message),
            data
          );
        },
      },
    },
    enabled
  );
}

test(
  "disabled gate hides registration and refuses direct service calls",
  async () => {
    const service = policy();

    assert.equal(
      await service.canStartRepeat(id),
      false
    );

    await assert.rejects(
      service.assertRepeatRegistration(id),
      {
        code: "BUSINESS_REGISTRATION_NOT_ENABLED",
      }
    );
  }
);

test(
  "enabled fixture permits only eligible repeat accounts",
  async () => {
    const service = policy({
      enabled: true,
    });

    assert.equal(
      await service.canStartRepeat(id),
      true
    );

    assert.equal(
      (
        await service.assertRepeatRegistration(id, {
          session,
        })
      ).registrationMode,
      "repeat"
    );

    for (const mode of ["initial", null]) {
      const denied = policy({
        enabled: true,
        mode,
      });

      assert.equal(
        await denied.canStartRepeat(id),
        false
      );

      await assert.rejects(
        denied.assertRepeatRegistration(id),
        {
          code: "BUSINESS_REGISTRATION_INELIGIBLE",
        }
      );
    }
  }
);

test(
  "CAC evidence predating closure or removal cannot be consumed",
  async () => {
    const evidence = {
      lookupStartedAt: new Date(Date.now() - 10000),
    };

    assert.equal(
      await policy({
        owned: true,
      }).hasFreshRepeatEvidence(
        id,
        evidence,
        session
      ),
      false
    );

    assert.equal(
      await policy({
        member: true,
      }).hasFreshRepeatEvidence(
        id,
        evidence,
        session
      ),
      false
    );

    assert.equal(
      await policy().hasFreshRepeatEvidence(
        id,
        evidence,
        session
      ),
      true
    );

    for (const invalid of [
      null,
      {},
      {
        lookupStartedAt: "invalid",
      },
      {
        lookupStartedAt: new Date(Date.now() + 10000),
      },
    ]) {
      assert.equal(
        await policy().hasFreshRepeatEvidence(
          id,
          invalid,
          session
        ),
        false
      );
    }
  }
);

test(
  "registration activation requires explicit opt-in",
  () => {
    for (const enabled of [
      null,
      false,
      "",
      "1",
      "TRUE",
    ]) {
      assert.equal(
        policy({ enabled }).isRepeatRegistrationEnabled(),
        false
      );
    }

    assert.equal(
      policy({ enabled: true }).isRepeatRegistrationEnabled(),
      true
    );
  }
);
