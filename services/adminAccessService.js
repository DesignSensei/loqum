// services/adminAccessService.js

const crypto = require("crypto");
const mongoose = require("mongoose");
const User = require("../models/User");
const AdminAccessEvent = require("../models/AdminAccessEvent");
const EmailService = require("./emailService");
const {
  LEVELS,
  levelOf,
  sessionVersion,
  activeAdmin,
  superAdmin,
} = require("../utils/adminAccess");

const INVITE_MS = 24 * 60 * 60 * 1000;
const BOOTSTRAP_ID = "000000000000000000000001";

const ACTIVE_SUPER = {
  role: "admin",
  adminLevel: "super_admin",
  accountStatus: "active",
  isVerified: true,
  adminInvitationPending: { $ne: true },
};

const CREDENTIAL_FIELDS = "+resetPasswordToken +resetPasswordExpiry +otp +otpExpiry";

// ───────── Validation ─────────

function fail(message, statusCode = 400) {
  return Object.assign(new Error(message), { statusCode });
}

function validateId(value) {
  if (!/^[a-f0-9]{24}$/i.test(String(value || ""))) {
    throw fail("Invalid administrator ID.");
  }

  return value;
}

function validLevel(value) {
  if (typeof value !== "string" || !LEVELS.includes(value)) {
    throw fail("Select a valid access level.");
  }

  return value;
}

function validEmail(value) {
  if (typeof value !== "string") {
    throw fail("Enter a valid email address.");
  }

  const email = value.trim().toLowerCase();

  if (
    email.length > 254 ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
    email.endsWith("@closed.loqum.invalid")
  ) {
    throw fail("Enter a valid email address.");
  }

  return email;
}

function validName(value) {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    value.trim().length > 100 ||
    /[\u0000-\u001F\u007F]/.test(value)
  ) {
    throw fail("Enter valid first and last names.");
  }

  return value.trim();
}

// ───────── Account and invitation helpers ─────────

function snapshot(user) {
  return {
    level: levelOf(user),
    status: user.accountStatus,
    invitationPending: user.adminInvitationPending === true,
    verified: user.isVerified === true,
  };
}

function inviteLink(token) {
  let base;

  try {
    base = new URL(process.env.BASE_URL || "");
  } catch (_) {
    throw fail("Configure BASE_URL before inviting administrators.", 503);
  }

  if (
    base.username ||
    base.password ||
    !(
      base.protocol === "https:" ||
      (base.protocol === "http:" && ["localhost", "127.0.0.1"].includes(base.hostname))
    )
  ) {
    throw fail("Use a trusted HTTPS BASE_URL for administrator invitations.", 503);
  }

  const url = new URL("/new-password", base);
  url.searchParams.set("token", token);
  return url.href;
}

function issueToken(user) {
  const token = crypto.randomBytes(32).toString("hex");
  user.resetPasswordToken = crypto.createHash("sha256").update(token).digest("hex");
  user.resetPasswordExpiry = new Date(Date.now() + INVITE_MS);

  return inviteLink(token);
}

function clearChallenges(user) {
  user.resetPasswordToken = undefined;
  user.resetPasswordExpiry = undefined;
  user.otp = undefined;
  user.otpExpiry = undefined;
  user.otpAttempts = 0;
  user.otpLastSentAt = undefined;
}

function invalidateSessions(user) {
  const version = sessionVersion(user);

  if (version === null || version >= Number.MAX_SAFE_INTEGER) {
    throw fail("Invalid session version.", 409);
  }

  user.adminSessionVersion = version + 1;
}

// ───────── Audit and access safeguards ─────────

async function event(session, action, actor, user, before = null, fixedId = null) {
  await AdminAccessEvent.create(
    [
      {
        ...(fixedId ? { _id: fixedId } : {}),
        action,
        actor,
        target: user._id,
        before,
        after: snapshot(user),
      },
    ],
    { session }
  );
}

async function fenceActor(actorId, session) {
  validateId(actorId);

  // Write the active actor in the same transaction as the target. This prevents
  // two Super Admins concurrently removing/demoting one another and leaving none.
  const actor = await User.findOneAndUpdate(
    { _id: actorId, ...ACTIVE_SUPER },
    { $inc: { __v: 1 } },
    { session, returnDocument: "after" }
  ).select("role adminLevel accountStatus isVerified adminInvitationPending adminSessionVersion");

  if (!superAdmin(actor)) {
    throw fail("Super Admin access is required.", 403);
  }

  return actor;
}

