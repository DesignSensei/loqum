// services/employerBillingService.js

const EmployerProfile = require("../models/EmployerProfile");
const EmployerMember = require("../models/EmployerMember");
const Transaction = require("../models/Transaction");
const ShiftOccurrence = require("../models/ShiftOccurrence");
const BankAccount = require("../models/BankAccount");
const EmployerRefundBatch = require("../models/EmployerRefundBatch");
const { lockPayoutBankAccount } = require("./helpers/payoutBankAccountLock");
const { createServiceError } = require("./helpers/serviceErrorHelper");
const JobPublication = require("../models/JobPublication");
const Subscription = require("../models/Subscription");
const SubscriptionPayment = require("../models/SubscriptionPayment");

const DVAService = require("./dvaService");
const WalletService = require("./walletService");
const BankProviderService = require("./bankProviderService");
const EmployerDelinquencyService = require("./employerDelinquencyService");
const SubscriptionService = require("./subscriptionService");
const SubscriptionJobLifecycleService = require("./subscriptionJobLifecycleService");

const money = require("../utils/money");
const { badgeClass, formatStatus } = require("../utils/statusHelper");

const TRANSACTIONS_PER_PAGE = 25;
const EMPLOYER_BILLING_URL = "/employer/billing";
const RECENT_TRANSACTIONS_ANCHOR = "#recent-transactions";

const TRANSACTION_FILTER_DEFINITIONS = Object.freeze([
  Object.freeze({
    value: "all",
    label: "All transactions",
  }),
  Object.freeze({
    value: "money_added",
    label: "Money added",
  }),
  Object.freeze({
    value: "money_used",
    label: "Money used",
  }),
  Object.freeze({
    value: "refunds",
    label: "Refunds",
  }),
  Object.freeze({
    value: "withdrawals",
    label: "Withdrawals",
  }),
  Object.freeze({
    value: "pending",
    label: "Pending",
  }),
  Object.freeze({
    value: "failed",
    label: "Failed",
  }),
]);

class EmployerBillingService {
  /* ---------- Get employer profile for logged-in user ---------- */

  static async getEmployerProfileForUser(userId, employerProfile = null) {
    if (!userId) {
      throw new Error("User ID is required.");
    }

    const filter = {
      user: userId,
    };

    if (employerProfile?._id) {
      filter._id = employerProfile._id;
    }

    // Without an explicit historical business identifier,
    // resolve only the current non-closed owned business.

    if (!employerProfile?._id) {
      filter.accountStatus = {
        $ne: "closed",
      };
    }

    const profile = await EmployerProfile.findOne(filter);

    if (!profile) {
      throw new Error(
        employerProfile?._id
          ? "Employer profile does not belong to the current user."
          : "Employer profile not found."
      );
    }

    if (profile.accountStatus === "closed") {
      throw new Error("This business account has been closed.");
    }

    return profile;
  }

  /* ---------- Resolve authorized billing-page access ---------- */

  static async getEmployerProfileForBillingView({ userId, employerProfile }) {
    if (!userId || !employerProfile?._id) {
      throw Object.assign(new Error("Employer billing access is unavailable."), {
        statusCode: 403,
      });
    }

    const profile = await EmployerProfile.findOne({
      _id: employerProfile._id,
      accountStatus: { $ne: "closed" },
    });

    if (!profile) {
      throw Object.assign(new Error("Employer billing access is unavailable."), {
        statusCode: 403,
      });
    }

    // Preserve primary employer access.
    if (String(profile.user) === String(userId)) {
      return profile;
    }

    // Delegated access ends when business closure begins.
    if (profile.accountStatus === "closing") {
      throw Object.assign(new Error("Employer billing access is unavailable."), {
        statusCode: 403,
      });
    }

    // Recheck current membership instead of trusting a profile ID.
    const member = await EmployerMember.findOne({
      business: profile._id,
      user: userId,
      accountStatus: "active",
      isCurrent: true,
      role: { $in: ["admin", "branch_manager"] },
    })
      .select("_id")
      .lean();

    if (!member) {
      throw Object.assign(
        new Error("You do not have permission to view this employer's billing."),
        { statusCode: 403 }
      );
    }

    return profile;
  }

  /* ---------- Format date for display ---------- */

