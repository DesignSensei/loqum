// services/adminPlatformSettingsViewService.js

const NavigationTabsHelper = require("./helpers/navigationTabsHelper");
const { getAllCountries, getCountryByCode, isOperationalCountry } = require("../config/countries");

const {
  MAX_SHIFT_OCCURRENCES,
  DEFAULT_ADVANCE_BOOKING_DAYS,
  MAX_GENERATION_LOOKAHEAD_DAYS,
} = require("../constants/shiftPosting");

const BASE = "/admin/platform-settings";
const PAGE = BASE + "/manage";

const BOOLEAN_OPTIONS = [
  { value: "true", label: "Enabled" },
  { value: "false", label: "Disabled" },
];

function majorAmount(value) {
  if (!Number.isSafeInteger(value) || value < 0) return "";

  const amount = BigInt(value);

  return String(amount / 100n) + "." + String(amount % 100n).padStart(2, "0");
}

function ratePercentage(value) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) {
    return "";
  }

  return String(Number((value * 100).toFixed(10)));
}

function field(name, label, value, kind, options = {}) {
  return {
    name,
    label,
    value: value ?? "",
    kind,
    type: ["integer", "money", "rate"].includes(kind) ? "number" : "text",
    step: kind === "integer" ? "1" : kind === "money" ? "0.01" : "any",
    min: options.min ?? 0,
    max: options.max ?? null,
    options: options.options || [],
    help: options.help || null,
  };
}

function integer(name, label, value, min = 0, max = null) {
  return field(name, label, value, "integer", { min, max });
}

function money(name, label, value, currency) {
  return field(name, label + " (" + currency + ")", majorAmount(value), "money", { min: 0.01 });
}

function rate(name, label, value) {
  return field(name, label + " (%)", ratePercentage(value), "rate", { min: 0, max: 100 });
}

function boolean(name, label, value) {
  return field(name, label, typeof value === "boolean" ? String(value) : "", "boolean", {
    options: BOOLEAN_OPTIONS,
  });
}

function prepareFormField(formId, item) {
  const preparedOptions = item.options.map((option) => ({
    ...option,
    selected: String(option.value) === String(item.value),
  }));

  const selectedOption = preparedOptions.find(
    (option) => option.selected
  );

  const displayValue =
    item.value === "" || item.value === null || item.value === undefined
      ? "Unavailable"
      : selectedOption
        ? selectedOption.label
        : item.value;

  return {
    ...item,
    id: formId + "-" + item.name,
    displayValue,
    options: preparedOptions,
  };
}

function form(id, title, description, url, fields, options = {}) {
  return {
    id,
    title,
    description,
    url,
    method: options.method || "PATCH",
    fields: fields.map((item) => prepareFormField(id, item)),
    submitLabel: options.submitLabel || "Save Changes",
    addCountry: options.addCountry === true,
    groups: (options.groups || []).map((group) => ({
      ...group,

      fields: group.fields.map(
        (item) => prepareFormField(id, item)
      ),
    })),
    countryName: options.countryName || null,
    currency: options.currency || null,
  };
}

function financialFields(country, currency) {
  return [
    money(
      "maximumEmployerWalletExternalTopupBalance",
      "Maximum external employer wallet top-up balance",
      country?.maximumEmployerWalletExternalTopupBalance,
      currency
    ),
    money(
      "minimumEmployerWithdrawalAmount",
      "Minimum employer withdrawal",
      country?.minimumEmployerWithdrawalAmount,
      currency
    ),
    money(
      "minimumProfessionalWithdrawalAmount",
      "Minimum professional withdrawal",
      country?.minimumProfessionalWithdrawalAmount,
      currency
    ),
  ];
}

function displayMoney(value) {
  const major = majorAmount(value);

  if (!major) return "Unavailable";

  const [whole, decimal] = major.split(".");

  return whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",") + "." + decimal;
}

