// services/workspaceAccessService.js

const EmployerProfile = require("../models/EmployerProfile");
const EmployerMember = require("../models/EmployerMember");

const { getPostAuthRedirect } = require("../utils/routeHelper");

const ACCOUNT_OVERVIEW_URL = "/account/overview";

const BUSINESS_CLOSURE_URL =
  "/employer/business-profile?tab=closure";

function getId(value) {
  return value ? String(value._id || value) : "";
}

async function loadEmployerMember({ userId, businessId }) {
  if (!userId || !businessId) {
    return null;
  }

  return EmployerMember.findOne({
    user: userId,
    business: businessId,
    accountStatus: "active",
    isCurrent: true,
  }).lean();
}

async function resolveEmployerProfileAndMember(user) {
  if (
    !user ||
    !user._id ||
    user.role !== "employer" ||
    user.accountStatus !== "active" ||
    user.isVerified !== true
  ) {
    return {
      profile: null,
      employerMember: null,
    };
  }

  const ownedProfile = await EmployerProfile.findOne({
    user: user._id,
    accountStatus: { $ne: "closed" },
  });

  if (ownedProfile) {
    return {
      profile: ownedProfile,

      employerMember: await loadEmployerMember({
        userId: user._id,
        businessId: ownedProfile._id,
      }),
    };
  }

  if (user.employerProfile) {
    const businessId = getId(user.employerProfile);

    const member = await loadEmployerMember({
      userId: user._id,
      businessId,
    });

    if (!member) {
      return {
        profile: null,
        employerMember: null,
      };
    }

    const profile = await EmployerProfile.findOne({
      _id: businessId,
      accountStatus: { $ne: "closed" },
    });

    if (!profile) {
      return {
        profile: null,
        employerMember: null,
      };
    }

    return {
      profile,
      employerMember: member,
    };
  }

  return {
    profile: null,
    employerMember: null,
  };
}

// Workspace availability does not grant marketplace permissions.

async function resolveWorkspace(user, req = null) {
  const fallbackHome = getPostAuthRedirect(user, req);

  if (!user?._id || user.accountStatus === "closed") {
    return {
      mode: "guest",
      homeUrl: "/login",
    };
  }

  if (user.accountStatus !== "active") {
    return {
      mode: "restricted",
      homeUrl: fallbackHome,
    };
  }

  if (user.role === "admin") {
    return {
      mode: "admin_workspace",
      homeUrl: fallbackHome,
    };
  }

  if (user.isVerified !== true) {
    return {
      mode: "verification_required",
      homeUrl: fallbackHome,
    };
  }

  if (user.isOnboarded !== true) {
    return {
      mode: "onboarding",
      homeUrl: fallbackHome,
    };
  }

  if (user.role === "professional") {
    return {
      mode: "professional_workspace",
      homeUrl: fallbackHome,
    };
  }

  if (user.role !== "employer") {
    return {
      mode: "unavailable",
      homeUrl: "/login",
    };
  }

  const { profile, employerMember } =
    await resolveEmployerProfileAndMember(user);

  if (!profile) {
    return {
      mode: "account_only",
      homeUrl: ACCOUNT_OVERVIEW_URL,
    };
  }

  const isOwner = getId(profile.user) === getId(user._id);

  if (profile.accountStatus === "closing") {
    return isOwner
      ? {
          mode: "employer_closing",
          homeUrl: BUSINESS_CLOSURE_URL,
        }
      : {
          mode: "account_only",
          homeUrl: ACCOUNT_OVERVIEW_URL,
        };
  }

  if (
    ["active", "restricted", "suspended"].includes(profile.accountStatus) &&
    (isOwner || employerMember)
  ) {
    return {
      mode: "employer_workspace",
      homeUrl: "/employer/dashboard",
    };
  }

  return {
    mode: "account_only",
    homeUrl: ACCOUNT_OVERVIEW_URL,
  };
}

async function buildAccountOverview(user) {
  const [closedBusiness, removedMembership] = await Promise.all([
    EmployerProfile.exists({
      user: user._id,
      accountStatus: "closed",
    }),

    EmployerMember.exists({
      user: user._id,
      accountStatus: "removed",
      isCurrent: false,
    }),
  ]);

  let title = "No business workspace available";

  let message =
    "Your personal Loqum account remains active, but you do not currently have access to an employer business.";

  if (closedBusiness) {
    title = "Business closed";

    message =
      "A business you owned has been closed. Your personal Loqum account remains active.";
  } else if (removedMembership) {
    title = "Business membership ended";

    message =
      "Your previous business membership has ended. You can continue managing your personal Loqum account.";
  }

  return {
    title,
    message,
    accountStatus: "Active",
    businessAccess: "No business workspace",
    emailVerified: user.isVerified === true,
    twoFactorEnabled: user.twoFactorEnabled === true,
  };
}

module.exports = {
  ACCOUNT_OVERVIEW_URL,
  BUSINESS_CLOSURE_URL,
  loadEmployerMember,
  resolveEmployerProfileAndMember,
  resolveWorkspace,
  buildAccountOverview,
};
