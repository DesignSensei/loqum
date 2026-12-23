// utils/licenceReviewToken.js

const { createHash } = require("node:crypto");

function getLicenceReviewToken(reference) {
  if (typeof reference !== "string" || !reference.trim()) {
    return null;
  }

  return createHash("sha256").update(reference, "utf8").digest("hex");
}

function isLicenceReviewToken(value) {
  return typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
}

module.exports = {
  getLicenceReviewToken,
  isLicenceReviewToken,
};
