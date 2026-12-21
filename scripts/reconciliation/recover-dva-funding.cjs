// scripts/reconciliation/recover-dva-funding.cjs

"use strict";

/**
 * Recovers successful Paystack DVA funding payments that
 * have not been processed by Loqum.
 *
 * --check   Verify payment and inspect its intended disposition.
 * --recover Process payment through Loqum's existing services.
 *
 * Restricted to Paystack test mode.
 * Payment evidence must come directly from Paystack.
 */

const assert = require("node:assert/strict");

const USAGE =
  "Usage: node scripts/reconciliation/recover-dva-funding.cjs " +
  "--database=NAME --reference=REFERENCE --check|--recover";

// Command-line arguments

function parseArgs(args) {
  const databaseArgs = args.filter((arg) => arg.startsWith("--database="));

  const referenceArgs = args.filter((arg) => arg.startsWith("--reference="));

  const modeArgs = args.filter((arg) => arg === "--check" || arg === "--recover");

  assert.ok(
    args.length === 3 &&
      databaseArgs.length === 1 &&
      referenceArgs.length === 1 &&
      modeArgs.length === 1,
    USAGE
  );

  const database = databaseArgs[0].slice("--database=".length);
  const reference = referenceArgs[0].slice("--reference=".length);

  assert.ok(/^[A-Za-z0-9_-]+$/.test(database), "Explicit database required.");

  assert.ok(/^[A-Za-z0-9_.=-]{1,200}$/.test(reference), "Valid payment reference required.");

  return {
    database,
    reference,
    recover: modeArgs[0] === "--recover",
  };
}

// Paystack payment verification

function assertVerifiedSnapshot(verified, reference, Normalizer) {
  assert.ok(
    verified &&
      verified.status === "success" &&
      verified.domain === "test" &&
      verified.reference === reference &&
      verified.currency === "NGN" &&
      Number.isSafeInteger(verified.amount) &&
      verified.amount > 0 &&
      Number.isSafeInteger(verified.fees) &&
      verified.fees >= 0 &&
      verified.fees <= verified.amount,
    "Paystack has not confirmed an eligible successful NGN test payment."
  );

  const snapshot = {
    event: "charge.success",
    data: verified.raw,
  };

  assert.ok(
    verified.raw &&
      verified.raw.reference === reference &&
      verified.raw.domain === "test" &&
      verified.raw.status === "success" &&
      Normalizer.hasDedicatedNubanChannel(snapshot),
    "Paystack did not return the original DVA transaction evidence."
  );

  const normalized = Normalizer.normalize(
    snapshot,
    {},
    {
      currencyCountryMap: {
        NGN: "NG",
      },
    }
  );

  assert.ok(
    normalized.eventCategory === "employer_wallet_funding" &&
      normalized.providerReference === reference &&
      normalized.amount === verified.amount &&
      normalized.providerFee === verified.fees &&
      normalized.netAmount === verified.amount - verified.fees &&
      normalized.normalizedPayload.dvaFundingTransactionId === String(verified.id) &&
      normalized.normalizedPayload.dvaFundingIdentityConflicts.length === 0,
    "Provider verification response contains inconsistent funding evidence."
  );

  return normalized;
}

// Existing provider event lookup

async function findExistingEvent(ProviderEvent, reference) {
  const rows = await ProviderEvent.find({
    provider: "paystack",
    eventName: "charge.success",
    providerReference: reference,
  }).limit(2);

  assert.ok(rows.length <= 1, "Multiple charge records found; manual review required.");

  return rows[0] || null;
}

// Existing event verification

function assertMatchingEvent(event, normalized, reference, EventService) {
  assert.ok(
    event.isVerified === true &&
      event.eventCategory === "employer_wallet_funding" &&
      event.providerReference === reference &&
      event.amount === normalized.amount &&
      event.currency === normalized.currency &&
      event.countryCode === normalized.countryCode &&
      (event.providerFee == null || event.providerFee === normalized.providerFee) &&
      (event.netAmount == null || event.netAmount === normalized.netAmount),
    "Existing event conflicts with the verified payment; no changes made."
  );

  EventService.assertMatchingDVAFundingEvidence(event, {
    dvaFundingEvidence: normalized.normalizedPayload,
  });
}

// Determine whether an existing event should be skipped

function shouldSkipEvent(event) {
  const nonRetryableStatus = ["processed", "ignored", "processing"].includes(event.status);

  const terminalFailure = event.status === "failed" && !event.nextRetryAt;

  return nonRetryableStatus || terminalFailure;
}

function getDisposition(event) {
  if (event.transaction) {
    return "wallet_transaction";
  }

  if (event.financialObligation) {
    return "financial_obligation";
  }

  return "none";
}

// Duplicate financial outcome protection

async function assertNoExistingOutcome(reference, Transaction, FinancialObligation) {
  const fundingKey = "wallet_funding:paystack:reference:" + reference;

  const existingTransaction = await Transaction.exists({
    $or: [
      {
        idempotencyKey: fundingKey,
      },
      {
        provider: "paystack",
        paystackReference: reference,
      },
    ],
  });

  assert.ok(
    !existingTransaction,
    "Payment already has a ledger transaction; manual review required."
  );

  const existingObligation = await FinancialObligation.exists({
    provider: "paystack",
    type: "retired_dva_funding",
    providerReference: reference,
  });

  assert.ok(
    !existingObligation,
    "Payment already has a financial obligation; manual review required."
  );
}

// Read-only payment routing inspection

