// utils/googleOAuthErrors.js

// Only application-owned codes/messages may reach redirects, logs or HTML.
const messages = Object.freeze({
  google_auth_failed: "Google sign-in could not be completed. Please try again.",

  google_auth_invalid:
    "Your Google sign-in session expired or did not match this browser. Start again from this login page.",

  google_email_unverified:
    "Google could not verify your email address. Choose a Google account with a verified email.",

  google_identity_missing: "Google did not return the required account details. Please try again.",

  google_account_mismatch:
    "This Google account cannot be used for this LOQUM login. Use the original sign-in method and account.",

  google_signup_required:
    "Select an account type on the signup page before creating a Google account.",

  google_names_missing:
    "Google did not provide your first and last names. Please register using email and password.",

  invalid_invite:
    "This invitation cannot be used with the selected account. Check the invitation and try again.",

  account_unavailable:
    "This account is not currently permitted to sign in. Please contact support.",

  otp_failed: "The verification code could not be sent. Please wait 60 seconds and try again.",
});

function getGoogleOAuthErrorMessage(code) {
  return typeof code === "string" && Object.hasOwn(messages, code) ? messages[code] : null;
}

function getGoogleOAuthFailureCode(info) {
  return getGoogleOAuthErrorMessage(info?.code) ? info.code : "google_auth_failed";
}

module.exports = {
  getGoogleOAuthErrorMessage,
  getGoogleOAuthFailureCode,
};
