// utils/adminAccess.js

"use strict";

const LEVELS = Object.freeze(["admin", "super_admin"]);

function levelOf(user) {
  return user?.role === "admin" && user.adminLevel === "super_admin" ? "super_admin" : "admin";
}
function sessionVersion(user) {
  const value = user?.adminSessionVersion;
  if (value == null) return 0;
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}
function activeAdmin(user) {
  return Boolean(
    user &&
    user.role === "admin" &&
    user.accountStatus === "active" &&
    user.isVerified === true &&
    user.adminInvitationPending !== true &&
    sessionVersion(user) !== null
  );
}
function superAdmin(user) {
  return activeAdmin(user) && levelOf(user) === "super_admin";
}
function sessionMatches(user, serialized) {
  if (!user) return false;
  if (user.role !== "admin") return typeof serialized === "string";
  if (user.adminInvitationPending === true) return false;
  const version = sessionVersion(user);
  const stored =
    serialized &&
    typeof serialized === "object" &&
    Object.prototype.hasOwnProperty.call(serialized, "adminVersion")
      ? serialized.adminVersion
      : 0;
  return version !== null && Number.isSafeInteger(stored) && stored === version;
}
module.exports = { LEVELS, levelOf, sessionVersion, activeAdmin, superAdmin, sessionMatches };
