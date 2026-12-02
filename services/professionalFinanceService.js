// services/professionalFinanceService.js

const crypto = require("crypto");
const ProfessionalProfile = require("../models/ProfessionalProfile");
const Wallet = require("../models/Wallet");
const BankAccount = require("../models/BankAccount");
const Transaction = require("../models/Transaction");
const ShiftOccurrence = require("../models/ShiftOccurrence");
const Shift = require("../models/Shift");
const BankProviderService = require("./bankProviderService");
const WalletService = require("./walletService");
const money = require("../utils/money");
const { lockPayoutBankAccount } = require("./helpers/payoutBankAccountLock");

const PENDING_EARNINGS_SETTLEMENT_STATUSES = ["approved_for_release", "release_pending"];
const { formatStatus: formatStatusLabel } = require("../utils/statusHelper");
const { formatMoney } = money;
const { createServiceError } = require("./helpers/serviceErrorHelper");

function createError(message, statusCode = 400) {
  return createServiceError({
    name: "ProfessionalFinanceServiceError",
    code: "PROFESSIONAL_FINANCE_REQUEST_REJECTED",
    message,
    statusCode,
  });
}

function formatPendingEarnings(groups, walletCurrency) {
  if (!groups.length) {
    return typeof walletCurrency === "string" &&
      /^[A-Z]{3}$/.test(walletCurrency)
        ? formatMoney(0, walletCurrency)
        : "No pending earnings";
  }

  const amounts = [];

  for (const group of groups) {
    if (
      typeof group._id !== "string" ||
      !/^[A-Z]{3}$/.test(group._id) ||
      group.invalidCount !== 0 ||
      !Number.isSafeInteger(group.total) ||
      group.total < 0
    ) {
      return "Unavailable - financial records require reconciliation";
    }

    amounts.push({
      currency: group._id,
      value: formatMoney(group.total, group._id),
    });
  }

  return amounts
    .sort((a, b) => a.currency.localeCompare(b.currency))
    .map((entry) => entry.value)
    .join(" / ");
}

class ProfessionalFinanceService {
  static async assertOwner(actorUser, professionalProfile) {
    if (
      actorUser?.role !== "professional" ||
      !actorUser?._id ||
      !professionalProfile?._id ||
      !professionalProfile.user ||
      String(professionalProfile.user) !== String(actorUser._id)
    ) {
      throw createError(
        "This professional account does not belong to you.",
        403
      );
    }
  }

  static async getSummary(professionalId, suppliedWallet) {
    const wallet =
      suppliedWallet === undefined
        ? await Wallet.findOne({ ownerType: "professional", professional: professionalId }).lean()
        : suppliedWallet;
    const [pending, earnings] = await Promise.all([
      ShiftOccurrence.aggregate([
        {
          $match: {
            assignedProfessional: professionalId,
            $or: [
              {
                "baseSettlement.status": {
                  $in: PENDING_EARNINGS_SETTLEMENT_STATUSES,
                },
              },
              {
                "overtimeSettlement.status": {
                  $in: PENDING_EARNINGS_SETTLEMENT_STATUSES,
                },
              },
            ],
          },
        },
        {
          $project: {
            shift: 1,
            currency: 1,
            countryCode: 1,
            components: [
              {
                status: "$baseSettlement.status",
                amount: "$baseSettlement.professionalPay",
              },
              {
                status: "$overtimeSettlement.status",
                amount: "$overtimeSettlement.professionalPay",
              },
            ],
          },
        },
        {
          $unwind: "$components",
        },
        {
          $match: {
            "components.status": {
              $in: PENDING_EARNINGS_SETTLEMENT_STATUSES,
            },
          },
        },
        {
          $lookup: {
            from: Shift.collection.name,
            localField: "shift",
            foreignField: "_id",
            as: "financialParentShift",
          },
        },
        {
          $set: {
            financialParentShift: {
              $arrayElemAt: ["$financialParentShift", 0],
            },
          },
        },
        {
          $set: {
            financialCurrency: {
              $cond: [
                {
                  $and: [
                    {
                      $eq: [{ $type: "$currency" }, "string"],
                    },
                    {
                      $eq: [{ $type: "$countryCode" }, "string"],
                    },
                    {
                      $eq: [
                        "$currency",
                        "$financialParentShift.currency",
                      ],
                    },
                    {
                      $eq: [
                        "$countryCode",
                        "$financialParentShift.countryCode",
                      ],
                    },
                  ],
                },
                "$currency",
                null,
              ],
            },
            validAmount: {
              $cond: [
                { $isNumber: "$components.amount" },
                {
                  $and: [
                    {
                      $eq: [
                        "$components.amount",
                        { $trunc: "$components.amount" },
                      ],
                    },
                    {
                      $gt: ["$components.amount", 0],
                    },
                    {
                      $lte: [
                        "$components.amount",
                        Number.MAX_SAFE_INTEGER,
                      ],
                    },
                  ],
                },
                false,
              ],
            },
          },
        },
        {
          $group: {
            _id: "$financialCurrency",
            total: {
              $sum: {
                $cond: [
                  "$validAmount",
                  "$components.amount",
                  0,
                ],
              },
            },
            invalidCount: {
              $sum: {
                $cond: ["$validAmount", 0, 1],
              },
            },
          },
        },
      ]),
      wallet
        ? Transaction.aggregate([
            {
              $match: {
                wallet: wallet._id,
                type: "professional_payout",
                direction: "credit",
                status: "completed",
              },
            },
            { $group: { _id: null, total: { $sum: "$amount" } } },
          ])
        : [],
    ]);
    const currency = wallet?.currency || "NGN";
    return {
      currency,
      available: formatMoney(wallet?.availableBalance || 0, currency),
      held: formatMoney(wallet?.pendingBalance || 0, currency),
      pendingEarnings: formatPendingEarnings(
        pending,
        wallet?.currency
      ),
      earned: formatMoney(earnings[0]?.total || 0, currency),
      status: formatStatusLabel(wallet?.status || "not created"),
      minimum: formatMoney(wallet?.minimumWithdrawalAmount || 0, currency),
      minimumInput: money.fromMinorUnit(wallet?.minimumWithdrawalAmount || 1),
      maximumInput: money.fromMinorUnit(wallet?.availableBalance || 0),
      hasWallet: Boolean(wallet),
      canWithdraw:
        wallet?.status === "active" &&
        wallet.availableBalance > 0 &&
        wallet.availableBalance >= (wallet.minimumWithdrawalAmount || 1),
    };
  }

