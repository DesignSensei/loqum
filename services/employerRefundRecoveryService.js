// services/employerRefundRecoveryService.js

const EmployerRefundBatch = require("../models/EmployerRefundBatch");
const BankAccount = require("../models/BankAccount");
const EmployerMember = require("../models/EmployerMember");
const EmployerBillingService = require("./employerBillingService");
const EmployerRefundBatchService = require("./employerRefundBatchService");
const FinancialObligationRefundService = require("./financialObligationRefundService");
const { createServiceError } = require("./helpers/serviceErrorHelper");
const { formatMoney } = require("../utils/money");
const { formatStatus } = require("../utils/statusHelper");

class EmployerRefundRecoveryService {
  static createError(message, statusCode = 400) {
    return createServiceError({
      name: "EmployerRefundRecoveryError",
      code: "REFUND_RECOVERY_REQUEST_REJECTED",
      message,
      statusCode,
    });
  }

  static async getAccess({ actorUser, employerProfile, employerContext }) {
    if (actorUser?.role === "admin") {
      await FinancialObligationRefundService.assertAdmin(actorUser._id);
      return { isAdmin: true, isOwner: false, profile: null, baseUrl: "/admin/refund-recovery" };
    }
    if (actorUser?.role !== "employer")
      throw this.createError("Refund access is unavailable.", 403);
    if (employerContext?.canViewRefunds !== true)
      throw this.createError("You do not have permission to view refunds.", 403);
    const profile = await EmployerBillingService.getEmployerProfileForBillingView({
      userId: actorUser._id,
      employerProfile,
    });
    const isOwner = String(profile.user) === String(actorUser._id);
    if (!isOwner) {
      const currentBusinessAdmin = await EmployerMember.findOne({
        business: profile._id,
        user: actorUser._id,
        role: "admin",
        accountStatus: "active",
        isCurrent: true,
      })
        .select("_id")
        .lean();
      if (!currentBusinessAdmin)
        throw this.createError("You do not have permission to view this business's refunds.", 403);
    }
    return {
      isAdmin: false,
      isOwner,
      canManageRefundActions: employerContext.canManageRefundActions === true,
      profile,
      baseUrl: "/employer/billing/refund-recovery",
    };
  }

  static validateIdentifiers(batchId, lineId) {
    if (
      ![batchId, lineId].every(
        (value) => typeof value === "string" && /^[a-f0-9]{24}$/i.test(value)
      )
    ) {
      throw this.createError("Select a valid refund action.");
    }
  }

  static async getAuthorizedBatch(context, batchId, lineId) {
    this.validateIdentifiers(batchId, lineId);
    const access = await this.getAccess(context);
    if (!access.isAdmin && !access.canManageRefundActions)
      throw this.createError("You do not have permission to manage refund recovery.", 403);
    const batch = await EmployerRefundBatchService.getBatch(batchId);
    if (!access.isAdmin) {
      if (String(batch.business) !== String(access.profile._id))
        throw this.createError("Refund not found in this business.", 404);
      if (access.isOwner)
        await EmployerRefundBatchService.assertEmployerUserOwnsBatch({
          batch,
          userId: context.actorUser._id,
        });
    }
    if (!batch.lines.id(lineId)) throw this.createError("Refund line not found.", 404);
    return { access, batch };
  }

  static async confirmBankConsent(context, { batchId, lineId, bankAccountId, confirmed }) {
    const { access } = await this.getAuthorizedBatch(context, batchId, lineId);
    if (access.isAdmin || !access.isOwner)
      throw this.createError("Only the business owner can confirm refund bank details.", 403);
    if (
      confirmed !== "yes" ||
      typeof bankAccountId !== "string" ||
      !/^[a-f0-9]{24}$/i.test(bankAccountId)
    ) {
      throw this.createError("Confirm the displayed bank details before continuing.");
    }
    return EmployerRefundBatchService.confirmRefundBankConsent({
      batchId,
      lineId,
      userId: context.actorUser._id,
      bankAccountId,
    });
  }

