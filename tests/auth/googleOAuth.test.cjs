const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const root = process.env.LOQUM_TEST_ROOT || path.resolve(__dirname, "../..");
const fromRoot = (file) => require(path.join(root, file));
// No database connection, external email, OAuth tokens or log files in this suite.
const logEntries = [];
const loggerPath = require.resolve(path.join(root, "utils/logger"));
require.cache[loggerPath] = {
  id: loggerPath,
  filename: loggerPath,
  loaded: true,
  exports: { warn: (...args) => logEntries.push(args), info() {}, error() {} },
};
const emailPath = require.resolve(path.join(root, "services/emailService"));
require.cache[emailPath] = {
  id: emailPath,
  filename: emailPath,
  loaded: true,
  exports: {
    sendOTP() {
      throw new Error("Unexpected email send");
    },
  },
};
process.env.GOOGLE_CLIENT_ID = "test-client";
process.env.GOOGLE_CLIENT_SECRET = "test-secret";
process.env.GOOGLE_CALLBACK_URL = "http://localhost:3000/auth/google/callback";
const User = fromRoot("models/User");
const passport = fromRoot("node_modules/passport");
fromRoot("config/passport")(passport);
const strategy = passport._strategy("google");
const { getPostAuthRedirect } = fromRoot("utils/routeHelper");
const { requireValidGoogleOAuthState, authenticateGoogleCallback } = fromRoot(
  "middleware/googleOAuthMiddleware"
);
const { getGoogleOAuthErrorMessage } = fromRoot("utils/googleOAuthErrors");
const { generateGoogleOAuthState } = fromRoot("utils/googleOAuthState");
const profile = {
  id: "test-google",
  displayName: "Example User",
  name: { givenName: "Example", familyName: "User" },
  emails: [{ value: "test@example.com", verified: true }],
  _json: { email: "test@example.com", email_verified: true },
};
const base = {
  _id: new User()._id,
  __v: 0,
  email: "test@example.com",
  googleId: "test-google",
  role: "employer",
  authProvider: "google",
  firstName: "Example",
  lastName: "User",
  accountStatus: "active",
  isVerified: true,
  isOnboarded: true,
  twoFactorEnabled: true,
};
function verify(p = profile, context = { intent: "login" }) {
  return new Promise((resolve) =>
    strategy._verify({ session: { oauthContext: context } }, null, null, p, (error, user, info) =>
      resolve({ error, user, info })
    )
  );
}
function memoryStore(t, records) {
  const writes = [];
  t.mock.method(
    User.collection,
    "findOne",
    async (filter) =>
      records.find((row) =>
        Object.entries(filter).every(([key, value]) => String(row[key]) === String(value))
      ) || null
  );
  t.mock.method(User.collection, "updateOne", async (filter, update) => {
    writes.push({ filter, update });
    return { acknowledged: true, matchedCount: 1, modifiedCount: 1 };
  });
  t.mock.method(User.collection, "insertOne", async (doc) => {
    writes.push({ insert: doc });
    return { acknowledged: true, insertedId: doc._id };
  });
  return writes;
}
test("old employer without new fields passes actual save middleware and Google login", async (t) => {
  const writes = memoryStore(t, [{ ...base }]);
  const result = await verify();
  assert.ifError(result.error);
  assert.ok(result.user);
  assert.equal(result.user.legalNameSource, "unverified");
  assert.equal(result.user.closedAt, null);
  assert.equal(getPostAuthRedirect(result.user), "/employer/dashboard");
  assert.ok(writes.length);
  assert.equal(base.legalNameSource, undefined);
});
for (const role of ["professional", "employer"]) {
  test(`new ${role} validates and reaches onboarding`, async (t) => {
    const writes = memoryStore(t, []);
    const result = await verify(profile, { intent: "signup", role });
    assert.ifError(result.error);
    assert.ok(result.user);
    assert.equal(result.user.isOnboarded, false);
    assert.equal(result.user.twoFactorEnabled, true);
    assert.equal(result.user.legalNameSource, "unverified");
    assert.equal(result.user.firstName, role === "professional" ? "" : "Example");
    assert.equal(getPostAuthRedirect(result.user), `/onboarding/${role}`);
    assert.equal(writes.length, 1);
  });
  test(`incomplete existing ${role} authenticates without KYC approval`, async (t) => {
    memoryStore(t, [
      {
        ...base,
        role,
        isOnboarded: false,
        firstName: role === "professional" ? "" : "Example",
        lastName: role === "professional" ? "" : "User",
      },
    ]);
    const result = await verify();
    assert.ifError(result.error);
    assert.ok(result.user);
    assert.equal(getPostAuthRedirect(result.user), `/onboarding/${role}`);
  });
}
test("obsolete professional Google names fail provenance validation, with no write", async (t) => {
  const writes = memoryStore(t, [{ ...base, role: "professional" }]);
  const result = await verify();
  assert.equal(result.error?.name, "ValidationError");
  assert.ok(result.error.errors.firstName);
  assert.ok(result.error.errors.lastName);
  assert.equal(writes.length, 0);
});
for (const status of ["suspended", "deactivated", "banned", "closed", "unknown", null]) {
  test(`account status ${status} remains denied`, async (t) => {
    const writes = memoryStore(t, [{ ...base, accountStatus: status }]);
    const result = await verify();
    assert.equal(result.user, false);
    assert.equal(result.info.code, "account_unavailable");
    assert.equal(writes.length, 0);
  });
}
test("restricted account can authenticate but remains restricted", async (t) => {
  memoryStore(t, [{ ...base, accountStatus: "restricted" }]);
  const result = await verify();
  assert.ifError(result.error);
  assert.equal(result.user.accountStatus, "restricted");
});
test("unverified Google email remains denied before database access", async (t) => {
  t.mock.method(User.collection, "findOne", () => assert.fail("must not query"));
  const result = await verify({
    ...profile,
    emails: [{ value: "test@example.com" }],
    _json: { email: "test@example.com", email_verified: false },
  });
  assert.equal(result.user, false);
  assert.equal(result.info.code, "google_email_unverified");
});
test("a different linked Google identity is not overwritten", async (t) => {
  const writes = memoryStore(t, [{ ...base, googleId: "different-google" }]);
  const result = await verify();
  assert.equal(result.user, false);
  assert.equal(result.info.code, "google_account_mismatch");
  assert.equal(writes.length, 0);
});
test("new login without signup role reports signup requirement", async (t) => {
  memoryStore(t, []);
  const result = await verify();
  assert.equal(result.user, false);
  assert.equal(result.info.code, "google_signup_required");
});
test("Google email cannot verify a different saved account email", async (t) => {
  memoryStore(t, [{ ...base, email: "changed@example.com", isVerified: false }]);
  const result = await verify();
  assert.ifError(result.error);
  assert.equal(result.user.isVerified, false);
  assert.equal(result.user.email, "changed@example.com");
});
function request(context) {
  return {
    query: {},
    session: {
      oauthContext: context,
      save(cb) {
        cb();
      },
    },
  };
}
test("valid state is consumed before strategy and cannot be replayed", async () => {
  const state = generateGoogleOAuthState();
  const req = request({ state, issuedAt: Date.now(), intent: "signup", role: "professional" });
  req.query.state = state;
  let calls = 0;
  const redirects = [];
  await requireValidGoogleOAuthState(
    req,
    { redirect: (url) => redirects.push(url) },
    () => calls++
  );
  assert.equal(calls, 1);
  assert.equal(req.session.oauthContext.state, undefined);
  assert.equal(req.session.oauthContext.role, "professional");
  await requireValidGoogleOAuthState(
    req,
    { redirect: (url) => redirects.push(url) },
    () => calls++
  );
  assert.equal(calls, 1);
  assert.deepEqual(redirects, ["/login?error=google_auth_invalid"]);
});
for (const info of [
  { code: "google_email_unverified", message: "DO NOT LOG" },
  { code: "<script>", message: "DO NOT LOG" },
]) {
  test(`failed callback uses allowlisted code: ${info.code}`, async (t) => {
    logEntries.length = 0;
    t.mock.method(passport, "authenticate", (name, options, cb) => {
      assert.equal(options.session, false);
      return () => cb(null, false, info);
    });
    const req = request({ intent: "login" });
    let url;
    authenticateGoogleCallback(req, { redirect: (value) => (url = value) }, () =>
      assert.fail("must not continue")
    );
    const code = info.code === "google_email_unverified" ? info.code : "google_auth_failed";
    assert.equal(url, `/login?error=${code}`);
    assert.equal(req.session.oauthContext, undefined);
    assert.deepEqual(logEntries, [["Google OAuth rejected", { code }]]);
  });
}
test("successful callback does not establish a session before OTP", async (t) => {
  t.mock.method(passport, "authenticate", (name, options, cb) => () => cb(null, base));
  const req = request({ intent: "login" });
  let next = false;
  authenticateGoogleCallback(req, {}, () => (next = true));
  assert.ok(next);
  assert.equal(req.user, base);
  assert.equal(req.session.passport, undefined);
});
test("login renders fixed error messages and ignores arbitrary query text", async (t) => {
  const controller = fromRoot("controllers/authController");
  let locals;
  await controller.getLogin(
    { query: { error: "google_auth_invalid" }, csrfToken: () => "test" },
    { render: (view, data) => (locals = data) },
    (error) => {
      throw error;
    }
  );
  assert.equal(locals.authError, getGoogleOAuthErrorMessage("google_auth_invalid"));
  const ejs = fromRoot("node_modules/ejs");
  const fs = require("node:fs");
  const html = ejs.render(fs.readFileSync(path.join(root, "views/auth/login.ejs"), "utf8"), locals);
  assert.ok(html.includes('role="alert"'));
  assert.ok(html.includes(locals.authError));
  for (const code of ["<script>alert(1)</script>", "__proto__", "toString", [], {}])
    assert.equal(getGoogleOAuthErrorMessage(code), null);
});
