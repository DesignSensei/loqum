// controllers/employerBillingController.js

const crypto = require("crypto");
const money = require("../utils/money");

const WalletWithdrawalService = require("../services/walletWithdrawalService");
const PaystackTransferService = require("../services/paystackTransferService");
const EmployerBillingService = require("../services/employerBillingService");
const DVAService = require("../services/dvaService");
const JobPublicationPaymentService = require("../services/jobPublicationPaymentService");
const SubscriptionService = require("../services/subscriptionService");
const SubscriptionPaymentService = require("../services/subscriptionPaymentService");

const logger = require("../utils/logger");

const EMPLOYER_BILLING_URL = "/employer/billing";
const EMPLOYER_SUBSCRIPTIONS_URL = "/employer/billing/subscriptions";

const PAYSTACK_JOB_PUBLICATION_CALLBACK_PATH = "/payments/paystack/job-publication-callback";

const PAYSTACK_SUBSCRIPTION_CALLBACK_PATH = "/payments/paystack/subscription-callback";

/* ─────────────────────────────── HELPERS ─────────────────────────────── */

function billingError(message, code, statusCode = 400) {
  return Object.assign(new Error(message), {
    name: "EmployerBillingControllerError",
    code,
    statusCode,
  });
}

function cleanString(value) {
  const cleanValue = String(value || "").trim();

  return cleanValue || null;
}

function setNoStoreHeaders(res) {
  res.set({
    "Cache-Control": "no-store, no-cache, must-revalidate, private",
    Pragma: "no-cache",
    Expires: "0",
  });
}

function assertCanViewWallet(req) {
  if (!req.employerContext?.canViewWallet) {
    const error = new Error("You do not have permission to view this wallet.");

    error.name = "EmployerBillingControllerError";
    error.code = "WALLET_PERMISSION_DENIED";
    error.statusCode = 403;

    throw error;
  }
}

function getEmployerProfileFromRequest(req) {
  const employerProfile = req.employerProfile;

  if (!employerProfile?._id) {
    throw new Error("Employer profile not found.");
  }

  return employerProfile;
}

function assertCanManageWallet(req) {
  if (!req.employerContext?.canManageWallet) {
    const error = new Error("You do not have permission to manage this wallet.");

    error.name = "EmployerBillingControllerError";
    error.code = "WALLET_PERMISSION_DENIED";
    error.statusCode = 403;

    throw error;
  }
}

function getApplicationBaseUrl() {
  const configured = (process.env.APP_BASE_URL || process.env.BASE_URL || "").trim();
  try {
    const url = new URL(configured);
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    ) {
      throw new Error("Invalid application URL");
    }
    return url.href.replace(/\/+$/, "");
  } catch {
    throw billingError(
      "A valid application base URL must be configured before starting Checkout.",
      "BILLING_CALLBACK_URL_NOT_CONFIGURED",
      500
    );
  }
}

function buildAbsoluteUrl(req, path) {
  const normalizedPath = String(path || "").startsWith("/")
    ? String(path)
    : `/${String(path || "")}`;

  return `${getApplicationBaseUrl(req)}${normalizedPath}`;
}

function getIdempotencyKey(req) {
  const header = req.get("Idempotency-Key");
  const body = req.body?.idempotencyKey;
  if ([header, body].some((value) => value != null && typeof value !== "string")) {
    throw billingError("The idempotency key must be a string.", "INVALID_BILLING_IDEMPOTENCY_KEY");
  }
  const headerKey = cleanString(header);
  const bodyKey = cleanString(body);
  if (headerKey && bodyKey && headerKey !== bodyKey) {
    throw billingError(
      "The supplied idempotency keys must match.",
      "BILLING_IDEMPOTENCY_KEY_CONFLICT"
    );
  }
  return headerKey || bodyKey;
}

function projectSubscriptionPaymentResult(result = {}) {
  // Prefer the payment returned after lifecycle application.
  const payment = result.application?.payment || result.payment || null;

  const paymentStatus = payment?.paymentStatus || null;

  const paid = paymentStatus === "paid";

  const applied =
    paid &&
    Boolean(result.applied === true || result.application?.applied === true || payment?.appliedAt);

  return {
    paid,

    applied,

    alreadyPaid: paid && result.alreadyPaid === true,

    idempotent: result.idempotent === true,

    reused: result.reused === true,

    payment: payment
      ? {
          id: String(payment._id || payment.id),

          paymentReference: payment.paymentReference || null,

          subscriptionId: payment.subscription ? String(payment.subscription) : null,

          paymentKind: payment.paymentKind || null,

          paymentMethod: payment.paymentMethod || null,

          paymentStatus,

          amountMinor: payment.planSnapshot?.priceMinor ?? null,

          currency: payment.planSnapshot?.currency || null,

          paidAt: payment.paidAt || null,

          appliedAt: payment.appliedAt || null,

          periodStart: payment.periodStart || null,

          periodEnd: payment.periodEnd || null,
        }
      : null,

    checkout: result.checkout?.authorizationUrl
      ? {
          authorizationUrl: result.checkout.authorizationUrl,
          reference: result.checkout.reference || null,
        }
      : null,

    application: result.application
      ? {
          applied,
          reason: result.application.reason || null,
        }
      : null,

    applicationError: result.applicationError
      ? {
          code: result.applicationError.code || "SUBSCRIPTION_PAYMENT_APPLICATION_FAILED",
          message: "Payment application requires further processing.",
        }
      : null,
  };
}

