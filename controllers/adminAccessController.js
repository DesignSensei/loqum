// controllers/adminAccessController.js

const NavigationTabsHelper = require("../services/helpers/navigationTabsHelper");
const AdminAccessService = require("../services/adminAccessService");
const AdminUserViewService = require("../services/adminUserViewService");

const PAGE = "/admin/administrators";

const NOTICES = Object.freeze({
  invited: "Invitation sent.",
  resent: "Invitation resent.",
  delivery_failed: "Invitation saved, but email delivery failed. Use Resend invitation.",
  updated: "Administrator access updated.",
});

// ───────── Response helpers ─────────

async function renderPage(req, res, { error = null, status = 200, notice = null } = {}) {
  const administratorsView = await AdminAccessService.list(req.user._id);

  res.set("Cache-Control", "no-store, private");

  return res.status(status).render("admin/administrators/index", {
    layout: "layouts/app-layout",
    title: "Administrators",
    csrfToken: req.csrfToken(),

    breadcrumbs: [
      { label: "Home", url: "/admin/dashboard" },
      { label: "Administrators", url: null },
    ],

    administratorsView,

    navigation: NavigationTabsHelper.directory(
      AdminUserViewService.buildRoleTabs("admin"),
      true
    ),

    error,
    notice,

    scripts: "",
  });
}

function mutate(action) {
  return async (req, res, next) => {
    try {
      const notice = await action(req);

      return res.redirect(303, `${PAGE}?notice=${notice}`);
    } catch (error) {
      if (
        !Number.isInteger(error.statusCode) ||
        error.statusCode < 400 ||
        error.statusCode >= 500
      ) {
        return next(error);
      }

      try {
        return await renderPage(req, res, {
          error: error.message,
          status: error.statusCode,
        });
      } catch (renderError) {
        return next(renderError);
      }
    }
  };
}

// ───────── GET routes ─────────

exports.getPage = async (req, res, next) => {
  try {
    const key = req.query.notice;

    const notice = typeof key === "string" && Object.hasOwn(NOTICES, key) ? NOTICES[key] : null;

    return await renderPage(req, res, { notice });
  } catch (error) {
    return next(error);
  }
};

// ───────── POST routes ─────────

exports.invite = mutate(async (req) => {
  const { firstName, lastName, email, level } = req.body || {};

  const result = await AdminAccessService.invite({
    actorId: req.user._id,
    firstName,
    lastName,
    email,
    level,
  });

  return result.delivered ? "invited" : "delivery_failed";
});

exports.resend = mutate(async (req) => {
  const result = await AdminAccessService.resend({
    actorId: req.user._id,
    targetId: req.params.adminId,
  });

  return result.delivered ? "resent" : "delivery_failed";
});

exports.change = mutate(async (req) => {
  const { action, level } = req.body || {};

  await AdminAccessService.change({
    actorId: req.user._id,
    targetId: req.params.adminId,
    action,
    level,
  });

  return "updated";
});
