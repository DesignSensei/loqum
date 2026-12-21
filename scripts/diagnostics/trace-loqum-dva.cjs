// scripts/diagnostics/trace-loqum-dva.cjs

"use strict";

/**
 * Loqum DVA Funding Diagnostics
 *
 * No arguments: List recent funding events.
 * --amount 2000: Search by amount.
 * --reference REF: Inspect a transaction.
 * --retry REF: Retry an eligible transaction.
 *
 * Restricted to Paystack test mode and loqum_demo.
 * Does not require the HTTP server or ngrok.
 */

const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { createRequire } = require("node:module");

// Configuration

const CONFIG = {
  database: "loqum_demo",
  mode: "test",
  currency: "NGN",
  staleProcessingMinutes: 30,
  limit: 20,
  connectionTimeout: 30000,
};

const startedAt = Date.now();

const projectRoot = path.resolve(__dirname, "../..");
const local = createRequire(path.join(projectRoot, "server.js"));

// Logging

function log(message, details) {
  const seconds = Math.round((Date.now() - startedAt) / 1000);
  const data = details === undefined ? "" : ` ${JSON.stringify(details)}`;

  fs.writeSync(1, `[${seconds}s] ${message}${data}\n`);
}

// Command-line arguments

function parseArguments(args) {
  if (!args.length) {
    return { action: "list" };
  }

  const [option, value] = args;

  if (option === "--help" && args.length === 1) {
    return { action: "help" };
  }

  assert.ok(
    args.length === 2 && value && !value.startsWith("--"),
    "Invalid arguments. Use --help."
  );

  switch (option) {
    case "--amount": {
      assert.match(value, /^\d+(\.\d{1,2})?$/);

      const [whole, fraction = ""] = value.split(".");
      const amount = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0"));

      assert.ok(amount > 0n && amount <= BigInt(Number.MAX_SAFE_INTEGER), "Invalid amount.");

      return {
        action: "list",
        amount: Number(amount),
      };
    }

    case "--reference":
      return { action: "inspect", reference: value };

    case "--retry":
      return { action: "retry", reference: value };

    default:
      throw new Error("Unknown command. Use --help.");
  }
}

// Help

function showHelp() {
  console.log(`
Loqum DVA Funding Diagnostics

No arguments       List recent funding events
--amount 2000      Search for a ₦2,000 transfer
--reference REF    Inspect a payment
--retry REF        Retry an eligible payment
--help             Show instructions
`);
}

// Event inspection

async function listEvents(db, amount) {
  const query = {
    provider: "paystack",
    eventName: "charge.success",
    eventCategory: "employer_wallet_funding",
    currency: CONFIG.currency,
    "normalizedPayload.domain": CONFIG.mode,
  };

  if (amount !== undefined) {
    query.amount = amount;
  }

  const events = await db
    .collection("providerevents")
    .find(query)
    .sort({ createdAt: -1, _id: -1 })
    .limit(CONFIG.limit)
    .toArray();

  for (const event of events) {
    log("Funding event", {
      reference: event.providerReference,
      amountNGN: event.amount / 100,
      status: event.status,
      verified: event.isVerified,
      nextRetryAt: event.nextRetryAt,
    });
  }

  log("Inspection completed.", {
    found: events.length,
  });
}

async function inspectPayment(db, mongoose, reference) {
  const events = await db
    .collection("providerevents")
    .find({
      provider: "paystack",
      eventName: "charge.success",
      providerReference: reference,
    })
    .limit(2)
    .toArray();

  assert.ok(events.length === 1, "Expected exactly one matching provider event.");

  const event = events[0];

  const transactions = await db
    .collection("transactions")
    .find({
      $or: [
        { paystackReference: reference },
        {
          idempotencyKey: `wallet_funding:paystack:reference:${reference}`,
        },
      ],
    })
    .limit(2)
    .toArray();

  const obligation = await db.collection("financialobligations").findOne({
    provider: "paystack",
    providerReference: reference,
  });

  const isObjectId = (value) => /^[a-f0-9]{24}$/i.test(String(value || ""));

  let wallet = null;

  if (isObjectId(event.wallet) && isObjectId(event.employer)) {
    wallet = await db.collection("wallets").findOne({
      _id: new mongoose.Types.ObjectId(String(event.wallet)),
      employer: new mongoose.Types.ObjectId(String(event.employer)),
    });
  }

  const hasFinancialOutcome = Boolean(
    transactions.length || obligation || event.transaction || event.financialObligation
  );

  log("Payment details", {
    reference,
    amountNGN: event.amount / 100,
    status: event.status,
    verified: event.isVerified,
    mode: event.normalizedPayload?.domain,
    transactions: transactions.length,
    obligation: Boolean(obligation),
    walletBalanceNGN: wallet ? wallet.availableBalance / 100 : null,
    hasFinancialOutcome,
  });

  return {
    event,
    wallet,
    hasFinancialOutcome,
  };
}

// Retry eligibility

function isEligibleForRetry(event) {
  if (event.status === "failed" && event.nextRetryAt) {
    return +new Date(event.nextRetryAt) <= Date.now();
  }

  if (event.status === "processing") {
    const started = event.lastProcessingStartedAt || event.processingStartedAt;

    if (!started) return false;

    const elapsed = Date.now() - +new Date(started);

    return elapsed >= CONFIG.staleProcessingMinutes * 60000;
  }

  return false;
}

