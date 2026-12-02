// controllers/branchController.js

const mongoose = require("mongoose");

const BranchService = require("../services/branchService");
const logger = require("../utils/logger");

const BUSINESS_PROFILE_BRANCHES_URL = "/employer/business-profile?tab=branches";

/* ─────────────────────────────── HELPERS ─────────────────────────────── */

function createBranchAccessError(message, statusCode = 403) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function sendBranchError(res, error, fallbackMessage) {
  const requestedStatus = Number(error?.statusCode);

  const isClientError =
    Number.isInteger(requestedStatus) && requestedStatus >= 400 && requestedStatus < 500;

  if (!isClientError) {
    logger.error("Branch management request failed:", error);
  }

  return res.status(isClientError ? requestedStatus : 500).json({
    success: false,
    message: isClientError ? error.message || fallbackMessage : fallbackMessage,
  });
}

function getBranchId(req) {
  const branchId = req.params?.branchId;

  if (!branchId) {
    throw createBranchAccessError("Branch ID is required.", 400);
  }

  if (!mongoose.isValidObjectId(branchId)) {
    throw createBranchAccessError("Invalid branch ID.", 400);
  }

  return branchId;
}

/* ─────────────────────────────── BRANCH AUTHORISATION ─────────────────────────────── */

// BranchService independently establishes mutation authority.

function getEmployerContext(req) {
  return {
    businessId: req.employerProfile?._id,
    actorUserId: req.user?._id || req.user?.id,
  };
}

/* ─────────────────────────────── BRANCH ACTIONS ─────────────────────────────── */

exports.postNewBranch = async (req, res) => {
  try {
    const { businessId, actorUserId } = getEmployerContext(req);

    await BranchService.createBranch({
      businessId,
      body: req.body,
      actorUserId,
    });

    return res.status(201).json({
      success: true,
      message: "Branch added successfully.",
      redirectUrl: BUSINESS_PROFILE_BRANCHES_URL,
    });
  } catch (error) {
    return sendBranchError(res, error, "Unable to add branch.");
  }
};

exports.postEditBranch = async (req, res) => {
  try {
    const { businessId, actorUserId } = getEmployerContext(req);

    const branchId = getBranchId(req);

    await BranchService.updateBranch({
      branchId,
      businessId,
      body: req.body,
      actorUserId,
    });

    return res.json({
      success: true,
      message: "Branch updated successfully.",
      redirectUrl: BUSINESS_PROFILE_BRANCHES_URL,
    });
  } catch (error) {
    return sendBranchError(res, error, "Unable to update branch.");
  }
};

/* ─────────────────────────────── BRANCH ACTIVATION / DEACTIVATION ─────────────────────────────── */

exports.postSetBranchStatus = async (req, res) => {
  try {
    const { businessId, actorUserId } = getEmployerContext(req);

    const branchId = getBranchId(req);
    const action = req.body?.action;

    if (typeof action !== "string" || !["activate", "deactivate"].includes(action)) {
      return res.status(400).json({
        success: false,
        message: "Invalid branch action. Use activate or deactivate.",
      });
    }

    // Administrative activation is separate from CAC and permit approval.
    // Reactivation must not automatically restore previously deactivated permits.
    const isActive = action === "activate";

    const updatedBranch = await BranchService.setBranchActiveStatus({
      branchId,
      businessId,
      actorUserId,
      isActive,
    });

    return res.status(200).json({
      success: true,
      message: isActive ? "Branch reactivated successfully." : "Branch deactivated successfully.",
      branchId: String(updatedBranch._id),
      isActive: updatedBranch.isActive === true,
      redirectUrl: BUSINESS_PROFILE_BRANCHES_URL,
    });
  } catch (error) {
    return sendBranchError(res, error, "Unable to change branch status.");
  }
};
