// services/adminDashboardService.js

const User = require("../models/User");
const EmployerProfile = require("../models/EmployerProfile");
const ProfessionalProfile = require("../models/ProfessionalProfile");

const AdminUserQueryService = require("./adminUserQueryService");

function formatCount(value) {
  if (!Number.isSafeInteger(value) || value < 0) {
    return "Unavailable";
  }

  return new Intl.NumberFormat("en-NG").format(value);
}

function metric(label, count, description, url, icon) {
  return {
    label,
    value: formatCount(count),
    description,
    url,
    icon,
  };
}

function workspace(title, description, url, icon) {
  return {
    title,
    description,
    url,
    icon,
  };
}

class AdminDashboardService {
  static async getDashboard({ adminUserId }) {
    await AdminUserQueryService.assertAdmin(adminUserId);

    const [
      employerAccounts,
      professionalAccounts,
      employerCACReviews,
      licenceSubmissions,
      professionalApprovals,
    ] = await Promise.all([
      User.countDocuments({
        role: "employer",
      }),

      User.countDocuments({
        role: "professional",
      }),

      EmployerProfile.countDocuments({
        cacVerificationStatus: {
          $in: ["pending", "needs_review"],
        },
      }),

      ProfessionalProfile.countDocuments({
        licencePendingDocumentSubmittedAt: {
          $type: "date",
        },
      }),

      ProfessionalProfile.countDocuments({
        professionalApprovalStatus: {
          $in: ["pending", "needs_review"],
        },
      }),
    ]);

    return {
      metrics: [
        metric(
          "Employer Accounts",
          employerAccounts,
          "All registered employer accounts",
          "/admin/users?role=employer",
          "ki-shop"
        ),

        metric(
          "Professional Accounts",
          professionalAccounts,
          "All registered professional accounts",
          "/admin/users?role=professional",
          "ki-people"
        ),

        metric(
          "CAC Pending or Needs Review",
          employerCACReviews,
          "Employer profiles with these recorded CAC statuses",
          "/admin/employer-verifications",
          "ki-shield-search"
        ),

        metric(
          "Licence Submissions",
          licenceSubmissions,
          "Profiles with a pending licence submission date",
          "/admin/professional-verifications",
          "ki-document"
        ),

        metric(
          "Pending Professional Approvals",
          professionalApprovals,
          "Profiles pending approval or requiring review",
          "/admin/professional-verifications",
          "ki-shield-tick"
        ),
      ],

      workspaceGroups: [
        {
          title: "Verification and Users",
          workspaces: [
            workspace(
              "Employer Verification",
              "CAC evidence and facility operating permits",
              "/admin/employer-verifications",
              "ki-shield-tick"
            ),

            workspace(
              "Professional Verification",
              "Licence reviews, NIN evidence and final approval",
              "/admin/professional-verifications",
              "ki-profile-circle"
            ),

            workspace(
              "User Directory",
              "Registered accounts and onboarding information",
              "/admin/users",
              "ki-people"
            ),
          ],
        },

        {
          title: "Marketplace Operations",
          workspaces: [
            workspace(
              "Shifts",
              "Browse and oversee posted Shifts",
              "/admin/shifts",
              "ki-calendar-tick"
            ),

            workspace(
              "Shifts Needing Attention",
              "Review the operational attention queue",
              "/admin/shifts/attention",
              "ki-information-5"
            ),

            workspace(
              "Shift Cancellations",
              "Inspect cancellation records and outcomes",
              "/admin/shifts/cancellations",
              "ki-cross-circle"
            ),

            workspace(
              "Cases",
              "Review claims, disputes and resolutions",
              "/admin/cases",
              "ki-notepad-edit"
            ),

            workspace(
              "Jobs",
              "Permanent Job postings and publications",
              "/admin/jobs",
              "ki-shop"
            ),

            workspace(
              "Job Applications",
              "Oversee permanent Job applications",
              "/admin/job-applications",
              "ki-document"
            ),

            workspace(
              "Interviews",
              "Review scheduled interviews and appointment history",
              "/admin/job-appointments",
              "ki-calendar"
            ),
          ],
        },

        {
          title: "Financial and Commercial Oversight",
          workspaces: [
            workspace(
              "Financial Obligations",
              "Inspect financial records and execution states",
              "/admin/financial-obligations",
              "ki-wallet"
            ),

            workspace(
              "Refund Recovery",
              "Review authorised refund recovery workflows",
              "/admin/refund-recovery",
              "ki-arrows-circle"
            ),

            workspace(
              "Employer Subscriptions",
              "Review employer subscription records",
              "/admin/subscriptions",
              "ki-credit-cart"
            ),

            workspace(
              "Subscription Plans",
              "Manage subscription product configuration",
              "/admin/subscription-plans",
              "ki-setting-2"
            ),
          ],
        },

        {
          title: "Platform Administration",
          workspaces: [
            workspace(
              "Platform Settings",
              "Country configuration and operational policies",
              "/admin/platform-settings/manage",
              "ki-setting-2"
            ),
          ],
        },
      ],
    };
  }
}

module.exports = AdminDashboardService;
