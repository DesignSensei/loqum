// tests/auth/workspace-access.test.cjs

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "../..");

const employer = {
  _id: "owner",
  role: "employer",
  accountStatus: "active",
  isVerified: true,
  isOnboarded: true,
};

function loadService({ profiles = [], members = [] } = {}) {
  function matches(record, filter) {
    return Object.entries(filter).every(([key, value]) => {
      if (value && typeof value === "object" && "$ne" in value) {
        return record[key] !== value.$ne;
      }

      return record[key] === value;
    });
  }

  const module = { exports: {} };

  const dependencies = {
    "../models/EmployerProfile": {
      async findOne(filter) {
        return profiles.find((record) => matches(record, filter)) || null;
      },

      async exists(filter) {
        return profiles.find((record) => matches(record, filter)) || null;
      },
    },

    "../models/EmployerMember": {
      findOne(filter) {
        return {
          async lean() {
            return members.find((record) => matches(record, filter)) || null;
          },
        };
      },

      async exists(filter) {
        return members.find((record) => matches(record, filter)) || null;
      },
    },

    "../utils/routeHelper": {
      getPostAuthRedirect(user) {
        if (!user) return "/login";

        if (user.role === "admin") return "/admin/dashboard";

        if (!user.isOnboarded) return "/onboarding/" + user.role;

        return "/" + user.role + "/dashboard";
      },
    },
  };

  const filename = path.join(root, "services/workspaceAccessService.js");

  vm.runInNewContext(
    fs.readFileSync(filename, "utf8"),
    {
      module,
      exports: module.exports,

      require(name) {
        if (!(name in dependencies)) {
          throw new Error("Unexpected dependency: " + name);
        }

        return dependencies[name];
      },
    },
    { filename }
  );

  return module.exports;
}

test("active business owner retains employer workspace", async () => {
  const service = loadService({
    profiles: [
      {
        _id: "business",
        user: "owner",
        accountStatus: "active",
      },
    ],
  });

  const result = await service.resolveWorkspace(employer);

  assert.equal(result.mode, "employer_workspace");
  assert.equal(result.homeUrl, "/employer/dashboard");
});

test("closed business does not close personal account", async () => {
  const service = loadService({
    profiles: [
      {
        _id: "business",
        user: "owner",
        accountStatus: "closed",
      },
    ],
  });

  const result = await service.resolveWorkspace(employer);

  assert.equal(result.mode, "account_only");
  assert.equal(result.homeUrl, "/account/overview");

  const overview = await service.buildAccountOverview(employer);

  assert.equal(overview.title, "Business closed");
  assert.equal(overview.accountStatus, "Active");
});

test("closing owner retains access to closure destination", async () => {
  const service = loadService({
    profiles: [
      {
        _id: "business",
        user: "owner",
        accountStatus: "closing",
      },
    ],
  });

  const result = await service.resolveWorkspace(employer);

  assert.equal(result.mode, "employer_closing");
  assert.equal(
    result.homeUrl,
    "/employer/business-profile?tab=closure"
  );
});

test("stale employer profile reference does not grant access", async () => {
  const service = loadService({
    profiles: [
      {
        _id: "business",
        user: "another-owner",
        accountStatus: "active",
      },
    ],
  });

  const result = await service.resolveWorkspace({
    ...employer,
    employerProfile: "business",
  });

  assert.equal(result.mode, "account_only");
});

test("current active membership retains business access", async () => {
  const service = loadService({
    profiles: [
      {
        _id: "business",
        user: "another-owner",
        accountStatus: "active",
      },
    ],

    members: [
      {
        user: "owner",
        business: "business",
        accountStatus: "active",
        isCurrent: true,
      },
    ],
  });

  const result = await service.resolveWorkspace({
    ...employer,
    employerProfile: "business",
  });

  assert.equal(result.mode, "employer_workspace");
});

test("removed member receives account-only workspace", async () => {
  const service = loadService({
    profiles: [
      {
        _id: "business",
        user: "another-owner",
        accountStatus: "active",
      },
    ],

    members: [
      {
        user: "owner",
        business: "business",
        accountStatus: "removed",
        isCurrent: false,
      },
    ],
  });

  const result = await service.resolveWorkspace({
    ...employer,
    employerProfile: "business",
  });

  assert.equal(result.mode, "account_only");
});

test("closing business denies workspace to non-owner", async () => {
  const service = loadService({
    profiles: [
      {
        _id: "business",
        user: "another-owner",
        accountStatus: "closing",
      },
    ],

    members: [
      {
        user: "owner",
        business: "business",
        accountStatus: "active",
        isCurrent: true,
      },
    ],
  });

  const result = await service.resolveWorkspace({
    ...employer,
    employerProfile: "business",
  });

  assert.equal(result.mode, "account_only");
});

test("new employer retains onboarding flow", async () => {
  const service = loadService();

  const result = await service.resolveWorkspace({
    ...employer,
    isOnboarded: false,
  });

  assert.equal(result.mode, "onboarding");
  assert.equal(result.homeUrl, "/onboarding/employer");
});

test("professional and administrator destinations remain available", async () => {
  const service = loadService();

  const professional = await service.resolveWorkspace({
    ...employer,
    role: "professional",
  });

  const admin = await service.resolveWorkspace({
    ...employer,
    role: "admin",
  });

  assert.equal(professional.mode, "professional_workspace");
  assert.equal(professional.homeUrl, "/professional/dashboard");

  assert.equal(admin.mode, "admin_workspace");
  assert.equal(admin.homeUrl, "/admin/dashboard");
});

test("restricted and closed accounts do not receive account-only access", async () => {
  const service = loadService();

  const restricted = await service.resolveWorkspace({
    ...employer,
    accountStatus: "restricted",
  });

  const closed = await service.resolveWorkspace({
    ...employer,
    accountStatus: "closed",
  });

  assert.equal(restricted.mode, "restricted");
  assert.equal(closed.mode, "guest");
  assert.equal(closed.homeUrl, "/login");
});

test("account-only sidebar excludes employer operational navigation", () => {
  const ejs = require("ejs");

  const filename = path.join(root, "views/partials/app-sidebar.ejs");

  const html = ejs.render(
    fs.readFileSync(filename, "utf8"),
    {
      user: employer,
      workspaceMode: "account_only",
      userHome: "/account/overview",
      currentPath: "/account/overview",
      employerContext: null,
    },
    { filename }
  );

  assert(html.includes('href="/account/overview"'));
  assert(html.includes('href="/account/settings"'));
  assert(!html.includes('href="/employer/'));
});
