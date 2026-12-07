// services/platformSettingsService.js

const PlatformSettings = require("../models/PlatformSettings");
const { FINANCIAL_RATE_SCALE, DEFAULT_ADVANCE_BOOKING_DAYS, MAX_GENERATION_LOOKAHEAD_DAYS } = require("../constants/shiftPosting");

const money = require("../utils/money");
const logger = require("../utils/logger");

const JOB_PUBLICATION_MODES = Object.freeze(["free", "paid", "subscription", "hybrid"]);

const FREE_JOB_POSTS_PER_MONTH = 1;
const FREE_JOB_POST_ROLLOVER_ENABLED = false;

class PlatformSettingsService {
  /* ─────────────────────────────── ERRORS ─────────────────────────────── */

  static createSettingsError({ message, code, statusCode = 500 }) {
    const error = new Error(message);

    error.name = "PlatformSettingsError";
    error.code = code;
    error.statusCode = statusCode;

    return error;
  }

  /* ─────────────────────────────── BASIC VALIDATION ─────────────────────────────── */

  static normalizeCountryCode(countryCode) {
    if (countryCode === null || countryCode === undefined || countryCode === "") {
      return null;
    }

    if (typeof countryCode !== "string") {
      throw this.createSettingsError({
        message: "A valid two-letter country code is required.",
        code: "INVALID_COUNTRY_CODE",
        statusCode: 400,
      });
    }

    const normalizedCountryCode = countryCode.trim().toUpperCase();

    if (!/^[A-Z]{2}$/.test(normalizedCountryCode)) {
      throw this.createSettingsError({
        message: "A valid two-letter country code is required.",
        code: "INVALID_COUNTRY_CODE",
        statusCode: 400,
      });
    }

    return normalizedCountryCode;
  }

  static assertCurrency(currency) {
    const normalizedCurrency = String(currency || "")
      .trim()
      .toUpperCase();

    if (!/^[A-Z]{3}$/.test(normalizedCurrency)) {
      throw this.createSettingsError({
        message: "The configured currency is invalid.",
        code: "INVALID_CURRENCY",
      });
    }

    return normalizedCurrency;
  }

  static assertRate(value, fieldName) {
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) {
      throw this.createSettingsError({
        message: `${fieldName} must be a number between 0 and 1.`,
        code: "INVALID_RATE_SETTING",
      });
    }

    try {
      money.scaleRate({
        rate: value,
        rateScale: FINANCIAL_RATE_SCALE,
        fieldName,
      });
    } catch (error) {
      throw this.createSettingsError({
        message: `${fieldName} must use the supported financial rate precision.`,
        code: "INVALID_RATE_SETTING",
      });
    }

