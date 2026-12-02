// controllers/professionalController.js

const ProfessionalService = require("../services/professionalService");
const ProfessionalProfileService = require("../services/professionalProfileService");

// ───────────────────── AVAILABILITY FORM HELPERS ─────────────────────

function isAvailabilityValidationError(error) {
  return (
    error?.statusCode === 400 || error?.name === "ValidationError" || error?.name === "CastError"
  );
}

function getAvailabilityErrorMessage(error) {
  if (error?.name === "CastError") {
    return "Please review the supplied availability information.";
  }

  if (error?.name !== "ValidationError") {
    return error?.message || "Invalid availability information.";
  }

  const messages = Object.values(error.errors || {})
    .map((item) => item.message)
    .filter(Boolean);

  return messages.length > 0
    ? [...new Set(messages)].join(" ")
    : "Please review your availability information and try again.";
}

// ───────────────────── PROFILE PAGE RENDERER ─────────────────────

/**
 * Shared renderer for professional profile requests.
 *
 * All view models are prepared by ProfessionalProfileService.
 *
 * On availability validation failure, submitted form values
 * are restored for presentation without modifying the
 * persisted professional profile.
 *
 * CSRF tokens are supplied globally through res.locals.
 */

async function renderProfessionalProfile(
  req,
  res,
  {
    activeTab = "overview",
    saved = false,
    errorMessage = null,
    statusCode = 200,
    submittedAvailability = null,
  } = {}
) {
  res.set({
    "Cache-Control": "no-store, no-cache, must-revalidate, private",
    Pragma: "no-cache",
    Expires: "0",
  });

  const profileData = await ProfessionalProfileService.getProfileData({
    actorUser: req.user,
    professionalProfile: req.professionalProfile,
    activeTab,
    submittedAvailability,
  });

  return res.status(statusCode).render("professional/profile/index", {
    layout: "layouts/app-layout",

    title: "My Profile",

    breadcrumbs: [
      {
        label: "Home",
        url: "/professional/dashboard",
      },
      {
        label: "My Profile",
        url: null,
      },
    ],

    scripts: '<script src="/js/professional/profile.js"></script>',

    ...profileData,

    saved,
    errorMessage,
  });
}

// ───────────────────── PROFESSIONAL DASHBOARD ─────────────────────

exports.getDashboard = async (req, res, next) => {
  try {
    const dashboardData = await ProfessionalService.getDashboardData(req.professionalProfile);

    return res.render("professional/dashboard/index", {
      layout: "layouts/app-layout",

      title: "Dashboard",

      breadcrumbs: [
        {
          label: "Home",
          url: "/professional/dashboard",
        },
        {
          label: "Dashboard",
          url: null,
        },
      ],

      ...dashboardData,
    });
  } catch (error) {
    return next(error);
  }
};

// ───────────────────── PROFESSIONAL PROFILE ─────────────────────

/**
 * GET /professional/profile
 *
 * Supported tabs are validated by ProfessionalProfileService.
 */

exports.getProfile = async (req, res, next) => {
  try {
    const activeTab = typeof req.query.tab === "string" ? req.query.tab : "overview";

    const saved = activeTab === "availability" && req.query.saved === "1";

    return await renderProfessionalProfile(req, res, {
      activeTab,
      saved,
    });
  } catch (error) {
    return next(error);
  }
};

// ───────────────────── UPDATE AVAILABILITY ─────────────────────

/**
 * POST /professional/profile/availability
 *
 * ProfessionalProfileService owns:
 * - Profile ownership validation;
 * - Availability status validation;
 * - Weekly and specific-date validation;
 * - Approved availability field updates;
 * - Preservation of inactive-mode preferences;
 * - Persistence through Mongoose document save().
 *
 * This controller handles HTTP responses and form feedback.
 */

exports.postUpdateAvailability = async (req, res, next) => {
  try {
    await ProfessionalProfileService.updateAvailability({
      actorUser: req.user,
      data: req.body,
    });

    return res.redirect(303, "/professional/profile?tab=availability&saved=1");
  } catch (error) {
    if (!isAvailabilityValidationError(error)) {
      return next(error);
    }

    try {
      return await renderProfessionalProfile(req, res, {
        activeTab: "availability",
        saved: false,
        errorMessage: getAvailabilityErrorMessage(error),
        statusCode: 400,
        submittedAvailability: req.body,
      });
    } catch (renderError) {
      return next(renderError);
    }
  }
};