async function targetFor(actorId, targetId, session) {
  validateId(targetId);

  if (String(actorId) === String(targetId)) {
    throw fail("You cannot change your own administrator access.", 403);
  }

  const target = await User.findOne({
    _id: targetId,
    role: "admin",
    accountStatus: { $ne: "closed" },
  })
    .select(CREDENTIAL_FIELDS)
    .session(session);

  if (!target) {
    throw fail("Administrator not found.", 404);
  }

  target.$locals.adminAccessWrite = true;

  return target;
}

// ───────── Invitation delivery ─────────

async function deliver(email, url) {
  const safeUrl = EmailService.escapeHtml(url);

  try {
    await EmailService.sendEmail({
      to: email,
      subject: "Your Loqum administrator invitation",
      logLabel: "Administrator invitation",
      html: EmailService.getEmailShell(`
        <div style="padding:40px">
          <h2>Administrator invitation</h2>
          <p>You have been invited to administer Loqum. Set your own password using the button below, then sign in and verify your email.</p>
          <p>Choose a password of at least 12 characters. This invitation link expires in 24 hours and is single-use.</p>
          <p><a href="${safeUrl}" style="background:#6A23FF;color:#fff;padding:14px 24px;border-radius:8px;text-decoration:none;display:inline-block">Set password</a></p>
          <p>If you were not expecting this invitation, ignore this email.</p>
        </div>`),
    });

    return true;
  } catch (_) {
    // The invitation is already committed. Never expose or log the raw link.
    return false;
  }
}

class AdminAccessService {
  // ───────── Administrator directory ─────────

  static async list(actorId) {
    validateId(actorId);

    const actor = await User.findById(actorId)
      .select("role accountStatus isVerified adminLevel adminInvitationPending adminSessionVersion")
      .lean();

    if (!activeAdmin(actor)) {
      throw fail("Active administrator access is required.", 403);
    }

    const users = await User.find({
      role: "admin",
      accountStatus: { $ne: "closed" },
    })
      .select(
        "firstName lastName displayName email role adminLevel adminInvitationPending accountStatus isVerified createdAt"
      )
      .sort({ createdAt: 1, _id: 1 })
      .lean();

    const canManage = superAdmin(actor);

    return {
      canManage,
      items: users.map((user) => ({
        id: String(user._id),
        name:
          user.displayName || `${user.firstName || ""} ${user.lastName || ""}`.trim() || user.email,
        email: user.email,
        level: levelOf(user),
        status: user.accountStatus,
        pending: user.adminInvitationPending === true,
        verified: user.isVerified === true,
        canManage: canManage && String(user._id) !== String(actorId),
      })),
    };
  }

  // ───────── Invitations ─────────

  static async invite({ actorId, firstName, lastName, email, level }) {
    const input = {
      firstName: validName(firstName),
      lastName: validName(lastName),
      email: validEmail(email),
      adminLevel: validLevel(level),
    };

    let delivery;

    try {
      delivery = await mongoose.connection.transaction(async (session) => {
        await fenceActor(actorId, session);

        if (await User.exists({ email: input.email }).session(session)) {
          throw fail(
            "An account already uses this email. Use a separate administrator email or manage the existing administrator.",
            409
          );
        }

        const target = new User({
          ...input,
          displayName: `${input.firstName} ${input.lastName}`,
          role: "admin",
          authProvider: "local",
          password: crypto.randomBytes(32).toString("hex"),
          accountStatus: "active",
          isVerified: false,
          isOnboarded: true,
          twoFactorEnabled: true,
          adminInvitationPending: true,
          adminSessionVersion: 0,
        });

        const url = issueToken(target);
        await target.save({ session });
        await event(session, "invited", actorId, target);

        return { email: target.email, url };
      });
    } catch (error) {
      if (error.code === 11000 && error.keyPattern?.email) {
        throw fail("An account already uses this email.", 409);
      }

      throw error;
    }

    return { delivered: await deliver(delivery.email, delivery.url) };
  }

  static async resend({ actorId, targetId }) {
    const delivery = await mongoose.connection.transaction(async (session) => {
      await fenceActor(actorId, session);

      const target = await targetFor(actorId, targetId, session);

      if (
        target.accountStatus !== "active" ||
        target.adminInvitationPending !== true ||
        target.isVerified
      ) {
        throw fail("Only active pending invitations can be resent.", 409);
      }

      const before = snapshot(target);
      const url = issueToken(target);
      await target.save({ session });
      await event(session, "invitation_resent", actorId, target, before);

      return { email: target.email, url };
    });

    return { delivered: await deliver(delivery.email, delivery.url) };
  }

