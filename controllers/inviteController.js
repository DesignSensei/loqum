// controllers/inviteController.js

const mongoose = require("mongoose");

const InviteService = require("../services/inviteService");
const logger = require("../utils/logger");

const BUSINESS_PROFILE_INVITES_URL = "/employer/business-profile?tab=invites";

/* ─────────────────────────────── HELPERS ─────────────────────────────── */

function createInviteError(message, statusCode = 403) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function sendInviteError(res, error, fallbackMessage) {
  const requestedStatus = Number(error?.statusCode);

  const isClientError =
    Number.isInteger(requestedStatus) && requestedStatus >= 400 && requestedStatus < 500;

  if (!isClientError) {
    logger.error("Invitation management request failed:", error);
  }

  return res.status(isClientError ? requestedStatus : 500).json({
    success: false,
    message: isClientError ? error.message || fallbackMessage : fallbackMessage,
  });
}

function getInviteId(req) {
  const inviteId = req.params?.inviteId;

  if (!inviteId) {
    throw createInviteError("Invite ID is required.", 400);
  }

  if (!mongoose.isValidObjectId(inviteId)) {
    throw createInviteError("Invalid invite ID.", 400);
  }

  return inviteId;
}

/* ─────────────────────────────── INVITE AUTHORISATION ─────────────────────────────── */

// InviteService independently establishes authority for every management mutation.

function getEmployerContext(req) {
  return {
    businessId: req.employerProfile?._id,
    actorUserId: req.user?._id || req.user?.id,
  };
}

/* ─────────────────────────────── EMPLOYER INVITE ACTIONS ─────────────────────────────── */

exports.postSendInvite = async (req, res) => {
  try {
    const { businessId, actorUserId } = getEmployerContext(req);

    const { email, role, branchId } = req.body;

    const result = await InviteService.sendInvite({
      businessId,
      branchId,
      role,
      email,
      invitedBy: actorUserId,
    });

    return res.status(201).json({
      success: true,
      message: result.resent ? "Invite resent successfully." : "Invite sent successfully.",
      redirectUrl: BUSINESS_PROFILE_INVITES_URL,
    });
  } catch (error) {
    return sendInviteError(res, error, "Unable to send invite.");
  }
};

exports.postResendInvite = async (req, res) => {
  try {
    const { businessId, actorUserId } = getEmployerContext(req);

    const inviteId = getInviteId(req);

    await InviteService.resendInvite({
      inviteId,
      businessId,
      actorUserId,
    });

    return res.json({
      success: true,
      message: "Invite resent successfully.",
      redirectUrl: BUSINESS_PROFILE_INVITES_URL,
    });
  } catch (error) {
    return sendInviteError(res, error, "Unable to resend invite.");
  }
};

exports.postUpdateInvite = async (req, res) => {
  try {
    const { businessId, actorUserId } = getEmployerContext(req);

    const inviteId = getInviteId(req);
    const { email, role, branchId } = req.body;

    await InviteService.updateInviteAndResend({
      inviteId,
      businessId,
      email,
      role,
      branchId,
      invitedBy: actorUserId,
    });

    return res.json({
      success: true,
      message: "Invite updated and resent successfully.",
      redirectUrl: BUSINESS_PROFILE_INVITES_URL,
    });
  } catch (error) {
    return sendInviteError(res, error, "Unable to update invite.");
  }
};

exports.postRevokeInvite = async (req, res) => {
  try {
    const { businessId, actorUserId } = getEmployerContext(req);

    const inviteId = getInviteId(req);

    await InviteService.revokeInvite({
      inviteId,
      businessId,
      actorUserId,
    });

    return res.json({
      success: true,
      message: "Invite revoked successfully.",
      redirectUrl: BUSINESS_PROFILE_INVITES_URL,
    });
  } catch (error) {
    return sendInviteError(res, error, "Unable to revoke invite.");
  }
};
