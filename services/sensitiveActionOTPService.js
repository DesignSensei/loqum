// services/sensitiveActionOTPService.js

const crypto = require("crypto");
const mongoose = require("mongoose");
const User = require("../models/User");
const EmailService = require("./emailService");

const MINUTE = 60000;

const PURPOSES = ["business_closure", "account_closure", "email_change"];

let indexPromise;

function fail(message, code = "SENSITIVE_OTP_REQUIRED", statusCode = 400) {
  return Object.assign(new Error(message), {
    code,
    statusCode,
  });
}

function hmac(parts) {
  const secret = process.env.SENSITIVE_ACTION_OTP_SECRET || process.env.SESSION_SECRET;

  if (!secret || secret.length < 32) {
    throw fail("Security verification is not configured.", "SENSITIVE_OTP_CONFIG", 503);
  }

  return crypto
    .createHmac("sha256", secret)
    .update(JSON.stringify(["loqum:sensitive-action:v1", ...parts]))
    .digest("hex");
}

function collection() {
  return mongoose.connection.collection("sensitiveactionotps");
}

function context({ userId, sessionId, purpose, target }) {
  if (
    !mongoose.isValidObjectId(userId) ||
    !PURPOSES.includes(purpose) ||
    typeof sessionId !== "string" ||
    !sessionId ||
    typeof target !== "string"
  ) {
    throw fail("A valid authenticated verification context is required.");
  }

  const id = String(userId);

  if (
    (purpose === "account_closure" && target !== id) ||
    (purpose === "business_closure" && !mongoose.isValidObjectId(target)) ||
    (purpose === "email_change" &&
      (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(target) || target.endsWith("@closed.loqum.invalid")))
  ) {
    throw fail("Invalid verification target.");
  }

  return {
    userId: id,
    purpose,
    target,
    sessionHash: hmac(["session", sessionId]),
  };
}

function userFilter(ctx) {
  return {
    _id: ctx.userId,
    isVerified: true,

    accountStatus: ctx.purpose === "email_change" ? { $in: ["active", "restricted"] } : "active",

    ...(ctx.purpose === "business_closure"
      ? { role: "employer" }
      : ctx.purpose === "account_closure"
        ? { role: { $in: ["employer", "professional"] } }
        : {}),
  };
}

function digest(ctx, challenge, channel, otp) {
  return hmac([
    "code",
    ctx.userId,
    ctx.purpose,
    ctx.target,
    ctx.sessionHash,
    challenge.email,
    challenge.id,
    channel,
    otp,
  ]);
}

function matches(stored, expected) {
  return (
    typeof stored === "string" &&
    /^[a-f0-9]{64}$/.test(stored) &&
    crypto.timingSafeEqual(Buffer.from(stored, "hex"), Buffer.from(expected, "hex"))
  );
}

function code(value) {
  return typeof value === "string" ? value.trim() : "";
}

function newCode() {
  return String(crypto.randomInt(100000, 1000000));
}

async function deliver(email, otp, title, description) {
  return EmailService.sendOTP(email, otp, {
    title,
    description,
    expiryMinutes: 10,
    sensitiveAction: true,
    unrequestedMessage:
      "If you did not request this action, do not enter or share this code. Please secure your Loqum account and contact support if you have concerns.",
  });
}

