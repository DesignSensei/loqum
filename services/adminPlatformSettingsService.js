// services/adminPlatformSettingsService.js

const mongoose = require("mongoose");

const PlatformSettings = require("../models/PlatformSettings");
const User = require("../models/User");

const {
  getCountryByCode,
  isOperationalCountry,
} = require("../config/countries");

function requestError(
  message,
  statusCode = 400,
  code = "PLATFORM_SETTINGS_REQUEST_INVALID"
) {
  const error = new Error(message);

  error.name = "AdminPlatformSettingsError";
  error.statusCode = statusCode;
  error.code = code;

  return error;
}

function assertNumericInput(value, fieldName, decimal = false) {
  if (typeof value === "number" && Number.isFinite(value)) {
    return;
  }

  const pattern = decimal
    ? /^(?:[0-9]+(?:\.[0-9]+)?|\.[0-9]+)$/
    : /^[0-9]+$/;

  if (
    typeof value !== "string" ||
    value.length > 32 ||
    !pattern.test(value.trim())
  ) {
    throw requestError(fieldName + " must be a valid number.");
  }
}

const { FINANCIAL_RATE_SCALE, MAX_SHIFT_OCCURRENCES } = require("../constants/shiftPosting");

const money = require("../utils/money");

const FACILITY_TYPES = Object.freeze(["pharmacy", "clinic", "hospital", "laboratory"]);

const JOB_PUBLICATION_MODES = Object.freeze(["free", "paid", "subscription", "hybrid"]);

class AdminPlatformSettingsService {
  /* ------------------------------- GENERIC HELPERS ------------------------------- */

  static isProvided(value) {
    return value !== undefined;
  }

  static assertAtLeastOneProvided(entries, message) {
    if (!entries.some((value) => AdminPlatformSettingsService.isProvided(value))) {
      throw requestError(message);
    }
  }

  static normalizeCountryCode(countryCode) {
    if (typeof countryCode !== "string") {
      throw requestError("A valid two-letter country code is required.");
    }

    const normalizedCountryCode = countryCode.trim().toUpperCase();

    if (!/^[A-Z]{2}$/.test(normalizedCountryCode)) {
      throw requestError("A valid two-letter country code is required.");
    }

    return normalizedCountryCode;
  }

  static normalizeCurrency(currency) {
    if (typeof currency !== "string") {
      throw requestError("A valid three-letter currency code is required.");
    }

    const normalizedCurrency = currency.trim().toUpperCase();

    if (!/^[A-Z]{3}$/.test(normalizedCurrency)) {
      throw requestError("A valid three-letter currency code is required.");
    }

    return normalizedCurrency;
  }

  static normalizeFinancialRate(value, fieldName) {
    if (value === null || value === undefined || value === "") {
      throw requestError(`${fieldName} is required.`);
    }

    assertNumericInput(value, fieldName, true);

    const normalizedRate = Number(value);

    if (!Number.isFinite(normalizedRate) || normalizedRate < 0 || normalizedRate > 1) {
      throw requestError(`${fieldName} must be a number between 0 and 1.`);
    }

    try {
      money.scaleRate({
        rate: normalizedRate,
        rateScale: FINANCIAL_RATE_SCALE,
        fieldName,
      });
    } catch (error) {
      throw requestError(`${fieldName} must use the supported financial rate precision.`);
    }

    return normalizedRate;
  }

  static normalizePlatformFeeRate(platformFeeRate) {
    return AdminPlatformSettingsService.normalizeFinancialRate(
      platformFeeRate,
      "Platform fee rate"
    );
  }

  static normalizePositiveMinorUnitAmount(value, fieldName) {
    assertNumericInput(value, fieldName);

    try {
      return money.normalizePositiveMinorUnitAmount(value, fieldName);
    } catch (error) {
      throw requestError(`${fieldName} must be a positive whole number in minor units.`);
    }
  }

  static normalizeNonNegativeInteger(value, fieldName) {
    assertNumericInput(value, fieldName);

    const normalizedValue = Number(value);

    if (!Number.isSafeInteger(normalizedValue) || normalizedValue < 0) {
      throw requestError(`${fieldName} must be a non-negative whole number.`);
    }

    return normalizedValue;
  }

  static normalizePositiveInteger(value, fieldName, { maximum = null } = {}) {
    assertNumericInput(value, fieldName);

    const normalizedValue = Number(value);

    if (!Number.isSafeInteger(normalizedValue) || normalizedValue <= 0) {
      throw requestError(`${fieldName} must be a positive whole number.`);
    }

    if (maximum !== null && normalizedValue > maximum) {
      throw requestError(`${fieldName} cannot exceed ${maximum}.`);
    }

    return normalizedValue;
  }

  static normalizeBoolean(value, fieldName) {
    if (typeof value !== "boolean") {
      throw requestError(`${fieldName} must be true or false.`);
    }

    return value;
  }

  static normalizeJobPublicationMode(value) {
    const normalizedMode = String(value || "")
      .trim()
      .toLowerCase();

    if (!JOB_PUBLICATION_MODES.includes(normalizedMode)) {
      throw requestError(`Job publication mode must be one of: ${JOB_PUBLICATION_MODES.join(", ")}.`);
    }

    return normalizedMode;
  }

  static normalizeTimeZone(value, fieldName) {
    const normalizedTimeZone = String(value || "").trim();

    if (!normalizedTimeZone) {
      throw requestError(`${fieldName} is required.`);
    }

    try {
      new Intl.DateTimeFormat("en-US", {
        timeZone: normalizedTimeZone,
      }).format();
    } catch (error) {
      throw requestError(`${fieldName} must be a valid IANA time zone.`);
    }

    return normalizedTimeZone;
  }