  static async getPageData({ actorUser, professionalProfile, query = {} }) {
    await this.assertOwner(actorUser, professionalProfile);
    const filter = query.filter === "withdrawals" ? "withdrawals" : "all";
    const requestedPage = /^\d{1,6}$/.test(String(query.page || ""))
      ? Math.max(1, Number(query.page))
      : 1;
    const [wallet, bankAccount, bankSetup] = await Promise.all([
      Wallet.findOne({ ownerType: "professional", professional: professionalProfile._id }).lean(),
      BankAccount.findOne({
        ownerType: "professional",
        professional: professionalProfile._id,
        isActive: true,
      })
        .select("+accountNumber +paystackBankCode")
        .lean(),
      BankProviderService.getWithdrawalBankSetup(),
    ]);
    const summary = await this.getSummary(professionalProfile._id, wallet);
    const transactionFilter = {
      wallet: wallet?._id,
      ...(filter === "withdrawals" ? { type: "withdrawal" } : {}),
    };
    const count = wallet ? await Transaction.countDocuments(transactionFilter) : 0;
    const pageCount = Math.max(1, Math.ceil(count / 20));
    const page = Math.min(requestedPage, pageCount);
    const records = wallet
      ? await Transaction.find(transactionFilter)
          .sort({ createdAt: -1, _id: -1 })
          .skip((page - 1) * 20)
          .limit(20)
          .lean()
      : [];
    const recoverableTransactions = wallet
      ? await Transaction.find({
          wallet: wallet._id,
          type: "withdrawal",
          status: { $in: ["pending", "processing"] },
        })
          .sort({ createdAt: 1 })
          .limit(20)
          .select("reference amount currency status")
          .lean()
      : [];
    return {
      recoverableWithdrawals: recoverableTransactions.map((transaction) => ({
        id: String(transaction._id),
        reference: transaction.reference,
        amount: formatMoney(transaction.amount, transaction.currency),
        status: formatStatusLabel(transaction.status),
      })),
      summary,
      bank: bankAccount
        ? {
            name: bankAccount.bankName,
            accountName: bankAccount.accountName,
            maskedNumber: `••••••${String(bankAccount.accountNumber || "").slice(-4)}`,
            status: formatStatusLabel(bankAccount.verificationStatus),
            failureReason: bankAccount.verificationFailureReason || null,
          }
        : null,
      bankSetup,
      canWithdraw:
        summary.canWithdraw &&
        bankAccount?.verificationStatus === "verified" &&
        Boolean(bankAccount.paystackBankCode),
      transactions: records.map((record) => ({
        reference: record.reference,
        type: formatStatusLabel(record.type),
        status: formatStatusLabel(record.status),
        amount: formatMoney(record.amount, record.currency),
        direction: record.direction,
        date: new Date(record.createdAt).toLocaleString("en-NG", { timeZone: "Africa/Lagos" }),
        detail:
          record.failureReason ||
          record.reversalReason ||
          record.cancellationReason ||
          record.description ||
          "",
      })),
      pagination: {
        page,
        pageCount,
        count,
        previous:
          page > 1 ? `/professional/billing?filter=${filter}&page=${page - 1}#transactions` : null,
        next:
          page < pageCount
            ? `/professional/billing?filter=${filter}&page=${page + 1}#transactions`
            : null,
      },
      filter,
    };
  }