function subscriptionPaymentMessage(result) {
  const state = projectSubscriptionPaymentResult(result);

  switch (state.payment?.paymentStatus) {
    case "failed":
      return "The subscription payment failed.";

    case "cancelled":
      return "The subscription payment was cancelled.";

    case "refunded":
      return "The subscription payment has been refunded.";
  }

  if (!state.paid) {
    return "Payment is unresolved. Check its status before starting another purchase.";
  }

  if (state.applied) {
    return "Payment completed and subscription updated.";
  }

  if (
    !state.applicationError &&
    state.payment?.paymentKind === "renewal" &&
    state.application?.reason === "billing_period_not_started"
  ) {
    return "Renewal payment completed. It will take effect at the billing boundary.";
  }

  return "Payment completed, but the subscription update is pending. Do not pay again for this purchase.";
}

function handleSubscriptionJsonError({ res, error, logContext, fallbackMessage, fallbackCode }) {
  const operationalError = isCommercialOperationalError(error);

  const requestedStatus = Number(error?.statusCode);

  const statusCode =
    operationalError &&
    Number.isInteger(requestedStatus) &&
    requestedStatus >= 400 &&
    requestedStatus <= 599
      ? requestedStatus
      : 500;

  const candidateCode = String(error?.code || "");

  const code =
    operationalError && /^[A-Z][A-Z0-9_]{0,119}$/.test(candidateCode)
      ? candidateCode
      : fallbackCode;

  // Do not send provider responses, raw errors, authorization
  // records or internal transaction metadata to the browser.
  const canDisplayMessage =
    operationalError && statusCode < 500 && error.name !== "PaystackServiceError";

  const message = canDisplayMessage ? error.message || fallbackMessage : fallbackMessage;

  if (statusCode >= 500) {
    logger.error(logContext + " failed: " + code);
  } else {
    logger.warn(logContext + " rejected: " + code);
  }

  setNoStoreHeaders(res);

  return res.status(statusCode).json({
    success: false,
    message,
    code,
  });
}

function normalizeWithdrawalAmountToMinorUnit(value) {
  const cleanValue = cleanString(value);

  if (!cleanValue) {
    throw new Error("Withdrawal amount is required.");
  }

  const normalizedValue = cleanValue.replace(/,/g, "");

  const amount = Number(normalizedValue);

  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error("Enter a valid withdrawal amount.");
  }

  return money.toMinorUnit(amount);
}

function getWithdrawalReferenceScope(req) {
  const employerProfile = getEmployerProfileFromRequest(req);

  return {
    userId: String(req.user._id),
    employerId: String(employerProfile._id),
  };
}

function ensureWithdrawalRequestReference(req) {
  const scope = getWithdrawalReferenceScope(req);
  const current = req.session.employerWithdrawalReference;

  if (
    !current ||
    current.userId !== scope.userId ||
    current.employerId !== scope.employerId ||
    typeof current.reference !== "string"
  ) {
    req.session.employerWithdrawalReference = {
      ...scope,
      reference: crypto.randomUUID(),
    };
  }

  return req.session.employerWithdrawalReference.reference;
}

function buildWithdrawalRequestReference(req) {
  const scope = getWithdrawalReferenceScope(req);
  const current = req.session.employerWithdrawalReference;
  const supplied = req.body?.requestReference;

  if (
    typeof supplied !== "string" ||
    !current ||
    current.userId !== scope.userId ||
    current.employerId !== scope.employerId ||
    supplied !== current.reference
  ) {
    throw billingError(
      "This withdrawal form has expired. Reload your wallet and review transaction history before trying again.",
      "WITHDRAWAL_FORM_EXPIRED",
      409
    );
  }

  return supplied;
}

function rotateWithdrawalRequestReference(req, originalReference) {
  const current = req.session.employerWithdrawalReference;

  if (current?.reference === originalReference) {
    req.session.employerWithdrawalReference = {
      ...current,
      reference: crypto.randomUUID(),
    };
  }
}

function sendBadRequest(res, message, extra = {}) {
  return res.status(400).json({
    success: false,
    message,
    ...extra,
  });
}

function isCommercialOperationalError(error) {
  return [
    "EmployerBillingControllerError",
    "JobPublicationPaymentServiceError",
    "SubscriptionServiceError",
    "SubscriptionPaymentServiceError",
    "WalletServiceError",
    "PaystackServiceError",
  ].includes(error?.name);
}

function handleCommercialJsonError({ res, error, logContext, fallbackMessage, fallbackCode }) {
  const operationalError = isCommercialOperationalError(error);

  const requestedStatusCode = Number(error?.statusCode);

  const statusCode = operationalError
    ? Number.isInteger(requestedStatusCode) &&
      requestedStatusCode >= 400 &&
      requestedStatusCode <= 599
      ? requestedStatusCode
      : 400
    : 500;

  if (statusCode >= 500) {
    logger.error(`${logContext}:`, error);
  } else {
    logger.warn(`${logContext} rejected: ${error.code || "UNKNOWN"} - ${error.message}`);
  }

  const response = {
    success: false,
    message: operationalError ? error.message : fallbackMessage,
    code: operationalError ? error.code || fallbackCode : fallbackCode,
  };

  if (operationalError && error.details && typeof error.details === "object") {
    response.details = error.details;
  }

  setNoStoreHeaders(res);

  return res.status(statusCode).json(response);
}

