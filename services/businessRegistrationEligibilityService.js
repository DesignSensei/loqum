// services/businessRegistrationEligibilityService.js

const mongoose = require("mongoose");

const User = require("../models/User");
const EmployerProfile = require("../models/EmployerProfile");
const EmployerMember = require("../models/EmployerMember");

function withSession(query, session) {
  return session ? query.session(session) : query;
}

function denied(code, message) {
  return {
    canRegisterBusiness: false,
    registrationMode: null,
    blockers: [{ code, message }],
  };
}

async function getEligibility(userId, { session = null } = {}) {
  if (!mongoose.isValidObjectId(userId)) {
    return denied(
      "INVALID_ACCOUNT",
      "A valid account is required."
    );
  }

  const user = await withSession(
    User.findById(userId)
      .select("_id role accountStatus isVerified isOnboarded employerProfile")
      .lean(),
    session
  );

  if (
    !user ||
    user.role !== "employer" ||
    user.accountStatus !== "active" ||
    user.isVerified !== true
  ) {
    return denied(
      "ACCOUNT_INELIGIBLE",
      "An active, verified employer account is required."
    );
  }

  // Include restricted, suspended, closing and unexpected non-closed statuses.

  const ownedBusiness = await withSession(
    EmployerProfile.exists({
      user: user._id,
      accountStatus: { $ne: "closed" },
    }),
    session
  );

  if (ownedBusiness) {
    return denied(
      "OPEN_BUSINESS_EXISTS",
      "You already own a non-closed business."
    );
  }

  // Do not rely on the profile pointer or active membership alone.

  const currentMember = await withSession(
    EmployerMember.exists({
      user: user._id,
      isCurrent: true,
    }),
    session
  );

  if (currentMember) {
    return denied(
      "CURRENT_MEMBERSHIP_EXISTS",
      "You already have a current business membership."
    );
  }

  const pointer = user.employerProfile || null;

  const historicalBusiness = await withSession(
    EmployerProfile.exists({
      user: user._id,
      accountStatus: "closed",
      closedAt: { $type: "date" },
      ...(pointer ? { _id: pointer } : {}),
    }),
    session
  );

  const historicalMembership = await withSession(
    EmployerMember.exists({
      user: user._id,
      accountStatus: "removed",
      isCurrent: false,
      removedAt: { $type: "date" },
      ...(pointer ? { business: pointer } : {}),
    }),
    session
  );

  if (user.isOnboarded === true) {
    if (!historicalBusiness && !historicalMembership) {
      return denied(
        "BUSINESS_HISTORY_UNRESOLVED",
        "Your previous business association requires reconciliation."
      );
    }

    return {
      canRegisterBusiness: true,
      registrationMode: "repeat",
      blockers: [],
    };
  }

  if (
    pointer ||
    historicalBusiness ||
    historicalMembership ||
    user.isOnboarded !== false
  ) {
    return denied(
      "ONBOARDING_STATE_UNRESOLVED",
      "Your account onboarding state requires reconciliation."
    );
  }

  return {
    canRegisterBusiness: true,
    registrationMode: "initial",
    blockers: [],
  };
}

module.exports = { getEligibility };
