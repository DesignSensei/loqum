// controllers/employerRefundRecoveryController.js

const EmployerRefundRecoveryService = require("../services/employerRefundRecoveryService");
const logger = require("../utils/logger");

function getRefundContext(req) {
  return {
    actorUser: req.user,
    employerProfile: req.employerProfile,
    employerContext: req.employerContext,
  };
}

function sendRefundError(res, error) {
  const statusCode = [400, 403, 404, 409, 422, 502, 503].includes(error.statusCode)
    ? error.statusCode
    : 500;
  if (statusCode >= 500) {
    logger.error("Refund recovery request failed", {
      name: error?.name || "Error",
      code:
        typeof error?.code === "string" && /^[A-Z0-9_]{2,100}$/.test(error.code)
          ? error.code
          : "REFUND_RECOVERY_ERROR",
      statusCode,
    });
  }
  return res.status(statusCode).json({
    success: false,
    message:
      statusCode >= 500
        ? "Refund recovery could not be confirmed. Refresh to check its current status before trying again."
        : error.message,
  });
}

exports.getRecoveryPage = async (req, res, next) => {
  res.set("Cache-Control", "private, no-store");
  try {
    const recovery = await EmployerRefundRecoveryService.getPageData(
      getRefundContext(req),
      req.query
    );
    return res.render("employer/billing/refund-recovery", {
      layout: "layouts/app-layout",
      title: "Refund history and recovery",
      recovery,
      breadcrumbs: [
        {
          label: recovery.isAdmin ? "Admin" : "Billing & Wallet",
          url: recovery.isAdmin ? "/admin/dashboard" : "/employer/billing",
        },
        { label: "Refund recovery", url: null },
      ],
      csrfToken: req.csrfToken(),
      scripts: '<script src="/js/employer/refund-recovery.js"></script>',
    });
  } catch (error) {
    return next(error);
  }
};

exports.confirmBankConsent = async (req, res) => {
  res.set("Cache-Control", "private, no-store");
  try {
    await EmployerRefundRecoveryService.confirmBankConsent(getRefundContext(req), {
      batchId: req.params.batchId,
      lineId: req.params.lineId,
      bankAccountId: req.body.bankAccountId,
      confirmed: req.body.confirmed,
    });
    return res.json({
      success: true,
      message: "Bank details confirmed for this refund. You can now retry the refund.",
    });
  } catch (error) {
    return sendRefundError(res, error);
  }
};

exports.retryRefund = async (req, res) => {
  res.set("Cache-Control", "private, no-store");
  try {
    await EmployerRefundRecoveryService.retryRefund(getRefundContext(req), {
      batchId: req.params.batchId,
      lineId: req.params.lineId,
    });
    return res.json({
      success: true,
      message: "Refund recovery checked. Its displayed status reflects the latest recorded result.",
    });
  } catch (error) {
    return sendRefundError(res, error);
  }
};