/* ─────────────────────────────── EMPLOYER BILLING / WALLET ─────────────────────────────── */

exports.getBilling = async (req, res, next) => {
  setNoStoreHeaders(res);
  try {
    const employerProfile = getEmployerProfileFromRequest(req);

    assertCanViewWallet(req);

    // Read the initial status before rendering the wallet data.
    const dvaStatus = await DVAService.getEmployerDVAStatus({
      employerProfileId: employerProfile._id,
    });

    const dvaPending =
      dvaStatus.rawStatus === "pending" &&
      dvaStatus.status === "setup_pending";

    const billingView = await EmployerBillingService.getEmployerBillingPageData({
      userId: req.user._id,

      employerProfile,

      transactionsPage: req.query.transactionsPage,

      transactionFilter: req.query.transactionFilter,

      includeSubscription: false,
    });

    const withdrawalRequestReference =
      req.employerContext?.canManageWallet === true
        ? ensureWithdrawalRequestReference(req)
        : null;

    return res.render("employer/billing/index", {
      withdrawalRequestReference,
      layout: "layouts/app-layout",

      title: "Wallet",

      breadcrumbs: [
        {
          label: "Home",
          url: "/employer/dashboard",
        },
        {
          label: "Wallet",
          url: null,
        },
      ],

      csrfToken: req.csrfToken(),

      billingView,

      canManageSubscription:
        req.employerContext?.isPrimaryEmployer === true ||
        req.employerContext?.isBusinessAdmin === true,

      scripts: `
          \<script src="/js/employer/billing.js" data-dva-pending="${dvaPending}">\</script>
        `,
    });
  } catch (error) {
    logger.error("Employer billing error:", error);

    if (error.statusCode === 403) {
      return res.redirect("/employer/dashboard?notice=wallet-permission");
    }

    return next(error);
  }
};

exports.getSubscriptions = async (req, res, next) => {
  setNoStoreHeaders(res);

  try {
    const employerProfile = getEmployerProfileFromRequest(req);

    assertCanViewWallet(req);

    const billingView = await EmployerBillingService.getEmployerSubscriptionsPageData({
      userId: req.user._id,
      employerProfile,
    });

    return res.render("employer/billing/subscriptions", {
      layout: "layouts/app-layout",

      title: "Subscriptions",

      breadcrumbs: [
        {
          label: "Home",
          url: "/employer/dashboard",
        },
        {
          label: "Billing & Wallet",
          url: EMPLOYER_BILLING_URL,
        },
        {
          label: "Subscriptions",
          url: null,
        },
      ],

      csrfToken: req.csrfToken(),

      billingView,

      canManageSubscription:
        req.employerContext?.isPrimaryEmployer === true ||
        req.employerContext?.isBusinessAdmin === true,

      scripts: '<script src="/js/employer/billing.js"></script>',
    });
  } catch (error) {
    logger.error("Employer subscriptions error:", error);

    if (error.statusCode === 403) {
      return res.redirect("/employer/dashboard?notice=wallet-permission");
    }

    return next(error);
  }
};

exports.getDVAStatus = async (req, res) => {
  setNoStoreHeaders(res);

  try {
    assertCanViewWallet(req);

    const employerProfile = getEmployerProfileFromRequest(req);

    const result = await DVAService.getEmployerDVAStatus({
      employerProfileId: employerProfile._id,
    });

    // Read-only status response. No Paystack request or DVA creation.
    return res.json({
      success: true,

      data: {
        pending:
          result.rawStatus === "pending" &&
          result.status === "setup_pending",

        status: result.status,
      },
    });
  } catch (error) {
    const denied = error.statusCode === 403;

    logger.warn("Employer DVA status request failed.", {
      code: error.code || "DVA_STATUS_READ_FAILED",
    });

    return res.status(denied ? 403 : 500).json({
      success: false,

      message: denied
        ? "You do not have permission to view this wallet."
        : "Unable to retrieve wallet bank account status.",
    });
  }
};

exports.postSetupDVA = async (req, res) => {
  try {
    assertCanManageWallet(req);

    const result = await EmployerBillingService.requestEmployerDVASetup({
      userId: req.user._id,

      employerProfile: req.employerProfile,
    });

    return res.json({
      success: true,

      message: result.message,

      redirectUrl: EMPLOYER_BILLING_URL,
    });
  } catch (error) {
    logger.error("Employer DVA setup error:", error);

    return sendBadRequest(res, error.message || "Unable to set up wallet bank account.");
  }
};

exports.resolveWithdrawalAccount = async (req, res) => {
  try {
    assertCanManageWallet(req);

    const result = await EmployerBillingService.resolveWithdrawalAccount({
      paystackBankCode: req.body.paystackBankCode,

      accountNumber: req.body.accountNumber,
    });

    return res.json({
      success: true,

      accountName: result.accountName,

      accountNumber: result.accountNumber,
    });
  } catch (error) {
    return res.status(400).json({
      success: false,

      message: error.message || "Unable to resolve bank account.",
    });
  }
};