  static normalizeUpdatedBy(updatedBy) {
    if (!updatedBy || !mongoose.Types.ObjectId.isValid(updatedBy)) {
      throw requestError(
        "A valid administrator identity is required.",
        401,
        "ADMIN_USER_CONTEXT_REQUIRED"
      );
    }

    return new mongoose.Types.ObjectId(String(updatedBy));
  }

  static normalizeFacilityType(facilityType) {
    const normalizedFacilityType = String(facilityType || "")
      .trim()
      .toLowerCase();

    if (!FACILITY_TYPES.includes(normalizedFacilityType)) {
      throw requestError("A valid facility type is required.");
    }

    return normalizedFacilityType;
  }

  /* ------------------------------- SETTINGS / COUNTRY LOOKUP ------------------------------- */

  static async getActivePlatformSettings({ session = null } = {}) {
    const query = PlatformSettings.findOne({
      key: "global",
      isActive: true,
    });

    if (session) {
      query.session(session);
    }

    const settings = await query;

    if (!settings) {
      throw requestError(
        "Active platform settings are unavailable.",
        503,
        "PLATFORM_SETTINGS_UNAVAILABLE"
      );
    }

    return settings;
  }

  static findCountrySetting(settings, countryCode) {
    const normalizedCountryCode = AdminPlatformSettingsService.normalizeCountryCode(countryCode);

    const countrySetting = settings.countrySettings.find(
      (setting) => setting.countryCode === normalizedCountryCode
    );

    if (!countrySetting) {
      throw requestError(`No country setting exists for ${normalizedCountryCode}.`);
    }

    return countrySetting;
  }

  static synchronizeActiveCountryRegistries(settings) {
    const activeCountrySettings = settings.countrySettings.filter(
      (countrySetting) => countrySetting.isActive === true
    );

    if (activeCountrySettings.length === 0) {
      throw requestError("At least one country setting must remain active.");
    }

    settings.activeCountryCodes = [
      ...new Set(activeCountrySettings.map((countrySetting) => countrySetting.countryCode)),
    ];

    settings.supportedCurrencies = [
      ...new Set([
        ...(settings.supportedCurrencies || []),
        ...activeCountrySettings.map((countrySetting) => countrySetting.currency),
      ]),
    ];
  }

  static async saveSettings(
    settings,
    updatedBy,
    session,
    expectedVersion = undefined
  ) {
    const adminId =
      AdminPlatformSettingsService.normalizeUpdatedBy(updatedBy);

    const adminQuery = User.findOne({
      _id: adminId,
      role: "admin",
      accountStatus: "active",
      isVerified: true,
    }).select("_id");

    if (session) adminQuery.session(session);

    const admin = await adminQuery;

    if (!admin) {
      throw requestError(
        "An active verified administrator is required.",
        403,
        "ADMIN_SETTINGS_ACCESS_DENIED"
      );
    }

    if (
      expectedVersion !== undefined &&
      (
        !Number.isSafeInteger(expectedVersion) ||
        expectedVersion < 0 ||
        settings.__v !== expectedVersion
      )
    ) {
      throw requestError(
        "The platform settings changed. Refresh before saving.",
        409,
        "PLATFORM_SETTINGS_STALE"
      );
    }

    settings.updatedBy = adminId;

    await settings.save({ session });

    return settings;
  }

  /* ------------------------------- PROTECTED SHIFT LIMITS ------------------------------- */

  static normalizeProtectedShiftFacilityPolicy(policyInput, facilityType) {
    if (!policyInput || typeof policyInput !== "object" || Array.isArray(policyInput)) {
      throw requestError(`Complete Protected Shift limits are required for ${facilityType}.`);
    }

    const policy = {
      maxOccurrencesPerParentShift: AdminPlatformSettingsService.normalizePositiveInteger(
        policyInput.maxOccurrencesPerParentShift,
        `${facilityType}.maxOccurrencesPerParentShift`,
        {
          maximum: MAX_SHIFT_OCCURRENCES,
        }
      ),

      maxOpenFundedUnassignedParentsPerBranch:
        AdminPlatformSettingsService.normalizePositiveInteger(
          policyInput.maxOpenFundedUnassignedParentsPerBranch,
          `${facilityType}.maxOpenFundedUnassignedParentsPerBranch`
        ),

      maxOpenFundedUnassignedAmountMinorPerBranch:
        AdminPlatformSettingsService.normalizePositiveMinorUnitAmount(
          policyInput.maxOpenFundedUnassignedAmountMinorPerBranch,
          `${facilityType}.maxOpenFundedUnassignedAmountMinorPerBranch`
        ),

      maxOpenFundedUnassignedAmountMinorPerBusiness:
        AdminPlatformSettingsService.normalizePositiveMinorUnitAmount(
          policyInput.maxOpenFundedUnassignedAmountMinorPerBusiness,
          `${facilityType}.maxOpenFundedUnassignedAmountMinorPerBusiness`
        ),

      maxAdvanceBookingDays: AdminPlatformSettingsService.normalizePositiveInteger(
        policyInput.maxAdvanceBookingDays,
        `${facilityType}.maxAdvanceBookingDays`
      ),
    };

    if (
      policy.maxOpenFundedUnassignedAmountMinorPerBranch >
      policy.maxOpenFundedUnassignedAmountMinorPerBusiness
    ) {
      throw requestError(
        `${facilityType}.maxOpenFundedUnassignedAmountMinorPerBusiness cannot be lower than the branch limit.`
      );
    }

    return policy;
  }