async function inspectFunding(candidate, Processor) {
  let payment = await Processor.verifyDVAFundingPayment(candidate);

  const { dva, wallet } = await Processor.resolveDVAFundingRouting(candidate, payment);

  payment = await Processor.confirmDVAFundingReceivingAccount(payment, dva);

  // Repeat routing after enrichment to detect account-number ambiguity.

  await Processor.resolveDVAFundingRouting(candidate, payment);

  await Processor.assertDVAReviewIsolation(candidate, payment, dva);

  const retired =
    ["retiring", "deactivated"].includes(dva.status) || Boolean(dva.retirementStartedAt);

  return {
    payment,
    dva,
    wallet,
    retired,
  };
}

// Record verified evidence for a missing provider event

async function recordRecoveredEvent(normalized, EventService) {
  // Persist verified Paystack API evidence.
  // Never fabricate a webhook or webhook signature.

  const result = await EventService.recordProviderEvent({
    ...normalized,

    isVerified: true,

    rawHeaders: {},

    metadata: {
      ...normalized.metadata,
      verificationSource: "paystack_transaction_verification",
      recoverySource: "test_dva_funding_cli",
    },
  });

  return result.providerEvent;
}

// Reporting utilities

function logReport(log, report) {
  log(JSON.stringify(report, null, 2));
}

function getRecordId(record, fallback) {
  if (record?._id) {
    return String(record._id);
  }

  if (fallback) {
    return String(fallback);
  }

  return null;
}

// Main recovery workflow

async function run(
  args,
  {
    mongoose,
    Paystack,
    Normalizer,
    ProviderEvent,
    Transaction,
    FinancialObligation,
    EventService,
    Processor,
    log = console.log,
  }
) {
  // 1. Validate the database and Paystack environment.

  assert.equal(mongoose.connection.name, args.database, "Wrong database; no writes attempted.");

  assert.equal(Paystack.getMode(), "test", "Recovery is restricted to Paystack test mode.");

  // 2. Obtain verified payment evidence directly from Paystack.

  const verified = await Paystack.verifyTransaction(args.reference);

  const normalized = assertVerifiedSnapshot(verified, args.reference, Normalizer);

  // 3. Check for an existing provider event or financial outcome.

  let event = await findExistingEvent(ProviderEvent, args.reference);

  if (event) {
    assertMatchingEvent(event, normalized, args.reference, EventService);

    if (shouldSkipEvent(event)) {
      logReport(log, {
        reference: args.reference,
        eventId: String(event._id),
        status: event.status,
        disposition: getDisposition(event),
        action: "No changes; use existing disposition or review/await current claim.",
      });

      return {
        event,
        skipped: true,
      };
    }
  } else {
    await assertNoExistingOutcome(args.reference, Transaction, FinancialObligation);
  }

  // 4. Verify the receiving DVA, employer and linked wallet.

  const candidate = event || {
    ...normalized,
    isVerified: true,
    _id: new mongoose.Types.ObjectId(),
  };

  const { payment, dva, wallet, retired } = await inspectFunding(candidate, Processor);

  logReport(log, {
    database: args.database,
    reference: args.reference,
    eventStatus: event?.status || "missing",
    dvaId: String(dva._id),
    employerId: String(dva.employer),
    walletId: String(wallet._id),
    amountMinor: payment.amount,
    providerFeeMinor: payment.providerFee,
    netAmountMinor: payment.netAmount,

    proposedDisposition: retired ? "historical financial obligation" : "wallet funding",
  });

  // 5. Stop here when operating in read-only check mode.

  if (!args.recover) {
    log("Read-only check. No event, balance or Paystack state changed.");

    return {
      event,
      checked: true,
    };
  }

  // 6. Record a missing event using verified provider evidence.

  if (!event) {
    event = await recordRecoveredEvent(normalized, EventService);
  }

  // 7. Process the event through Loqum's standard payment pipeline.

  const result = await Processor.processProviderEvent({
    providerEventRecordId: event._id,
  });

  // 8. Report the final processing outcome.

  logReport(log, {
    eventId: String(event._id),
    status: result.providerEvent?.status,

    processed: Boolean(result.processed || result.alreadyProcessed),

    retryNotDue: Boolean(result.retryNotDue),

    alreadyProcessing: Boolean(result.alreadyProcessing),

    errorCode: result.errorCode || null,

    transactionId: getRecordId(result.transaction, result.providerEvent?.transaction),

    financialObligationId: getRecordId(
      result.financialObligation,
      result.providerEvent?.financialObligation
    ),
  });

  return result;
}

// Standalone command-line entry point

async function main() {
  const args = parseArgs(process.argv.slice(2));

  require("dotenv").config();

  const mongoose = require("mongoose");

  // Do not create collections or indexes during recovery.

  mongoose.set("autoIndex", false);
  mongoose.set("autoCreate", false);

  const Paystack = require("../../services/paystackService");

  assert.equal(Paystack.getMode(), "test", "Recovery is restricted to Paystack test mode.");

  try {
    await mongoose.connect(process.env.MONGO_URI, {
      autoIndex: false,
      autoCreate: false,
    });

    assert.equal(mongoose.connection.name, args.database, "Wrong database; no writes attempted.");

    const result = await run(args, {
      mongoose,
      Paystack,

      Normalizer: require("../../services/paystackEventNormalizerService"),

      ProviderEvent: require("../../models/ProviderEvent"),
      Transaction: require("../../models/Transaction"),
      FinancialObligation: require("../../models/FinancialObligation"),

      EventService: require("../../services/providerEventService"),
      Processor: require("../../services/providerEventProcessorService"),
    });

    if (result.failed && !result.retryNotDue) {
      process.exitCode = 1;
    }
  } finally {
    await mongoose.disconnect();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error("DVA recovery stopped:", error.code || "", error.message);

    process.exitCode = 1;
  });
}

module.exports = {
  parseArgs,
  assertVerifiedSnapshot,
  run,
};