exports.saveWithdrawalAccount = async (req, res) => {
  try {
    assertCanManageWallet(req);

    const result = await EmployerBillingService.saveEmployerWithdrawalAccount({
      userId: req.user._id,

      employerProfile: req.employerProfile,

      bankName: req.body.bankName,

      accountNumber: req.body.accountNumber,

      accountName: req.body.accountName,

      paystackBankCode: req.body.paystackBankCode,

      replaceExisting: req.body.replaceExisting === "true",
    });

    return res.json({
      success: true,

      message: result.message || "Withdrawal bank account saved successfully.",

      redirectUrl: `${EMPLOYER_BILLING_URL}` + "?saved=withdrawal-account#withdrawal-account",
    });
  } catch (error) {
    logger.error("Employer withdrawal account save error:", error);

    return sendBadRequest(res, error.message || "Unable to save withdrawal bank account.");
  }
};

exports.removeWithdrawalAccount = async (req, res) => {
  try {
    assertCanManageWallet(req);

    const result = await EmployerBillingService.removeEmployerWithdrawalAccount({
      userId: req.user._id,

      employerProfile: req.employerProfile,
    });

    return res.json({
      success: true,

      message: result.message || "Withdrawal bank account removed successfully.",

      redirectUrl: `${EMPLOYER_BILLING_URL}` + "?removed=withdrawal-account#withdrawal-account",
    });
  } catch (error) {
    logger.error("Employer withdrawal account remove error:", error);

    return sendBadRequest(res, error.message || "Unable to remove withdrawal bank account.");
  }
};

exports.initiateWithdrawal = async (req, res) => {
  let withdrawalResult = null;

  try {
    const employerProfile = getEmployerProfileFromRequest(req);

    assertCanManageWallet(req);

    const amount = normalizeWithdrawalAmountToMinorUnit(req.body.amount);

    const requestReference = buildWithdrawalRequestReference(req);

    withdrawalResult = await WalletWithdrawalService.createEmployerWithdrawalRequest({
      userId: req.user._id,

      employerProfileId: employerProfile._id,

      amount,

      requestReference,

      description: "Employer wallet withdrawal requested.",

      metadata: {
        source: "employer_billing_withdrawal",

        submittedFrom: "employer_billing_page",
      },
    });

    // Rotate only after the reservation has been confirmed.
    rotateWithdrawalRequestReference(req, requestReference);

    let transferResult = null;

    try {
      transferResult = await PaystackTransferService.initiateWithdrawalTransfer({
        withdrawalTransactionId: withdrawalResult.transaction._id,

        metadata: {
          source: "employer_billing_withdrawal_transfer",
        },
      });
    } catch (transferError) {
      // Provider submission and reconciliation remain service-owned.
      // Never reverse a recorded withdrawal from the controller.

      logger.error("Employer withdrawal confirmation failed:", {
        name: transferError?.name || "Error",
        code: transferError?.code || null,
        statusCode: transferError?.statusCode || null,
        providerErrorCode: transferError?.providerErrorCode || null,
        providerStatusCode: transferError?.providerStatusCode || null,
      });

      return res.status(202).json({
        success: true,

        pending: true,

        message:
          "Your withdrawal has been recorded, but transfer confirmation is still pending. Check your transaction history before submitting another withdrawal.",

        transactionId: String(withdrawalResult.transaction._id),

        redirectUrl:
          EMPLOYER_BILLING_URL +
          "?pending=withdrawal#recent-transactions",
      });
    }

    return res.json({
      success: true,

      message: "Withdrawal request submitted successfully.",

      transactionId: String(transferResult.transaction._id),

      redirectUrl: `${EMPLOYER_BILLING_URL}` + "?submitted=withdrawal#withdrawal-status",
    });
  } catch (error) {
    logger.error("Employer withdrawal initiation error:", error);

    return res.status(error.statusCode || 400).json({
      success: false,

      message: error.message || "Unable to submit withdrawal request.",
    });
  }
};

/* ─────────────────────────────── EMPLOYER MONETISATION READS ─────────────────────────────── */

exports.getJobPublicationPlans = async (req, res) => {
  try {
    const employerProfile = getEmployerProfileFromRequest(req);

    const plans = await JobPublicationPaymentService.listActivePlans({
      employerProfileId: employerProfile._id,
    });

    setNoStoreHeaders(res);

    return res.status(200).json({
      success: true,

      data: {
        plans,
      },
    });
  } catch (error) {
    return handleCommercialJsonError({
      res,

      error,

      logContext: "Employer PAYG Job publication plan request",

      fallbackMessage: "Unable to retrieve PAYG Job publication plans.",

      fallbackCode: "JOB_PUBLICATION_PLAN_RETRIEVAL_FAILED",
    });
  }
};