  static normalizeProtectedShiftLimits(protectedShiftLimits) {
    if (
      !protectedShiftLimits ||
      typeof protectedShiftLimits !== "object" ||
      Array.isArray(protectedShiftLimits)
    ) {
      throw requestError("Complete Protected Shift limits are required.");
    }

    const normalizedLimits = {};

    for (const facilityType of FACILITY_TYPES) {
      normalizedLimits[facilityType] =
        AdminPlatformSettingsService.normalizeProtectedShiftFacilityPolicy(
          protectedShiftLimits[facilityType],
          facilityType
        );
    }

    return normalizedLimits;
  }

  /* ------------------------------- COUNTRY MANAGEMENT ------------------------------- */

  static async updateCountryPlatformFee({
    countryCode,
    platformFeeRate,
    updatedBy,
    expectedVersion,
    session = null,
  }) {
    const normalizedPlatformFeeRate =
      AdminPlatformSettingsService.normalizePlatformFeeRate(platformFeeRate);

    const settings = await AdminPlatformSettingsService.getActivePlatformSettings({
      session,
    });

    const countrySetting = AdminPlatformSettingsService.findCountrySetting(settings, countryCode);

    countrySetting.platformFeeRate = normalizedPlatformFeeRate;

    await AdminPlatformSettingsService.saveSettings(
      settings,
      updatedBy,
      session,
      expectedVersion
    );

    return {
      settings,
      countrySetting,
    };
  }

  static async updateCountryCurrency({ countryCode, currency, updatedBy, expectedVersion, session = null }) {
    const normalizedCurrency = AdminPlatformSettingsService.normalizeCurrency(currency);

    const settings = await AdminPlatformSettingsService.getActivePlatformSettings({
      session,
    });

    const countrySetting = AdminPlatformSettingsService.findCountrySetting(settings, countryCode);

    if (countrySetting.currency !== normalizedCurrency) {
      throw requestError(
        "A configured currency cannot be changed in place. A controlled financial migration is required.",
        409,
        "COUNTRY_CURRENCY_IMMUTABLE"
      );
    }

    if (countrySetting.countryCode === settings.defaultCountryCode) {
      settings.defaultCurrency = normalizedCurrency;
    }

    AdminPlatformSettingsService.synchronizeActiveCountryRegistries(settings);

    await AdminPlatformSettingsService.saveSettings(
      settings,
      updatedBy,
      session,
      expectedVersion
    );

    return {
      settings,
      countrySetting,
    };
  }

  static async updateCountryFinancialLimits({
    countryCode,
    maximumEmployerWalletExternalTopupBalance,
    minimumEmployerWithdrawalAmount,
    minimumProfessionalWithdrawalAmount,
    updatedBy,
    expectedVersion,
    session = null,
  }) {
    AdminPlatformSettingsService.assertAtLeastOneProvided(
      [
        maximumEmployerWalletExternalTopupBalance,
        minimumEmployerWithdrawalAmount,
        minimumProfessionalWithdrawalAmount,
      ],
      "At least one country financial limit must be provided."
    );

    const settings = await AdminPlatformSettingsService.getActivePlatformSettings({
      session,
    });

    const countrySetting = AdminPlatformSettingsService.findCountrySetting(settings, countryCode);

    if (AdminPlatformSettingsService.isProvided(maximumEmployerWalletExternalTopupBalance)) {
      countrySetting.maximumEmployerWalletExternalTopupBalance =
        AdminPlatformSettingsService.normalizePositiveMinorUnitAmount(
          maximumEmployerWalletExternalTopupBalance,
          "maximumEmployerWalletExternalTopupBalance"
        );
    }

    if (AdminPlatformSettingsService.isProvided(minimumEmployerWithdrawalAmount)) {
      countrySetting.minimumEmployerWithdrawalAmount =
        AdminPlatformSettingsService.normalizePositiveMinorUnitAmount(
          minimumEmployerWithdrawalAmount,
          "minimumEmployerWithdrawalAmount"
        );
    }

    if (AdminPlatformSettingsService.isProvided(minimumProfessionalWithdrawalAmount)) {
      countrySetting.minimumProfessionalWithdrawalAmount =
        AdminPlatformSettingsService.normalizePositiveMinorUnitAmount(
          minimumProfessionalWithdrawalAmount,
          "minimumProfessionalWithdrawalAmount"
        );
    }

    await AdminPlatformSettingsService.saveSettings(
      settings,
      updatedBy,
      session,
      expectedVersion
    );

    return {
      settings,
      countrySetting,
    };
  }

  static async updateCountryProtectedShiftLimits({
    countryCode,
    facilityType,
    policyInput,
    updatedBy,
    expectedVersion,
    session = null,
  }) {
    const normalizedFacilityType = AdminPlatformSettingsService.normalizeFacilityType(facilityType);

    const normalizedPolicy = AdminPlatformSettingsService.normalizeProtectedShiftFacilityPolicy(
      policyInput,
      normalizedFacilityType
    );

    const settings = await AdminPlatformSettingsService.getActivePlatformSettings({
      session,
    });

    const countrySetting = AdminPlatformSettingsService.findCountrySetting(settings, countryCode);

    countrySetting.set(`protectedShiftLimits.${normalizedFacilityType}`, normalizedPolicy);

    await AdminPlatformSettingsService.saveSettings(
      settings,
      updatedBy,
      session,
      expectedVersion
    );

    return {
      settings,
      countrySetting,
      facilityType: normalizedFacilityType,
      policy: countrySetting.protectedShiftLimits[normalizedFacilityType],
    };
  }

