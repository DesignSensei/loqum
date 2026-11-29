const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const root = path.resolve(__dirname, "../..");
const logger = { info() {}, warn() {}, error() {} };
const emailService = { async sendOTP() {} };
// Never load the real logger/email transport or connect to MongoDB.
for (const [file, exports] of [
  ["utils/logger", logger],
  ["services/emailService", emailService],
]) {
  const id = require.resolve(path.join(root, file));
  require.cache[id] = { id, filename: id, loaded: true, exports };
}
const User = require(path.join(root, "models/User"));
const AuthService = require(path.join(root, "services/authService"));
const user = {
  _id: "507f1f77bcf86cd799439011",
  email: "developer@example.test",
  accountStatus: "active",
  isVerified: true,
  twoFactorEnabled: true,
};
function setup(t, { environment, flag, claim = true, deliveryError = false }) {
  const previous = { NODE_ENV: process.env.NODE_ENV, DEV_LOG_OTP: process.env.DEV_LOG_OTP };
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  for (const [key, value] of Object.entries({ NODE_ENV: environment, DEV_LOG_OTP: flag })) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  const printed = t.mock.method(console, "info", () => {});
  for (const method of Object.keys(logger)) t.mock.method(logger, method, () => {});
  t.mock.method(User, "findById", async () => user);
  const stored = t.mock.method(User, "findOneAndUpdate", async () => (claim ? user : null));
  const sent = t.mock.method(emailService, "sendOTP", async () => {
    assert.equal(printed.mock.callCount(), 0, "preview must follow successful delivery");
    if (deliveryError) throw new Error("Simulated delivery failure");
  });
  return { printed, stored, sent };
}
const send = () => AuthService.sendOTP(user._id, { purpose: "login_2fa", email: user.email });
test("development opt-in displays the delivered OTP without storing/logging its plaintext", async (t) => {
  const { printed, stored, sent } = setup(t, { environment: "development", flag: "true" });
  assert.equal(await send(), true);
  assert.equal(sent.mock.callCount(), 1);
  const [email, otp] = sent.mock.calls[0].arguments;
  assert.equal(email, user.email);
  assert.match(otp, /^\d{6}$/);
  assert.equal(printed.mock.callCount(), 1);
  const message = printed.mock.calls[0].arguments[0];
  assert.ok(message.startsWith("[DEV ONLY] OTP "));
  assert.deepEqual(JSON.parse(message.slice("[DEV ONLY] OTP ".length)), {
    email,
    purpose: "login_2fa",
    otp,
  });
  const challenge = stored.mock.calls[0].arguments[1].$set.otp;
  assert.notEqual(challenge, otp);
  assert.equal(
    challenge,
    AuthService.buildOTPChallenge({
      userId: user._id,
      email,
      purpose: "login_2fa",
      nonce: challenge.split(":")[3],
      otp,
    })
  );
  for (const method of Object.values(logger)) assert.equal(method.mock.callCount(), 0);
});
for (const [environment, flag] of [
  ["production", "true"],
  ["test", "true"],
  ["staging", "true"],
  [undefined, "true"],
  ["development", undefined],
  ["development", "false"],
  ["development", "TRUE"],
]) {
  test(`no preview with NODE_ENV=${environment} DEV_LOG_OTP=${flag}`, async (t) => {
    const { printed, sent } = setup(t, { environment, flag });
    assert.equal(await send(), true);
    assert.equal(sent.mock.callCount(), 1);
    assert.equal(printed.mock.callCount(), 0);
    for (const method of Object.values(logger)) assert.equal(method.mock.callCount(), 0);
  });
}
test("failed claim does not send or preview an OTP", async (t) => {
  const { printed, sent } = setup(t, { environment: "development", flag: "true", claim: false });
  await assert.rejects(send(), /could not be claimed/);
  assert.equal(sent.mock.callCount(), 0);
  assert.equal(printed.mock.callCount(), 0);
});
test("failed email delivery does not preview an OTP", async (t) => {
  const { printed, sent } = setup(t, {
    environment: "development",
    flag: "true",
    deliveryError: true,
  });
  await assert.rejects(send(), /Simulated delivery failure/);
  assert.equal(sent.mock.callCount(), 1);
  assert.equal(printed.mock.callCount(), 0);
});
