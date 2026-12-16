// config/sandboxOnboarding.js

const mongoose = require("mongoose");

/* ───────────────────── LOCAL DEVELOPMENT ───────────────────── */

function isLocalDevelopmentConfigured() {
  return (
    process.env.NODE_ENV === "development" &&
    (!process.env.APP_ENV || process.env.APP_ENV === "development") &&
    /^mongodb:\/\/(localhost|127\.0\.0\.1):27017\/loqum(?:\?.*)?$/.test(
      process.env.MONGO_URI || ""
    )
  );
}

function isLocalDevelopment() {
  return (
    isLocalDevelopmentConfigured() &&
    mongoose.connection.name === "loqum" &&
    ["localhost", "127.0.0.1"].includes(mongoose.connection.host)
  );
}

/* ───────────────────── HOSTED DEMO ───────────────────── */

function isHostedDemoConfigured() {
  if (
    process.env.NODE_ENV !== "production" ||
    process.env.APP_ENV !== "demo"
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

function isHostedDemo() {
  return (
    isHostedDemoConfigured() &&
    mongoose.connection.name === "loqum_demo"
  );
}

/* ───────────────────── DATABASE CONFIGURATION ───────────────────── */

// Used for schema index selection before MongoDB connects.
// This does not independently authorise sandbox onboarding.

function isSandboxDatabaseConfigured() {
  return isLocalDevelopmentConfigured() || isHostedDemoConfigured();
}

/* ───────────────────── PROVIDER AUTHORISATION ───────────────────── */

function isSandboxProviderEnabled(provider) {
  switch (provider) {
    case "ninja":
      return (
        process.env.NINJA_ENV === "sandbox" &&
        process.env.NINJA_PRODUCTION_ENABLED === "false"
      );

    case "dojah":
      return (
        process.env.DOJAH_ENV === "sandbox" &&
        process.env.DOJAH_ALLOW_PRODUCTION === "false" &&
        process.env.DOJAH_LOOKUPS_ENABLED === "true"
      );

    default:
      return false;
  }
}

/* ───────────────────── SANDBOX ONBOARDING ───────────────────── */

function isSandboxOnboardingAllowed(environment, kind = "cac", provider) {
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
    (provider === undefined || provider === process.env[providerSetting]) &&
    isSandboxProviderEnabled(process.env[providerSetting]) &&
    mongoose.connection.readyState === 1;

  if (!sandboxRequirementsMet) {
    return false;
  }

  return isLocalDevelopment() || isHostedDemo();
}

module.exports = {
  isSandboxDatabaseConfigured,
  isSandboxOnboardingAllowed,
};
