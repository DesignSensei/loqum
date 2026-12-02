// services/adminPlatformSettingsViewService.js

const {
  getAllCountries,
  getCountryByCode,
  isOperationalCountry,
} = require("../config/countries");

const {
  MAX_SHIFT_OCCURRENCES,
} = require("../constants/shiftPosting");

const BASE = "/admin/platform-settings";
const PAGE = BASE + "/manage";

const FACILITIES = [
  { value: "pharmacy", label: "Pharmacy" },
  { value: "clinic", label: "Clinic" },
  { value: "hospital", label: "Hospital" },
  { value: "laboratory", label: "Laboratory" },
];

const BOOLEAN_OPTIONS = [
  { value: "true", label: "Enabled" },
  { value: "false", label: "Disabled" },
];

function majorAmount(value) {
  if (!Number.isSafeInteger(value) || value < 0) return "";

  const amount = BigInt(value);

  return String(amount / 100n) + "." +
    String(amount % 100n).padStart(2, "0");
}

function ratePercentage(value) {
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    value < 0 ||
    value > 1
  ) {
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
    type: ["integer", "money", "rate"].includes(kind)
      ? "number"
      : "text",
    step: kind === "integer"
      ? "1"
      : kind === "money"
        ? "0.01"
        : "any",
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
  return field(
    name,
    label + " (" + currency + ")",
    majorAmount(value),
    "money",
    { min: 0.01 }
  );
}

function rate(name, label, value) {
  return field(
    name,
    label + " (%)",
    ratePercentage(value),
    "rate",
    { min: 0, max: 100 }
  );
}

function boolean(name, label, value) {
  return field(
    name,
    label,
    typeof value === "boolean" ? String(value) : "",
    "boolean",
    { options: BOOLEAN_OPTIONS }
  );
}

