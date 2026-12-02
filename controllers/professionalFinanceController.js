// controllers/professionalFinanceController.js

const ProfessionalFinanceService = require("../services/professionalFinanceService");
const WalletWithdrawalService = require("../services/walletWithdrawalService");
const PaystackTransferService = require("../services/paystackTransferService");

const { createServiceError } = require("../services/helpers/serviceErrorHelper");

const money = require("../utils/money");
const logger = require("../utils/logger");

const BILLING_URL = "/professional/billing";

const BILLING_NOTICES = Object.freeze({
  bank: "Payout details saved. Withdrawal availability reflects the account verification status below.",

  withdrawal: "Withdrawal request recorded. Check its current status in transaction history.",

  withdrawalPending:
    "Your withdrawal is recorded, but transfer confirmation is still pending. Review transaction history or retry withdrawal confirmation.",
});

const CLIENT_ERROR_NAMES = new Set([
  "ProfessionalFinanceControllerError",
  "ProfessionalFinanceServiceError",
  "WalletWithdrawalServiceError",
  "WalletServiceError",
]);

/* ─────────────────────────────── HELPERS ─────────────────────────────── */

function createControllerError({ message, code, statusCode = 400 }) {
  return createServiceError({
    name: "ProfessionalFinanceControllerError",
    message,
    code,
    statusCode,
  });
}

function getClientError(error) {
  const statusCode = error?.statusCode;

  if (
    CLIENT_ERROR_NAMES.has(error?.name) &&
    Number.isInteger(statusCode) &&
    statusCode >= 400 &&
    statusCode < 500
  ) {
    return {
      statusCode,
      errorMessage: error.message,
    };
  }

  return null;
}

function logUnexpectedError(context, error) {
  // Avoid including provider payloads or bank account details in logs.
  logger.error(context, {
    name: error?.name || "Error",
    code: typeof error?.code === "string" ? error.code : null,
    statusCode: Number.isInteger(error?.statusCode) ? error.statusCode : null,
  });
}

function hasUnknownCommitResult(error) {
  return (
    (typeof error?.hasErrorLabel === "function" &&
      error.hasErrorLabel("UnknownTransactionCommitResult")) ||
    (Array.isArray(error?.errorLabels) &&
      error.errorLabels.includes("UnknownTransactionCommitResult"))
  );
}

function getBillingNotice(value) {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(BILLING_NOTICES, value)
    ? BILLING_NOTICES[value]
    : null;
}

function normalizeWithdrawalAmount(value) {
  const invalidAmount = () =>
    createControllerError({
      message: "Enter a valid positive withdrawal amount with at most two decimal places.",
      code: "INVALID_WITHDRAWAL_AMOUNT",
    });

  if (typeof value !== "string" || value.length > 32 || !/^\d+(\.\d{1,2})?$/.test(value)) {
    throw invalidAmount();
  }

  try {
    return money.normalizePositiveMinorUnitAmount(money.toMinorUnit(value), "Withdrawal amount");
  } catch (error) {
    throw invalidAmount();
  }
}

function rotateWithdrawalReference(req, originalReference) {
  if (originalReference && req.session.professionalWithdrawalReference === originalReference) {
    req.session.professionalWithdrawalReference = ProfessionalFinanceService.requestReference();
  }
}

/* ─────────────────────────────── BILLING PAGE ─────────────────────────────── */

async function renderProfessionalBillingPage(
  req,
  res,
  { statusCode = 200, errorMessage = null, notice = null } = {}
) {
  res.set("Cache-Control", "private, no-store");

  const pageData = await ProfessionalFinanceService.getPageData({
    actorUser: req.user,
    professionalProfile: req.professionalProfile,
    query: req.query,
  });

  req.session.professionalWithdrawalReference ||= ProfessionalFinanceService.requestReference();

  return res.status(statusCode).render("professional/finance/index", {
    layout: "layouts/app-layout",
    title: "Billing",

    breadcrumbs: [
      {
        label: "Home",
        url: "/professional/dashboard",
      },
      {
        label: "Billing",
        url: null,
      },
    ],

    ...pageData,

    requestReference: req.session.professionalWithdrawalReference,

    errorMessage,
    notice,
  });
}

exports.getBilling = async (req, res, next) => {
  try {
    return await renderProfessionalBillingPage(req, res, {
      notice: getBillingNotice(req.query.saved),
    });
  } catch (error) {
    return next(error);
  }
};

/* ─────────────────────────────── PAYOUT ACCOUNT ─────────────────────────────── */

