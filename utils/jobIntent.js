// utils/jobIntent.js

// Match the existing seven-day session lifetime configured in server.js.
const JOB_INTENT_MAX_AGE_MILLISECONDS = 7 * 24 * 60 * 60 * 1000;
const JOB_PUBLICATION_ID_PATTERN = /^[a-f0-9]{24}$/i;

// A vacancy intent is an exact publication ID, never a caller-controlled redirect URL.
function readJobIntent(session) {
  const jobIntent = session?.jobIntent;
  const currentTimeMilliseconds = Date.now();

  if (
    !jobIntent ||
    typeof jobIntent.publicationId !== "string" ||
    !JOB_PUBLICATION_ID_PATTERN.test(jobIntent.publicationId) ||
    !Number.isFinite(jobIntent.issuedAt) ||
    jobIntent.issuedAt > currentTimeMilliseconds ||
    currentTimeMilliseconds - jobIntent.issuedAt >= JOB_INTENT_MAX_AGE_MILLISECONDS
  ) {
    return null;
  }

  return jobIntent;
}

function rememberJobIntent(req, publicationId) {
  if (
    req.session &&
    typeof publicationId === "string" &&
    JOB_PUBLICATION_ID_PATTERN.test(publicationId)
  ) {
    req.session.jobIntent = {
      publicationId: publicationId.toLowerCase(),
      issuedAt: Date.now(),
    };
  }
}

function getJobIntentReturnUrl(req, user) {
  const jobIntent = readJobIntent(req?.session);

  if (
    !jobIntent ||
    user?.role !== "professional" ||
    user.accountStatus !== "active" ||
    user.isVerified !== true ||
    user.isOnboarded !== true
  ) {
    return null;
  }

  return `/professional/jobs/${jobIntent.publicationId}#apply`;
}

module.exports = { readJobIntent, rememberJobIntent, getJobIntentReturnUrl };