    return value;
  }

  static assertPlatformFeeRate(platformFeeRate) {
    if (
      typeof platformFeeRate !== "number" ||
      !Number.isFinite(platformFeeRate) ||
      platformFeeRate < 0 ||
      platformFeeRate > 1
    ) {
      throw this.createSettingsError({
        message: "The configured platform fee rate is invalid.",
        code: "INVALID_PLATFORM_FEE_RATE",
      });
    }

    try {
      money.scaleRate({
        rate: platformFeeRate,
        rateScale: FINANCIAL_RATE_SCALE,
        fieldName: "platformFeeRate",
      });
    } catch (error) {
      throw this.createSettingsError({
        message: "The configured platform fee rate uses unsupported financial precision.",
        code: "INVALID_PLATFORM_FEE_RATE",
      });
    }

    return platformFeeRate;
  }

  static assertPositiveMinorUnitAmount(amount, fieldName) {
    if (!Number.isSafeInteger(amount) || amount <= 0) {
      throw this.createSettingsError({
        message: `${fieldName} must be a positive whole number in minor units.`,
        code: "INVALID_FINANCIAL_SETTING",
      });
    }

    return amount;
  }

  static assertNonNegativeInteger(value, fieldName) {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw this.createSettingsError({
        message: `${fieldName} must be a non-negative whole number.`,
        code: "INVALID_PLATFORM_SETTING",
      });
    }

    return value;
  }

  static assertPositiveInteger(value, fieldName) {
    if (!Number.isSafeInteger(value) || value <= 0) {
      throw this.createSettingsError({
        message: `${fieldName} must be a positive whole number.`,
        code: "INVALID_PLATFORM_SETTING",
      });
    }

    return value;
  }

  static assertBoolean(value, fieldName) {
    if (typeof value !== "boolean") {
      throw this.createSettingsError({
        message: `${fieldName} must be a boolean.`,
        code: "INVALID_PLATFORM_SETTING",
      });
    }

    return value;
  }

  static assertJobPublicationMode(value) {
    const publicationMode = String(value || "")
      .trim()
      .toLowerCase();

    if (!JOB_PUBLICATION_MODES.includes(publicationMode)) {
      throw this.createSettingsError({
        message: "The configured Job publication mode is invalid.",
        code: "INVALID_JOB_PUBLICATION_MODE",
      });
    }

    return publicationMode;
  }

  /* ─────────────────────────────── ACTIVE SETTINGS ─────────────────────────────── */

  static async getActiveSettings() {
    const settings = await PlatformSettings.findOne({
      key: "global",
      isActive: true,
    }).lean();

    if (!settings) {
      throw this.createSettingsError({
        message: "Active global platform settings have not been configured.",
        code: "PLATFORM_SETTINGS_NOT_FOUND",
      });
    }

    return settings;
  }

  /* ─────────────────────────────── COUNTRY SETTINGS ─────────────────────────────── */

  static resolveCountrySettings(settings, requestedCountryCode) {
    const defaultCountryCode = this.normalizeCountryCode(settings.defaultCountryCode);

    if (!defaultCountryCode) {
      throw this.createSettingsError({
        message: "The default platform country has not been configured.",
        code: "DEFAULT_COUNTRY_NOT_CONFIGURED",
      });
    }

    const countryCode = this.normalizeCountryCode(requestedCountryCode) || defaultCountryCode;

    const activeCountryCodes = Array.isArray(settings.activeCountryCodes)
      ? settings.activeCountryCodes
          .map((code) =>
            String(code || "")
              .trim()
              .toUpperCase()
          )
          .filter(Boolean)
      : [];

    if (!activeCountryCodes.includes(countryCode)) {
      throw this.createSettingsError({
        message: `Loqum is not currently active in ${countryCode}.`,
        code: "COUNTRY_NOT_ACTIVE",
        statusCode: 400,
      });
    }

    const countrySettings = Array.isArray(settings.countrySettings) ? settings.countrySettings : [];

    const matchingCountrySetting = countrySettings.find(
      (countrySetting) =>
        String(countrySetting.countryCode || "")
          .trim()
          .toUpperCase() === countryCode && countrySetting.isActive === true
    );

    if (matchingCountrySetting) {
      return {
        countryCode,

        currency: this.assertCurrency(matchingCountrySetting.currency),

        platformFeeRate: this.assertPlatformFeeRate(matchingCountrySetting.platformFeeRate),

        maximumEmployerWalletExternalTopupBalance: this.assertPositiveMinorUnitAmount(
          matchingCountrySetting.maximumEmployerWalletExternalTopupBalance,
          "maximumEmployerWalletExternalTopupBalance"
        ),

        minimumEmployerWithdrawalAmount: this.assertPositiveMinorUnitAmount(
          matchingCountrySetting.minimumEmployerWithdrawalAmount,
          "minimumEmployerWithdrawalAmount"
        ),

        minimumProfessionalWithdrawalAmount: this.assertPositiveMinorUnitAmount(
          matchingCountrySetting.minimumProfessionalWithdrawalAmount,
          "minimumProfessionalWithdrawalAmount"
        ),
      };
    }

    throw this.createSettingsError({
      message: "Active country settings have not been configured for " + countryCode + ".",
      code: "COUNTRY_SETTINGS_NOT_FOUND",
    });
  }

  /* ─────────────────────────────── ATTENDANCE SETTINGS ─────────────────────────────── */

  static buildAttendanceSettings(settings) {
    const overtimeResponseHours = settings.overtimeResponseHours ?? 24;

    const checkInWindowBeforeMinutes = settings.checkInWindowBeforeMinutes ?? 30;

    const noShowGraceMinutes = settings.noShowGraceMinutes ?? 30;

    const unfilledFinalizationGraceMinutes = settings.unfilledFinalizationGraceMinutes ?? 15;

    const defaultGeofenceRadiusMeters = settings.defaultGeofenceRadiusMeters ?? 100;

    const minimumGeofenceRadiusMeters = settings.minimumGeofenceRadiusMeters ?? 20;

    const maximumGeofenceRadiusMeters = settings.maximumGeofenceRadiusMeters ?? 1000;

    const maximumLocationAccuracyMeters = settings.maximumLocationAccuracyMeters ?? 100;

    const attendanceSettings = {
      overtimeResponseHours: this.assertPositiveInteger(
        overtimeResponseHours,
        "overtimeResponseHours"
      ),

      checkInWindowBeforeMinutes: this.assertNonNegativeInteger(
        checkInWindowBeforeMinutes,
        "checkInWindowBeforeMinutes"
      ),

      noShowGraceMinutes: this.assertNonNegativeInteger(noShowGraceMinutes, "noShowGraceMinutes"),

      /*
       * ShiftOccurrence requires unfilledFinalizationAt to be strictly later
       * than fillCutoffAt, so zero is not a valid runtime configuration.
       */
      unfilledFinalizationGraceMinutes: this.assertPositiveInteger(
        unfilledFinalizationGraceMinutes,
        "unfilledFinalizationGraceMinutes"
      ),

      defaultGeofenceRadiusMeters: this.assertPositiveInteger(
        defaultGeofenceRadiusMeters,
        "defaultGeofenceRadiusMeters"
      ),

      minimumGeofenceRadiusMeters: this.assertPositiveInteger(
        minimumGeofenceRadiusMeters,
        "minimumGeofenceRadiusMeters"
      ),

      maximumGeofenceRadiusMeters: this.assertPositiveInteger(
        maximumGeofenceRadiusMeters,
        "maximumGeofenceRadiusMeters"
      ),

      maximumLocationAccuracyMeters: this.assertNonNegativeInteger(
        maximumLocationAccuracyMeters,
        "maximumLocationAccuracyMeters"
      ),
    };

    if (
      attendanceSettings.minimumGeofenceRadiusMeters >
      attendanceSettings.maximumGeofenceRadiusMeters
    ) {
      throw this.createSettingsError({
        message: "The minimum geofence radius cannot exceed the maximum geofence radius.",
        code: "INVALID_GEOFENCE_CONFIGURATION",
      });
    }

    if (
      attendanceSettings.defaultGeofenceRadiusMeters <
        attendanceSettings.minimumGeofenceRadiusMeters ||
      attendanceSettings.defaultGeofenceRadiusMeters >
        attendanceSettings.maximumGeofenceRadiusMeters
    ) {
      throw this.createSettingsError({
        message:
          "The default geofence radius must be within the configured minimum and maximum radii.",
        code: "INVALID_GEOFENCE_CONFIGURATION",
      });
    }

    return attendanceSettings;
  }

  /* ─────────────────────────────── CANCELLATION POLICY ─────────────────────────────── */

  static buildShiftCancellationPolicy(settings) {
    const configuredPolicy =
      settings.shiftCancellationPolicy && typeof settings.shiftCancellationPolicy === "object"
        ? settings.shiftCancellationPolicy
        : {};

    const lateCancellationWindowMinutes = configuredPolicy.lateCancellationWindowMinutes ?? 30;

    const lateCancellationProfessionalPayRate =
      configuredPolicy.lateCancellationProfessionalPayRate ?? 0.25;

    const activeWorkCancellationMinimumPayRate =
      configuredPolicy.activeWorkCancellationMinimumPayRate ?? 0.25;

    return {
      lateCancellationWindowMinutes: this.assertNonNegativeInteger(
        lateCancellationWindowMinutes,
        "lateCancellationWindowMinutes"
      ),

      lateCancellationProfessionalPayRate: this.assertRate(
        lateCancellationProfessionalPayRate,
        "lateCancellationProfessionalPayRate"
      ),

      activeWorkCancellationMinimumPayRate: this.assertRate(
        activeWorkCancellationMinimumPayRate,
        "activeWorkCancellationMinimumPayRate"
      ),
    };
  }

  /* ─────────────────────────────── JOB BOARD POLICY ─────────────────────────────── */

  static buildJobBoardPolicy(settings) {
    const configuredPolicy =
      settings.jobBoardPolicy && typeof settings.jobBoardPolicy === "object"
        ? settings.jobBoardPolicy
        : {};

    const isEnabled = configuredPolicy.isEnabled ?? true;

    const publicationEnabled = configuredPolicy.publicationEnabled ?? true;

    const publicationMode = configuredPolicy.publicationMode ?? "hybrid";

    if (
      configuredPolicy.freeJobPostsPerMonth !== undefined &&
      configuredPolicy.freeJobPostsPerMonth !== FREE_JOB_POSTS_PER_MONTH
    ) {
      throw this.createSettingsError({
        message:
          "The free Job publication allowance must be exactly one publication per UTC calendar month.",
        code: "INVALID_FREE_JOB_POSTING_ALLOWANCE",
      });
    }

    if (
      configuredPolicy.freeJobPostRolloverEnabled !== undefined &&
      configuredPolicy.freeJobPostRolloverEnabled !== FREE_JOB_POST_ROLLOVER_ENABLED
    ) {
      throw this.createSettingsError({
        message: "Free Job publication rollover must remain disabled.",
        code: "FREE_JOB_POSTING_ROLLOVER_NOT_SUPPORTED",
      });
    }

    return {
      isEnabled: this.assertBoolean(isEnabled, "jobBoardPolicy.isEnabled"),

      publicationEnabled: this.assertBoolean(
        publicationEnabled,
        "jobBoardPolicy.publicationEnabled"
      ),

      publicationMode: this.assertJobPublicationMode(publicationMode),

      freeJobPostsPerMonth: FREE_JOB_POSTS_PER_MONTH,

      freeJobPostRolloverEnabled: FREE_JOB_POST_ROLLOVER_ENABLED,
    };
  }

  /* ─────────────────────────────── PUBLIC GETTERS ─────────────────────────────── */

  static async getCountrySettings(countryCode) {
    const settings = await this.getActiveSettings();

    return this.resolveCountrySettings(settings, countryCode);
  }

  static async getShiftPricingSettings(countryCode) {
    const countrySettings = await this.getCountrySettings(countryCode);

    return {
      countryCode: countrySettings.countryCode,

      currency: countrySettings.currency,

      platformFeeRate: countrySettings.platformFeeRate,
    };
  }

  static async getAttendanceSettings() {
    const settings = await this.getActiveSettings();

    return this.buildAttendanceSettings(settings);
  }

  static async getShiftCancellationPolicy() {
    const settings = await this.getActiveSettings();

    return this.buildShiftCancellationPolicy(settings);
  }

  static async getJobBoardPolicy() {
    const settings = await this.getActiveSettings();

    return this.buildJobBoardPolicy(settings);
  }

  static buildShiftBookingPolicy(settings) {
    const days = settings.maxAdvanceBookingDays === undefined
      ? DEFAULT_ADVANCE_BOOKING_DAYS
      : settings.maxAdvanceBookingDays;

    this.assertPositiveInteger(days, "maxAdvanceBookingDays");

    if (days > MAX_GENERATION_LOOKAHEAD_DAYS) {
      throw this.createSettingsError({
        message: "The advance booking horizon exceeds the schedule generation limit.",
        code: "INVALID_SHIFT_BOOKING_POLICY",
      });
    }

    return { maxAdvanceBookingDays: days };
  }

  static async getShiftPostingSettings(countryCode) {
    const settings = await this.getActiveSettings();

    const countrySettings = this.resolveCountrySettings(settings, countryCode);

    const shiftPostingSettings = {
      pricing: {
        countryCode: countrySettings.countryCode,

        currency: countrySettings.currency,

        platformFeeRate: countrySettings.platformFeeRate,
      },

      bookingPolicy: this.buildShiftBookingPolicy(settings),

      attendance: this.buildAttendanceSettings(settings),

      cancellationPolicy: this.buildShiftCancellationPolicy(settings),
    };

    logger.info(`Shift posting settings resolved for country: ${countrySettings.countryCode}`);

    return shiftPostingSettings;
  }
}

module.exports = PlatformSettingsService;
