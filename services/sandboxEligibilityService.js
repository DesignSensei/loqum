// services/sandboxEligibilityService.js
// Staging evidence never changes a persisted regulatory verification decision.
const mongoose = require("mongoose");
const EmployerProfile = require("../models/EmployerProfile");
const KYCVerification = require("../models/KYCVerification");
const User = require("../models/User");
const { isSandboxOnboardingAllowed } = require("../config/sandboxOnboarding");

function enabled(kind) {
  return (
    isSandboxOnboardingAllowed("staging", kind) &&
    /^sk_test_\S+$/.test(process.env.PAYSTACK_SECRET_KEY || "")
  );
}

function isSandboxEvidence(record) {
  const meta = record?.metadata;
  return Boolean(
    record &&
    record.provider === "ninja" &&
    record.providerEnvironment === "staging" &&
    record.status === "needs_review" &&
    record.isActive === false &&
    meta?.verificationSource === "sandbox_onboarding" &&
    meta.stagingOnly === true &&
    meta.developmentOnly === true &&
    mongoose.isValidObjectId(meta.preOnboardingVerificationId) &&
    typeof record.requestReference === "string" &&
    record.requestReference.trim()
  );
}

async function latestEvidence(filter, session) {
  return KYCVerification.findOne(filter)
    .sort({ createdAt: -1, _id: -1 })
    .select("+metadata +requestReference +registryLegalName +valueHash +valueLast4")
    .session(session)
    .lean();
}

function dateValue(value) {
  return value == null ? NaN : new Date(value).getTime();
}

function orderedDates(...values) {
  const times = values.map(dateValue);
  return times.every(Number.isFinite) &&
    times.every((value, index) => index === 0 || value >= times[index - 1]) &&
    times[times.length - 1] <= Date.now();
}

// The caller supplies a current, server-loaded business, not request data.
async function getCACStatus(profile, session = null) {
  const status = profile?.cacVerificationStatus || "pending";
  if (status !== "pending" || !enabled("cac")) return status;
  if (!mongoose.isValidObjectId(profile?._id)) return status;

  const current = await EmployerProfile.findById(profile._id)
    .select("user businessName cacRegistrationNumber cacVerificationStatus")
    .session(session)
    .lean();

  if (!current || current.cacVerificationStatus !== "pending") return status;

  const evidence = await latestEvidence({
    employer: current._id,
    user: current.user,
    ownerType: "employer",
    type: "cac",
  }, session);

  if (!isSandboxEvidence(evidence)) return status;
  const meta = evidence.metadata;
  const number = current.cacRegistrationNumber;
  if (
    typeof number !== "string" ||
    !/^(RC|BN)\d{4,10}$/.test(number) ||
    meta.submittedRegistrationNumber !== number ||
    meta.responseRegistrationNumber !== number ||
    String(meta.responseEntityStatus || "").trim().toUpperCase() !== "ACTIVE" ||
    meta.checks?.registrationNumberMatches !== true ||
    meta.checks?.entityCategoryMatches !== true ||
    meta.checks?.registrationIsActive !== true ||
    !current.businessName ||
    evidence.nameOnRecord !== current.businessName ||
    !orderedDates(evidence.submittedAt, evidence.lastCheckedAt)
  ) return status;

  return "sandbox";
}

async function hasEligibleCAC(profile, session = null) {
  const status = await getCACStatus(profile, session);
  return status === "verified" || status === "sandbox";
}

// Retain the original verified-only filter unless the actual business has
// eligible sandbox evidence. Existing account/ownership filters and version
// fences remain in the caller's query. Use the caller's transaction session.
async function cacFilter(businessId, session = null) {
  const verifiedOnly = { cacVerificationStatus: "verified" };
  if (!enabled("cac")) return verifiedOnly;
  const profile = await EmployerProfile.findById(businessId)
    .select("user businessName cacRegistrationNumber cacVerificationStatus")
    .session(session)
    .lean();
  if (!profile || await getCACStatus(profile, session) !== "sandbox") return verifiedOnly;
  return {
    cacVerificationStatus: "pending",
    user: profile.user,
    businessName: profile.businessName,
    cacRegistrationNumber: profile.cacRegistrationNumber,
  };
}

// The production NIN path is unchanged. This is a separate local-only
// registry-name evidence path, not NIN-holder authentication.
async function getSandboxNIN(profile, session) {
  if (!enabled("nin") || !session?.inTransaction()) return null;
  const user = await User.findOne({
    _id: profile.user,
    role: "professional",
    accountStatus: "active",
    isVerified: true,
    isOnboarded: true,
    legalNameSource: "unverified",
    legalNameEvidence: null,
  }).select("displayName legalNameSource firstName middleName lastName +legalNameEvidence")
    .session(session);
  if (!user || user.firstName || user.middleName || user.lastName) return null;
  const evidence = await latestEvidence({
    professional: profile._id,
    user: user._id,
    ownerType: "professional",
    type: "nin",
  }, session);

  if (!isSandboxEvidence(evidence)) return null;
  const meta = evidence.metadata;
  const parts = evidence.registryLegalName;
  const legalName = [parts?.firstName, parts?.middleName, parts?.lastName]
    .filter(Boolean).join(" ");
  if (
    !parts?.firstName || !parts?.lastName ||
    evidence.nameOnRecord !== legalName ||
    user.displayName !== legalName ||
    !/^[a-f0-9]{64}$/.test(evidence.valueHash || "") ||
    !/^\d{4}$/.test(evidence.valueLast4 || "") ||
    meta.registryFound !== true ||
    meta.registryMatched !== true ||
    meta.nameAcknowledged !== true ||
    meta.holderAuthenticated !== false ||
    meta.requiresHolderAuthentication !== true ||
    meta.nameAcknowledgedRequestReference !== evidence.requestReference ||
    !orderedDates(meta.consentAcceptedAt, evidence.submittedAt,
      evidence.lastCheckedAt, meta.nameAcknowledgedAt)
  ) return null;

  return { user, evidence, legalName, sandbox: true };
}

module.exports = { getCACStatus, hasEligibleCAC, cacFilter, getSandboxNIN };