exports.getSubscriptionPlans = async (req, res) => {
  try {
    const employerProfile = getEmployerProfileFromRequest(req);

    const plans = await SubscriptionService.listActivePlans({
      countryCode: employerProfile.countryCode,

      currency: employerProfile.currency,
    });

    setNoStoreHeaders(res);

    return res.status(200).json({
      success: true,

      data: {
        plans,
      },
    });
  } catch (error) {
    return handleCommercialJsonError({
      res,

      error,

      logContext: "Employer subscription plan request",

      fallbackMessage: "Unable to retrieve subscription plans.",

      fallbackCode: "SUBSCRIPTION_PLAN_RETRIEVAL_FAILED",
    });
  }
};

exports.getActiveSubscription = async (req, res) => {
  try {
    const employerProfile = getEmployerProfileFromRequest(req);

    const benefits = await SubscriptionService.getActiveSubscriptionBenefits({
      employerProfileId: employerProfile._id,

      currentTime: new Date(),
    });

    setNoStoreHeaders(res);

    return res.status(200).json({
      success: true,

      data: {
        active: Boolean(benefits),

        benefits,
      },
    });
  } catch (error) {
    return handleCommercialJsonError({
      res,

      error,

      logContext: "Employer active subscription request",

      fallbackMessage: "Unable to retrieve the current subscription.",

      fallbackCode: "ACTIVE_SUBSCRIPTION_RETRIEVAL_FAILED",
    });
  }
};

/* ─────────────────────────────── PAYG JOB PUBLICATION PURCHASES ─────────────────────────────── */

exports.purchaseJobPublicationFromWallet = async (req, res) => {
  try {
    const employerProfile = getEmployerProfileFromRequest(req);

    /*
     * Spending an existing employer wallet balance retains the
     * established wallet-management permission boundary.
     *
     * JobPublicationPaymentService independently enforces that the actor
     * is the primary employer or a business admin.
     */
    assertCanManageWallet(req);

    const result = await JobPublicationPaymentService.purchaseFromWallet({
      employerProfileId: employerProfile._id,

      employerContext: req.employerContext || null,

      planId: req.body.planId,
      expectedPriceMinor: req.body.expectedPriceMinor ?? null,
      expectedCurrency: req.body.expectedCurrency ?? null,

      purchasedByUserId: req.user._id,

      idempotencyKey: getIdempotencyKey(req),

      currentTime: new Date(),
    });

    setNoStoreHeaders(res);

    return res.status(result.idempotent ? 200 : 201).json({
      success: true,

      data: result,

      redirectUrl: `${EMPLOYER_BILLING_URL}` + "?purchased=job-publication#job-publications",
    });
  } catch (error) {
    return handleCommercialJsonError({
      res,

      error,

      logContext: "Employer wallet PAYG Job publication purchase",

      fallbackMessage: "The Job publication purchase could not be completed from the wallet.",

      fallbackCode: "JOB_PUBLICATION_WALLET_PURCHASE_FAILED",
    });
  }
};

exports.initializeJobPublicationCheckout = async (req, res) => {
  try {
    const employerProfile = getEmployerProfileFromRequest(req);

    const callbackUrl = buildAbsoluteUrl(req, PAYSTACK_JOB_PUBLICATION_CALLBACK_PATH);

    const result = await JobPublicationPaymentService.initializePaystackCheckout({
      employerProfileId: employerProfile._id,

      employerContext: req.employerContext || null,

      planId: req.body.planId,
      expectedPriceMinor: req.body.expectedPriceMinor ?? null,
      expectedCurrency: req.body.expectedCurrency ?? null,

      purchasedByUserId: req.user._id,

      idempotencyKey: getIdempotencyKey(req),

      callbackUrl,

      currentTime: new Date(),
    });

    setNoStoreHeaders(res);

    return res.status(200).json({
      success: true,

      data: result,

      billingUrl: EMPLOYER_BILLING_URL,
    });
  } catch (error) {
    return handleCommercialJsonError({
      res,

      error,

      logContext: "Employer PAYG Job publication Paystack Checkout initialization",

      fallbackMessage:
        "Paystack Checkout could not be initialized for the Job publication purchase.",

      fallbackCode: "JOB_PUBLICATION_CHECKOUT_INITIALIZATION_FAILED",
    });
  }
};

exports.verifyJobPublicationPayment = async (req, res) => {
  try {
    const employerProfile = getEmployerProfileFromRequest(req);

    const data = await JobPublicationPaymentService.verifyEmployerPurchase({
      employerProfileId: employerProfile._id,
      employerContext: req.employerContext || null,
      paymentId: req.body?.paymentId,
    });

    setNoStoreHeaders(res);

    return res.status(200).json({
      success: true,
      data,
    });
  } catch (error) {
    return handleCommercialJsonError({
      res,
      error,
      logContext: "Employer Job payment verification",
      fallbackMessage:
        "Payment verification is unavailable. Check again before making another payment.",
      fallbackCode: "JOB_PAYMENT_VERIFICATION_FAILED",
    });
  }
};

/* ─────────────────────────────── SUBSCRIPTION PAYMENTS ─────────────────────────────── */

/**
 * Initial subscription purchase from the employer wallet.
 *
 * Successful payment activates the new Subscription immediately.
 */
