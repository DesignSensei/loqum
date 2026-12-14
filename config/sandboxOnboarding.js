// config/sandboxOnboarding.js

const mongoose = require("mongoose");

/* ───────────────────── LOCAL DEVELOPMENT ───────────────────── */

function isLocalDevelopment() {
  return (
    process.env.NODE_ENV === "development" &&
    (!process.env.APP_ENV || process.env.APP_ENV === "development") &&
    /^mongodb:\/\/(localhost|127\.0\.0\.1):27017\/loqum(?:\?.*)?$/.test(
      process.env.MONGO_URI || ""
    ) &&
    mongoose.connection.name === "loqum" &&
    ["localhost", "127.0.0.1"].includes(mongoose.connection.host)
  );
}

/* ───────────────────── HOSTED DEMO ───────────────────── */

function isHostedDemo() {
  if (
    process.env.NODE_ENV !== "production" ||
    process.env.APP_ENV !== "demo" ||
    mongoose.connection.name !== "loqum_demo"
  ) {
    return false;
  }

  try {
    const databaseUrl = new URL(process.env.MONGO_URI || "");

    return (
      databaseUrl.protocol === "mongodb+srv:" &&
      databaseUrl.hostname.endsWith(".mongodb.net") &&
      databaseUrl.pathname === "/loqum_demo"
    );
  } catch {
    return false;
  }
}

/* ───────────────────── SANDBOX ONBOARDING ───────────────────── */

function isSandboxOnboardingAllowed(environment, kind = "cac") {
  const providerSetting =
    kind === "cac"
      ? "CAC_VERIFICATION_PROVIDER"
      : kind === "nin"
        ? "IDENTITY_VERIFICATION_PROVIDER"
        : null;

  const sandboxRequirementsMet =
    environment === "staging" &&
    process.env.ALLOW_SANDBOX_ONBOARDING === "true" &&
    providerSetting !== null &&
    process.env[providerSetting] === "ninja" &&
    process.env.NINJA_ENV === "sandbox" &&
    process.env.NINJA_PRODUCTION_ENABLED === "false" &&
    mongoose.connection.readyState === 1;

  if (!sandboxRequirementsMet) {
    return false;
  }

  return isLocalDevelopment() || isHostedDemo();
}

module.exports = { isSandboxOnboardingAllowed };