  static async retryRefund(context, { batchId, lineId }) {
    await this.getAuthorizedBatch(context, batchId, lineId);
    // The existing service independently checks consent, original refund identity,
    // provider environment, payable allocations and its durable execution lock.
    // An already submitted attempt is reconciled instead of submitted again.
    return EmployerRefundBatchService.executePaystackRetryRefund({ batchId, lineId });
  }

  static async getPageData(context, query = {}) {
    const access = await this.getAccess(context);
    const filter = access.isAdmin ? {} : { business: access.profile._id };
    const total = await EmployerRefundBatch.countDocuments(filter);
    const pageCount = Math.max(1, Math.ceil(total / 20));
    const page = Math.min(
      pageCount,
      /^\d{1,6}$/.test(String(query.page || "")) ? Math.max(1, Number(query.page)) : 1
    );
    const batches = await EmployerRefundBatch.find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .skip((page - 1) * 20)
      .limit(20)
      .select("referenceCode business currency status createdAt totalAmount lines")
      .lean();
    const bankAccount = access.isOwner
      ? await BankAccount.findOne({
          ownerType: "employer",
          employer: access.profile._id,
          isActive: true,
        })
          .select("+accountNumber +paystackBankCode")
          .lean()
      : null;
    const bank = bankAccount
      ? {
          id: String(bankAccount._id),
          bankName: bankAccount.bankName,
          accountName: bankAccount.accountName,
          maskedNumber: `••••••${String(bankAccount.accountNumber || "").slice(-4)}`,
          status: formatStatus(bankAccount.verificationStatus),
          usable:
            bankAccount.verificationStatus === "verified" && Boolean(bankAccount.paystackBankCode),
        }
      : null;
    return {
      isAdmin: access.isAdmin,
      isOwner: access.isOwner,
      bank,
      baseUrl: access.baseUrl,
      batches: batches.map((batch) => ({
        reference: batch.referenceCode,
        status: formatStatus(batch.status),
        amount: formatMoney(batch.totalAmount, batch.currency),
        businessId: String(batch.business),
        lines: batch.lines.map((line) => {
          const paystack = line.fundingMethod === "paystack_checkout";
          const awaitingDetails =
            paystack &&
            line.status === "awaiting_action" &&
            line.paystackRefund?.status === "needs_attention";
          const retryStatus = line.retry?.status;
          const recordedConsent =
            line.bankConsent?.status === "confirmed";

          const consentMatchesCurrentBank =
            !access.isOwner ||
            (
              Boolean(bank?.id) &&
              String(line.bankConsent?.bankAccount || "") === bank.id
            );

          const confirmed =
            recordedConsent && consentMatchesCurrentBank;
          const canManage = access.isAdmin || access.canManageRefundActions;
          return {
            id: String(line._id),
            amount: formatMoney(line.totalAmount, batch.currency),
            status: formatStatus(line.status),
            method: formatStatus(line.fundingMethod),
            providerStatus: formatStatus(line.paystackRefund?.status || "not applicable"),
            retryStatus: formatStatus(retryStatus || "not required"),
            consentStatus:
              recordedConsent && !consentMatchesCurrentBank
                ? "Bank confirmation required"
                : formatStatus(line.bankConsent?.status || "not required"),
            canConfirm:
              access.isOwner &&
              Boolean(bank?.usable) &&
              awaitingDetails &&
              !confirmed &&
              ["not_required", "queued"].includes(retryStatus),
            canRetry:
              canManage &&
              paystack &&
              ((awaitingDetails &&
                confirmed &&
                Boolean(line.paystackRefund?.refundId) &&
                retryStatus === "queued") ||
                ["submitting", "submitted"].includes(retryStatus)),
            needsOwner: awaitingDetails && !confirmed,
            consentUrl: `${access.baseUrl}/${batch._id}/lines/${line._id}/consent`,
            retryUrl: `${access.baseUrl}/${batch._id}/lines/${line._id}/retry`,
          };
        }),
      })),
      pagination: {
        page,
        pageCount,
        previous: page > 1 ? `${access.baseUrl}?page=${page - 1}` : null,
        next: page < pageCount ? `${access.baseUrl}?page=${page + 1}` : null,
      },
    };
  }
}

module.exports = EmployerRefundRecoveryService;