exports.purchaseInitialSubscriptionFromWallet = async (req, res) => {
  try {
    const employerProfile = getEmployerProfileFromRequest(req);

    assertCanManageWallet(req);

    const result = await SubscriptionPaymentService.purchaseInitialFromWallet({
      expectedPriceMinor: req.body?.expectedPriceMinor,

      expectedCurrency: req.body?.expectedCurrency,

      expectedPlanId: req.body?.expectedPlanId,

      employerProfileId: employerProfile._id,

      employerContext: req.employerContext || null,

      planId: req.body.planId,

      initiatedByUserId: req.user._id,

      idempotencyKey: getIdempotencyKey(req),

      currentTime: new Date(),
    });

    setNoStoreHeaders(res);

    return res.status(result.idempotent ? 200 : 201).json({
      success: true,

      data: projectSubscriptionPaymentResult(result),

      message: subscriptionPaymentMessage(result),

      redirectUrl: `${EMPLOYER_SUBSCRIPTIONS_URL}` + "?subscription=payment-completed#subscription",
    });
  } catch (error) {
    return handleSubscriptionJsonError({
      res,

      error,

      logContext: "Employer wallet initial subscription purchase",

      fallbackMessage: "The subscription purchase could not be completed from the wallet.",

      fallbackCode: "SUBSCRIPTION_WALLET_PURCHASE_FAILED",
    });
  }
};

/**
 * Initial subscription purchase through Paystack Checkout.
 */
exports.initializeInitialSubscriptionCheckout = async (req, res) => {
  try {
    const employerProfile = getEmployerProfileFromRequest(req);

    const callbackUrl = buildAbsoluteUrl(req, PAYSTACK_SUBSCRIPTION_CALLBACK_PATH);

    const result = await SubscriptionPaymentService.initializeInitialPaystackCheckout({
      expectedPriceMinor: req.body?.expectedPriceMinor,

      expectedCurrency: req.body?.expectedCurrency,

      expectedPlanId: req.body?.expectedPlanId,

      employerProfileId: employerProfile._id,

      employerContext: req.employerContext || null,

      planId: req.body.planId,

      initiatedByUserId: req.user._id,

      idempotencyKey: getIdempotencyKey(req),

      callbackUrl,

      currentTime: new Date(),
    });

    setNoStoreHeaders(res);

    return res.status(200).json({
      success: true,

      data: projectSubscriptionPaymentResult(result),

      billingUrl: EMPLOYER_SUBSCRIPTIONS_URL,
    });
  } catch (error) {
    return handleSubscriptionJsonError({
      res,

      error,

      logContext: "Employer initial subscription Paystack Checkout initialization",

      fallbackMessage: "Paystack Checkout could not be initialized for the subscription purchase.",

      fallbackCode: "SUBSCRIPTION_CHECKOUT_INITIALIZATION_FAILED",
    });
  }
};

/**
 * Immediate subscription plan change from the employer wallet.
 *
 * The target plan does not coexist with the current plan. After successful
 * payment the target plan replaces the current plan immediately and starts a
 * fresh purchased billing period. Any unused value/time on the previous plan
 * is forfeited.
 */
exports.purchaseSubscriptionPlanChangeFromWallet = async (req, res) => {
  try {
    const employerProfile = getEmployerProfileFromRequest(req);

    assertCanManageWallet(req);

    const result = await SubscriptionPaymentService.purchasePlanChangeFromWallet({
      expectedPriceMinor: req.body?.expectedPriceMinor,

      expectedCurrency: req.body?.expectedCurrency,

      expectedPlanId: req.body?.expectedPlanId,

      employerProfileId: employerProfile._id,

      employerContext: req.employerContext || null,

      subscriptionId: req.params.subscriptionId,

      planId: req.body.planId,

      retainedPublicationIds: req.body.retainedPublicationIds || [],

      initiatedByUserId: req.user._id,

      idempotencyKey: getIdempotencyKey(req),

      currentTime: new Date(),
    });

    setNoStoreHeaders(res);

    return res.status(result.idempotent ? 200 : 201).json({
      success: true,

      data: projectSubscriptionPaymentResult(result),

      message: subscriptionPaymentMessage(result),

      redirectUrl:
        `${EMPLOYER_SUBSCRIPTIONS_URL}` +
        "?subscription=plan-change-payment-completed#subscription",
    });
  } catch (error) {
    return handleSubscriptionJsonError({
      res,

      error,

      logContext: "Employer wallet subscription plan-change purchase",

      fallbackMessage: "The subscription plan change could not be completed from the wallet.",

      fallbackCode: "SUBSCRIPTION_PLAN_CHANGE_WALLET_PURCHASE_FAILED",
    });
  }
};

/**
 * Immediate subscription plan change through Paystack Checkout.
 *
 * The current plan remains the only effective plan while Checkout is unresolved.
 * The target plan becomes effective only after payment verification succeeds.
 */