  static async addCountrySetting({ countrySettingInput, updatedBy, expectedVersion, session = null }) {
    if (
      !countrySettingInput ||
      typeof countrySettingInput !== "object" ||
      Array.isArray(countrySettingInput)
    ) {
      throw requestError("Country setting input is required.");
    }

    const countryCode = AdminPlatformSettingsService.normalizeCountryCode(
      countrySettingInput.countryCode
    );

    const catalogueCountry = getCountryByCode(countryCode);

    if (!catalogueCountry) {
      throw requestError(
        "Select a country from the country catalogue."
      );
    }

    const currency = catalogueCountry.currency;

    if (
      countrySettingInput.currency !== undefined &&
      AdminPlatformSettingsService.normalizeCurrency(
        countrySettingInput.currency
      ) !== currency
    ) {
      throw requestError(
        "The supplied currency does not match the selected country."
      );
    }

    const platformFeeRate = AdminPlatformSettingsService.normalizePlatformFeeRate(
      countrySettingInput.platformFeeRate
    );

    const maximumEmployerWalletExternalTopupBalance =
      AdminPlatformSettingsService.normalizePositiveMinorUnitAmount(
        countrySettingInput.maximumEmployerWalletExternalTopupBalance,
        "maximumEmployerWalletExternalTopupBalance"
      );

    const minimumEmployerWithdrawalAmount =
      AdminPlatformSettingsService.normalizePositiveMinorUnitAmount(
        countrySettingInput.minimumEmployerWithdrawalAmount,
        "minimumEmployerWithdrawalAmount"
      );

    const minimumProfessionalWithdrawalAmount =
      AdminPlatformSettingsService.normalizePositiveMinorUnitAmount(
        countrySettingInput.minimumProfessionalWithdrawalAmount,
        "minimumProfessionalWithdrawalAmount"
      );

    const protectedShiftLimits = AdminPlatformSettingsService.normalizeProtectedShiftLimits(
      countrySettingInput.protectedShiftLimits
    );

    const settings = await AdminPlatformSettingsService.getActivePlatformSettings({
      session,
    });

    const countryAlreadyExists = settings.countrySettings.some(
      (setting) => setting.countryCode === countryCode
    );

    if (countryAlreadyExists) {
      throw requestError(`A country setting already exists for ${countryCode}.`);
    }

    settings.countrySettings.push({
      countryCode,
      currency,
      platformFeeRate,
      maximumEmployerWalletExternalTopupBalance,
      minimumEmployerWithdrawalAmount,
      minimumProfessionalWithdrawalAmount,
      protectedShiftLimits,
      isActive: false,
    });

    AdminPlatformSettingsService.synchronizeActiveCountryRegistries(settings);

    await AdminPlatformSettingsService.saveSettings(
      settings,
      updatedBy,
      session,
      expectedVersion
    );

    const addedCountrySetting = AdminPlatformSettingsService.findCountrySetting(
      settings,
      countryCode
    );

    return {
      settings,
      countrySetting: addedCountrySetting,
    };
  }

  static async activateCountrySetting({ countryCode, updatedBy, expectedVersion, session = null }) {
    const settings = await AdminPlatformSettingsService.getActivePlatformSettings({
      session,
    });

    const countrySetting = AdminPlatformSettingsService.findCountrySetting(settings, countryCode);

    const catalogueCountry = getCountryByCode(
      countrySetting.countryCode
    );

    if (
      countrySetting.isActive !== true &&
      !isOperationalCountry(countrySetting.countryCode)
    ) {
      throw requestError(
        "This market has not been enabled for operational launch.",
        409,
        "COUNTRY_OPERATIONAL_READINESS_REQUIRED"
      );
    }

    if (
      !catalogueCountry ||
      catalogueCountry.currency !== countrySetting.currency
    ) {
      throw requestError(
        "Country currency configuration requires reconciliation.",
        409,
        "COUNTRY_CURRENCY_MISMATCH"
      );
    }

    countrySetting.isActive = true;

    AdminPlatformSettingsService.synchronizeActiveCountryRegistries(settings);

    await AdminPlatformSettingsService.saveSettings(
      settings,
      updatedBy,
      session,
      expectedVersion
    );

    return {
      settings,
      countrySetting,
    };
  }

  static async deactivateCountrySetting({ countryCode, updatedBy, expectedVersion, session = null }) {
    const normalizedCountryCode = AdminPlatformSettingsService.normalizeCountryCode(countryCode);

    const settings = await AdminPlatformSettingsService.getActivePlatformSettings({
      session,
    });

    if (normalizedCountryCode === settings.defaultCountryCode) {
      throw requestError(
        "The default country cannot be deactivated. Set another active country as default first."
      );
    }

    const countrySetting = AdminPlatformSettingsService.findCountrySetting(
      settings,
      normalizedCountryCode
    );

    if (countrySetting.isActive === true) {
      throw requestError(
        "Active market deactivation requires a controlled retirement procedure that preserves existing obligations.",
        409,
        "COUNTRY_RETIREMENT_REQUIRED"
      );
    }

    countrySetting.isActive = false;

    AdminPlatformSettingsService.synchronizeActiveCountryRegistries(settings);

    await AdminPlatformSettingsService.saveSettings(
      settings,
      updatedBy,
      session,
      expectedVersion
    );

    return {
      settings,
      countrySetting,
    };
  }

