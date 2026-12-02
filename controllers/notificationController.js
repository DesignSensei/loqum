const NotificationService = require("../services/notificationService");
const logger = require("../utils/logger");

const {
  normalizeNotificationDestination,
} = require("../utils/notificationDestination");

function wantsJson(req) {
  return String(req.headers.accept || "")
    .includes("application/json");
}

function getBackUrl(req) {
  const referer = req.get("Referer");

  if (typeof referer !== "string") return "/";

  try {
    const url = new URL(referer);
    const host = req.get("Host");

    if (
      !["http:", "https:"].includes(url.protocol) ||
      !host ||
      url.host.toLowerCase() !== host.toLowerCase()
    ) {
      return "/";
    }

    return normalizeNotificationDestination(
      url.pathname + url.search + url.hash
    ) || "/";
  } catch {
    return "/";
  }
}

function buildUnreadView(unreadCount) {
  if (
    !Number.isSafeInteger(unreadCount) ||
    unreadCount < 0
  ) {
    throw new Error("Invalid unread notification count.");
  }

  return {
    unreadCount,
    unreadCountText:
      unreadCount > 9 ? "9+" : String(unreadCount),
    unreadBadgeText: unreadCount + " new",
    hasUnread: unreadCount > 0,
  };
}

function respondError(req, res, status, message, code) {
  res.set("Cache-Control", "no-store");

  if (wantsJson(req)) {
    return res.status(status).json({
      success: false,
      code,
      message,
    });
  }

  return res.status(status).type("text/plain").send(message);
}

function logFailure(context, error) {
  logger.error(context, {
    name: error?.name || "Error",
    code: error?.code || null,
  });
}

exports.markNotificationAsRead = async (req, res) => {
  res.set("Cache-Control", "no-store");

  const notificationId = req.params.notificationId;

  if (
    typeof notificationId !== "string" ||
    !/^[a-f0-9]{24}$/i.test(notificationId)
  ) {
    return respondError(
      req,
      res,
      400,
      "Invalid notification identifier.",
      "INVALID_NOTIFICATION_ID"
    );
  }

  if (!req.user?._id) {
    return respondError(
      req,
      res,
      401,
      "Please sign in again.",
      "AUTHENTICATION_REQUIRED"
    );
  }

  try {
    const notification =
      await NotificationService.markNotificationAsRead({
        notificationId,
        recipientUser: req.user._id,
      });

    if (!notification) {
      return respondError(
        req,
        res,
        404,
        "Notification not found.",
        "NOTIFICATION_NOT_FOUND"
      );
    }

    if (!wantsJson(req)) {
      return res.redirect(303, getBackUrl(req));
    }

    const unreadCount =
      await NotificationService.countUnreadNotifications(
        req.user._id
      );

    return res.json({
      success: true,
      message: "Notification marked as read.",
      notificationId,
      ...buildUnreadView(unreadCount),
    });
  } catch (error) {
    logFailure("Notification read-state update failed.", error);

    return respondError(
      req,
      res,
      500,
      "Unable to confirm the notification update. Refresh the page and try again.",
      "NOTIFICATION_UPDATE_FAILED"
    );
  }
};

exports.markAllNotificationsAsRead = async (req, res) => {
  res.set("Cache-Control", "no-store");

  if (!req.user?._id) {
    return respondError(
      req,
      res,
      401,
      "Please sign in again.",
      "AUTHENTICATION_REQUIRED"
    );
  }

  try {
    await NotificationService.markAllUserNotificationsAsRead(
      req.user._id
    );

    if (!wantsJson(req)) {
      return res.redirect(303, getBackUrl(req));
    }

    const unreadCount =
      await NotificationService.countUnreadNotifications(
        req.user._id
      );

    return res.json({
      success: true,
      message: unreadCount
        ? "Notifications marked as read. New unread notifications are available."
        : "All notifications marked as read.",
      ...buildUnreadView(unreadCount),
    });
  } catch (error) {
    logFailure("Notification bulk read-state update failed.", error);

    return respondError(
      req,
      res,
      500,
      "Unable to confirm the notification update. Refresh the page and try again.",
      "NOTIFICATION_UPDATE_FAILED"
    );
  }
};