// Retry safeguards

function validatePayment(payment, reference) {
  const { event, wallet } = payment;

  const isObjectId = (value) => /^[a-f0-9]{24}$/i.test(String(value || ""));

  assert.ok(
    event.providerReference === reference &&
      event.isVerified === true &&
      event.eventCategory === "employer_wallet_funding" &&
      event.currency === CONFIG.currency &&
      Number.isSafeInteger(event.amount) &&
      event.amount > 0 &&
      event.normalizedPayload?.domain === CONFIG.mode &&
      /^[1-9]\d*$/.test(String(event.normalizedPayload?.dvaFundingTransactionId || "")) &&
      isObjectId(event.wallet) &&
      isObjectId(event.employer) &&
      isObjectId(event.dva),
    "Payment verification or ownership information is invalid."
  );

  assert.ok(
    wallet && wallet.status === "active" && wallet.currency === CONFIG.currency,
    "Active employer NGN wallet not found."
  );
}

function identityOf(event) {
  return [
    event._id,
    event.providerReference,
    event.amount,
    event.wallet,
    event.employer,
    event.dva,
    event.normalizedPayload?.dvaFundingTransactionId,
  ]
    .map(String)
    .join("|");
}

// Payment recovery

async function retryPayment(db, mongoose, reference) {
  const payment = await inspectPayment(db, mongoose, reference);

  validatePayment(payment, reference);

  if (payment.hasFinancialOutcome) {
    log("Skipped: Existing financial transaction or obligation found.");
    return;
  }

  if (!isEligibleForRetry(payment.event)) {
    log("Skipped: Event is not eligible for retry.");
    return;
  }

  const events = local("./services/providerEventService");
  const processor = local("./services/providerEventProcessorService");
  const obligationModel = local("./models/FinancialObligation");

  assert.equal(
    obligationModel.collection.name,
    "financialobligations",
    "Unexpected financial obligation collection."
  );

  assert.equal(
    typeof processor.confirmDVAFundingReceivingAccount,
    "function",
    "Required DVA routing patch is missing."
  );

  // Recheck in case a background worker has processed the payment.

  const current = await inspectPayment(db, mongoose, reference);

  assert.equal(identityOf(current.event), identityOf(payment.event), "Payment identity changed.");

  validatePayment(current, reference);

  if (current.hasFinancialOutcome || !isEligibleForRetry(current.event)) {
    log("Skipped: Event eligibility changed.");
    return;
  }

  const providerEventRecordId = current.event._id;

  if (current.event.status === "processing") {
    log("Recovering stale processing event.");

    const recovery = await events.recoverStaleProcessingProviderEvent({
      providerEventRecordId,
      staleProcessingMinutes: CONFIG.staleProcessingMinutes,
    });

    if (!recovery?.recovered) {
      log("Skipped: Processing claim is still active or has changed.");
      return;
    }

    const recovered = await inspectPayment(db, mongoose, reference);

    assert.equal(
      identityOf(recovered.event),
      identityOf(current.event),
      "Recovered event identity changed."
    );

    validatePayment(recovered, reference);

    if (recovered.hasFinancialOutcome || recovered.event.status === "processed") {
      log("Skipped: Financial outcome already exists.");
      return;
    }
  }

  // Use Loqum's existing verified and idempotent payment pipeline.

  log("Processing payment.");

  const result = await processor.processProviderEvent({
    providerEventRecordId,
  });

  log("Processing result", {
    status: result?.providerEvent?.status,
    processed: result?.processed,
    skipped: result?.skipped,
    failed: result?.failed,
    errorCode: result?.errorCode,
  });

  const after = await inspectPayment(db, mongoose, reference);

  if (result?.failed || after.event.status === "failed") {
    process.exitCode = 1;
  }
}

// Application entry point

async function run() {
  const options = parseArguments(process.argv.slice(2));

  if (options.action === "help") {
    showHelp();
    return;
  }

  local("dotenv").config({
    path: path.join(projectRoot, ".env"),
    quiet: true,
  });

  const mongoose = local("mongoose");
  const paystack = local("./services/paystackService");

  assert.equal(paystack.getMode(), CONFIG.mode, "Only Paystack test mode is allowed.");

  assert.ok(process.env.MONGO_URI, "MONGO_URI is missing.");

  mongoose.set("autoIndex", false);
  mongoose.set("autoCreate", false);

  try {
    log(`Connecting to ${CONFIG.database}`);

    await mongoose.connect(process.env.MONGO_URI, {
      autoIndex: false,
      autoCreate: false,
      serverSelectionTimeoutMS: CONFIG.connectionTimeout,
    });

    const db = mongoose.connection.db;

    assert.equal(db.databaseName, CONFIG.database, "Unexpected database.");

    log("Database connected.");

    switch (options.action) {
      case "list":
        await listEvents(db, options.amount);
        break;

      case "inspect":
        await inspectPayment(db, mongoose, options.reference);
        break;

      case "retry":
        await retryPayment(db, mongoose, options.reference);
        break;
    }

    log("Operation completed.");
  } finally {
    await mongoose.disconnect();
    log("Database disconnected.");
  }
}

if (require.main === module) {
  run().catch((error) => {
    log("ERROR", {
      name: error.name,
      code: error.code,
      message:
        error.name === "AssertionError"
          ? error.message
          : "Operation failed. Review the previous log entries.",
    });

    process.exitCode = 1;
  });
}
