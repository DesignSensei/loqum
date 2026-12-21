// jobs/jobPublicationExpiryScheduler.js

const JobPublicationService = require("../services/jobPublicationService");
const logger = require("../utils/logger");
const databaseAvailability = require("./databaseAvailability");

class JobPublicationExpiryScheduler {
  static intervalHandle = null;
  static isRunning = false;

  static async runOnce({ limit = 100 } = {}) {
    if (!databaseAvailability.canRun()) {
      return { skipped: true, reason: "database_unavailable" };
    }

    if (this.isRunning) {
      return { skipped: true };
    }

    this.isRunning = true;

    try {
      const result =
        await JobPublicationService.expireDuePublications({
          currentTime: new Date(),
          limit,
        });

      logger.info("Job publication expiry pass completed.", {
        checked: result.checked,
        expired: result.expired,
        failed: result.failed,
      });

      return result;
    } catch (error) {
      logger.error("Job publication expiry pass failed.", {
        name: error?.name || "Error",
        code: error?.code || null,
      });

      return { failed: true };
    } finally {
      this.isRunning = false;
    }
  }

  static start({
    intervalMinutes = 5,
    limit = 100,
    runImmediately = false,
  } = {}) {
    if (this.intervalHandle) {
      return this.intervalHandle;
    }

    if (
      !Number.isInteger(intervalMinutes) ||
      intervalMinutes < 1 ||
      intervalMinutes > 1440
    ) {
      throw new Error("Invalid publication expiry interval.");
    }

    if (
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 1000
    ) {
      throw new Error("Invalid publication expiry limit.");
    }

    if (typeof runImmediately !== "boolean") {
      throw new Error("Invalid immediate execution option.");
    }

    this.intervalHandle = setInterval(() => {
      void this.runOnce({ limit });
    }, intervalMinutes * 60 * 1000);

    if (runImmediately) {
      void this.runOnce({ limit });
    }

    return this.intervalHandle;
  }

  static stop() {
    if (!this.intervalHandle) return;

    clearInterval(this.intervalHandle);

    this.intervalHandle = null;
  }
}

module.exports = JobPublicationExpiryScheduler;