exports.initializeSubscriptionPlanChangeCheckout = async (req, res) => {
  try {
    const employerProfile = getEmployerProfileFromRequest(req);

    const callbackUrl = buildAbsoluteUrl(req, PAYSTACK_SUBSCRIPTION_CALLBACK_PATH);

    const result = await SubscriptionPaymentService.initializePlanChangePaystackCheckout({
      expectedPriceMinor: req.body?.expectedPriceMinor,

      expectedCurrency: req.body?.expectedCurrency,

      expectedPlanId: req.body?.expectedPlanId,

      employerProfileId: employerProfile._id,

      employerContext: req.employerContext || null,

      subscriptionId: req.params.subscriptionId,

      planId: req.body.planId,

      retainedPublicationIds: req.body.retainedPublicationIds || [],

      initiatedByUserId: req.user._id,

      idempotencyKey: getIdempotencyKey(req),

      callbackUrl,

      currentTime: new Date(),
    });

    setNoStoreHeaders(res);

    return res.status(200).json({
      success: true,

      data: projectSubscriptionPaymentResult(result),

      billingUrl: EMPLOYER_SUBSCRIPTIONS_URL,
    });
  } catch (error) {
    return handleSubscriptionJsonError({
      res,

      error,

      logContext: "Employer subscription plan-change Paystack Checkout initialization",

      fallbackMessage:
        "Paystack Checkout could not be initialized for the subscription plan change.",

      fallbackCode: "SUBSCRIPTION_PLAN_CHANGE_CHECKOUT_INITIALIZATION_FAILED",
    });
  }
};

/**
 * Buy the next period of the one currently effective subscription plan from
 * the employer wallet.
 *
 * An early renewal payment may be paid before currentPeriodEnd, but it does not
 * create a second current plan and does not change current benefits early.
 */
exports.purchaseSubscriptionRenewalFromWallet = async (req, res) => {
  try {
    const employerProfile = getEmployerProfileFromRequest(req);

    assertCanManageWallet(req);

    const result = await SubscriptionPaymentService.purchaseRenewalFromWallet({
      expectedPriceMinor: req.body?.expectedPriceMinor,

      expectedCurrency: req.body?.expectedCurrency,

      expectedPlanId: req.body?.expectedPlanId,

      employerProfileId: employerProfile._id,

      employerContext: req.employerContext || null,

      subscriptionId: req.params.subscriptionId,

      initiatedByUserId: req.user._id,

      idempotencyKey: getIdempotencyKey(req),

      currentTime: new Date(),
    });

    setNoStoreHeaders(res);

    return res.status(result.idempotent ? 200 : 201).json({
      success: true,

      data: projectSubscriptionPaymentResult(result),

      message: subscriptionPaymentMessage(result),

      redirectUrl:
        `${EMPLOYER_SUBSCRIPTIONS_URL}` + "?subscription=renewal-payment-completed#subscription",
    });
  } catch (error) {
    return handleSubscriptionJsonError({
      res,

      error,

      logContext: "Employer wallet subscription renewal purchase",

      fallbackMessage: "The subscription renewal could not be completed from the wallet.",

      fallbackCode: "SUBSCRIPTION_RENEWAL_WALLET_PURCHASE_FAILED",
    });
  }
};

/**
 * Buy the next period of the one currently effective subscription plan through
 * Paystack Checkout.
 */
exports.initializeSubscriptionRenewalCheckout = async (req, res) => {
  try {
    const employerProfile = getEmployerProfileFromRequest(req);

    const callbackUrl = buildAbsoluteUrl(req, PAYSTACK_SUBSCRIPTION_CALLBACK_PATH);

    const result = await SubscriptionPaymentService.initializeRenewalPaystackCheckout({
      expectedPriceMinor: req.body?.expectedPriceMinor,

      expectedCurrency: req.body?.expectedCurrency,

      expectedPlanId: req.body?.expectedPlanId,

      employerProfileId: employerProfile._id,

      employerContext: req.employerContext || null,

      subscriptionId: req.params.subscriptionId,

      initiatedByUserId: req.user._id,

      idempotencyKey: getIdempotencyKey(req),

      callbackUrl,

      currentTime: new Date(),
    });

    setNoStoreHeaders(res);

    return res.status(200).json({
      success: true,

      data: projectSubscriptionPaymentResult(result),

      billingUrl: EMPLOYER_SUBSCRIPTIONS_URL,
    });
  } catch (error) {
    return handleSubscriptionJsonError({
      res,

      error,

      logContext: "Employer subscription renewal Paystack Checkout initialization",

      fallbackMessage: "Paystack Checkout could not be initialized for the subscription renewal.",

      fallbackCode: "SUBSCRIPTION_RENEWAL_CHECKOUT_INITIALIZATION_FAILED",
    });
  }
};

/* ─────────────────────────────── SUBSCRIPTION MANAGEMENT ─────────────────────────────── */

