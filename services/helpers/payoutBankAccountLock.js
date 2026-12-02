// services/helpers/payoutBankAccountLock.js

const BankAccount = require("../../models/BankAccount");
const { createServiceError } = require("./serviceErrorHelper");

// Reservation, replacement and refund consent write the same bank record in
// their transaction. This prevents snapshot-isolation write skew without a
// schema change or a new financial policy.
exports.lockPayoutBankAccount = async function (bankAccount, session) {
  if (!session || typeof session.inTransaction !== "function" || !session.inTransaction()) {
    throw new Error("Payout account locking requires an active transaction.");
  }
  if (!["employer", "professional"].includes(bankAccount.ownerType)) {
    throw new Error("A payout account owner is required.");
  }
  const ownerField = bankAccount.ownerType;
  const result = await BankAccount.updateOne(
    {
      _id: bankAccount._id,
      ownerType: ownerField,
      [ownerField]: bankAccount[ownerField],
      isActive: true,
    },
    { $inc: { __v: 1 } },
    { session, timestamps: false }
  );
  if (result.matchedCount !== 1) {
    throw createServiceError({
      message: "Your payout account changed. Refresh and try again.",
      code: "PAYOUT_BANK_ACCOUNT_CHANGED",
      statusCode: 409,
    });
  }
};
