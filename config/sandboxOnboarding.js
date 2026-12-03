// config/sandboxOnboarding.js

const mongoose = require("mongoose");

function isSandboxOnboardingAllowed(environment, kind = "cac") {
  const providerSetting =
    kind === "cac"
      ? "CAC_VERIFICATION_PROVIDER"
      : kind === "nin"
        ? "IDENTITY_VERIFICATION_PROVIDER"
        : null;

  return (
    environment === "staging" &&
    process.env.NODE_ENV === "development" &&
    process.env.ALLOW_SANDBOX_ONBOARDING === "true" &&
    providerSetting !== null &&
    process.env[providerSetting] === "ninja" &&
    process.env.NINJA_ENV === "sandbox" &&
    process.env.NINJA_PRODUCTION_ENABLED === "false" &&
    /^mongodb:\/\/(localhost|127\.0\.0\.1):27017\/loqum(?:\?.*)?$/.test(
      process.env.MONGO_URI || ""
    ) &&
    mongoose.connection.readyState === 1 &&
    mongoose.connection.name === "loqum" &&
    ["localhost", "127.0.0.1"].includes(mongoose.connection.host)
  );
}

module.exports = { isSandboxOnboardingAllowed };