function form(id, title, description, url, fields, options = {}) {
  return {
    id,
    title,
    description,
    url,
    method: options.method || "PATCH",
    fields,
    submitLabel: options.submitLabel || "Save Changes",
    addCountry: options.addCountry === true,
    groups: options.groups || [],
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

function protectedFields(policy, currency, prefix = "") {
  return [
    integer(
      prefix + "maxOccurrencesPerParentShift",
      "Maximum occurrences per parent Shift",
      policy?.maxOccurrencesPerParentShift,
      1,
      MAX_SHIFT_OCCURRENCES
    ),
    integer(
      prefix + "maxOpenFundedUnassignedParentsPerBranch",
      "Maximum open funded unassigned Shifts per branch",
      policy?.maxOpenFundedUnassignedParentsPerBranch,
      1
    ),
    money(
      prefix + "maxOpenFundedUnassignedAmountMinorPerBranch",
      "Maximum branch funded unassigned exposure",
      policy?.maxOpenFundedUnassignedAmountMinorPerBranch,
      currency
    ),
    money(
      prefix + "maxOpenFundedUnassignedAmountMinorPerBusiness",
      "Maximum business funded unassigned exposure",
      policy?.maxOpenFundedUnassignedAmountMinorPerBusiness,
      currency
    ),
    integer(
      prefix + "maxAdvanceBookingDays",
      "Maximum advance booking days",
      policy?.maxAdvanceBookingDays,
      1
    ),
  ];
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

  if (
    !active &&
    operational &&
    catalogue?.currency === country.currency
  ) {
    actions.push(
      countryAction(
        "Activate Country",
        BASE + "/countries/" + code + "/activate"
      )
    );
  }

  if (active && operational && !isDefault) {
    actions.push(
      countryAction(
        "Set as Default",
        BASE + "/countries/" + code + "/default"
      )
    );
  }

  return {
    code,
    name: catalogue?.name || code,
    currency: country.currency,
    isDefault,
    active,
    status: active ? "Active" : "Inactive",
    statusClass: active ? "bg-success" : "bg-secondary",
    editUrl: PAGE + "?country=" + encodeURIComponent(code) +
      "#country-configuration",
    actions,
    activationRestricted:
      !active &&
      (!operational || catalogue?.currency !== country.currency),
    retirementRestricted: active && !isDefault,
  };
}

function buildPage(document, query = {}) {
  const settings = typeof document.toObject === "function"
    ? document.toObject()
    : document;

  const countries = Array.isArray(settings.countrySettings)
    ? settings.countrySettings
    : [];

  const configuredCodes = new Set(
    countries.map((country) => country.countryCode)
  );

  const availableCountries = getAllCountries()
    .filter((country) => !configuredCodes.has(country.code))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((country) => ({
      value: country.code,
      label: country.name + " (" + country.currency + ")",
      currency: country.currency,
    }));

  const selected = countries.find(
    (country) =>
      typeof query.country === "string" &&
      country.countryCode === query.country
  ) || countries.find(
    (country) => country.countryCode === settings.defaultCountryCode
  ) || countries[0] || null;

  const facility = FACILITIES.find(
    (item) => item.value === query.facility
  ) || FACILITIES[0];

  const revision =
    Number.isSafeInteger(settings.__v) &&
    settings.__v >= 0
      ? settings.__v
      : null;

  const countryForms = [];

  if (selected) {
    const countryUrl =
      BASE + "/countries/" + selected.countryCode;

    countryForms.push(
      form(
        "platform-fee",
        "Platform Fee",
        "Employer-side fee applied to new Shift pricing.",
        countryUrl + "/platform-fee",
        [
          rate(
            "platformFeeRate",
            "Employer platform fee",
            selected.platformFeeRate
          ),
        ]
      ),

      form(
        "financial-limits",
        "Financial Limits",
        "Configure external top-up and withdrawal thresholds.",
        countryUrl + "/financial-limits",
        financialFields(selected, selected.currency)
      ),

      form(
        "protected-shifts",
        "Protected Shift Limits: " + facility.label,
        "Configure facility-specific booking and financial exposure limits.",
        countryUrl + "/protected-shift-limits/" + facility.value,
        protectedFields(
          selected.protectedShiftLimits?.[facility.value],
          selected.currency
        )
      )
    );
  }

  const cancellation = settings.shiftCancellationPolicy || {};
  const jobs = settings.jobBoardPolicy || {};

  const policies = [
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
        boolean(
          "isEnabled",
          "Job Board availability",
          jobs.isEnabled
        ),
        boolean(
          "publicationEnabled",
          "Job publication availability",
          jobs.publicationEnabled
        ),
        field(
          "publicationMode",
          "Publication mode",
          jobs.publicationMode,
          "select",
          {
            options: [
              { value: "free", label: "Free" },
              { value: "paid", label: "Pay as you go" },
              { value: "subscription", label: "Subscription" },
              { value: "hybrid", label: "Hybrid" },
            ],
          }
        ),
      ]
    ),
  ];

  const weekdays = [
    "Sunday",
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday",
    "Friday",
    "Saturday",
  ];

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
      title: "Professional Settlement Schedule",
      notice:
        "Schedule changes require settlement execution-calendar reconciliation.",
      fields: [
        {
          label: "Payout day",
          value:
            weekdays[settings.professionalSettlementPayoutWeekday] ||
            "Unavailable",
        },
        {
          label: "Payout time",
          value: payoutTime,
        },
        {
          label: "Time zone",
          value:
            settings.professionalSettlementPayoutTimeZone ||
            "Unavailable",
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
      title: "Credits Policy",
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
        {
          label: "Free monthly credits",
          value: settings.freeMonthlyCredits ?? "Unavailable",
        },
        {
          label: "Normal application cost",
          value: settings.normalApplicationCreditCost ?? "Unavailable",
        },
        {
          label: "Urgent application cost",
          value: settings.urgentApplicationCreditCost ?? "Unavailable",
        },
        {
          label: "Boost application cost",
          value: settings.boostApplicationCreditCost ?? "Unavailable",
        },
      ],
    },
  ];

  const addCountryForm = availableCountries.length
    ? form(
        "add-country",
        "Configure New Country",
        "The country will initially remain inactive.",
        BASE + "/countries",
        [
          field(
            "countryCode",
            "Country",
            "",
            "select",
            { options: availableCountries }
          ),
          rate("platformFeeRate", "Employer platform fee", null),
          ...financialFields(null, "selected currency"),
        ],
        {
          method: "POST",
          submitLabel: "Configure Country",
          addCountry: true,
          groups: FACILITIES.map((item) => ({
            title: item.label + " Protected Shift Limits",
            fields: protectedFields(
              null,
              "selected currency",
              "protectedShiftLimits." + item.value + "."
            ),
          })),
        }
      )
    : null;

  return {
    pageUrl: PAGE,
    revision,
    canEdit: revision !== null,
    defaultCountryCode: settings.defaultCountryCode,
    defaultCurrency: settings.defaultCurrency,
    countries: countries.map(
      (country) => buildCountryView(country, settings)
    ),
    countryOptions: countries.map((country) => ({
      value: country.countryCode,
      label:
        (getCountryByCode(country.countryCode)?.name ||
          country.countryCode) +
        " (" + country.currency + ")",
      selected: country.countryCode === selected?.countryCode,
    })),
    facilityOptions: FACILITIES.map((item) => ({
      ...item,
      selected: item.value === facility.value,
    })),
    selectedCountryCode: selected?.countryCode || null,
    selectedCurrency: selected?.currency || null,
    addCountryForm,
    countryForms,
    policies,
    readOnlyPolicies,
  };
}

module.exports = { buildPage };