exports.saveBankAccount = async (req, res, next) => {
  res.set("Cache-Control", "private, no-store");

  try {
    await ProfessionalFinanceService.saveBankAccount({
      actorUser: req.user,
      professionalProfile: req.professionalProfile,
      data: req.body,
    });

    return res.redirect(303, BILLING_URL + "?saved=bank#payout-account");
  } catch (error) {
    const clientError = getClientError(error);

    if (!clientError) {
      logUnexpectedError("Professional payout account update failed:", error);
    }

    try {
      return await renderProfessionalBillingPage(req, res, {
        statusCode: clientError?.statusCode || 500,

        errorMessage:
          clientError?.errorMessage ||
          "Unable to confirm your payout account update. Review the saved account details before trying again.",
      });
    } catch (renderError) {
      return next(renderError);
    }
  }
};

/* ─────────────────────────────── WITHDRAWALS ─────────────────────────────── */

exports.requestWithdrawal = async (req, res, next) => {
  res.set("Cache-Control", "private, no-store");

  let withdrawalRecorded = false;
  let reservationAttempted = false;

  try {
    await ProfessionalFinanceService.assertOwner(req.user, req.professionalProfile);

    const body = req.body;

    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw createControllerError({
        message: "Valid withdrawal details are required.",
        code: "INVALID_WITHDRAWAL_REQUEST",
      });
    }

    let withdrawalTransaction;

    if (
      body.retryTransactionId !== undefined &&
      body.retryTransactionId !== null &&
      body.retryTransactionId !== ""
    ) {
      // Recovery always uses the original persisted withdrawal.
      withdrawalTransaction = await ProfessionalFinanceService.getRecoverableWithdrawal({
        actorUser: req.user,
        professionalProfile: req.professionalProfile,
        transactionId: body.retryTransactionId,
      });

      withdrawalRecorded = true;

      // Rotate only if recovering the request associated with this reference.
      rotateWithdrawalReference(req, withdrawalTransaction.metadata?.requestReference);
    } else {
      const requestReference = body.requestReference;

      if (
        typeof requestReference !== "string" ||
        !req.session.professionalWithdrawalReference ||
        requestReference !== req.session.professionalWithdrawalReference
      ) {
        throw createControllerError({
          message: "This withdrawal form has expired. Reload your billing page and try again.",
          code: "WITHDRAWAL_FORM_EXPIRED",
        });
      }

      const amount = normalizeWithdrawalAmount(body.amount);

      reservationAttempted = true;

      const withdrawalResult = await WalletWithdrawalService.createProfessionalWithdrawalRequest({
        userId: req.user._id,
        professionalProfileId: req.professionalProfile._id,
        amount,
        requestReference,
        description: "Professional earnings withdrawal requested.",
      });

      withdrawalTransaction = withdrawalResult.transaction;

      withdrawalRecorded = true;

      // A confirmed reservation can release the form reference.
      rotateWithdrawalReference(req, requestReference);
    }

    // Provider submission and reconciliation remain service-owned.
    // This controller must never reverse or recredit a withdrawal.
    const transferResult = await PaystackTransferService.initiateWithdrawalTransfer({
      withdrawalTransactionId: withdrawalTransaction._id,
    });

    const transferStatus = transferResult?.transaction?.status;

    const savedNotice = ["pending", "processing"].includes(transferStatus)
      ? "withdrawalPending"
      : "withdrawal";

    return res.redirect(
      303,
      BILLING_URL + "?filter=withdrawals&saved=" + savedNotice + "#transactions"
    );
  } catch (error) {
    const uncertainCommit = hasUnknownCommitResult(error);

    const clientError = uncertainCommit ? null : getClientError(error);

    if (withdrawalRecorded || !clientError) {
      logUnexpectedError("Professional withdrawal confirmation failed:", error);
    }

    let statusCode;
    let errorMessage;

    if (withdrawalRecorded) {
      statusCode = 202;

      errorMessage =
        "Your withdrawal was recorded. Review its current status below. If confirmation is pending, use Retry withdrawal confirmation to safely check the original request without reserving funds again.";
    } else if (reservationAttempted && (!clientError || uncertainCommit)) {
      // Retain the same request reference when reservation is uncertain.
      statusCode = 503;

      errorMessage =
        "Your withdrawal reservation could not be confirmed. Check transaction history first. If no withdrawal is listed, retry the original request with the same amount and reference. Do not submit a different withdrawal until this request is resolved.";
    } else if (clientError) {
      statusCode = clientError.statusCode;
      errorMessage = clientError.errorMessage;
    } else {
      statusCode = 500;

      errorMessage = "Unable to request a withdrawal at this time. Please try again.";
    }

    try {
      return await renderProfessionalBillingPage(req, res, {
        statusCode,
        errorMessage,
      });
    } catch (renderError) {
      return next(renderError);
    }
  }
};
