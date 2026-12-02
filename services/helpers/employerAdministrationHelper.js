// services/helpers/employerAdministrationHelper.js

const mongoose = require("mongoose");

const User = require("../../models/User");
const EmployerProfile = require("../../models/EmployerProfile");
const EmployerMember = require("../../models/EmployerMember");

/* ─────────────────────────────── ERRORS ─────────────────────────────── */

function createEmployerAdministrationError(message, statusCode = 403) {
  const error = new Error(message);

  error.name = "EmployerAdministrationError";
  error.statusCode = statusCode;

  return error;
}

/* ─────────────────────────────── AUTHORISATION ─────────────────────────────── */

async function assertCanAdministerBusiness({
  businessId,
  actorUserId,
  session = null,
  createError = createEmployerAdministrationError,
}) {
  if (!actorUserId || !mongoose.isValidObjectId(actorUserId)) {
    throw createError("An authenticated employer user is required.", 401);
  }

  if (!businessId || !mongoose.isValidObjectId(businessId)) {
    throw createError("Valid employer business access is required.", 403);
  }

  // Keep queries sequential when sharing a transaction session.
  const actor = await User.findOne({
    _id: actorUserId,
    role: "employer",
    accountStatus: "active",
    isVerified: true,
  })
    .select("_id")
    .session(session)
    .lean();

  if (!actor) {
    throw createError(
      "An active, verified employer account is required.",
      403
    );
  }

  const business = await EmployerProfile.findById(businessId)
    .select("_id user accountStatus")
    .session(session)
    .lean();

  if (!business || business.accountStatus !== "active") {
    throw createError(
      "An active employer business is required.",
      403
    );
  }

  const context = {
    businessId: business._id,
    actorUserId: actor._id,
  };

  // Business ownership is independent of team membership.
  if (business.user && String(business.user) === String(actor._id)) {
    return context;
  }

  const adminMember = await EmployerMember.findOne({
    business: business._id,
    user: actor._id,
    role: "admin",
    accountStatus: "active",
    isCurrent: true,
  })
    .select("_id")
    .session(session)
    .lean();

  if (!adminMember) {
    throw createError(
      "Only the business owner or an active business administrator can perform this action.",
      403
    );
  }

  return context;
}

module.exports = {
  assertCanAdministerBusiness,
};
