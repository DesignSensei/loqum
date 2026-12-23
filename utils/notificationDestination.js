// utils/notificationDestination.js

const LEGACY_PATHS = Object.freeze({
  "/professional/wallet": "/professional/billing",
  "/professional/earnings": "/professional/billing",
  "/employer/wallet": "/employer/billing",
  "/professional/shifts/my": "/professional/shifts/my-shifts",
});

function normalizeNotificationDestination(value) {
  if (typeof value !== "string") return null;

  const destination = value.trim();

  if (
    !destination ||
    !destination.startsWith("/") ||
    destination.startsWith("//") ||
    /[\u0000-\u001f\u007f\\]/.test(destination) ||
    /^\/(?:%2f|%5c)/i.test(destination)
  ) {
    return null;
  }

  try {
    const base = "http://loqum.invalid";
    const url = new URL(destination, base);

    if (
      url.origin !== base ||
      url.pathname.startsWith("//") ||
      /^\/(?:%2f|%5c)/i.test(url.pathname)
    ) {
      return null;
    }

    const pathname = Object.prototype.hasOwnProperty.call(LEGACY_PATHS, url.pathname)
      ? LEGACY_PATHS[url.pathname]
      : url.pathname;

    return pathname + url.search + url.hash;
  } catch {
    return null;
  }
}

module.exports = {
  normalizeNotificationDestination,
};
