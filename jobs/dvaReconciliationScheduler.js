// jobs/dvaReconciliationScheduler.js

const DVAService = require("../services/dvaService");
const logger = require("../utils/logger");
const databaseAvailability = require("./databaseAvailability");

/**
 * Periodic recovery of already-dispatched, pending DVA assignments.
 */

class DVAReconciliationScheduler {
  static intervalHandle = null;

  static isRunning = false;

  static async runOnce({ limit = 20 } = {}) {
    if (!databaseAvailability.canRun()) {
      return { skipped: true, reason: "database_unavailable" };
    }

    if (this.isRunning) {
      return { skipped: true };
    }

    this.isRunning = true;

    try {
      const result = await DVAService.reconcileDueEmployerDVAs({
        limit,
      });

      logger.info("DVA reconciliation scheduler run completed.", result);

      return result;
    } catch (error) {
      const errorCode = error.code || "DVA_RECONCILIATION_SCHEDULER_FAILED";

      logger.error("DVA reconciliation scheduler run failed.", {
        code: errorCode,
      });

      return {
        failed: true,
        errorCode,
      };
    } finally {
      this.isRunning = false;
    }
  }

  static start({ intervalMinutes = 2, limit = 20, runImmediately = true } = {}) {
    if (this.intervalHandle) {
      return this.intervalHandle;
    }

    if (!Number.isSafeInteger(intervalMinutes) || intervalMinutes < 1 || intervalMinutes > 60) {
      throw new Error("DVA reconciliation interval must be between 1 and 60 minutes.");
    }

    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
      throw new Error("DVA reconciliation limit must be between 1 and 100.");
    }

    if (typeof runImmediately !== "boolean") {
      throw new Error("DVA reconciliation runImmediately must be a boolean.");
    }

    this.intervalHandle = setInterval(
      () => {
        void this.runOnce({ limit });
      },
      intervalMinutes * 60 * 1000
    );

    logger.info("DVA reconciliation scheduler started.", {
      intervalMinutes,
      limit,
      runImmediately,
    });

    if (runImmediately) {
      void this.runOnce({ limit });
    }

    return this.intervalHandle;
  }

  static stop() {
    if (!this.intervalHandle) return;

    clearInterval(this.intervalHandle);

    this.intervalHandle = null;

    // An in-flight run retains its overlap guard until completion.
    logger.info("DVA reconciliation scheduler stopped.");
  }
}

module.exports = DVAReconciliationScheduler;