exports.updateSubscriptionAutomaticRenewal = async (req, res) => {
  setNoStoreHeaders(res);

  try {
    const employerProfile = getEmployerProfileFromRequest(req);

    const rawEnabled = req.body?.enabled;

    if (
      rawEnabled !== true &&
      rawEnabled !== false &&
      rawEnabled !== "true" &&
      rawEnabled !== "false"
    ) {
      return res.status(400).json({
        success: false,

        message: "A valid automatic renewal preference is required.",
      });
    }

    const result = await SubscriptionPaymentService.updateAutomaticRenewalPreference({
      subscriptionId: req.params.subscriptionId,

      employerProfileId: employerProfile._id,

      employerContext: req.employerContext || null,

      requestedByUserId: req.user._id,

      enabled: rawEnabled === true || rawEnabled === "true",

      expectedPriceMinor: req.body?.expectedPriceMinor,

      expectedCurrency: req.body?.expectedCurrency,

      expectedPlanId: req.body?.expectedPlanId,

      currentTime: new Date(),
    });

    return res.status(200).json({
      success: true,

      message: result.enabled
        ? "Automatic wallet renewal has been enabled."
        : "Automatic renewal has been disabled.",

      data: {
        enabled: result.enabled,
      },

      redirectUrl: EMPLOYER_SUBSCRIPTIONS_URL + "#subscription",
    });
  } catch (error) {
    return handleCommercialJsonError({
      res,
      error,

      logContext: "Employer automatic renewal preference",

      fallbackMessage: "The automatic renewal preference could not be updated.",

      fallbackCode: "SUBSCRIPTION_AUTOMATIC_RENEWAL_UPDATE_FAILED",
    });
  }
};

exports.requestSubscriptionCancellation = async (req, res) => {
  try {
    const employerProfile = getEmployerProfileFromRequest(req);

    const result = await SubscriptionService.requestCancellation({
      subscriptionId: req.params.subscriptionId,

      employerProfileId: employerProfile._id,

      employerContext: req.employerContext || null,

      requestedByUserId: req.user._id,

      currentTime: new Date(),
    });

    setNoStoreHeaders(res);

    return res.status(200).json({
      success: true,

      data: result,

      redirectUrl:
        `${EMPLOYER_SUBSCRIPTIONS_URL}` + "?subscription=cancellation-scheduled#subscription",
    });
  } catch (error) {
    return handleCommercialJsonError({
      res,

      error,

      logContext: "Employer subscription cancellation request",

      fallbackMessage: "The subscription cancellation request could not be completed.",

      fallbackCode: "SUBSCRIPTION_CANCELLATION_REQUEST_FAILED",
    });
  }
};

/* ─────────────────────────────── SUBSCRIPTION PAYMENT RECOVERY ─────────────────────────────── */

exports.verifySubscriptionPayment = async (req, res) => {
  try {
    const employerProfile = getEmployerProfileFromRequest(req);

    const result = await SubscriptionPaymentService.verifyEmployerPayment({
      employerProfileId: employerProfile._id,

      employerContext: req.employerContext || null,

      paymentId: req.params.paymentId,

      currentTime: new Date(),
    });

    setNoStoreHeaders(res);

    return res.status(200).json({
      success: true,

      data: projectSubscriptionPaymentResult(result),

      message: subscriptionPaymentMessage(result),

      redirectUrl: EMPLOYER_SUBSCRIPTIONS_URL + "#subscription",
    });
  } catch (error) {
    return handleSubscriptionJsonError({
      res,

      error,

      logContext: "Employer subscription payment verification",

      fallbackMessage:
        "Payment verification is unavailable. Check again before making another payment.",

      fallbackCode: "SUBSCRIPTION_PAYMENT_VERIFICATION_FAILED",
    });
  }
};


/* ---------- Recover existing employer withdrawal ---------- */

exports.recoverWithdrawal = async (req, res) => {
  try {
    setNoStoreHeaders(res);
    assertCanManageWallet(req);

    const employerProfile = getEmployerProfileFromRequest(req);
    const transactionId = req.body?.retryTransactionId;

    if (
      typeof transactionId !== "string" ||
      !/^[a-fA-F0-9]{24}$/.test(transactionId)
    ) {
      return res.status(400).send("Invalid withdrawal reference.");
    }

    const Wallet = require("../models/Wallet");
    const Transaction = require("../models/Transaction");

    const wallets = await Wallet.find({
      ownerType: "employer",
      employer: employerProfile._id,
    }).select("_id").lean();

    const withdrawal = await Transaction.findOne({
      _id: transactionId,
      wallet: { $in: wallets.map((wallet) => wallet._id) },
      type: "withdrawal",
      direction: "debit",
      paymentRail: "paystack_transfer",
      provider: "paystack",
      status: { $in: ["pending", "processing"] },
    }).select("_id status").lean();

    if (!withdrawal) {
      return res.redirect(
        303,
        EMPLOYER_BILLING_URL + "#recent-transactions"
      );
    }

    try {
      await PaystackTransferService.initiateWithdrawalTransfer({
        withdrawalTransactionId: withdrawal._id,
        metadata: {
          source: "employer_withdrawal_recovery",
        },
      });
    } catch (error) {
      logger.error("Employer withdrawal recovery unconfirmed:", {
        name: error?.name || "Error",
        code: error?.code || null,
        statusCode: error?.statusCode || null,
        providerErrorCode: error?.providerErrorCode || null,
        providerStatusCode: error?.providerStatusCode || null,
      });
    }

    return res.redirect(
      303,
      EMPLOYER_BILLING_URL + "#recent-transactions"
    );
  } catch (error) {
    logger.error("Employer withdrawal recovery failed:", {
      name: error?.name || "Error",
      code: error?.code || null,
      statusCode: error?.statusCode || null,
    });

    return res.status(error.statusCode === 403 ? 403 : 500)
      .send("Unable to check withdrawal status.");
  }
};
