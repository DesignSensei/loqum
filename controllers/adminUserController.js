// controllers/adminUserController.js

const NavigationTabsHelper = require("../services/helpers/navigationTabsHelper");
const AdminUserQueryService = require("../services/adminUserQueryService");
const AdminUserViewService = require("../services/adminUserViewService");

const logger = require("../utils/logger");

// ───────── Response helpers ─────────

function setNoStoreHeaders(res) {
  res.set({
    "Cache-Control": "no-store, no-cache, must-revalidate, private",
    Pragma: "no-cache",
    Expires: "0",
  });
}

function sendError(res, error, operation) {
  setNoStoreHeaders(res);

  const statusCode =
    Number.isInteger(error.statusCode) && error.statusCode >= 400 && error.statusCode < 500
      ? error.statusCode
      : 500;

  if (statusCode === 500) {
    logger.error(`${operation}: ADMIN_USER_REQUEST_FAILED`);
  }

  return res.status(statusCode).json({
    success: false,
    message: statusCode === 500 ? "Unable to complete the user management request." : error.message,
  });
}

// ───────── Admin user pages ─────────

// Render the employer or professional directory.
exports.getUsersPage = async (req, res, next) => {
  try {
    const usersData = await AdminUserQueryService.listUsers({
      adminUserId: req.user?._id,
      role: req.query.role,
      search: req.query.search,
      status: req.query.status,
      accountStatus: req.query.accountStatus,
      page: req.query.page,
      limit: req.query.limit,
    });

    const usersView = AdminUserViewService.buildDirectoryView(usersData);

    const roleMetadata = AdminUserViewService.getRoleMetadata(usersView.role);

    setNoStoreHeaders(res);

    return res.render("admin/users/index", {
      navigation: NavigationTabsHelper.directory(usersView.navigation),

      layout: "layouts/app-layout",
      title: roleMetadata.plural,

      breadcrumbs: [
        {
          label: "Home",
          url: "/admin/dashboard",
        },
        {
          label: roleMetadata.plural,
          url: null,
        },
      ],

      csrfToken: req.csrfToken(),

      usersView,

      scripts: "",
    });
  } catch (error) {
    return next(error);
  }
};

// Render an individual user's details.
exports.getUserDetailsPage = async (req, res, next) => {
  try {
    const userData = await AdminUserQueryService.getUserDetails({
      adminUserId: req.user?._id,
      userId: req.params.userId,
    });

    const userView = AdminUserViewService.buildUserDetailsView(userData);

    const profileId = String(userView.profileId || "");

    const verificationManagementUrl =
      /^[a-f0-9]{24}$/i.test(profileId)
        ? userView.role === "professional"
          ? `/admin/professional-verifications?professional=${encodeURIComponent(profileId)}`
          : userView.role === "employer"
            ? `/admin/employer-verifications?employer=${encodeURIComponent(profileId)}`
            : null
        : null;

    const roleMetadata = AdminUserViewService.getRoleMetadata(userView.role);

    setNoStoreHeaders(res);

    return res.render("admin/users/show", {
      navigation: NavigationTabsHelper.userDetails(userView.tabs),

      layout: "layouts/app-layout",
      title: userView.heading,

      breadcrumbs: [
        {
          label: "Home",
          url: "/admin/dashboard",
        },
        {
          label: roleMetadata.plural,
          url: userView.backUrl,
        },
        {
          label: userView.heading,
          url: null,
        },
      ],

      csrfToken: req.csrfToken(),

      userView,
      verificationManagementUrl,

      scripts: `

      `,
    });
  } catch (error) {
    return next(error);
  }
};

// ───────── Admin user data ─────────

// Return the filtered directory and summary.
exports.getUsersData = async (req, res) => {
  try {
    const result = await AdminUserQueryService.listUsers({
      adminUserId: req.user?._id,
      role: req.query.role,
      search: req.query.search,
      status: req.query.status,
      accountStatus: req.query.accountStatus,
      page: req.query.page,
      limit: req.query.limit,
    });

    setNoStoreHeaders(res);

    return res.status(200).json({
      success: true,
      data: result,
    });
  } catch (error) {
    return sendError(res, error, "Get admin users data");
  }
};

// Return an individual user's profile and verification.
exports.getUserDetailsData = async (req, res) => {
  try {
    const result = await AdminUserQueryService.getUserDetails({
      adminUserId: req.user?._id,
      userId: req.params.userId,
    });

    setNoStoreHeaders(res);

    return res.status(200).json({
      success: true,
      data: result,
    });
  } catch (error) {
    return sendError(res, error, "Get admin user details");
  }
};

/*
 * Read-only directory lookup for administrator filters.
 * Mounted behind the existing active-admin middleware.
 */
exports.getFilterOptions = async (req, res, next) => {
  res.set("Cache-Control", "no-store, private");

  try {
    if (!req.user?._id || req.user.role !== "admin") {
      return res.status(403).json({
        message: "Admin access is required."
      });
    }

    const EmployerProfile = require("../models/EmployerProfile");
    const Branch = require("../models/Branch");

    const kind = req.query.kind;
    const term = req.query.q ?? "";
    const selectedId = req.query.id ?? "";
    const employer = req.query.employer ?? "";
    const page = Number(req.query.page || 1);

    const validId = value =>
      typeof value === "string" &&
      /^[a-f0-9]{24}$/i.test(value);

    if (
      !["employer", "branch"].includes(kind) ||
      typeof term !== "string" ||
      term.length > 100 ||
      typeof selectedId !== "string" ||
      (selectedId && !validId(selectedId)) ||
      typeof employer !== "string" ||
      (employer && !validId(employer)) ||
      !Number.isSafeInteger(page) ||
      page < 1 ||
      page > 100
    ) {
      return res.status(400).json({
        message: "Invalid filter lookup."
      });
    }

    const query = {};

    if (kind === "branch" && employer) {
      query.business = employer;
    }

    const search = term.trim();

    if (selectedId) {
      query._id = selectedId;
    } else if (validId(search)) {
      query._id = search;
    } else if (search.length >= 2) {
      const escaped = search.replace(
        /[.*+?^${}()|[\]\\]/g,
        "\\$&"
      );

      query[kind === "employer" ? "businessName" : "name"] =
        new RegExp(escaped, "i");
    } else if (!(kind === "branch" && employer)) {
      return res.json({
        results: [],
        pagination: { more: false }
      });
    }

    const pageSize = 20;
    const Model = kind === "employer" ? EmployerProfile : Branch;
    const nameField = kind === "employer" ? "businessName" : "name";

    let recordsQuery = Model.find(query)
      .select(kind === "employer"
        ? "_id businessName"
        : "_id name business")
      .sort({ [nameField]: 1, _id: 1 })
      .skip(selectedId ? 0 : (page - 1) * pageSize)
      .limit(selectedId ? 1 : pageSize + 1);

    if (kind === "branch") {
      recordsQuery = recordsQuery.populate(
        "business",
        "businessName"
      );
    }

    const records = await recordsQuery.lean();

    return res.json({
      results: records.slice(0, pageSize).map(record => ({
        id: String(record._id),
        text: kind === "employer"
          ? record.businessName || "Unnamed employer"
          : (record.name || "Unnamed branch") +
            (record.business?.businessName
              ? " - " + record.business.businessName
              : "")
      })),
      pagination: {
        more: !selectedId &&
          page < 100 &&
          records.length > pageSize
      }
    });
  } catch (error) {
    return next(error);
  }
};
