// scripts/validation/testAdminAccess.js

require("dotenv").config();

const assert = require("node:assert/strict");
const crypto = require("crypto");
const mongoose = require("mongoose");

async function main() {
  const uri = process.env.MONGO_URI || "";

  if (!/^mongodb:\/\/(?:localhost|127\.0\.0\.1):27017\/loqum(?:\?.*)?$/.test(uri)) {
    throw new Error("This test requires the existing local Loqum MongoDB replica set.");
  }

  const dbName = "loqum_admin_access_test_" + crypto.randomBytes(8).toString("hex");

  process.env.BASE_URL = "http://localhost:3000";
  process.env.RESEND_API_KEY ||= "re_test_only_no_delivery";

  await mongoose.connect(uri, { dbName });

  if (mongoose.connection.name !== dbName) {
    throw new Error("Isolated database check failed.");
  }

  const User = require("../../models/User");
  const Event = require("../../models/AdminAccessEvent");

  const Service = require("../../services/adminAccessService");
  const Auth = require("../../services/authService");
  const Email = require("../../services/emailService");

  const { requireActiveAdmin, requireSuperAdmin } = require("../../middleware/adminMiddleware");

  const { sessionMatches } = require("../../utils/adminAccess");

  // ───────── Email delivery mock ─────────

  let lastToken;

  Email.sendEmail = async ({ html }) => {
    const match = html.match(/token=([a-f0-9]{64})/);

    assert.ok(match, "Invitation token missing");

    lastToken = match[1];

    return { id: "test-email" };
  };

  try {
    // ───────── Test fixtures ─────────

    await User.init();
    await Event.init();

    const make = (email) =>
      User.create({
        firstName: "Test",
        lastName: "Admin",
        email,
        password: "OnlyForIsolatedTest!",
        role: "admin",
        isVerified: true,
        accountStatus: "active",
        isOnboarded: true,
      });

    const a = await make("owner@example.invalid");
    const b = await make("second@example.invalid");

    // ───────── Super Admin bootstrap ─────────

    await Service.bootstrap(a.email, { apply: false });

    assert.equal((await User.findById(a._id)).adminLevel, null);

    await Service.bootstrap(a.email, { apply: true });

    await assert.rejects(Service.bootstrap(b.email, { apply: true }));

    const owner = await User.findById(a._id);

    assert.equal(owner.adminLevel, "super_admin");

    // ───────── Administrator directory ─────────

    const directory = await Service.list(a._id);

    assert.equal(directory.items.find((item) => item.id === String(a._id)).level, "super_admin");

    assert.equal(directory.items.find((item) => item.id === String(a._id)).canManage, false);

    assert.equal((await Service.list(b._id)).canManage, false);

    assert.equal(sessionMatches(owner, String(a._id)), false);

    // ───────── Administrator permissions ─────────

    await new Promise((resolve, reject) =>
      requireActiveAdmin({ user: b }, {}, (err) => (err ? reject(err) : resolve()))
    );

    const denied = await new Promise((resolve) =>
      requireSuperAdmin(
        {
          user: b,
          adminAccess: {
            userId: String(b._id),
            level: "admin",
          },
        },
        {},
        resolve
      )
    );

    assert.equal(denied.statusCode, 403);

    await assert.rejects(
      Service.invite({
        actorId: b._id,
        firstName: "No",
        lastName: "Access",
        email: "denied@example.invalid",
        level: "super_admin",
      }),
      { statusCode: 403 }
    );

    await assert.rejects(
      Service.change({
        actorId: a._id,
        targetId: a._id,
        action: "revoke",
      }),
      { statusCode: 403 }
    );

    // ───────── Administrator invitation ─────────

    const email = "invite@example.invalid";

    assert.equal(
      (
        await Service.invite({
          actorId: a._id,
          firstName: "Invite",
          lastName: "Admin",
          email,
          level: "admin",
        })
      ).delivered,
      true
    );

    let invite = await User.findOne({ email }).select("+resetPasswordToken");

    assert.equal(invite.adminInvitationPending, true);

    assert.notEqual(invite.resetPasswordToken, lastToken);

    await assert.rejects(Auth.sendResetLink(email));

    // ───────── Invitation token rotation ─────────

    const firstToken = lastToken;

    await Service.resend({
      actorId: a._id,
      targetId: invite._id,
    });

    assert.notEqual(lastToken, firstToken);

    // ───────── Invitation acceptance ─────────

    const password = "A-new-test-password!";

    await assert.rejects(Auth.resetPassword(firstToken, password, password));

    await Auth.resetPassword(lastToken, password, password);

    await assert.rejects(Auth.resetPassword(lastToken, password, password));

    invite = await User.findOne({ email }).select("+password +resetPasswordToken");

    assert.equal(invite.adminInvitationPending, false);
    assert.equal(invite.isVerified, false);
    assert.equal(invite.twoFactorEnabled, true);
    assert.equal(invite.resetPasswordToken, undefined);

    assert.equal(await invite.comparePassword(password), true);

    // ───────── Email verification requirement ─────────

    assert.equal((await Auth.loginUser({ email, password })).requiresEmailVerification, true);

    // Test fixture only: simulate completion of verified email OTP in the isolated DB.
    await User.updateOne({ _id: invite._id }, { $set: { isVerified: true } });

    const currentInvite = await User.findById(invite._id);

    const oldSession = {
      id: String(invite._id),
      adminVersion: currentInvite.adminSessionVersion,
    };

    // ───────── Account suspension ─────────

    await Service.change({
      actorId: a._id,
      targetId: invite._id,
      action: "suspend",
    });

    assert.equal((await User.findById(invite._id)).accountStatus, "suspended");

    await assert.rejects(Auth.loginUser({ email, password }));

    // ───────── Account restoration and session invalidation ─────────

    await Service.change({
      actorId: a._id,
      targetId: invite._id,
      action: "restore",
    });

    assert.equal(sessionMatches(await User.findById(invite._id), oldSession), false);

    // ───────── Access revocation ─────────

    await Service.change({
      actorId: a._id,
      targetId: invite._id,
      action: "revoke",
    });

    assert.equal((await User.findById(invite._id)).accountStatus, "deactivated");

    // ───────── Protected administrator fields ─────────

    await assert.rejects(User.updateOne({ _id: a._id }, { $set: { adminLevel: "admin" } }));

    const blocked = await User.updateOne({ _id: a._id }, { $set: { accountStatus: "suspended" } });

    assert.equal(blocked.matchedCount, 0);

    // ───────── Concurrent Super Admin demotion ─────────

    await Service.change({
      actorId: a._id,
      targetId: b._id,
      action: "set_level",
      level: "super_admin",
    });

    const outcomes = await Promise.allSettled([
      Service.change({
        actorId: a._id,
        targetId: b._id,
        action: "set_level",
        level: "admin",
      }),
      Service.change({
        actorId: b._id,
        targetId: a._id,
        action: "set_level",
        level: "admin",
      }),
    ]);

    assert.equal(outcomes.filter((x) => x.status === "fulfilled").length, 1);

    assert.equal(
      await User.countDocuments({
        role: "admin",
        adminLevel: "super_admin",
        isVerified: true,
        accountStatus: "active",
      }),
      1
    );

    // ───────── Audit records ─────────

    assert.ok((await Event.countDocuments({})) >= 9);

    console.log(
      "PASS: bootstrap, permissions, invitation rotation/acceptance, verification requirement, session invalidation, protected fields, concurrent demotion and audit records."
    );
  } finally {
    // ───────── Isolated database cleanup ─────────

    if (
      mongoose.connection.name === dbName &&
      /^loqum_admin_access_test_[a-f0-9]{16}$/.test(dbName)
    ) {
      await mongoose.connection.dropDatabase();

      console.log("Removed isolated test database:", dbName);
    }
  }
}

main()
  .catch((error) => {
    console.error("Admin access test failed:", error.message);

    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