  static async setDefaultCountry({ countryCode, updatedBy, expectedVersion, session = null }) {
    const settings = await AdminPlatformSettingsService.getActivePlatformSettings({
      session,
    });

    const countrySetting = AdminPlatformSettingsService.findCountrySetting(settings, countryCode);

    if (countrySetting.isActive !== true) {
      throw requestError("Only an active country setting can become the default country.");
    }

    if (
      settings.defaultCountryCode !== countrySetting.countryCode &&
      !isOperationalCountry(countrySetting.countryCode)
    ) {
      throw requestError(
        "This country is not available as an operational default.",
        409,
        "DEFAULT_COUNTRY_NOT_OPERATIONAL"
      );
    }

    settings.defaultCountryCode = countrySetting.countryCode;
    settings.defaultCurrency = countrySetting.currency;

    AdminPlatformSettingsService.synchronizeActiveCountryRegistries(settings);

    await AdminPlatformSettingsService.saveSettings(
      settings,
      updatedBy,
      session,
      expectedVersion
    );

    return {
      settings,
      countrySetting,
    };
  }

  /* ------------------------------- SHIFT CANCELLATION POLICY ------------------------------- */

  static async updateShiftCancellationPolicy({
    lateCancellationWindowMinutes,
    lateCancellationProfessionalPayRate,
    activeWorkCancellationMinimumPayRate,
    updatedBy,
    expectedVersion,
    session = null,
  }) {
    AdminPlatformSettingsService.assertAtLeastOneProvided(
      [
        lateCancellationWindowMinutes,
        lateCancellationProfessionalPayRate,
        activeWorkCancellationMinimumPayRate,
      ],
      "At least one Shift cancellation policy setting must be provided."
    );

    const settings = await AdminPlatformSettingsService.getActivePlatformSettings({
      session,
    });

    if (AdminPlatformSettingsService.isProvided(lateCancellationWindowMinutes)) {
      settings.shiftCancellationPolicy.lateCancellationWindowMinutes =
        AdminPlatformSettingsService.normalizeNonNegativeInteger(
          lateCancellationWindowMinutes,
          "lateCancellationWindowMinutes"
        );
    }

    if (AdminPlatformSettingsService.isProvided(lateCancellationProfessionalPayRate)) {
      settings.shiftCancellationPolicy.lateCancellationProfessionalPayRate =
        AdminPlatformSettingsService.normalizeFinancialRate(
          lateCancellationProfessionalPayRate,
          "lateCancellationProfessionalPayRate"
        );
    }

    if (AdminPlatformSettingsService.isProvided(activeWorkCancellationMinimumPayRate)) {
      settings.shiftCancellationPolicy.activeWorkCancellationMinimumPayRate =
        AdminPlatformSettingsService.normalizeFinancialRate(
          activeWorkCancellationMinimumPayRate,
          "activeWorkCancellationMinimumPayRate"
        );
    }

    await AdminPlatformSettingsService.saveSettings(
      settings,
      updatedBy,
      session,
      expectedVersion
    );

    return {
      settings,
      shiftCancellationPolicy: settings.shiftCancellationPolicy,
    };
  }

  /* ------------------------------- ATTENDANCE / OCCURRENCE POLICY ------------------------------- */

  static async updateAttendancePolicy({
    checkInWindowBeforeMinutes,
    noShowGraceMinutes,
    unfilledFinalizationGraceMinutes,
    singleOccurrenceReleaseNoticeHours,
    updatedBy,
    expectedVersion,
    session = null,
  }) {
    AdminPlatformSettingsService.assertAtLeastOneProvided(
      [
        checkInWindowBeforeMinutes,
        noShowGraceMinutes,
        unfilledFinalizationGraceMinutes,
        singleOccurrenceReleaseNoticeHours,
      ],
      "At least one attendance or occurrence policy setting must be provided."
    );

    const settings = await AdminPlatformSettingsService.getActivePlatformSettings({
      session,
    });

    if (AdminPlatformSettingsService.isProvided(checkInWindowBeforeMinutes)) {
      settings.checkInWindowBeforeMinutes =
        AdminPlatformSettingsService.normalizeNonNegativeInteger(
          checkInWindowBeforeMinutes,
          "checkInWindowBeforeMinutes"
        );
    }

    if (AdminPlatformSettingsService.isProvided(noShowGraceMinutes)) {
      settings.noShowGraceMinutes = AdminPlatformSettingsService.normalizeNonNegativeInteger(
        noShowGraceMinutes,
        "noShowGraceMinutes"
      );
    }

    if (AdminPlatformSettingsService.isProvided(unfilledFinalizationGraceMinutes)) {
      settings.unfilledFinalizationGraceMinutes =
        AdminPlatformSettingsService.normalizePositiveInteger(
          unfilledFinalizationGraceMinutes,
          "unfilledFinalizationGraceMinutes"
        );
    }

    if (AdminPlatformSettingsService.isProvided(singleOccurrenceReleaseNoticeHours)) {
      settings.singleOccurrenceReleaseNoticeHours =
        AdminPlatformSettingsService.normalizeNonNegativeInteger(
          singleOccurrenceReleaseNoticeHours,
          "singleOccurrenceReleaseNoticeHours"
        );
    }

    await AdminPlatformSettingsService.saveSettings(
      settings,
      updatedBy,
      session,
      expectedVersion
    );

    return {
      settings,

      attendancePolicy: {
        checkInWindowBeforeMinutes: settings.checkInWindowBeforeMinutes,

        noShowGraceMinutes: settings.noShowGraceMinutes,

        unfilledFinalizationGraceMinutes: settings.unfilledFinalizationGraceMinutes,

        singleOccurrenceReleaseNoticeHours: settings.singleOccurrenceReleaseNoticeHours,
      },
    };
  }

  /* ------------------------------- OCCURRENCE CHALLENGE POLICY ------------------------------- */