  static formatDateTime(date) {
    if (!date) {
      return "-";
    }

    return new Intl.DateTimeFormat("en-NG", {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(new Date(date));
  }

  /* ---------- Format minor-unit money for display ---------- */

  static formatAmount(amount, currency = "NGN") {
    return money.formatMoney(amount ?? 0, currency);
  }

  /* ---------- Clean string value ---------- */

  static cleanString(value) {
    const cleaned = String(value || "").trim();

    return cleaned || null;
  }

  /* ---------- Normalize current time ---------- */

  static normalizeCurrentTime(value = new Date()) {
    const currentTime = value instanceof Date ? new Date(value.getTime()) : new Date(value);

    if (Number.isNaN(currentTime.getTime())) {
      throw new Error("Current time is invalid.");
    }

    return currentTime;
  }

  /* ---------- Clean account number ---------- */

  static cleanAccountNumber(value) {
    const cleaned = String(value || "")
      .replace(/\D/g, "")
      .trim();

    return cleaned || null;
  }

  /* ---------- Get human-readable transaction type ---------- */

  static getTransactionTypeLabel(type) {
    const typeMap = {
      wallet_funding: "Wallet funding",
      shift_funding: "Shift funding",
      shift_topup: "Shift top-up",
      shift_refund: "Shift refund",
      professional_payout: "Professional payout",
      platform_fee: "Platform fee",
      outstanding_charge: "Outstanding charge",
      outstanding_settlement: "Outstanding settlement",
      withdrawal: "Withdrawal",
      dispute_refund: "Dispute refund",
      cancellation_fee: "Cancellation fee",
      penalty_debit: "Penalty debit",
      adjustment: "Adjustment",
      credit_purchase: "Credit purchase",
    };

    return typeMap[type] || formatStatus(type || "transaction");
  }

  /* ---------- Get human-readable transaction purpose ---------- */

  static getTransactionPurposeLabel(purpose) {
    const purposeMap = {
      wallet_topup: "Employer wallet funding",
      shift_base_funding: "Shift protected-fund deposit",
      shift_overtime_topup: "Shift overtime top-up",
      expired_unfilled_refund: "Expired unfilled occurrence refund",
      unused_occurrence_balance_refund: "Unused occurrence balance refund",
      cancelled_occurrence_refund: "Cancelled occurrence refund",
      confirmed_no_show_refund: "Confirmed no-show refund",
      closed_occurrence_refund: "Closed occurrence refund",
      final_shift_reconciliation_refund: "Final Shift reconciliation refund",
      shift_refund: "Shift refund",
      weekly_professional_payout: "Weekly professional payout",
      withdrawal: "Employer withdrawal",
    };

    return purposeMap[purpose] || formatStatus(purpose || "transaction");
  }

  /* ---------- Get human-readable payment method ---------- */

  static getPaymentRailLabel(paymentRail) {
    const railMap = {
      wallet_balance: "Wallet balance",
      paystack_checkout: "Checkout payment",
      paystack_dva: "Bank transfer",
      paystack_refund: "Paystack refund",
      paystack_transfer: "Bank payout",
      internal_transfer: "Wallet transfer",
      platform_wallet: "Platform wallet",
      admin_action: "Admin action",
      system_action: "System action",
    };

    return railMap[paymentRail] || "-";
  }

  /* ---------- Transaction filter helpers ---------- */

  static normalizeTransactionFilter(value) {
    const normalized = String(value || "all")
      .trim()
      .toLowerCase();

    return TRANSACTION_FILTER_DEFINITIONS.some((definition) => definition.value === normalized)
      ? normalized
      : "all";
  }

  static getTransactionFilterLabel(value) {
    const normalized = EmployerBillingService.normalizeTransactionFilter(value);

    return (
      TRANSACTION_FILTER_DEFINITIONS.find((definition) => definition.value === normalized)?.label ||
      "All transactions"
    );
  }

  static buildTransactionQueryFilter(transactionFilter) {
    switch (EmployerBillingService.normalizeTransactionFilter(transactionFilter)) {
      case "money_added":
        return {
          direction: "credit",
          type: {
            $in: ["wallet_funding", "adjustment", "credit_purchase"],
          },
        };

      case "money_used":
        return {
          direction: "debit",
        };

      case "refunds":
        return {
          direction: "credit",
          type: {
            $in: ["shift_refund", "dispute_refund"],
          },
        };

      case "withdrawals":
        return {
          type: {
            $in: ["withdrawal", "withdrawal_reversal"],
          },
        };

      case "pending":
        return {
          status: {
            $in: ["pending", "processing"],
          },
        };

      case "failed":
        return {
          status: {
            $in: ["failed", "reversed", "cancelled"],
          },
        };

      default:
        return {};
    }
  }

  static buildTransactionsUrl({ filter = "all", page = 1 } = {}) {
    const normalizedFilter = EmployerBillingService.normalizeTransactionFilter(filter);

    const normalizedPage = Math.max(Number.parseInt(page, 10) || 1, 1);

    const params = new URLSearchParams();

    if (normalizedFilter !== "all") {
      params.set("transactionFilter", normalizedFilter);
    }

    if (normalizedPage > 1) {
      params.set("transactionsPage", String(normalizedPage));
    }

    const query = params.toString();

    return (
      (query ? `${EMPLOYER_BILLING_URL}?${query}` : EMPLOYER_BILLING_URL) +
      RECENT_TRANSACTIONS_ANCHOR
    );
  }

  static buildTransactionFiltersView(selectedFilter = "all") {
    const normalizedFilter = EmployerBillingService.normalizeTransactionFilter(selectedFilter);

    return {
      selectedValue: normalizedFilter,

      selectedLabel: EmployerBillingService.getTransactionFilterLabel(normalizedFilter),

      hasActiveFilters: normalizedFilter !== "all",

      options: TRANSACTION_FILTER_DEFINITIONS.map((definition) => ({
        value: definition.value,

        label: definition.label,

        active: definition.value === normalizedFilter,

        url: EmployerBillingService.buildTransactionsUrl({
          filter: definition.value,
        }),
      })),
    };
  }

  /* ---------- Get employer occurrence payments that need attention ---------- */

  static async getPaymentsDueSummary({
    employerProfileId,
    currency = "NGN",
    currentTime = new Date(),
  }) {
    const now = EmployerBillingService.normalizeCurrentTime(currentTime);

    /*
     * ShiftOccurrence is the authoritative overtime/top-up source.
     *
     * Do not depend on parent Shift.paymentStatus or the compatibility
     * settlementStatus summary to decide whether money is owed.
     */
    const occurrences = await ShiftOccurrence.find({
      business: employerProfileId,

      "overtime.requested": true,

      "overtime.status": "approved",

      "overtime.topUpPaid": {
        $ne: true,
      },

      topUpRequired: {
        $gt: 0,
      },
    })
      .select(
        [
          "shift",
          "referenceCode",
          "sequenceNumber",
          "startTime",
          "endTime",
          "topUpRequired",
          "topUpTransaction",
          "overtime",
        ].join(" ")
      )
      .populate({
        path: "shift",
        select: "referenceCode roleTitle scheduleMode",
      })
      .sort({
        "overtime.topUpDeadlineAt": 1,
        startTime: -1,
      })
      .lean();

    const items = occurrences.map((occurrence) => {
      const amount = Number(occurrence.topUpRequired || 0);

      const topUpDeadlineAt = occurrence.overtime?.topUpDeadlineAt || null;

      const topUpOverdueAt = occurrence.overtime?.topUpOverdueAt || null;

      const restrictionTriggeredAt = occurrence.overtime?.restrictionTriggeredAt || null;

      const deadlineTime = topUpDeadlineAt ? new Date(topUpDeadlineAt).getTime() : null;

      const restrictionTime = restrictionTriggeredAt
        ? new Date(restrictionTriggeredAt).getTime()
        : null;

      const isOverdue = Boolean(
        topUpOverdueAt ||
        (deadlineTime !== null && !Number.isNaN(deadlineTime) && deadlineTime <= now.getTime())
      );

      const restrictionTriggered = Boolean(
        restrictionTime !== null &&
        !Number.isNaN(restrictionTime) &&
        restrictionTime <= now.getTime()
      );

      const attentionStatus = restrictionTriggered
        ? "restricted"
        : isOverdue
          ? "overdue"
          : "payment_due";

      return {
        occurrenceId: String(occurrence._id),

        occurrenceReferenceCode: occurrence.referenceCode,

        sequenceNumber: occurrence.sequenceNumber,

        shiftId: occurrence.shift?._id ? String(occurrence.shift._id) : null,

        shiftReferenceCode: occurrence.shift?.referenceCode || null,

        roleTitle: occurrence.shift?.roleTitle || "Shift",

        scheduleMode: occurrence.shift?.scheduleMode || null,

        startTime: occurrence.startTime,

        startTimeDisplay: EmployerBillingService.formatDateTime(occurrence.startTime),

        endTime: occurrence.endTime,

        endTimeDisplay: EmployerBillingService.formatDateTime(occurrence.endTime),

        amount,

        amountDisplay: EmployerBillingService.formatAmount(amount, currency),

        overtimeStatus: occurrence.overtime?.status || null,

        topUpPaid: occurrence.overtime?.topUpPaid === true,

        topUpPaidAt: occurrence.overtime?.topUpPaidAt || null,

        topUpDeadlineAt,

        topUpDeadlineAtDisplay: EmployerBillingService.formatDateTime(topUpDeadlineAt),

        topUpOverdueAt,

        topUpOverdueAtDisplay: EmployerBillingService.formatDateTime(topUpOverdueAt),

        restrictionTriggeredAt,

        restrictionTriggeredAtDisplay:
          EmployerBillingService.formatDateTime(restrictionTriggeredAt),

        isOverdue,

        restrictionTriggered,

        attentionStatus,

        attentionStatusLabel: formatStatus(attentionStatus),

        topUpTransactionId: occurrence.topUpTransaction
          ? String(occurrence.topUpTransaction)
          : null,
      };
    });

    const totalAmount = items.reduce((sum, item) => sum + item.amount, 0);

    const overdueCount = items.filter((item) => item.isOverdue).length;

    const restrictedCount = items.filter((item) => item.restrictionTriggered).length;

    let message = "No additional Shift payments are currently due.";

    if (items.length === 1) {
      message = "One Shift occurrence needs an additional payment before settlement can continue.";
    } else if (items.length > 1) {
      message =
        `${items.length} Shift occurrences need additional payment ` +
        "before settlement can continue.";
    }

    return {
      hasPaymentsDue: totalAmount > 0,

      count: items.length,

      overdueCount,

      restrictedCount,

      totalAmount,

      totalAmountDisplay: EmployerBillingService.formatAmount(totalAmount, currency),

      items,

      message,
    };
  }

  /* ---------- Build employer delinquency display state ---------- */

  static buildDelinquencyView(restrictionState, currency = "NGN") {
    const state = restrictionState || {};

    const restricted = state.restricted === true;

    const totalOutstandingTopUp = Number(state.totalOutstandingTopUp || 0);

    return {
      status: state.status || (restricted ? "restricted" : "clear"),

      restricted,

      restrictionReason: state.restrictionReason || null,

      canCreateNewObligations: state.canCreateNewObligations !== false,

      canPostShifts: state.canPostShifts !== false,

      blockingOccurrenceCount: Number(state.blockingOccurrenceCount || 0),

      totalOutstandingTopUp,

      totalOutstandingTopUpDisplay: EmployerBillingService.formatAmount(
        totalOutstandingTopUp,
        currency
      ),

      oldestRestrictionTriggeredAt: state.oldestRestrictionTriggeredAt || null,

      oldestRestrictionTriggeredAtDisplay: EmployerBillingService.formatDateTime(
        state.oldestRestrictionTriggeredAt
      ),

      evaluatedAt: state.evaluatedAt || null,

      evaluatedAtDisplay: EmployerBillingService.formatDateTime(state.evaluatedAt),

      blockingOccurrences: Array.isArray(state.blockingOccurrences)
        ? state.blockingOccurrences
        : [],

      walletUsable: true,

      message: restricted
        ? "New Shift posting is temporarily unavailable until the overdue overtime payment is completed. Your wallet remains available for this payment."
        : null,
    };
  }

  /* ---------- Get wallet activity summary for display cards ---------- */

  static async getWalletActivitySummary({ walletId, currency = "NGN" }) {
    if (!walletId) {
      return {
        moneyAdded: 0,

        moneyUsed: 0,

        refundsReturned: 0,

        shiftsFunded: 0,

        moneyAddedDisplay: EmployerBillingService.formatAmount(0, currency),

        moneyUsedDisplay: EmployerBillingService.formatAmount(0, currency),

        refundsReturnedDisplay: EmployerBillingService.formatAmount(0, currency),

        shiftsFundedDisplay: EmployerBillingService.formatAmount(0, currency),
      };
    }

    const [summary] = await Transaction.aggregate([
      {
        $match: {
          wallet: walletId,
          status: "completed",
        },
      },
      {
        $group: {
          _id: null,

          moneyAdded: {
            $sum: {
              $cond: [
                {
                  $and: [
                    {
                      $eq: ["$direction", "credit"],
                    },
                    {
                      $in: ["$type", ["wallet_funding", "adjustment", "credit_purchase"]],
                    },
                  ],
                },
                "$amount",
                0,
              ],
            },
          },

          moneyUsed: {
            $sum: {
              $cond: [
                {
                  $eq: ["$direction", "debit"],
                },
                "$amount",
                0,
              ],
            },
          },

          refundsReturned: {
            $sum: {
              $cond: [
                {
                  $and: [
                    {
                      $eq: ["$direction", "credit"],
                    },
                    {
                      $in: ["$type", ["shift_refund", "dispute_refund"]],
                    },
                  ],
                },
                "$amount",
                0,
              ],
            },
          },

          shiftsFunded: {
            $sum: {
              $cond: [
                {
                  $and: [
                    {
                      $eq: ["$direction", "debit"],
                    },
                    {
                      $in: ["$type", ["shift_funding", "shift_topup"]],
                    },
                  ],
                },
                "$amount",
                0,
              ],
            },
          },
        },
      },
    ]);

    const moneyAdded = summary?.moneyAdded || 0;

    const moneyUsed = summary?.moneyUsed || 0;

    const refundsReturned = summary?.refundsReturned || 0;

    const shiftsFunded = summary?.shiftsFunded || 0;

    return {
      moneyAdded,

      moneyUsed,

      refundsReturned,

      shiftsFunded,

      moneyAddedDisplay: EmployerBillingService.formatAmount(moneyAdded, currency),

      moneyUsedDisplay: EmployerBillingService.formatAmount(moneyUsed, currency),

      refundsReturnedDisplay: EmployerBillingService.formatAmount(refundsReturned, currency),

      shiftsFundedDisplay: EmployerBillingService.formatAmount(shiftsFunded, currency),
    };
  }

  /* ---------- Build wallet summary view ---------- */

  static buildWalletSummary(wallet, walletActivitySummary = {}) {
    const currency = wallet.currency || "NGN";

    const moneyAdded = walletActivitySummary.moneyAdded ?? 0;

    const moneyUsed = walletActivitySummary.moneyUsed ?? 0;

    const refundsReturned = walletActivitySummary.refundsReturned ?? 0;

    const shiftsFunded = walletActivitySummary.shiftsFunded ?? 0;

    const maximumExternalTopupBalance =
      wallet.maximumExternalTopupBalance === null ||
      wallet.maximumExternalTopupBalance === undefined
        ? null
        : wallet.maximumExternalTopupBalance;

    return {
      id: String(wallet._id),

      ownerType: wallet.ownerType,

      status: wallet.status,

      statusLabel: formatStatus(wallet.status),

      statusBadgeClass: badgeClass[wallet.status] || "badge-light-secondary",

      countryCode: wallet.countryCode,

      currency,

      availableBalance: wallet.availableBalance ?? 0,

      pendingBalance: wallet.pendingBalance ?? 0,

      outstandingBalance: wallet.outstandingBalance ?? 0,

      lifetimeCredit: wallet.lifetimeCredit ?? 0,

      lifetimeDebit: wallet.lifetimeDebit ?? 0,

      moneyAdded,

      moneyUsed,

      refundsReturned,

      shiftsFunded,

      availableBalanceDisplay: EmployerBillingService.formatAmount(
        wallet.availableBalance ?? 0,
        currency
      ),

      pendingBalanceDisplay: EmployerBillingService.formatAmount(
        wallet.pendingBalance ?? 0,
        currency
      ),

      outstandingBalanceDisplay: EmployerBillingService.formatAmount(
        wallet.outstandingBalance ?? 0,
        currency
      ),

      lifetimeCreditDisplay: EmployerBillingService.formatAmount(
        wallet.lifetimeCredit ?? 0,
        currency
      ),

      lifetimeDebitDisplay: EmployerBillingService.formatAmount(
        wallet.lifetimeDebit ?? 0,
        currency
      ),

      moneyAddedDisplay: EmployerBillingService.formatAmount(moneyAdded, currency),

      moneyUsedDisplay: EmployerBillingService.formatAmount(moneyUsed, currency),

      refundsReturnedDisplay: EmployerBillingService.formatAmount(refundsReturned, currency),

      shiftsFundedDisplay: EmployerBillingService.formatAmount(shiftsFunded, currency),

      maximumBalance: maximumExternalTopupBalance,

      maximumExternalTopupBalance,

      minimumWithdrawalAmount: wallet.minimumWithdrawalAmount,

      maximumBalanceDisplay:
        maximumExternalTopupBalance === null
          ? null
          : EmployerBillingService.formatAmount(maximumExternalTopupBalance, currency),

      maximumExternalTopupBalanceDisplay:
        maximumExternalTopupBalance === null
          ? null
          : EmployerBillingService.formatAmount(maximumExternalTopupBalance, currency),

      minimumWithdrawalAmountDisplay:
        wallet.minimumWithdrawalAmount === null || wallet.minimumWithdrawalAmount === undefined
          ? null
          : EmployerBillingService.formatAmount(wallet.minimumWithdrawalAmount, currency),

      lastTransactionAt: wallet.lastTransactionAt,

      lastTransactionAtDisplay: EmployerBillingService.formatDateTime(wallet.lastTransactionAt),

      frozenReason: wallet.frozenReason || null,
    };
  }

  /* ---------- Build dedicated virtual account display view ---------- */

  static buildDVAView(dvaStatus) {
    const dva = dvaStatus?.dva || null;

    const status = dvaStatus?.status || "not_started";

    const rawStatus = dvaStatus?.rawStatus || status;

    const hasAccountDetails = Boolean(dva && dva.accountNumber && dva.accountName && dva.bankName);

    const canRetrySetup =
      !["retiring", "deactivated"].includes(rawStatus) && Boolean(dvaStatus?.canRetrySetup);

    const setupButtonLabel =
      dvaStatus?.requiresReconciliation === true
        ? "Check Account Status"
        : rawStatus === "not_started"
          ? "Set Up Account"
          : "Continue Account Setup";

    return {
      status,

      rawStatus,

      statusLabel: formatStatus(status),

      statusBadgeClass: badgeClass[status] || "badge-light-secondary",

      message: dvaStatus?.message || "Your dedicated virtual account is being set up.",

      supportMessage: dvaStatus?.retryAvailableAt
        ? "You can check your account status from the time shown below."
        : dvaStatus?.canReconcile
          ? "Check your account status to continue."
          : dvaStatus?.requiresReconciliation
            ? "Contact support if the issue persists."
            : "",

      hasDVA: Boolean(dva),

      hasAccountDetails,

      accountName: dva?.accountName || null,

      accountNumber: dva?.accountNumber || null,

      bankName: dva?.bankName || null,

      bankCode: dva?.bankCode || null,

      provider: dva?.provider || "paystack",

      providerSlug: dva?.providerSlug || null,

      requestedAt: dva?.requestedAt || null,

      activatedAt: dva?.activatedAt || null,

      failedAt: dva?.failedAt || null,

      failureReason: dva?.failureReason || null,

      lastSyncedAt: dva?.lastSyncedAt || null,

      retryAvailableAt: dvaStatus?.retryAvailableAt || null,

      requestedAtDisplay: EmployerBillingService.formatDateTime(dva?.requestedAt),

      activatedAtDisplay: EmployerBillingService.formatDateTime(dva?.activatedAt),

      failedAtDisplay: EmployerBillingService.formatDateTime(dva?.failedAt),

      lastSyncedAtDisplay: EmployerBillingService.formatDateTime(dva?.lastSyncedAt),

      retryAvailableAtDisplay: EmployerBillingService.formatDateTime(dvaStatus?.retryAvailableAt),

      setupButtonLabel,
      setupProgressLabel:
        dvaStatus?.requiresReconciliation === true ? "Checking..." : "Setting up...",

      canRetrySetup,

      canDisplayBankDetails: status === "active" && hasAccountDetails,
    };
  }

  /* ---------- Build employer-facing transaction details ---------- */

  static buildTransactionDetailsSections(transaction, currency) {
    const sections = [];
    const field = (label, value, copy = false) => ({ label, value, copy });

    const formatMinor = (value) =>
      Number.isSafeInteger(value) && value >= 0
        ? EmployerBillingService.formatAmount(value, currency)
        : null;

    const formatDate = (value) => (value ? EmployerBillingService.formatDateTime(value) : null);

    const addSection = (title, items) => {
      const fields = items.filter(
        ({ value }) => typeof value === "string" && value.trim() && value !== "-"
      );

      if (fields.length) {
        sections.push({ title, fields });
      }
    };

    const createdAt = formatDate(transaction.createdAt);
    const provider = transaction.provider === "paystack" ? "Paystack" : null;
    const availableDelta = transaction.balanceDelta?.availableBalance;

    const isFunding = transaction.type === "wallet_funding";

    const creditedAmount =
      isFunding && transaction.status === "completed" && availableDelta > 0
        ? formatMinor(availableDelta)
        : null;

    addSection("Transaction information", [
      field("Payment method", EmployerBillingService.getPaymentRailLabel(transaction.paymentRail)),
      field("Date and time", createdAt),
      field("Payment provider", provider),
      field("Amount credited", creditedAmount),
    ]);

    // DVA funding credits the gross amount. Provider processing costs
    // are not shown as deductions from the employer's wallet.

    if (!isFunding) {
      const isWithdrawal = transaction.type === "withdrawal";

      const hasFee = Number.isSafeInteger(transaction.providerFee) && transaction.providerFee > 0;

      const hasDifferentNet =
        Number.isSafeInteger(transaction.netAmount) &&
        transaction.netAmount >= 0 &&
        transaction.netAmount !== transaction.amount;

      if (isWithdrawal || hasFee || hasDifferentNet) {
        addSection("Payment breakdown", [
          field(
            isWithdrawal ? "Bank payout amount" : "Net transaction amount",
            isWithdrawal || hasDifferentNet ? formatMinor(transaction.netAmount) : null
          ),
          field("Provider fee", hasFee ? formatMinor(transaction.providerFee) : null),
        ]);
      }
    }

    addSection("References", [
      field("Transaction reference", transaction.reference, true),
      field("Payment reference", provider ? transaction.paystackReference : null, true),
      field("Transfer reference", provider ? transaction.paystackTransferReference : null, true),
    ]);

    const purposeLabel = transaction.purpose
      ? EmployerBillingService.getTransactionPurposeLabel(transaction.purpose)
      : null;

    const typeLabel = EmployerBillingService.getTransactionTypeLabel(transaction.type);

    addSection("Related information", [
      field("Purpose", !isFunding && purposeLabel !== typeLabel ? purposeLabel : null),
      field("Shift reference", transaction.shift?.referenceCode, true),
      field("Shift role", transaction.shift?.roleTitle),
      field("Occurrence reference", transaction.shiftOccurrence?.referenceCode, true),
      field("Shift start", formatDate(transaction.shiftOccurrence?.startTime)),
      field("Settlement batch reference", transaction.settlementBatch?.referenceCode, true),
    ]);

    // Show meaningful lifecycle times without repeating the displayed date.

    const timeline = [
      field("Processing started", formatDate(transaction.processingStartedAt)),
      field("Completed at", formatDate(transaction.completedAt)),
      field("Failed at", formatDate(transaction.failedAt)),
      field("Reversed at", formatDate(transaction.reversedAt)),
      field("Cancelled at", formatDate(transaction.cancelledAt)),
    ].filter(({ value }) => value !== createdAt);

    addSection("Timeline", timeline);

    return sections;
  }

  /* ---------- Build one transaction row ---------- */

  static buildTransactionView(transaction) {
    const currency = transaction.currency || "NGN";

    const direction = transaction.direction;

    const amountDisplay = EmployerBillingService.formatAmount(transaction.amount, currency);

    const shift = transaction.shift || null;

    const occurrence = transaction.shiftOccurrence || null;

    const settlementBatch = transaction.settlementBatch || null;

    return {
      id: String(transaction._id),

      reference: transaction.reference,

      groupReference: transaction.groupReference || null,

      type: transaction.type,

      withdrawalRecoveryId: String(transaction._id),

      canRecoverWithdrawal:
        transaction.type === "withdrawal" &&
        transaction.direction === "debit" &&
        transaction.paymentRail === "paystack_transfer" &&
        transaction.provider === "paystack" &&
        ["pending", "processing"].includes(transaction.status),

      typeLabel: EmployerBillingService.getTransactionTypeLabel(transaction.type),

      purpose: transaction.purpose || null,

      purposeLabel: EmployerBillingService.getTransactionPurposeLabel(transaction.purpose),

      direction,

      directionLabel: formatStatus(direction),

      amount: transaction.amount,

      amountDisplay,

      signedAmountDisplay: direction === "credit" ? `+${amountDisplay}` : `-${amountDisplay}`,

      amountClass: direction === "credit" ? "text-success" : "text-danger",

      providerFee: transaction.providerFee ?? 0,

      providerFeeDisplay: EmployerBillingService.formatAmount(
        transaction.providerFee ?? 0,
        currency
      ),

      netAmount: transaction.netAmount ?? transaction.amount,

      netAmountDisplay: EmployerBillingService.formatAmount(
        transaction.netAmount ?? transaction.amount,
        currency
      ),

      countryCode: transaction.countryCode,

      currency,

      paymentRail: transaction.paymentRail || null,

      paymentRailLabel: EmployerBillingService.getPaymentRailLabel(transaction.paymentRail),

      provider: transaction.provider || null,

      status: transaction.status,

      statusLabel: formatStatus(transaction.status),

      statusBadgeClass: badgeClass[transaction.status] || "badge-light-secondary",

      shiftId: shift?._id ? String(shift._id) : shift ? String(shift) : null,

      shiftReferenceCode: shift?.referenceCode || null,

      shiftRoleTitle: shift?.roleTitle || null,

      shiftScheduleMode: shift?.scheduleMode || null,

      occurrenceId: occurrence?._id
        ? String(occurrence._id)
        : occurrence
          ? String(occurrence)
          : null,

      occurrenceReferenceCode: occurrence?.referenceCode || null,

      occurrenceSequenceNumber: occurrence?.sequenceNumber ?? null,

      occurrenceStartTime: occurrence?.startTime || null,

      occurrenceStartTimeDisplay: EmployerBillingService.formatDateTime(occurrence?.startTime),

      assignmentCaseId: transaction.assignmentCase ? String(transaction.assignmentCase) : null,

      settlementBatchId: settlementBatch?._id
        ? String(settlementBatch._id)
        : settlementBatch
          ? String(settlementBatch)
          : null,

      settlementBatchReferenceCode: settlementBatch?.referenceCode || null,

      settlementBatchPayoutDate: settlementBatch?.payoutDate || null,

      settlementBatchComponent: settlementBatch?.settlementComponent || null,

      relatedTransactionId: transaction.relatedTransaction
        ? String(transaction.relatedTransaction)
        : null,

      description: transaction.description || null,

      createdAt: transaction.createdAt,

      createdAtDisplay: EmployerBillingService.formatDateTime(transaction.createdAt),

      completedAt: transaction.completedAt || null,

      completedAtDisplay: EmployerBillingService.formatDateTime(transaction.completedAt),
      detailsSections: EmployerBillingService.buildTransactionDetailsSections(
        transaction,
        currency
      ),
    };
  }

  /* ---------- Build pagination page numbers ---------- */

  static buildPaginationPages({ currentPage, totalPages }) {
    if (totalPages <= 1) {
      return [];
    }

    const maxVisiblePages = 5;

    let startPage = Math.max(currentPage - 2, 1);

    let endPage = Math.min(startPage + maxVisiblePages - 1, totalPages);

    startPage = Math.max(endPage - maxVisiblePages + 1, 1);

    const pages = [];

    for (let page = startPage; page <= endPage; page += 1) {
      pages.push({
        page,
        isActive: page === currentPage,
      });
    }

    return pages;
  }

  /* ---------- Get paginated wallet transactions ---------- */

  static async getRecentTransactions({ walletId, page = 1, transactionFilter = "all" }) {
    const perPage = TRANSACTIONS_PER_PAGE;

    const selectedFilter = EmployerBillingService.normalizeTransactionFilter(transactionFilter);

    const filters = EmployerBillingService.buildTransactionFiltersView(selectedFilter);

    if (!walletId) {
      return {
        transactions: [],

        filters,

        pagination: {
          currentPage: 1,

          totalPages: 1,

          totalTransactions: 0,

          perPage,

          startItem: 0,

          endItem: 0,

          hasPreviousPage: false,

          hasNextPage: false,

          previousPage: null,

          nextPage: null,

          previousUrl: null,

          nextUrl: null,

          pages: [],

          hasPagination: false,
        },
      };
    }

    const requestedPage = Math.max(Number.parseInt(page, 10) || 1, 1);

    const queryFilter = {
      wallet: walletId,

      ...EmployerBillingService.buildTransactionQueryFilter(selectedFilter),
    };

    const totalTransactions = await Transaction.countDocuments(queryFilter);

    const totalPages = Math.max(Math.ceil(totalTransactions / perPage), 1);

    const currentPage = Math.min(requestedPage, totalPages);

    const skip = (currentPage - 1) * perPage;

    const transactions = await Transaction.find(queryFilter)
      .populate({
        path: "shift",
        select: "referenceCode roleTitle scheduleMode",
      })
      .populate({
        path: "shiftOccurrence",
        select: "referenceCode sequenceNumber startTime",
      })
      .populate({
        path: "settlementBatch",
        select: "referenceCode payoutDate settlementComponent",
      })
      .sort({
        createdAt: -1,
      })
      .skip(skip)
      .limit(perPage)
      .lean();

    const startItem = totalTransactions > 0 ? skip + 1 : 0;

    const endItem = totalTransactions > 0 ? skip + transactions.length : 0;

    const previousPage = currentPage > 1 ? currentPage - 1 : null;

    const nextPage = currentPage < totalPages ? currentPage + 1 : null;

    const pages = EmployerBillingService.buildPaginationPages({
      currentPage,
      totalPages,
    }).map((pageItem) => ({
      ...pageItem,

      url: EmployerBillingService.buildTransactionsUrl({
        filter: selectedFilter,
        page: pageItem.page,
      }),
    }));

    return {
      transactions: transactions.map((transaction) =>
        EmployerBillingService.buildTransactionView(transaction)
      ),

      filters,

      pagination: {
        currentPage,

        totalPages,

        totalTransactions,

        perPage,

        startItem,

        endItem,

        hasPreviousPage: previousPage !== null,

        hasNextPage: nextPage !== null,

        previousPage,

        nextPage,

        previousUrl:
          previousPage === null
            ? null
            : EmployerBillingService.buildTransactionsUrl({
                filter: selectedFilter,
                page: previousPage,
              }),

        nextUrl:
          nextPage === null
            ? null
            : EmployerBillingService.buildTransactionsUrl({
                filter: selectedFilter,
                page: nextPage,
              }),

        pages,

        hasPagination: totalPages > 1,
      },
    };
  }

  /* ---------- Build withdrawal bank account display view ---------- */

  static buildWithdrawalAccountView(bankAccount) {
    if (!bankAccount) {
      return {
        hasAccount: false,

        accountName: "-",

        accountNumber: "-",

        bankName: "-",

        bankCode: null,

        paystackBankCode: null,

        verificationStatus: "not_added",

        statusLabel: "Not added",

        statusBadgeClass: "badge-light-warning",

        canAddAccount: true,

        canWithdraw: false,

        message: "Add a withdrawal bank account to withdraw eligible wallet funds.",

        supportMessage:
          "A verified Paystack-ready withdrawal bank account is required before you can withdraw funds.",
      };
    }

    const accountNumber = EmployerBillingService.cleanAccountNumber(bankAccount.accountNumber);

    const accountName = EmployerBillingService.cleanString(bankAccount.accountName);

    const paystackBankCode = EmployerBillingService.cleanString(bankAccount.paystackBankCode);

    const isVerified = bankAccount.verificationStatus === "verified";

    const isActive = bankAccount.isActive !== false;

    const canWithdraw = Boolean(
      isActive && isVerified && accountNumber && accountName && paystackBankCode
    );

    let message = "Your withdrawal bank account has been saved and is awaiting verification.";

    let supportMessage =
      "Verify your withdrawal bank account before requesting a wallet withdrawal.";

    if (isVerified && !canWithdraw) {
      message =
        "Your withdrawal bank account is verified but is missing required Paystack payout details.";

      supportMessage =
        "Update the withdrawal account so the account number, account name, and Paystack bank code are available.";
    }

    if (canWithdraw) {
      message = "Your withdrawal bank account is verified and ready for wallet withdrawals.";

      supportMessage = "Eligible wallet funds can be withdrawn to this account.";
    }

    return {
      hasAccount: true,

      accountName: bankAccount.accountName || "-",

      accountNumber: bankAccount.accountNumber || "-",

      bankName: bankAccount.bankName || "-",

      bankCode: paystackBankCode,

      paystackBankCode,

      verificationStatus: bankAccount.verificationStatus,

      statusLabel: formatStatus(bankAccount.verificationStatus),

      statusBadgeClass: badgeClass[bankAccount.verificationStatus] || "badge-light-secondary",

      canAddAccount: false,

      canWithdraw,

      message,

      supportMessage,
    };
  }

  static async getEmployerWithdrawalAccountView(employerProfileId) {
    const bankAccount = await EmployerBillingService.getActiveEmployerBankAccount(
      employerProfileId,
      {
        includeAccountNumber: true,
      }
    );

    return EmployerBillingService.buildWithdrawalAccountView(bankAccount);
  }

  /* ---------- Resolve withdrawal account name ---------- */

  static async resolveWithdrawalAccount({ paystackBankCode, accountNumber }) {
    return BankProviderService.resolveAccountNumber({
      paystackBankCode,
      accountNumber,
    });
  }

  /* ---------- Get active employer withdrawal bank account ---------- */

  static async getActiveEmployerBankAccount(
    employerProfileId,
    { includeAccountNumber = false, session = null } = {}
  ) {
    let query = BankAccount.findOne({
      ownerType: "employer",
      employer: employerProfileId,
      isActive: true,
    });

    if (includeAccountNumber) {
      query = query.select("+accountNumber +paystackBankCode");
    }

    if (session) {
      query = query.session(session);
    }

    return query.lean();
  }

  /* ---------- Save employer withdrawal bank account ---------- */

  static async saveEmployerWithdrawalAccount({
    userId,
    employerProfile = null,
    bankName,
    accountNumber,
    accountName,
    paystackBankCode = null,
    replaceExisting = false,
    currentTime = new Date(),
  }) {
    const profile = await EmployerBillingService.getEmployerProfileForUser(userId, employerProfile);

    const normalizedCurrentTime = EmployerBillingService.normalizeCurrentTime(currentTime);

    const cleanAccountNumber = EmployerBillingService.cleanAccountNumber(accountNumber);

    const cleanPaystackBankCode = EmployerBillingService.cleanString(paystackBankCode);

    let cleanBankName = EmployerBillingService.cleanString(bankName);

    let cleanAccountName = EmployerBillingService.cleanString(accountName);

    if (!cleanAccountNumber) {
      throw new Error("Account number is required.");
    }

    if (cleanAccountNumber.length !== 10) {
      throw new Error("Account number must be 10 digits.");
    }

    let verificationProvider = "manual";

    let verificationStatus = "pending";

    let verifiedAt = null;

    if (cleanPaystackBankCode) {
      const resolvedAccount = await BankProviderService.resolveAccountNumber({
        paystackBankCode: cleanPaystackBankCode,

        accountNumber: cleanAccountNumber,
      });

      cleanAccountName = EmployerBillingService.cleanString(resolvedAccount.accountName);

      const withdrawalBankSetup = await BankProviderService.getWithdrawalBankSetup();

      const selectedBank = withdrawalBankSetup.banks.find(
        (bank) => String(bank.paystackBankCode || bank.value || "").trim() === cleanPaystackBankCode
      );

      if (!selectedBank) {
        throw new Error("Selected withdrawal bank is not supported.");
      }

      cleanBankName = EmployerBillingService.cleanString(selectedBank.name) || cleanBankName;

      verificationProvider = "paystack";

      verificationStatus = "verified";

      verifiedAt = normalizedCurrentTime;
    }

    if (!cleanBankName) {
      throw new Error("Bank name is required.");
    }

    if (!cleanAccountName) {
      throw new Error("Account name is required.");
    }

    return WalletService.runWithOptionalTransaction({}, async (session) => {
      const existingAccount = await EmployerBillingService.getActiveEmployerBankAccount(
        profile._id,
        {
          session,
        }
      );

      if (existingAccount && !replaceExisting) {
        throw new Error("A withdrawal bank account has already been added.");
      }

      if (existingAccount && replaceExisting) {
        await EmployerBillingService.assertWithdrawalAccountCanChange(existingAccount, session);
        const deactivationResult = await BankAccount.updateOne(
          {
            _id: existingAccount._id,
            ownerType: "employer",
            employer: profile._id,
            isActive: true,
          },
          {
            $set: {
              isActive: false,
              deactivatedAt: normalizedCurrentTime,
            },
          },
          {
            session,
          }
        );

        if (deactivationResult.modifiedCount !== 1) {
          throw new Error(
            "The active withdrawal bank account changed while the replacement was being saved. Please try again."
          );
        }
      }

      const bankAccount = new BankAccount({
        ownerType: "employer",
        employer: profile._id,
        professional: null,
        bankName: cleanBankName,
        accountNumber: cleanAccountNumber,
        accountName: cleanAccountName,
        paystackBankCode: cleanPaystackBankCode,
        paystackRecipientCode: null,
        verificationProvider,
        verificationStatus,
        verifiedAt,
        isActive: true,
      });

      await bankAccount.save({
        session,
      });

      return {
        outcome: "saved",

        bankAccountId: String(bankAccount._id),

        replaced: Boolean(existingAccount),

        message: existingAccount
          ? "Withdrawal bank account replaced successfully."
          : "Withdrawal bank account saved successfully.",
      };
    });
  }

  // Lock before checking pins: a concurrent reservation or consent must retry
  // against the account's final state instead of committing a stale read.
  static async assertWithdrawalAccountCanChange(bankAccount, session) {
    await lockPayoutBankAccount(bankAccount, session);
    const withdrawal = await Transaction.findOne({
      bankAccount: bankAccount._id,
      type: "withdrawal",
      status: { $in: ["pending", "processing"] },
    })
      .select("_id")
      .session(session)
      .lean();
    const refund = await EmployerRefundBatch.findOne({
      business: bankAccount.employer,
      lines: {
        $elemMatch: {
          "bankConsent.bankAccount": bankAccount._id,
          "bankConsent.status": "confirmed",
          "retry.status": { $in: ["queued", "submitting", "submitted"] },
        },
      },
    })
      .select("_id")
      .session(session)
      .lean();
    if (withdrawal || refund)
      throw createServiceError({
        message:
          "This payout account is in use by a pending withdrawal or refund. Wait for reconciliation before replacing or removing it.",
        code: "PAYOUT_BANK_ACCOUNT_IN_USE",
        statusCode: 409,
      });
  }

  /* ---------- Remove employer withdrawal bank account ---------- */

  static async removeEmployerWithdrawalAccount({
    userId,
    employerProfile = null,
    currentTime = new Date(),
  }) {
    const profile = await EmployerBillingService.getEmployerProfileForUser(userId, employerProfile);

    const normalizedCurrentTime = EmployerBillingService.normalizeCurrentTime(currentTime);

    return WalletService.runWithOptionalTransaction({}, async (session) => {
      const existingAccount = await EmployerBillingService.getActiveEmployerBankAccount(
        profile._id,
        { session }
      );
      if (!existingAccount)
        throw createServiceError({
          message: "No active withdrawal bank account was found.",
          code: "PAYOUT_BANK_ACCOUNT_NOT_FOUND",
          statusCode: 404,
        });
      await EmployerBillingService.assertWithdrawalAccountCanChange(existingAccount, session);
      const result = await BankAccount.updateOne(
        { _id: existingAccount._id, ownerType: "employer", employer: profile._id, isActive: true },
        { $set: { isActive: false, deactivatedAt: normalizedCurrentTime } },
        { session }
      );
      if (result.modifiedCount !== 1)
        throw createServiceError({
          message: "The payout account changed. Refresh and try again.",
          code: "PAYOUT_BANK_ACCOUNT_CHANGED",
          statusCode: 409,
        });
      return { outcome: "removed", message: "Withdrawal bank account removed successfully." };
    });
  }

  /* ---------- Build subscription plan display state ---------- */

  static async getSubscriptionPlanViews({ countryCode, currency }) {
    const plans = await SubscriptionService.listActivePlans({
      countryCode,
      currency,
    });

    return plans.map((plan) => ({
      id: String(plan._id),

      code: plan.code,

      version: plan.version,

      name: plan.name,

      description: plan.description || null,

      countryCode: plan.countryCode,

      currency: plan.currency,

      priceMinor: Number(plan.priceMinor || 0),

      priceDisplay: EmployerBillingService.formatAmount(
        Number(plan.priceMinor || 0),
        plan.currency
      ),

      billingCycle: plan.billingCycle,

      billingCycleDisplay: plan.billingCycle
        ? plan.billingCycle.charAt(0).toUpperCase() + plan.billingCycle.slice(1)
        : "Billing period",

      activeJobSlots: Number(plan.benefits?.activeJobSlots || 0),

      basePlatformFeeRate: plan.benefits?.basePlatformFeeRate ?? null,

      basePlatformFeePercentDisplay:
        plan.benefits?.basePlatformFeeRate === null ||
        plan.benefits?.basePlatformFeeRate === undefined
          ? null
          : `${(Number(plan.benefits.basePlatformFeeRate) * 100).toFixed(2)}%`,

      featureKeys: Array.isArray(plan.benefits?.featureKeys) ? [...plan.benefits.featureKeys] : [],
    }));
  }

  /* ---------- Build subscription payment display state ---------- */

  static buildSubscriptionPaymentView(payment, currentTime = new Date()) {
    if (!payment) {
      return null;
    }

    const now = EmployerBillingService.normalizeCurrentTime(currentTime);

    const currency = payment.planSnapshot?.currency || "NGN";

    const amount = Number(payment.planSnapshot?.priceMinor || 0);

    const periodStart = payment.periodStart || null;

    const periodEnd = payment.periodEnd || null;

    const paidUnapplied = payment.paymentStatus === "paid" && !payment.appliedAt;

    const scheduled = Boolean(
      payment.paymentKind === "renewal" &&
      paidUnapplied &&
      periodStart &&
      new Date(periodStart) > now
    );

    const applicationStatus = payment.appliedAt
      ? "applied"
      : scheduled
        ? "scheduled"
        : paidUnapplied
          ? "pending_application"
          : null;

    return {
      id: String(payment._id),

      paymentReference: payment.paymentReference,

      paymentKind: payment.paymentKind,

      paymentKindLabel: formatStatus(payment.paymentKind),

      paymentMethod: payment.paymentMethod,

      paymentMethodLabel: formatStatus(payment.paymentMethod),

      paymentStatus: payment.paymentStatus,

      paymentStatusLabel: formatStatus(payment.paymentStatus),

      paymentStatusBadgeClass: badgeClass[payment.paymentStatus] || "badge-light-secondary",

      providerStatus: payment.providerStatus || null,

      planId: payment.plan ? String(payment.plan) : null,

      planCode: payment.planSnapshot?.code || null,

      planName: payment.planSnapshot?.name || null,

      billingCycle: payment.planSnapshot?.billingCycle || null,

      billingCycleKey: payment.billingCycleKey || null,

      currency,

      amount,

      amountDisplay: EmployerBillingService.formatAmount(amount, currency),

      periodStart,

      periodStartDisplay: EmployerBillingService.formatDateTime(periodStart),

      periodEnd,

      periodEndDisplay: EmployerBillingService.formatDateTime(periodEnd),

      paidAt: payment.paidAt || null,

      paidAtDisplay: EmployerBillingService.formatDateTime(payment.paidAt),

      appliedAt: payment.appliedAt || null,

      appliedAtDisplay: EmployerBillingService.formatDateTime(payment.appliedAt),

      failedAt: payment.failedAt || null,

      failureReason: payment.failureReason || null,

      isPaidUnapplied: paidUnapplied,

      scheduled,

      applicationStatus,

      applicationStatusLabel: applicationStatus ? formatStatus(applicationStatus) : null,

      requiresApplicationAttention: applicationStatus === "pending_application",

      createdAt: payment.createdAt || null,

      createdAtDisplay: EmployerBillingService.formatDateTime(payment.createdAt),
    };
  }

  /* ---------- Get subscription payment history ---------- */

  static async getSubscriptionPaymentHistory({ employerProfileId, currentTime = new Date() }) {
    const now = EmployerBillingService.normalizeCurrentTime(currentTime);

    const recentLimit = 20;
    const outstandingLimit = 50;

    const fields = [
      "_id",
      "paymentReference",
      "paymentKind",
      "paymentMethod",
      "paymentStatus",
      "plan",
      "planSnapshot",
      "billingCycleKey",
      "periodStart",
      "periodEnd",
      "paidAt",
      "appliedAt",
      "failedAt",
      "createdAt",
    ].join(" ");

    const sort = {
      createdAt: -1,
      _id: -1,
    };

    const [recentPayments, outstandingPayments] = await Promise.all([
      SubscriptionPayment.find({
        business: employerProfileId,
      })
        .select(fields)
        .sort(sort)
        .limit(recentLimit)
        .lean(),

      SubscriptionPayment.find({
        business: employerProfileId,
        $or: [
          { paymentStatus: "pending" },
          {
            paymentStatus: "paid",
            appliedAt: null,
          },
        ],
      })
        .select(fields)
        .sort(sort)
        .limit(outstandingLimit + 1)
        .lean(),
    ]);

    const selectedPayments = new Map();

    for (const payment of outstandingPayments.slice(0, outstandingLimit)) {
      selectedPayments.set(String(payment._id), payment);
    }

    for (const payment of recentPayments) {
      selectedPayments.set(String(payment._id), payment);
    }

    const payments = [...selectedPayments.values()].map((payment) => {
      const view = EmployerBillingService.buildSubscriptionPaymentView(payment, now);

      const canVerify =
        (payment.paymentStatus === "pending" &&
          ["paystack_checkout", "paystack_authorization"].includes(payment.paymentMethod)) ||
        (payment.paymentStatus === "paid" && !payment.appliedAt && !view.scheduled);

      return {
        id: view.id,
        paymentReference: view.paymentReference,
        paymentKindLabel: view.paymentKindLabel,
        paymentMethodLabel: view.paymentMethodLabel,
        paymentStatusLabel: view.paymentStatusLabel,
        paymentStatusBadgeClass: view.paymentStatusBadgeClass,
        applicationStatusLabel: view.applicationStatusLabel,
        planName: view.planName,
        billingCycle: view.billingCycle,
        amountDisplay: view.amountDisplay,
        createdAtDisplay: view.createdAtDisplay,
        paidAtDisplay: view.paidAtDisplay,
        periodStartDisplay: view.periodStartDisplay,
        canVerify,
        verificationUrl: canVerify
          ? "/employer/billing/subscription-payments/" + view.id + "/verify"
          : null,
      };
    });

    return {
      payments,
      hasPayments: payments.length > 0,
      recentLimit,
      hasMoreOutstanding: outstandingPayments.length > outstandingLimit,
    };
  }

  /* ---------- Get active subscription-funded publications ---------- */

  static async getSubscriptionPublicationViews({ employerProfileId, subscriptionId }) {
    if (!subscriptionId) {
      return [];
    }

    const occupancy = await SubscriptionJobLifecycleService.listActiveSubscriptionPublications({
      subscriptionId,
      businessId: employerProfileId,
    });

    const publicationIds = occupancy.publications.map((publication) => publication._id);

    if (publicationIds.length === 0) {
      return [];
    }

    const publications = await JobPublication.find({
      _id: {
        $in: publicationIds,
      },
    })
      .select(
        "_id referenceCode job status publishedAt applicationDeadline listingSnapshot.roleTitle"
      )
      .sort({
        publishedAt: 1,
        _id: 1,
      })
      .lean();

    return publications.map((publication) => ({
      publicationId: String(publication._id),

      publicationReferenceCode: publication.referenceCode || null,

      jobId: publication.job ? String(publication.job) : null,

      roleTitle: publication.listingSnapshot?.roleTitle || "Published Job",

      status: publication.status,

      statusLabel: formatStatus(publication.status),

      statusBadgeClass: badgeClass[publication.status] || "badge-light-secondary",

      publishedAt: publication.publishedAt || null,

      publishedAtDisplay: EmployerBillingService.formatDateTime(publication.publishedAt),

      applicationDeadline: publication.applicationDeadline || null,

      applicationDeadlineDisplay: EmployerBillingService.formatDateTime(
        publication.applicationDeadline
      ),
    }));
  }

  /* ---------- Build subscription billing display state ---------- */

  static async getSubscriptionBillingView({ employerProfileId, currentTime = new Date() }) {
    const now = EmployerBillingService.normalizeCurrentTime(currentTime);

    const [activeSubscription, liveSubscription, latestEndedSubscription] = await Promise.all([
      SubscriptionService.getActiveSubscription({
        employerProfileId,
        currentTime: now,
      }),

      Subscription.findOne({
        business: employerProfileId,
        status: {
          $in: ["pending", "active"],
        },
      })
        .sort({
          createdAt: -1,
          _id: -1,
        })
        .lean(),

      Subscription.findOne({
        business: employerProfileId,
        status: {
          $in: ["cancelled", "expired"],
        },
      })
        .sort({
          endedAt: -1,
          createdAt: -1,
          _id: -1,
        })
        .lean(),
    ]);

    const subscription =
      activeSubscription?.toObject?.() ||
      activeSubscription ||
      liveSubscription ||
      latestEndedSubscription ||
      null;

    if (!subscription) {
      return {
        hasSubscription: false,

        active: false,

        storedStatus: null,

        status: "none",

        statusLabel: "No subscription",

        statusBadgeClass: "badge-light-secondary",

        canSubscribe: true,

        canRenew: false,

        canChangePlan: false,

        canCancel: false,

        cancellationBlockedByRenewal: false,

        cancellationRestrictionMessage: null,

        subscription: null,

        activePublications: [],

        occupiedJobSlots: 0,

        remainingJobSlots: 0,

        pendingPlanChange: null,

        outstandingRenewal: null,

        latestRenewal: null,

        latestPayment: null,
      };
    }

    const periodStart = subscription.currentPeriodStart
      ? new Date(subscription.currentPeriodStart)
      : null;

    const periodEnd = subscription.currentPeriodEnd
      ? new Date(subscription.currentPeriodEnd)
      : null;

    const storedStatus = subscription.status;

    const active = Boolean(
      storedStatus === "active" && periodStart && periodEnd && periodStart <= now && periodEnd > now
    );

    const lifecycleBoundaryPassed = Boolean(
      storedStatus === "active" && periodEnd && periodEnd <= now
    );

    const effectiveStatus = lifecycleBoundaryPassed ? "expired" : storedStatus;

    const paymentScope = {
      business: employerProfileId,
      subscription: subscription._id,
    };

    const outstandingPaymentFilter = {
      $or: [
        { paymentStatus: "pending" },
        {
          paymentStatus: "paid",
          appliedAt: null,
        },
      ],
    };

    const paymentSort = {
      createdAt: -1,
      _id: -1,
    };

    const findSubscriptionPayment = (filter = {}) =>
      SubscriptionPayment.findOne({
        ...paymentScope,
        ...filter,
      })
        .sort(paymentSort)
        .lean();

    const pendingPlanChangeReference = subscription.pendingPlanChange?.paymentReference || null;

    const [
      latestPayment,
      latestRenewalPayment,
      outstandingRenewalPayment,
      pendingPlanChangePayment,
      activePublications,
    ] = await Promise.all([
      findSubscriptionPayment(),

      findSubscriptionPayment({
        paymentKind: "renewal",
      }),

      findSubscriptionPayment({
        paymentKind: "renewal",
        ...outstandingPaymentFilter,
      }),

      pendingPlanChangeReference
        ? findSubscriptionPayment({
            paymentKind: "plan_change",
            paymentReference: String(pendingPlanChangeReference).toUpperCase(),
          })
        : findSubscriptionPayment({
            paymentKind: "plan_change",
            ...outstandingPaymentFilter,
          }),

      active
        ? EmployerBillingService.getSubscriptionPublicationViews({
            employerProfileId,
            subscriptionId: subscription._id,
          })
        : Promise.resolve([]),
    ]);

    const planSnapshot = subscription.planSnapshot || {};

    const planCurrency = planSnapshot.currency || "NGN";

    const priceMinor = Number(planSnapshot.priceMinor || 0);

    const activeJobSlots = active ? Number(planSnapshot.benefits?.activeJobSlots || 0) : 0;

    const occupiedJobSlots = activePublications.length;

    const remainingJobSlots = Math.max(activeJobSlots - occupiedJobSlots, 0);

    const remainingJobSlotsLabel = active
      ? `${remainingJobSlots} slot${remainingJobSlots === 1 ? "" : "s"} currently available.`
      : "No active subscription slots available.";

    const basePlatformFeeRate = active
      ? (planSnapshot.benefits?.basePlatformFeeRate ?? null)
      : null;

    const basePlatformFeePercentDisplay =
      basePlatformFeeRate === null ? null : `${(Number(basePlatformFeeRate) * 100).toFixed(2)}%`;

    const billingCycle = planSnapshot.billingCycle || null;

    const billingCycleDisplay = billingCycle
      ? billingCycle.charAt(0).toUpperCase() + billingCycle.slice(1)
      : "-";

    const pendingPlanChange = subscription.pendingPlanChange
      ? {
          changeType: subscription.pendingPlanChange.changeType,

          targetPlanId: subscription.pendingPlanChange.targetPlan
            ? String(subscription.pendingPlanChange.targetPlan)
            : null,

          targetPlanCode: subscription.pendingPlanChange.targetPlanSnapshot?.code || null,

          targetPlanName: subscription.pendingPlanChange.targetPlanSnapshot?.name || null,

          targetPlanBillingCycle:
            subscription.pendingPlanChange.targetPlanSnapshot?.billingCycle || null,

          targetPlanPriceMinor:
            subscription.pendingPlanChange.targetPlanSnapshot?.priceMinor ?? null,

          targetPlanPriceDisplay:
            subscription.pendingPlanChange.targetPlanSnapshot?.priceMinor === null ||
            subscription.pendingPlanChange.targetPlanSnapshot?.priceMinor === undefined
              ? null
              : EmployerBillingService.formatAmount(
                  subscription.pendingPlanChange.targetPlanSnapshot.priceMinor,
                  subscription.pendingPlanChange.targetPlanSnapshot.currency || planCurrency
                ),

          targetActiveJobSlots:
            subscription.pendingPlanChange.targetPlanSnapshot?.benefits?.activeJobSlots ?? 0,

          paymentReference: subscription.pendingPlanChange.paymentReference || null,

          requestedAt: subscription.pendingPlanChange.requestedAt || null,

          requestedAtDisplay: EmployerBillingService.formatDateTime(
            subscription.pendingPlanChange.requestedAt
          ),

          retainedPublicationIds: Array.isArray(
            subscription.pendingPlanChange.retainedPublicationIds
          )
            ? subscription.pendingPlanChange.retainedPublicationIds.map(String)
            : [],

          payment: EmployerBillingService.buildSubscriptionPaymentView(
            pendingPlanChangePayment,
            now
          ),
        }
      : null;

    const outstandingRenewal = EmployerBillingService.buildSubscriptionPaymentView(
      outstandingRenewalPayment,
      now
    );

    const latestRenewal = EmployerBillingService.buildSubscriptionPaymentView(
      latestRenewalPayment,
      now
    );

    const cancellationScheduled = active && subscription.cancelAtPeriodEnd === true;

    const planChangePending = active && Boolean(subscription.pendingPlanChange);

    const renewalOutstanding = active && Boolean(outstandingRenewalPayment);

    const canRenew = active && !cancellationScheduled && !planChangePending && !renewalOutstanding;

    const canChangePlan =
      active && !cancellationScheduled && !planChangePending && !renewalOutstanding;

    const cancellationBlockedByRenewal =
      active && !cancellationScheduled && Boolean(outstandingRenewalPayment);

    const cancellationRestrictionMessage = cancellationBlockedByRenewal
      ? outstandingRenewalPayment.paymentStatus === "paid"
        ? "Your next billing period has already been paid for. You can schedule cancellation after that renewal takes effect."
        : "Resolve the outstanding renewal payment before scheduling cancellation. Use Check payment status below."
      : null;

    const canCancel =
      active && !cancellationScheduled && !planChangePending && !cancellationBlockedByRenewal;

    const canSubscribe = ["cancelled", "expired"].includes(storedStatus);

    return {
      hasSubscription: true,

      active,

      storedStatus,

      status: effectiveStatus,

      statusLabel: formatStatus(effectiveStatus),

      statusBadgeClass: badgeClass[effectiveStatus] || "badge-light-secondary",

      lifecycleBoundaryPassed,

      canSubscribe,

      id: String(subscription._id),

      referenceCode: subscription.referenceCode,

      planId: subscription.plan ? String(subscription.plan) : null,

      planCode: planSnapshot.code || null,

      planName: planSnapshot.name || null,

      billingCycle,

      billingCycleDisplay,

      countryCode: planSnapshot.countryCode || null,

      currency: planCurrency,

      priceMinor,

      priceDisplay: EmployerBillingService.formatAmount(priceMinor, planCurrency),

      activeJobSlots,

      occupiedJobSlots,

      remainingJobSlots,

      remainingJobSlotsLabel,

      activePublications,

      basePlatformFeeRate,

      basePlatformFeePercentDisplay,

      featureKeys: Array.isArray(planSnapshot.benefits?.featureKeys)
        ? [...planSnapshot.benefits.featureKeys]
        : [],

      activatedAt: subscription.activatedAt || null,

      activatedAtDisplay: EmployerBillingService.formatDateTime(subscription.activatedAt),

      currentPlanStartedAt: subscription.currentPlanStartedAt || null,

      currentPlanStartedAtDisplay: EmployerBillingService.formatDateTime(
        subscription.currentPlanStartedAt
      ),

      currentPeriodStart: subscription.currentPeriodStart || null,

      currentPeriodStartDisplay: EmployerBillingService.formatDateTime(
        subscription.currentPeriodStart
      ),

      currentPeriodEnd: subscription.currentPeriodEnd || null,

      currentPeriodEndDisplay: EmployerBillingService.formatDateTime(subscription.currentPeriodEnd),

      renewalCount: Number(subscription.renewalCount || 0),

      automaticRenewalVisible: active,

      automaticRenewalEnabled: active && subscription.autoRenewalEnabled === true,

      automaticRenewalCanEnable:
        active &&
        subscription.autoRenewalEnabled !== true &&
        !subscription.cancelAtPeriodEnd &&
        !subscription.pendingPlanChange,

      automaticRenewalPaymentMethod: "LOQUM wallet",

      cancelAtPeriodEnd: subscription.cancelAtPeriodEnd === true,

      cancellationScheduled,

      cancellationRequestedAt: subscription.cancellationRequestedAt || null,

      cancellationRequestedAtDisplay: EmployerBillingService.formatDateTime(
        subscription.cancellationRequestedAt
      ),

      cancelledAt: subscription.cancelledAt || null,

      cancelledAtDisplay: EmployerBillingService.formatDateTime(subscription.cancelledAt),

      endedAt: subscription.endedAt || null,

      endedAtDisplay: EmployerBillingService.formatDateTime(subscription.endedAt),

      pendingPlanChange,

      hasPendingPlanChange: Boolean(pendingPlanChange),

      outstandingRenewal,

      hasOutstandingRenewal: Boolean(outstandingRenewal),

      latestRenewal,

      latestPayment: EmployerBillingService.buildSubscriptionPaymentView(latestPayment, now),

      canRenew,

      canChangePlan,

      canCancel,

      cancellationBlockedByRenewal,

      cancellationRestrictionMessage,

      subscription,
    };
  }

  /* ---------- Build employer wallet page data ---------- */

  /* ---------- Shared subscription page data ---------- */

  static async buildSubscriptionPageData({ profile, currentTime }) {
    const [subscription, subscriptionPlans, subscriptionPaymentHistory] = await Promise.all([
      EmployerBillingService.getSubscriptionBillingView({
        employerProfileId: profile._id,
        currentTime,
      }),

      EmployerBillingService.getSubscriptionPlanViews({
        countryCode: profile.countryCode,
        currency: profile.currency,
      }),

      EmployerBillingService.getSubscriptionPaymentHistory({
        employerProfileId: profile._id,
        currentTime,
      }),
    ]);

    const changeableSubscriptionPlans = subscriptionPlans.filter(
      (plan) => String(plan.id) !== String(subscription.planId || "")
    );

    return {
      subscription,
      subscriptionPlans,
      changeableSubscriptionPlans,
      subscriptionPaymentHistory,
    };
  }

  /* ---------- Build employer subscriptions page data ---------- */

  static async getEmployerSubscriptionsPageData({
    userId,
    employerProfile = null,
    currentTime = new Date(),
  }) {
    const now = EmployerBillingService.normalizeCurrentTime(currentTime);

    const profile = await EmployerBillingService.getEmployerProfileForBillingView({
      userId,
      employerProfile,
    });

    // Preserve the wallet availability behaviour of the original billing page.
    await WalletService.createEmployerWalletIfMissing(profile);

    const subscriptionData = await EmployerBillingService.buildSubscriptionPageData({
      profile,
      currentTime: now,
    });

    return {
      pageTitle: "Subscriptions",

      employer: {
        id: String(profile._id),
        businessName: profile.businessName || "Employer",
        type: profile.type || null,
      },

      ...subscriptionData,
    };
  }

  static async getEmployerBillingPageData({
    userId,
    employerProfile = null,
    transactionsPage = 1,
    transactionFilter = "all",
    includeSubscription = true,
    currentTime = new Date(),
  }) {
    const now = EmployerBillingService.normalizeCurrentTime(currentTime);

    const profile = await EmployerBillingService.getEmployerProfileForBillingView({
      userId,
      employerProfile,
    });

    const wallet = await WalletService.createEmployerWalletIfMissing(profile);

    const currency = wallet.currency || "NGN";

    const [
      dvaStatus,
      transactionResult,
      walletActivitySummary,
      paymentsDue,
      restrictionState,
      withdrawalAccount,
      withdrawalBankSetup,
      subscriptionData,
    ] = await Promise.all([
      DVAService.getEmployerDVAStatus({
        employerProfileId: profile._id,
      }),

      EmployerBillingService.getRecentTransactions({
        walletId: wallet._id,
        page: transactionsPage,
        transactionFilter,
      }),

      EmployerBillingService.getWalletActivitySummary({
        walletId: wallet._id,
        currency,
      }),

      EmployerBillingService.getPaymentsDueSummary({
        employerProfileId: profile._id,
        currency,
        currentTime: now,
      }),

      EmployerDelinquencyService.getRestrictionState({
        businessId: profile._id,
        currentTime: now,
      }),

      EmployerBillingService.getEmployerWithdrawalAccountView(profile._id),

      BankProviderService.getWithdrawalBankSetup(),

      includeSubscription
        ? EmployerBillingService.buildSubscriptionPageData({
            profile,
            currentTime: now,
          })
        : Promise.resolve({}),
    ]);

    return {
      pageTitle: includeSubscription ? "Billing & Wallet" : "Wallet",

      employer: {
        id: String(profile._id),

        businessName: profile.businessName || "Employer",

        type: profile.type || null,
      },

      wallet: EmployerBillingService.buildWalletSummary(wallet, walletActivitySummary),

      dva: EmployerBillingService.buildDVAView(dvaStatus),

      delinquency: EmployerBillingService.buildDelinquencyView(restrictionState, currency),

      withdrawalAccount,

      withdrawalBankSetup,

      withdrawalBanks: withdrawalBankSetup.banks,

      ...subscriptionData,

      paymentsDue,

      transactions: transactionResult.transactions,

      transactionsPagination: transactionResult.pagination,

      transactionFilters: transactionResult.filters,

      hasTransactions: transactionResult.transactions.length > 0,

      emptyState: {
        transactions: transactionResult.filters?.hasActiveFilters
          ? "No wallet transactions match the selected filter."
          : "No wallet transactions yet.",
      },
    };
  }

  /* ---------- Build DVA setup result ---------- */

  static buildDVASetupResult(dva) {
    if (dva.status === "active") {
      return {
        outcome: "active",

        dvaStatus: dva.status,

        message: "dedicated virtual account is ready.",
      };
    }

    return {
      outcome: "setup_pending",

      dvaStatus: dva.status,

      message: dva.failureReason || "Bank account setup is pending. Check Billing for updates.",
    };
  }

  /* ---------- Request employer DVA setup ---------- */

  static async requestEmployerDVASetup({ userId, employerProfile = null }) {
    const profile = await EmployerBillingService.getEmployerProfileForUser(userId, employerProfile);

    const dva = await DVAService.createEmployerDVA({
      userId,

      employerProfileId: profile._id,
    });

    return EmployerBillingService.buildDVASetupResult(dva);
  }
}

module.exports = EmployerBillingService;