  // Professional payout setup was missing its HTTP integration. Resolve bank
  // identity through the existing provider; client input never verifies an account.
  static async saveBankAccount({ actorUser, professionalProfile, data }) {
    await this.assertOwner(actorUser, professionalProfile);

    if (!data || typeof data !== "object" || Array.isArray(data)) {
      throw createError("Valid payout account details are required.");
    }
    const accountNumber = typeof data.accountNumber === "string" ? data.accountNumber.trim() : "";
    if (!/^\d{10}$/.test(accountNumber)) throw createError("Enter a 10-digit account number.");
    const bankSetup = await BankProviderService.getWithdrawalBankSetup();
    const selectedBankCode = typeof data.bank === "string" ? data.bank.trim() : "";
    const bank = bankSetup.banks.find((item) => item.value === selectedBankCode);
    if (!bank) throw createError("Select an available bank and try again.");
    const resolvedBankAccount = bank.paystackBankCode
      ? await BankProviderService.resolveAccountNumber({
          accountNumber,
          paystackBankCode: bank.paystackBankCode,
        })
      : null;
    if (resolvedBankAccount && String(resolvedBankAccount.accountNumber) !== accountNumber) {
      throw createError("Bank verification returned a different account. Please try again.");
    }
    const accountName =
      resolvedBankAccount?.accountName ||
      (typeof data.accountName === "string" ? data.accountName.trim() : "");
    if (!accountName || accountName.length > 200) throw createError("Enter a valid account name.");
    return WalletService.runWithOptionalTransaction({}, async (session) => {
      const profile = await ProfessionalProfile.findOne({
        _id: professionalProfile._id,
        user: actorUser._id,
      }).session(session);
      if (!profile || profile.accountStatus === "closed")
        throw createError("This account cannot update payout details.", 403);
      const existingBankAccount = await BankAccount.findOne({
        ownerType: "professional",
        professional: profile._id,
        isActive: true,
      }).session(session);
      if (existingBankAccount) {
        if (data.replaceExisting !== "yes")
          throw createError("Confirm replacement of your existing bank account.", 409);
        await lockPayoutBankAccount(existingBankAccount, session);
        const unresolvedWithdrawal = await Transaction.findOne({
          bankAccount: existingBankAccount._id,
          type: "withdrawal",
          status: { $in: ["pending", "processing"] },
        })
          .select("_id")
          .session(session)
          .lean();
        if (unresolvedWithdrawal)
          throw createError(
            "Your payout account cannot be replaced while a withdrawal is pending or processing. Wait for confirmation and try again.",
            409
          );
        existingBankAccount.isActive = false;
        existingBankAccount.deactivatedAt = new Date();
        await existingBankAccount.save({ session });
      }
      const account = new BankAccount({
        ownerType: "professional",
        professional: profile._id,
        bankName: bank.name,
        accountNumber,
        accountName,
        paystackBankCode: bank.paystackBankCode || null,
        verificationProvider: resolvedBankAccount ? "paystack" : "manual",
        verificationStatus: resolvedBankAccount ? "verified" : "pending",
        verifiedAt: resolvedBankAccount ? new Date() : null,
        isActive: true,
      });
      await account.save({ session });
    });
  }

  static async getRecoverableWithdrawal({ actorUser, professionalProfile, transactionId }) {
    await this.assertOwner(actorUser, professionalProfile);
    if (typeof transactionId !== "string" || !/^[a-f0-9]{24}$/i.test(transactionId)) {
      throw createError("Select a valid withdrawal to retry.");
    }
    const wallet = await Wallet.findOne({
      ownerType: "professional",
      professional: professionalProfile._id,
    })
      .select("_id")
      .lean();
    const withdrawal = wallet
      ? await Transaction.findOne({
          _id: transactionId,
          wallet: wallet._id,
          type: "withdrawal",
          status: { $in: ["pending", "processing"] },
        })
          .select("_id metadata.requestReference")
          .lean()
      : null;
    if (!withdrawal)
      throw createError(
        "This withdrawal is unavailable or has already been resolved. Review transaction history.",
        404
      );
    return withdrawal;
  }

  static requestReference() {
    return crypto.randomUUID();
  }
}

module.exports = ProfessionalFinanceService;