  static async updateOccurrenceChallengePolicy({
    occurrenceClaimWindowHours,
    employerClaimResponseHours,
    professionalDisputeResponseHours,
    updatedBy,
    expectedVersion,
    session = null,
  }) {
    AdminPlatformSettingsService.assertAtLeastOneProvided(
      [occurrenceClaimWindowHours, employerClaimResponseHours, professionalDisputeResponseHours],
      "At least one occurrence challenge policy setting must be provided."
    );

    const settings = await AdminPlatformSettingsService.getActivePlatformSettings({
      session,
    });

    if (AdminPlatformSettingsService.isProvided(occurrenceClaimWindowHours)) {
      settings.occurrenceClaimWindowHours = AdminPlatformSettingsService.normalizePositiveInteger(
        occurrenceClaimWindowHours,
        "occurrenceClaimWindowHours"
      );
    }

    if (AdminPlatformSettingsService.isProvided(employerClaimResponseHours)) {
      settings.employerClaimResponseHours = AdminPlatformSettingsService.normalizePositiveInteger(
        employerClaimResponseHours,
        "employerClaimResponseHours"
      );
    }

    if (AdminPlatformSettingsService.isProvided(professionalDisputeResponseHours)) {
      settings.professionalDisputeResponseHours =
        AdminPlatformSettingsService.normalizePositiveInteger(
          professionalDisputeResponseHours,
          "professionalDisputeResponseHours"
        );
    }

    await AdminPlatformSettingsService.saveSettings(
      settings,
      updatedBy,
      session,
      expectedVersion
    );

    return {
      settings,

      occurrenceChallengePolicy: {
        occurrenceClaimWindowHours: settings.occurrenceClaimWindowHours,

        employerClaimResponseHours: settings.employerClaimResponseHours,

        professionalDisputeResponseHours: settings.professionalDisputeResponseHours,
      },
    };
  }

  /* ------------------------------- OVERTIME POLICY ------------------------------- */

  static async updateOvertimePolicy({
    overtimeResponseHours,
    overtimeTopUpDeadlineHours,
    overtimeTopUpRestrictionGraceHours,
    updatedBy,
    expectedVersion,
    session = null,
  }) {
    AdminPlatformSettingsService.assertAtLeastOneProvided(
      [overtimeResponseHours, overtimeTopUpDeadlineHours, overtimeTopUpRestrictionGraceHours],
      "At least one overtime policy setting must be provided."
    );

    const settings = await AdminPlatformSettingsService.getActivePlatformSettings({
      session,
    });

    if (AdminPlatformSettingsService.isProvided(overtimeResponseHours)) {
      settings.overtimeResponseHours = AdminPlatformSettingsService.normalizePositiveInteger(
        overtimeResponseHours,
        "overtimeResponseHours"
      );
    }

    if (AdminPlatformSettingsService.isProvided(overtimeTopUpDeadlineHours)) {
      settings.overtimeTopUpDeadlineHours = AdminPlatformSettingsService.normalizePositiveInteger(
        overtimeTopUpDeadlineHours,
        "overtimeTopUpDeadlineHours"
      );
    }

    if (AdminPlatformSettingsService.isProvided(overtimeTopUpRestrictionGraceHours)) {
      settings.overtimeTopUpRestrictionGraceHours =
        AdminPlatformSettingsService.normalizePositiveInteger(
          overtimeTopUpRestrictionGraceHours,
          "overtimeTopUpRestrictionGraceHours"
        );
    }

    await AdminPlatformSettingsService.saveSettings(
      settings,
      updatedBy,
      session,
      expectedVersion
    );

    return {
      settings,

      overtimePolicy: {
        overtimeResponseHours: settings.overtimeResponseHours,

        overtimeTopUpDeadlineHours: settings.overtimeTopUpDeadlineHours,

        overtimeTopUpRestrictionGraceHours: settings.overtimeTopUpRestrictionGraceHours,
      },
    };
  }

  /* ------------------------------- PROFESSIONAL SETTLEMENT SCHEDULE ------------------------------- */

  static async updateProfessionalSettlementSchedule({
    professionalSettlementPayoutWeekday,
    professionalSettlementPayoutHour,
    professionalSettlementPayoutMinute,
    professionalSettlementPayoutTimeZone,
    updatedBy,
    expectedVersion,
    session = null,
  }) {
    AdminPlatformSettingsService.assertAtLeastOneProvided(
      [
        professionalSettlementPayoutWeekday,
        professionalSettlementPayoutHour,
        professionalSettlementPayoutMinute,
        professionalSettlementPayoutTimeZone,
      ],
      "At least one professional settlement schedule setting must be provided."
    );

    const settings = await AdminPlatformSettingsService.getActivePlatformSettings({
      session,
    });

    if (AdminPlatformSettingsService.isProvided(professionalSettlementPayoutWeekday)) {
      assertNumericInput(professionalSettlementPayoutWeekday, "professionalSettlementPayoutWeekday");

      const weekday = Number(professionalSettlementPayoutWeekday);

      if (!Number.isSafeInteger(weekday) || weekday < 0 || weekday > 6) {
        throw requestError("professionalSettlementPayoutWeekday must be a whole number from 0 to 6.");
      }

      settings.professionalSettlementPayoutWeekday = weekday;
    }

    if (AdminPlatformSettingsService.isProvided(professionalSettlementPayoutHour)) {
      assertNumericInput(professionalSettlementPayoutHour, "professionalSettlementPayoutHour");

      const hour = Number(professionalSettlementPayoutHour);

      if (!Number.isSafeInteger(hour) || hour < 0 || hour > 23) {
        throw requestError("professionalSettlementPayoutHour must be a whole number from 0 to 23.");
      }

      settings.professionalSettlementPayoutHour = hour;
    }

    if (AdminPlatformSettingsService.isProvided(professionalSettlementPayoutMinute)) {
      assertNumericInput(professionalSettlementPayoutMinute, "professionalSettlementPayoutMinute");

      const minute = Number(professionalSettlementPayoutMinute);

      if (!Number.isSafeInteger(minute) || minute < 0 || minute > 59) {
        throw requestError("professionalSettlementPayoutMinute must be a whole number from 0 to 59.");
      }

      settings.professionalSettlementPayoutMinute = minute;
    }

    if (AdminPlatformSettingsService.isProvided(professionalSettlementPayoutTimeZone)) {
      settings.professionalSettlementPayoutTimeZone =
        AdminPlatformSettingsService.normalizeTimeZone(
          professionalSettlementPayoutTimeZone,
          "professionalSettlementPayoutTimeZone"
        );
    }

    if ([
      "professionalSettlementPayoutWeekday",
      "professionalSettlementPayoutHour",
      "professionalSettlementPayoutMinute",
      "professionalSettlementPayoutTimeZone",
    ].some((field) => settings.isModified(field))) {
      throw requestError(
        "Settlement schedule changes require execution-calendar reconciliation.",
        409,
        "SETTLEMENT_SCHEDULE_CHANGE_RESTRICTED"
      );
    }

    await AdminPlatformSettingsService.saveSettings(
      settings,
      updatedBy,
      session,
      expectedVersion
    );

    return {
      settings,

      professionalSettlementSchedule: {
        professionalSettlementPayoutWeekday: settings.professionalSettlementPayoutWeekday,

        professionalSettlementPayoutHour: settings.professionalSettlementPayoutHour,

        professionalSettlementPayoutMinute: settings.professionalSettlementPayoutMinute,

        professionalSettlementPayoutTimeZone: settings.professionalSettlementPayoutTimeZone,
      },
    };
  }