  static async acceptInvitation({ hashedToken, password }) {
    if (typeof hashedToken !== "string" || !/^[a-f0-9]{64}$/.test(hashedToken)) {
      throw fail("Invalid or expired invitation.");
    }

    if (
      typeof password !== "string" ||
      password.length < 12 ||
      Buffer.byteLength(password, "utf8") > 72
    ) {
      throw fail(
        "Use at least 12 characters and no more than 72 UTF-8 bytes for your administrator password."
      );
    }

    return mongoose.connection.transaction(async (session) => {
      const target = await User.findOne({
        role: "admin",
        adminInvitationPending: true,
        isVerified: false,
        accountStatus: "active",
        authProvider: "local",
        resetPasswordToken: hashedToken,
        resetPasswordExpiry: { $gt: new Date() },
      })
        .select(CREDENTIAL_FIELDS)
        .session(session);

      if (!target) {
        throw fail("Invalid or expired invitation.");
      }

      const before = snapshot(target);

      target.$locals.adminAccessWrite = true;
      target.password = password;
      clearChallenges(target);
      target.adminInvitationPending = false;
      target.twoFactorEnabled = true;

      // Password creation does not authenticate or verify the account. The
      // existing login + email OTP process must complete before access is granted.
      await target.save({ session });
      await event(session, "invitation_accepted", target._id, target, before);
    });
  }

  // ───────── Access management ─────────

  static async change({ actorId, targetId, action, level }) {
    if (!["set_level", "suspend", "restore", "revoke"].includes(action)) {
      throw fail("Invalid administrator action.");
    }

    if (action === "set_level") {
      validLevel(level);
    }

    return mongoose.connection.transaction(async (session) => {
      await fenceActor(actorId, session);

      const target = await targetFor(actorId, targetId, session);
      const before = snapshot(target);
      let auditAction;

      if (action === "set_level") {
        if (!["active", "suspended", "deactivated"].includes(target.accountStatus)) {
          throw fail("This account cannot be managed here.", 409);
        }

        if (levelOf(target) === level) {
          throw fail("The administrator already has this access level.", 409);
        }

        target.adminLevel = level;
        auditAction = "access_level_changed";
      } else if (action === "suspend" && target.accountStatus === "active") {
        target.accountStatus = "suspended";
        clearChallenges(target);
        auditAction = "suspended";
      } else if (
        action === "restore" &&
        ["suspended", "deactivated"].includes(target.accountStatus)
      ) {
        target.accountStatus = "active";
        clearChallenges(target);
        auditAction = "restored";
      } else if (action === "revoke" && ["active", "suspended"].includes(target.accountStatus)) {
        target.accountStatus = "deactivated";
        clearChallenges(target);
        auditAction = "revoked";
      } else {
        throw fail("That action is unavailable for the current account status.", 409);
      }

      invalidateSessions(target);
      await target.save({ session });
      await event(session, auditAction, actorId, target, before);
    });
  }

  // ───────── Super Admin bootstrap ─────────

  // Explicit operator-only bootstrap. Never exposed by an HTTP route.
  static async bootstrap(email, { apply = false } = {}) {
    email = validEmail(email);

    const filter = {
      email,
      role: "admin",
      accountStatus: "active",
      isVerified: true,
      adminInvitationPending: { $ne: true },
    };

    if (!apply) {
      const target = await User.findOne(filter)
        .select(
          "email role accountStatus isVerified adminLevel adminInvitationPending adminSessionVersion"
        )
        .lean();

      if (!activeAdmin(target)) {
        throw fail("Select an existing active, verified administrator.", 404);
      }

      if (
        (await User.exists({ role: "admin", adminLevel: "super_admin" })) ||
        (await AdminAccessEvent.exists({ _id: BOOTSTRAP_ID }))
      ) {
        throw fail(
          "Super Admin bootstrap has already been completed or a Super Admin exists.",
          409
        );
      }

      return { email: target.email, id: String(target._id) };
    }

    return mongoose.connection.transaction(async (session) => {
      if (
        (await User.exists({ role: "admin", adminLevel: "super_admin" }).session(session)) ||
        (await AdminAccessEvent.exists({ _id: BOOTSTRAP_ID }).session(session))
      ) {
        throw fail(
          "Super Admin bootstrap has already been completed or a Super Admin exists.",
          409
        );
      }

      const target = await User.findOne(filter).session(session);

      if (!activeAdmin(target)) {
        throw fail("Select an existing active, verified administrator.", 404);
      }

      const before = snapshot(target);

      target.$locals.adminAccessWrite = true;
      target.adminLevel = "super_admin";

      invalidateSessions(target);
      await target.save({ session });

      // A fixed unique event ID prevents two concurrent bootstrap attempts.
      await event(session, "bootstrap", target._id, target, before, BOOTSTRAP_ID);

      return { email: target.email, id: String(target._id) };
    });
  }
}

module.exports = AdminAccessService;
