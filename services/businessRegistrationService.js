// services/businessRegistrationService.js

const Eligibility = require("./businessRegistrationEligibilityService");
const EmployerProfile = require("../models/EmployerProfile");
const EmployerMember = require("../models/EmployerMember");
const { createServiceError } = require("./helpers/serviceErrorHelper");

function isRepeatRegistrationEnabled() {
  return process.env.LOQUM_REPEAT_BUSINESS_REGISTRATION_ENABLED === "true";
}

async function canStartRepeat(userId) {
  if (!isRepeatRegistrationEnabled()) return false;

  const result = await Eligibility.getEligibility(userId);

  return (
    result.canRegisterBusiness &&
    result.registrationMode === "repeat"
  );
}

async function assertRepeatRegistration(
  userId,
  { session = null } = {}
) {
  if (!isRepeatRegistrationEnabled()) {
    throw createServiceError({
      name: "BusinessRegistrationError",
      code: "BUSINESS_REGISTRATION_NOT_ENABLED",
      statusCode: 503,
      message: "New business registration is not available yet.",
    });
  }

  const result = await Eligibility.getEligibility(userId, { session });

  if (
    !result.canRegisterBusiness ||
    result.registrationMode !== "repeat"
  ) {
    throw createServiceError({
      name: "BusinessRegistrationError",
      code: "BUSINESS_REGISTRATION_INELIGIBLE",
      statusCode: 403,
      message:
        result.blockers[0]?.message ||
        "Your account cannot register another business.",
    });
  }

  return result;
}

// Evidence acquired before the end of an earlier business association
// must not be used to register the next business.

async function hasFreshRepeatEvidence(
  userId,
  evidence,
  session = null
) {
  if (!evidence?.lookupStartedAt) return false;

  const startedAt = new Date(evidence.lookupStartedAt);

  if (
    !Number.isFinite(startedAt.getTime()) ||
    startedAt > new Date()
  ) {
    return false;
  }

  const owned = await EmployerProfile.exists({
    user: userId,
    accountStatus: "closed",
    closedAt: { $gte: startedAt },
  }).session(session);

  if (owned) return false;

  const member = await EmployerMember.exists({
    user: userId,
    accountStatus: "removed",
    isCurrent: false,
    removedAt: { $gte: startedAt },
  }).session(session);

  return !member;
}

module.exports = {
  isRepeatRegistrationEnabled,
  canStartRepeat,
  assertRepeatRegistration,
  hasFreshRepeatEvidence,
};