function countryAction(label, url) {
  return {
    label,
    url,
    method: "POST",
  };
}

function buildCountryView(country, settings) {
  const code = country.countryCode;
  const catalogue = getCountryByCode(code);

  const isDefault = settings.defaultCountryCode === code;
  const active = country.isActive === true;
  const operational = isOperationalCountry(code);

  const actions = [];

  if (!active && operational && catalogue?.currency === country.currency) {
    actions.push(countryAction("Activate Country", BASE + "/countries/" + code + "/activate"));
  }

  if (active && operational && !isDefault) {
    actions.push(countryAction("Set as Default", BASE + "/countries/" + code + "/default"));
  }

  return {
    code,
    name: catalogue?.name || code,
    currency: country.currency,
    isDefault,
    active,
    status: active ? "Active" : "Inactive",
    statusClass: active ? "bg-success" : "bg-secondary",
    platformFee:
      ratePercentage(country.platformFeeRate) === ""
        ? "Unavailable"
        : ratePercentage(country.platformFeeRate) + "%",

    walletLimit: displayMoney(country.maximumEmployerWalletExternalTopupBalance),

    employerWithdrawal: displayMoney(country.minimumEmployerWithdrawalAmount),

    professionalWithdrawal: displayMoney(country.minimumProfessionalWithdrawalAmount),

    editForm: form(
      "edit-country-" + code,
      "Edit Country Configuration",
      "Configure financial settings for this country.",
      BASE + "/countries/" + code + "/financial-limits",
      [
        rate("platformFeeRate", "Employer platform fee", country.platformFeeRate),
        ...financialFields(country, country.currency),
      ],
      {
        countryName: catalogue?.name || code,
        currency: country.currency,
      }
    ),
    actions,
    activationRestricted: !active && (!operational || catalogue?.currency !== country.currency),
    retirementRestricted: active && !isDefault,
  };
}