  /* ------------------------------- LOCATION POLICY ------------------------------- */

  static async updateLocationPolicy({
    defaultGeofenceRadiusMeters,
    minimumGeofenceRadiusMeters,
    maximumGeofenceRadiusMeters,
    maximumLocationAccuracyMeters,
    updatedBy,
    expectedVersion,
    session = null,
  }) {
    AdminPlatformSettingsService.assertAtLeastOneProvided(
      [
        defaultGeofenceRadiusMeters,
        minimumGeofenceRadiusMeters,
        maximumGeofenceRadiusMeters,
        maximumLocationAccuracyMeters,
      ],
      "At least one location policy setting must be provided."
    );

    const settings = await AdminPlatformSettingsService.getActivePlatformSettings({
      session,
    });

    const nextMinimum = AdminPlatformSettingsService.isProvided(minimumGeofenceRadiusMeters)
      ? AdminPlatformSettingsService.normalizePositiveInteger(
          minimumGeofenceRadiusMeters,
          "minimumGeofenceRadiusMeters"
        )
      : settings.minimumGeofenceRadiusMeters;

    const nextMaximum = AdminPlatformSettingsService.isProvided(maximumGeofenceRadiusMeters)
      ? AdminPlatformSettingsService.normalizePositiveInteger(
          maximumGeofenceRadiusMeters,
          "maximumGeofenceRadiusMeters"
        )
      : settings.maximumGeofenceRadiusMeters;

    const nextDefault = AdminPlatformSettingsService.isProvided(defaultGeofenceRadiusMeters)
      ? AdminPlatformSettingsService.normalizePositiveInteger(
          defaultGeofenceRadiusMeters,
          "defaultGeofenceRadiusMeters"
        )
      : settings.defaultGeofenceRadiusMeters;

    if (nextMinimum > nextMaximum) {
      throw requestError("minimumGeofenceRadiusMeters cannot exceed maximumGeofenceRadiusMeters.");
    }

    if (nextDefault < nextMinimum || nextDefault > nextMaximum) {
      throw requestError(
        "defaultGeofenceRadiusMeters must be within the configured minimum and maximum geofence radii."
      );
    }

    settings.minimumGeofenceRadiusMeters = nextMinimum;

    settings.maximumGeofenceRadiusMeters = nextMaximum;

    settings.defaultGeofenceRadiusMeters = nextDefault;

    if (AdminPlatformSettingsService.isProvided(maximumLocationAccuracyMeters)) {
      settings.maximumLocationAccuracyMeters =
        AdminPlatformSettingsService.normalizeNonNegativeInteger(
          maximumLocationAccuracyMeters,
          "maximumLocationAccuracyMeters"
        );
    }

    await AdminPlatformSettingsService.saveSettings(
      settings,
      updatedBy,
      session,
      expectedVersion
    );

    return {
      settings,

      locationPolicy: {
        defaultGeofenceRadiusMeters: settings.defaultGeofenceRadiusMeters,

        minimumGeofenceRadiusMeters: settings.minimumGeofenceRadiusMeters,

        maximumGeofenceRadiusMeters: settings.maximumGeofenceRadiusMeters,

        maximumLocationAccuracyMeters: settings.maximumLocationAccuracyMeters,
      },
    };
  }

  /* ------------------------------- JOB BOARD POLICY ------------------------------- */