class SensitiveActionOTPService {
  static async issue(options) {
    const ctx = context(options);

    const user = await User.findOne(userFilter(ctx)).select("_id email").lean();

    if (!user) {
      throw fail("This account cannot request verification.", "SENSITIVE_OTP_FORBIDDEN", 403);
    }

    if (ctx.purpose === "email_change" && user.email === ctx.target) {
      throw fail("This is already your current email address.");
    }

    const store = collection();

    if (!indexPromise) {
      indexPromise = store
        .createIndex(
          { purgeAt: 1 },
          {
            expireAfterSeconds: 0,
            name: "sensitive_action_otp_ttl",
          }
        )
        .catch((error) => {
          indexPromise = null;
          throw error;
        });
    }

    await indexPromise;

    const now = new Date();

    const previous = await store.findOne({
      _id: user._id,
    });

    const times = (previous?.sentAt || []).filter((t) => t > new Date(now.getTime() - 15 * MINUTE));

    if (times.some((t) => t > new Date(now.getTime() - MINUTE)) || times.length >= 3) {
      throw fail(
        "Wait 60 seconds between requests. A maximum of three requests is allowed per 15 minutes.",
        "SENSITIVE_OTP_RATE_LIMIT",
        429
      );
    }

    const otp = newCode();
    let second = null;

    if (ctx.purpose === "email_change") {
      do {
        second = newCode();
      } while (second === otp);
    }

    const challenge = {
      id: crypto.randomBytes(24).toString("hex"),
      purpose: ctx.purpose,
      target: ctx.target,
      sessionHash: ctx.sessionHash,
      email: user.email,
      expiresAt: new Date(now.getTime() + 10 * MINUTE),
      attempts: 0,
    };

    challenge.digest = digest(ctx, challenge, "current", otp);

    if (second) {
      challenge.newDigest = digest(ctx, challenge, "new", second);
    }

    const fields = {
      challenge,
      sentAt: [...times, now],
      purgeAt: new Date(now.getTime() + 15 * MINUTE),
      revision: challenge.id,
    };

    try {
      if (previous) {
        const updated = await store.updateOne(
          {
            _id: user._id,
            revision: previous.revision,
          },
          {
            $set: fields,
          }
        );

        if (updated.modifiedCount !== 1) {
          throw fail(
            "A verification request is already in progress.",
            "SENSITIVE_OTP_RATE_LIMIT",
            429
          );
        }
      } else {
        await store.insertOne({
          _id: user._id,
          ...fields,
        });
      }
    } catch (error) {
      if (error.code === 11000) {
        throw fail(
          "A verification request is already in progress.",
          "SENSITIVE_OTP_RATE_LIMIT",
          429
        );
      }

      throw error;
    }

    try {
      if (ctx.purpose === "business_closure") {
        await deliver(
          user.email,
          otp,
          "Confirm Your Loqum Business Closure",
          "Use this code only to permanently close " +
            (options.businessName || "your business") +
            " on Loqum."
        );
      } else if (ctx.purpose === "account_closure") {
        await deliver(
          user.email,
          otp,
          "Confirm Your Loqum Account Closure",
          "Use this code only to permanently close your personal Loqum account."
        );
      } else {
        await deliver(
          user.email,
          otp,
          "Approve Your Loqum Email Change",
          "Use this current-address code only to approve changing your account email to " +
            ctx.target +
            "."
        );

        await deliver(
          ctx.target,
          second,
          "Verify Your New Loqum Email",
          "Use this new-address code only to verify your requested email change."
        );
      }
    } catch (error) {
      await store.updateOne(
        {
          _id: user._id,
          "challenge.id": challenge.id,
        },
        {
          $unset: { challenge: 1 },
        }
      );

      throw fail(
        "Verification email could not be sent. Please try again after the cooldown.",
        "SENSITIVE_OTP_DELIVERY_FAILED",
        502
      );
    }

    return {
      requiresOtp: true,
      expiresIn: 600,
      resendAfter: 60,
    };
  }

  // Failed attempts persist outside the closure transaction.

  static async prepare(options) {
    const ctx = context(options);

    const user = await User.findOne(userFilter(ctx)).select("_id email").lean();

    if (!user) {
      throw fail("This account cannot complete verification.", "SENSITIVE_OTP_FORBIDDEN", 403);
    }

    const record = await collection().findOne({
      _id: user._id,
    });

    const c = record?.challenge;

    if (
      !c ||
      c.email !== user.email ||
      c.purpose !== ctx.purpose ||
      c.target !== ctx.target ||
      c.sessionHash !== ctx.sessionHash ||
      !(c.expiresAt > new Date()) ||
      c.attempts >= 5
    ) {
      throw fail("Verification expired, was replaced or is unavailable. Request a new code.");
    }

    const proof = {
      ...ctx,
      email: user.email,
      challengeId: c.id,
    };

    const otp = code(options.otp);
    const newOtp = code(options.newOtp);

    const valid =
      /^\d{6}$/.test(otp) &&
      matches(c.digest, digest(ctx, c, "current", otp)) &&
      (ctx.purpose !== "email_change" ||
        (/^\d{6}$/.test(newOtp) && matches(c.newDigest, digest(ctx, c, "new", newOtp))));

    if (!valid) {
      const updated = await collection().updateOne(this.challengeFilter(proof), {
        $inc: { "challenge.attempts": 1 },
      });

      if (updated.modifiedCount !== 1) {
        throw fail("Verification is no longer available. Request a new code.");
      }

      throw fail(
        "Incorrect verification code. A maximum of five attempts is allowed.",
        "SENSITIVE_OTP_INVALID"
      );
    }

    return proof;
  }

  static challengeFilter(proof) {
    return {
      _id: new mongoose.Types.ObjectId(proof.userId),
      "challenge.id": proof.challengeId,
      "challenge.email": proof.email,
      "challenge.purpose": proof.purpose,
      "challenge.target": proof.target,
      "challenge.sessionHash": proof.sessionHash,
      "challenge.expiresAt": { $gt: new Date() },
      "challenge.attempts": { $lt: 5 },
    };
  }

  // Consume only inside the transaction that performs
  // the authorised account, email or business change.

  static async consume(proof, session) {
    if (!proof || !session?.inTransaction?.()) {
      throw fail("Transactional verification is required.");
    }

    const user = await User.findOne({
      ...userFilter(proof),
      email: proof.email,
    })
      .select("_id")
      .session(session)
      .lean();

    if (!user) {
      throw fail("Your account changed. Request a new code.");
    }

    const consumed = await collection().updateOne(
      this.challengeFilter(proof),
      {
        $unset: { challenge: 1 },
      },
      { session }
    );

    if (consumed.modifiedCount !== 1) {
      throw fail("Verification is no longer available. Request a new code.");
    }
  }
}

module.exports = SensitiveActionOTPService;