function buildPage(document, query = {}) {
  const settings = typeof document.toObject === "function" ? document.toObject() : document;

  const countries = Array.isArray(settings.countrySettings) ? settings.countrySettings : [];

  const configuredCodes = new Set(countries.map((country) => country.countryCode));

  const availableCountries = getAllCountries()
    .filter((country) => !configuredCodes.has(country.code))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((country) => ({
      value: country.code,
      label: country.name,
      currency: country.currency,
    }));

  const tabs = [
    { id: "countries", label: "Countries" },
    { id: "policies", label: "Platform Policies" },
    { id: "system", label: "System Configuration" },
  ];

  const activeTab = tabs.some((tab) => tab.id === query.tab) ? query.tab : "countries";

  const tabIcons = {
    countries: {
      icon: "ki-geolocation",
      iconPaths: 2,
    },

    policies: {
      icon: "ki-shield-tick",
      iconPaths: 2,
    },

    system: {
      icon: "ki-setting-2",
      iconPaths: 2,
    },
  };

  const navigation = {
    mode: "page",
    label: "Platform settings sections",

    tabs: tabs.map((tab) => ({
      label: tab.label,
      ...tabIcons[tab.id],
      url: PAGE + "?tab=" + encodeURIComponent(tab.id),
      active: activeTab === tab.id,
    })),
  };

  const revision = Number.isSafeInteger(settings.__v) && settings.__v >= 0 ? settings.__v : null;

  const cancellation = settings.shiftCancellationPolicy || {};
  const jobs = settings.jobBoardPolicy || {};

  const policies = [
    form(
      "shift-booking",
      "Shift Booking Policy",
      "Maximum advance booking window for new Shifts.",
      BASE + "/shift-booking",
      [
        integer(
          "maxAdvanceBookingDays",
          "Advance booking days",
          settings.maxAdvanceBookingDays ?? DEFAULT_ADVANCE_BOOKING_DAYS,
          1,
          MAX_GENERATION_LOOKAHEAD_DAYS
        ),
      ]
    ),
    form(
      "attendance",
      "Attendance Policy",
      "Manage check-in, no-show, release and finalisation windows.",
      BASE + "/attendance",
      [
        integer(
          "checkInWindowBeforeMinutes",
          "Early check-in window (minutes)",
          settings.checkInWindowBeforeMinutes
        ),
        integer(
          "noShowGraceMinutes",
          "No-show grace period (minutes)",
          settings.noShowGraceMinutes
        ),
        integer(
          "unfilledFinalizationGraceMinutes",
          "Unfilled finalisation grace (minutes)",
          settings.unfilledFinalizationGraceMinutes,
          1
        ),
        integer(
          "singleOccurrenceReleaseNoticeHours",
          "Normal release notice (hours)",
          settings.singleOccurrenceReleaseNoticeHours
        ),
      ]
    ),

    form(
      "location",
      "Location Policy",
      "Configure geofence boundaries and location accuracy.",
      BASE + "/location",
      [
        integer(
          "defaultGeofenceRadiusMeters",
          "Default geofence radius (metres)",
          settings.defaultGeofenceRadiusMeters,
          1
        ),
        integer(
          "minimumGeofenceRadiusMeters",
          "Minimum geofence radius (metres)",
          settings.minimumGeofenceRadiusMeters,
          1
        ),
        integer(
          "maximumGeofenceRadiusMeters",
          "Maximum geofence radius (metres)",
          settings.maximumGeofenceRadiusMeters,
          20
        ),
        integer(
          "maximumLocationAccuracyMeters",
          "Maximum location accuracy (metres)",
          settings.maximumLocationAccuracyMeters
        ),
      ]
    ),

    form(
      "cancellation",
      "Cancellation Policy",
      "Configure compensation rules for new Shift pricing snapshots.",
      BASE + "/shift-cancellation",
      [
        integer(
          "lateCancellationWindowMinutes",
          "Late cancellation window (minutes)",
          cancellation.lateCancellationWindowMinutes
        ),
        rate(
          "lateCancellationProfessionalPayRate",
          "Late cancellation professional compensation",
          cancellation.lateCancellationProfessionalPayRate
        ),
        rate(
          "activeWorkCancellationMinimumPayRate",
          "Minimum active-work cancellation compensation",
          cancellation.activeWorkCancellationMinimumPayRate
        ),
      ]
    ),

    form(
      "occurrence-challenges",
      "Occurrence Challenges",
      "Configure ordinary challenge and response deadlines.",
      BASE + "/occurrence-challenges",
      [
        integer(
          "occurrenceClaimWindowHours",
          "Shared challenge window (hours)",
          settings.occurrenceClaimWindowHours,
          1
        ),
        integer(
          "employerClaimResponseHours",
          "Employer claim response period (hours)",
          settings.employerClaimResponseHours,
          1
        ),
        integer(
          "professionalDisputeResponseHours",
          "Professional dispute response period (hours)",
          settings.professionalDisputeResponseHours,
          1
        ),
      ]
    ),

    form(
      "overtime",
      "Overtime Policy",
      "Configure overtime response, payment and restriction deadlines.",
      BASE + "/overtime",
      [
        integer(
          "overtimeResponseHours",
          "Overtime response period (hours)",
          settings.overtimeResponseHours,
          1
        ),
        integer(
          "overtimeTopUpDeadlineHours",
          "Overtime top-up deadline (hours)",
          settings.overtimeTopUpDeadlineHours,
          1
        ),
        integer(
          "overtimeTopUpRestrictionGraceHours",
          "Overdue restriction grace period (hours)",
          settings.overtimeTopUpRestrictionGraceHours,
          1
        ),
      ]
    ),

    form(
      "job-board",
      "Job Board Policy",
      "Manage permanent Job availability and commercial publication rules.",
      BASE + "/job-board",
      [
        boolean("isEnabled", "Job Board availability", jobs.isEnabled),
        boolean("publicationEnabled", "Job publication availability", jobs.publicationEnabled),
        field("publicationMode", "Publication mode", jobs.publicationMode, "select", {
          options: [
            { value: "free", label: "Free" },
            { value: "paid", label: "Pay as you go" },
            { value: "subscription", label: "Subscription" },
            { value: "hybrid", label: "Hybrid" },
          ],
        }),
      ]
    ),
  ];

  const weekdays = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

  const validTime =
    Number.isInteger(settings.professionalSettlementPayoutHour) &&
    settings.professionalSettlementPayoutHour >= 0 &&
    settings.professionalSettlementPayoutHour <= 23 &&
    Number.isInteger(settings.professionalSettlementPayoutMinute) &&
    settings.professionalSettlementPayoutMinute >= 0 &&
    settings.professionalSettlementPayoutMinute <= 59;

  const payoutTime = validTime
    ? String(settings.professionalSettlementPayoutHour).padStart(2, "0") +
      ":" +
      String(settings.professionalSettlementPayoutMinute).padStart(2, "0")
    : "Unavailable";

  const readOnlyPolicies = [
    {
      title: "Shift Technical Limits",
      notice: "Fixed platform limits.",
      fields: [
        { label: "Maximum work dates per engagement", value: MAX_SHIFT_OCCURRENCES },
        { label: "Schedule generation lookahead (days)", value: MAX_GENERATION_LOOKAHEAD_DAYS },
      ],
    },
    {
      title: "Professional Settlement Schedule",
      notice: "Schedule changes require settlement execution-calendar reconciliation.",
      fields: [
        {
          label: "Payout day",
          value: weekdays[settings.professionalSettlementPayoutWeekday] || "Unavailable",
        },
        {
          label: "Payout time",
          value: payoutTime,
        },
        {
          label: "Time zone",
          value: settings.professionalSettlementPayoutTimeZone || "Unavailable",
        },
      ],
    },
    {
      title: "Job Board Allowance",
      notice: "These are fixed product invariants.",
      fields: [
        {
          label: "Free publications per UTC calendar month",
          value: jobs.freeJobPostsPerMonth ?? "Unavailable",
        },
        {
          label: "Rollover",
          value:
            jobs.freeJobPostRolloverEnabled === false
              ? "Disabled"
              : jobs.freeJobPostRolloverEnabled === true
                ? "Enabled - requires review"
                : "Unavailable",
        },
      ],
    },
    {
      title: "Credits",
      notice: "Credits remain dormant until operationally supported.",
      fields: [
        {
          label: "Credits status",
          value:
            settings.creditsEnabled === false
              ? "Disabled"
              : settings.creditsEnabled === true
                ? "Enabled - requires review"
                : "Unavailable",
        },
      ],
    },
  ];

  const addCountryForm = availableCountries.length
    ? form(
        "add-country",
        "Add Country",
        "The country will initially remain inactive.",
        BASE + "/countries",
        [field("countryCode", "Country", "", "select", { options: availableCountries })],
        {
          method: "POST",
          submitLabel: "Add Country",
          addCountry: true,
          groups: [
            {
              title: "Financial Settings",
              fields: [
                rate("platformFeeRate", "Employer platform fee", null),
                ...financialFields(null, "selected currency").map((item) => ({
                  ...item,
                  label: item.label.replace(" (selected currency)", ""),
                })),
              ],
            },
          ],
        }
      )
    : null;

  return {
    pageUrl: PAGE,
    revision,
    canEdit: revision !== null,
    defaultCountryCode: settings.defaultCountryCode,
    defaultCurrency: settings.defaultCurrency,
    countries: countries.map((country) => buildCountryView(country, settings)),
    tabs,
    navigation: NavigationTabsHelper.prepare(navigation),
    activeTab,
    addCountryForm,
    policies,
    readOnlyPolicies,
  };
}

module.exports = { buildPage };
