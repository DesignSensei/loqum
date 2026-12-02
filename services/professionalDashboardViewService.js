// services/professionalDashboardViewService.js

const JobApplication = require("../models/JobApplication");
const Appointment = require("../models/Appointment");
const ShiftOccurrence = require("../models/ShiftOccurrence");
const Notification = require("../models/Notification");

const { formatStatus } = require("../utils/statusHelper");
const ProfessionalFinanceService = require("./professionalFinanceService");
const ProfessionalVerificationService = require("./professionalVerificationService");

function dateLabel(value, timeZone = "Africa/Lagos") {
  const date = new Date(value);
  if (!value || !Number.isFinite(date.getTime())) return "Schedule unavailable";
  try {
    return date.toLocaleString("en-NG", {
      timeZone: timeZone || "Africa/Lagos",
      dateStyle: "medium",
      timeStyle: "short",
    });
  } catch (_) {
    return date.toISOString();
  }
}

class ProfessionalDashboardViewService {
  static async getActivity(profile, wallet) {
    const now = new Date();
    const [earnings, applications, interviews, shifts, notifications] = await Promise.all([
      ProfessionalFinanceService.getSummary(profile._id, wallet),
      JobApplication.aggregate([
        { $match: { professional: profile._id } },
        { $group: { _id: "$status", count: { $sum: 1 } } },
      ]),
      Appointment.find({
        professional: profile._id,
        status: "scheduled",
        responseStatus: { $ne: "declined" },
        endAt: { $gt: now },
      })
        .sort({ startAt: 1 })
        .limit(5)
        .select("title startAt endAt timeZone responseStatus")
        .lean(),
      ShiftOccurrence.find({
        assignedProfessional: profile._id,
        assignmentStatus: "assigned",
        status: { $in: ["scheduled", "in_progress"] },
        endTime: { $gt: now },
      })
        .sort({ startTime: 1 })
        .limit(5)
        .populate({ path: "shift", select: "roleTitle" })
        .select("shift startTime endTime status")
        .lean(),
      Notification.find({ recipientUser: profile.user, status: "unread" })
        .sort({ createdAt: -1 })
        .limit(5)
        .select("title message actionUrl createdAt")
        .lean(),
    ]);
    const validity = ProfessionalVerificationService.getLicenceValidityState(profile);
    let licenceMessage;

    if (validity.expired) {
      const graceMessage = validity.withinGrace
        ? " Renewal grace ends " + validity.graceEndsOn + "."
        : "";

      licenceMessage =
        "Your licence has expired." +
        graceMessage +
        " The 30-day platform grace period does not authorise clinical work." +
        " Renew your licence to regain work eligibility.";
    } else if (profile.licenceVerificationStatus !== "verified") {
      licenceMessage =
        "Your licence requires verification before you can perform clinical work.";
    } else if (validity.current !== true) {
      licenceMessage =
        "Your current licence validity could not be confirmed." +
        " Review your verification details before accepting work.";
    } else if (validity.expiryISODate) {
      licenceMessage =
        "Your licence is current through " +
        validity.expiryISODate +
        ".";
    } else {
      licenceMessage =
        "Your lifetime practising licence is verified and current.";
    }

    return {
      earnings: wallet?.currency
        ? earnings
        : {
            ...earnings,
            available: "Unavailable",
            pendingEarnings: "Unavailable",
            held: "Unavailable",
          },

      licenceMessage,
      licenceAttention: validity.current !== true,
      applicationCount: applications.reduce((sum, item) => sum + item.count, 0),
      applicationStatuses: applications.map((item) => ({
        label: formatStatus(item._id || "unknown"),
        count: item.count,
      })),
      interviews: interviews.map((item) => ({
        title: item.title,
        date: dateLabel(item.startAt, item.timeZone),
        timeZone: item.timeZone || "Africa/Lagos",
        url: `/professional/job-appointments/${item._id}`,
      })),
      shifts: shifts.map((item) => ({
        title: item.shift?.roleTitle || "Shift",
        date: dateLabel(item.startTime),
        url: item.shift?._id
          ? `/professional/shifts/${item.shift._id}`
          : "/professional/shifts/my-shifts",
      })),
      notifications: notifications.map((item) => ({
        title: item.title,
        message: item.message,
        url: /^\/professional\/[A-Za-z0-9/?=&_#.-]*$/.test(item.actionUrl || "")
          ? item.actionUrl
          : null,
      })),
    };
  }
}

module.exports = ProfessionalDashboardViewService;
