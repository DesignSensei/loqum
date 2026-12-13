const test = require("node:test");
const assert = require("node:assert/strict");
const { levelOf, activeAdmin, superAdmin, sessionMatches } = require("../utils/adminAccess");
const legacy = { role: "admin", accountStatus: "active", isVerified: true };
test("legacy admin remains operational but does not become Super Admin", () => {
  assert.equal(activeAdmin(legacy), true);
  assert.equal(levelOf(legacy), "admin");
  assert.equal(superAdmin(legacy), false);
});
test("only active, verified, non-pending Super Admins can manage access", () => {
  const owner = { ...legacy, adminLevel: "super_admin" };
  assert.equal(superAdmin(owner), true);
  for (const denied of [{ accountStatus: "suspended" }, { accountStatus: "deactivated" }, { isVerified: false }, { adminInvitationPending: true }, { role: "employer" }, { adminSessionVersion: -1 }]) {
    assert.equal(superAdmin({ ...owner, ...denied }), false);
  }
});
test("administrator session version invalidates old sessions, including after restore", () => {
  assert.equal(sessionMatches(legacy, "legacy-id"), true);
  const changed = { ...legacy, adminSessionVersion: 2 };
  assert.equal(sessionMatches(changed, "legacy-id"), false);
  assert.equal(sessionMatches(changed, { id: "id", adminVersion: 1 }), false);
  assert.equal(sessionMatches(changed, { id: "id", adminVersion: 2 }), true);
  assert.equal(sessionMatches({ ...changed, adminInvitationPending: true }, { id: "id", adminVersion: 2 }), false);
  assert.equal(sessionMatches({ role: "employer" }, "legacy-id"), true);
  assert.equal(sessionMatches({ role: "employer" }, { id: "id", adminVersion: 2 }), false);
});