  static async updateJobBoardPolicy({
    isEnabled,
    publicationEnabled,
    publicationMode,
    freeJobPostsPerMonth,
    freeJobPostRolloverEnabled,
    updatedBy,
    expectedVersion,
    session = null,
  }) {
    AdminPlatformSettingsService.assertAtLeastOneProvided(
      [
        isEnabled,
        publicationEnabled,
        publicationMode,
        freeJobPostsPerMonth,
        freeJobPostRolloverEnabled,
      ],
      "At least one Job Board policy setting must be provided."
    );

    const settings = await AdminPlatformSettingsService.getActivePlatformSettings({
      session,
    });

    if (!settings.jobBoardPolicy) {
      settings.jobBoardPolicy = {};
    }

    if (AdminPlatformSettingsService.isProvided(isEnabled)) {
      settings.jobBoardPolicy.isEnabled = AdminPlatformSettingsService.normalizeBoolean(
        isEnabled,
        "jobBoardPolicy.isEnabled"
      );
    }

    if (AdminPlatformSettingsService.isProvided(publicationEnabled)) {
      settings.jobBoardPolicy.publicationEnabled = AdminPlatformSettingsService.normalizeBoolean(
        publicationEnabled,
        "jobBoardPolicy.publicationEnabled"
      );
    }

    if (AdminPlatformSettingsService.isProvided(publicationMode)) {
      settings.jobBoardPolicy.publicationMode =
        AdminPlatformSettingsService.normalizeJobPublicationMode(publicationMode);
    }

    if (AdminPlatformSettingsService.isProvided(freeJobPostsPerMonth)) {
      settings.jobBoardPolicy.freeJobPostsPerMonth =
        AdminPlatformSettingsService.normalizeNonNegativeInteger(
          freeJobPostsPerMonth,
          "jobBoardPolicy.freeJobPostsPerMonth"
        );
    }

    if (AdminPlatformSettingsService.isProvided(freeJobPostRolloverEnabled)) {
      settings.jobBoardPolicy.freeJobPostRolloverEnabled =
        AdminPlatformSettingsService.normalizeBoolean(
          freeJobPostRolloverEnabled,
          "jobBoardPolicy.freeJobPostRolloverEnabled"
        );
    }

    if (
      settings.jobBoardPolicy.freeJobPostsPerMonth !== 1 ||
      settings.jobBoardPolicy.freeJobPostRolloverEnabled !== false
    ) {
      throw requestError(
        "The current Job Board permits exactly one free monthly publication without rollover.",
        400,
        "JOB_BOARD_ALLOWANCE_INVARIANT"
      );
    }

    await AdminPlatformSettingsService.saveSettings(
      settings,
      updatedBy,
      session,
      expectedVersion
    );

    return {
      settings,

      jobBoardPolicy: {
        isEnabled: settings.jobBoardPolicy.isEnabled,

        publicationEnabled: settings.jobBoardPolicy.publicationEnabled,

        publicationMode: settings.jobBoardPolicy.publicationMode,

        freeJobPostsPerMonth: settings.jobBoardPolicy.freeJobPostsPerMonth,

        freeJobPostRolloverEnabled: settings.jobBoardPolicy.freeJobPostRolloverEnabled,
      },
    };
  }

  /* ------------------------------- CREDITS POLICY ------------------------------- */

  static async updateCreditsPolicy({
    creditsEnabled,
    freeMonthlyCredits,
    normalApplicationCreditCost,
    urgentApplicationCreditCost,
    boostApplicationCreditCost,
    updatedBy,
    expectedVersion,
    session = null,
  }) {
    AdminPlatformSettingsService.assertAtLeastOneProvided(
      [
        creditsEnabled,
        freeMonthlyCredits,
        normalApplicationCreditCost,
        urgentApplicationCreditCost,
        boostApplicationCreditCost,
      ],
      "At least one credits policy setting must be provided."
    );

    const settings = await AdminPlatformSettingsService.getActivePlatformSettings({
      session,
    });

    if (AdminPlatformSettingsService.isProvided(creditsEnabled)) {
      if (creditsEnabled === true && settings.creditsEnabled !== true) {
        throw requestError(
          "Credits cannot be activated until the credit workflow is operational.",
          409,
          "CREDITS_ACTIVATION_RESTRICTED"
        );
      }

      settings.creditsEnabled = AdminPlatformSettingsService.normalizeBoolean(
        creditsEnabled,
        "creditsEnabled"
      );
    }

    if (AdminPlatformSettingsService.isProvided(freeMonthlyCredits)) {
      settings.freeMonthlyCredits = AdminPlatformSettingsService.normalizeNonNegativeInteger(
        freeMonthlyCredits,
        "freeMonthlyCredits"
      );
    }

    if (AdminPlatformSettingsService.isProvided(normalApplicationCreditCost)) {
      settings.normalApplicationCreditCost =
        AdminPlatformSettingsService.normalizeNonNegativeInteger(
          normalApplicationCreditCost,
          "normalApplicationCreditCost"
        );
    }

    if (AdminPlatformSettingsService.isProvided(urgentApplicationCreditCost)) {
      settings.urgentApplicationCreditCost =
        AdminPlatformSettingsService.normalizeNonNegativeInteger(
          urgentApplicationCreditCost,
          "urgentApplicationCreditCost"
        );
    }

    if (AdminPlatformSettingsService.isProvided(boostApplicationCreditCost)) {
      settings.boostApplicationCreditCost =
        AdminPlatformSettingsService.normalizeNonNegativeInteger(
          boostApplicationCreditCost,
          "boostApplicationCreditCost"
        );
    }

    await AdminPlatformSettingsService.saveSettings(
      settings,
      updatedBy,
      session,
      expectedVersion
    );

    return {
      settings,

      creditsPolicy: {
        creditsEnabled: settings.creditsEnabled,

        freeMonthlyCredits: settings.freeMonthlyCredits,

        normalApplicationCreditCost: settings.normalApplicationCreditCost,

        urgentApplicationCreditCost: settings.urgentApplicationCreditCost,

        boostApplicationCreditCost: settings.boostApplicationCreditCost,
      },
    };
  }
}

module.exports = AdminPlatformSettingsService;
