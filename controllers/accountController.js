// controllers/accountController.js

const BusinessRegistration = require("../services/businessRegistrationService");

const AccountService = require("../services/accountService");
const SensitiveActionOTPService = require("../services/sensitiveActionOTPService");
const logger = require("../utils/logger");
const { resolveWorkspace, buildAccountOverview } = require("../services/workspaceAccessService");
const { getCurrentUser, refreshSessionUser, saveSession } = require("../utils/sessionHelper");

function sendBadRequest(res, message) {
  return res.status(400).json({
    success: false,
    message,
  });
}

exports.getOverview = async (req, res, next) => {
  res.set("Cache-Control", "no-store");

  try {
    const user = getCurrentUser(req);

    if (!user) {
      return res.redirect("/login");
    }

    const workspace = await resolveWorkspace(user);

    if (workspace.mode !== "account_only") {
      return res.redirect(workspace.homeUrl);
    }

    const accountOverview = await buildAccountOverview(user);

    res.locals.workspaceMode = workspace.mode;
    res.locals.userHome = workspace.homeUrl;

    return res.render("account/overview", {
      businessRegistrationAvailable: await BusinessRegistration.canStartRepeat(req.user?._id),
      layout: "layouts/app-layout",
      title: "Account Overview",

      breadcrumbs: [
        {
          label: "Account Overview",
          url: null,
        },
      ],

      accountOverview,
    });
  } catch (error) {
    return next(error);
  }
};

exports.getSettings = async (req, res, next) => {
  try {
    const currentUser = getCurrentUser(req);

    if (!currentUser) {
      return res.redirect("/login");
    }

    const accountSettingsView = AccountService.buildSettingsView(currentUser, {
      employerMember: req.employerMember,
      employerContext: req.employerContext,
    });

    return res.render("account/settings", {
      layout: "layouts/app-layout",
      title: "Account Settings",

      breadcrumbs: [
        {
          label: "Home",
          url: res.locals.userHome,
        },
        {
          label: "Account Settings",
        },
      ],

      accountSettingsView,

      scripts: `
        <script src="/js/shared/closure.js"></script>
        <script src="/js/account/settings.js"></script>
      `,
    });
  } catch (error) {
    next(error);
  }
};

exports.postUpdateProfile = async (req, res) => {
  try {
    const currentUser = getCurrentUser(req);

    if (!currentUser) {
      return sendBadRequest(res, "You must be logged in.");
    }

    const updatedUser = await AccountService.updateProfile({
      userId: currentUser._id,
      data: req.body,
    });

    await refreshSessionUser(req, updatedUser);

    return res.json({
      success: true,
      message: "Contact information updated successfully.",
      redirectUrl: "/account/settings",
    });
  } catch (error) {
    logger.error("Update account profile error:", error);

    return sendBadRequest(res, error.message || "Unable to update contact information.");
  }
};

exports.postUpdateProfilePhoto = async (req, res) => {
  try {
    const currentUser = getCurrentUser(req);

    if (!currentUser) {
      return sendBadRequest(res, "You must be logged in.");
    }

    if (!req.file) {
      return sendBadRequest(res, "Please select a profile photo.");
    }

    const photoUrl = `/uploads/users/${req.file.filename}`;

    const updatedUser = await AccountService.updateProfilePhoto({
      userId: currentUser._id,
      photoUrl,
    });

    await refreshSessionUser(req, updatedUser);

    return res.json({
      success: true,
      message: "Profile photo updated successfully.",
      photoUrl,
      redirectUrl: "/account/settings",
    });
  } catch (error) {
    logger.error("Update profile photo error:", error);

    return sendBadRequest(res, error.message || "Unable to update profile photo.");
  }
};

exports.postUpdatePassword = async (req, res) => {
  try {
    const currentUser = getCurrentUser(req);

    if (!currentUser) {
      return sendBadRequest(res, "You must be logged in.");
    }

    await AccountService.updatePassword({
      userId: currentUser._id,
      data: req.body,
    });

    return res.json({
      success: true,
      message: "Password updated successfully.",
      redirectUrl: "/account/settings",
    });
  } catch (error) {
    logger.error("Update password error:", error);

    return sendBadRequest(res, error.message || "Unable to update password.");
  }
};

exports.postSendChangeEmailOTP = async (req, res) => {
  try {
    const currentUser = getCurrentUser(req);

    if (!currentUser) {
      return sendBadRequest(res, "You must be logged in.");
    }

    const result = await AccountService.sendChangeEmailOTP({
      userId: currentUser._id,
      newEmail: req.body.newEmail,
      sessionId: req.sessionID,
    });

    req.session.pendingEmailChange = {
      newEmail: result.newEmail,
    };

    await saveSession(req);

    return res.json({
      success: true,
      message: "Verification codes sent to your current and new email addresses.",
    });
  } catch (error) {
    logger.error("Send change email OTP error:", error);

    return res
      .status([400, 403, 429, 502, 503].includes(error.statusCode) ? error.statusCode : 400)
      .json({ success: false, code: error.code, message: error.message || "Unable to send OTP." });
  }
};

exports.postConfirmEmailChange = async (req, res) => {
  try {
    const currentUser = getCurrentUser(req);

    if (!currentUser) {
      return sendBadRequest(res, "You must be logged in.");
    }

    const pendingEmailChange = req.session.pendingEmailChange;

    if (!pendingEmailChange?.newEmail) {
      return sendBadRequest(res, "No pending email change found.");
    }

    const updatedUser = await AccountService.confirmEmailChange({
      userId: currentUser._id,
      newEmail: pendingEmailChange.newEmail,
      sessionId: req.sessionID,
      otp: req.body.otp,
      newOtp: req.body.newOtp,
    });

    delete req.session.pendingEmailChange;

    await refreshSessionUser(req, updatedUser);

    return res.json({
      success: true,
      message: "Email address updated successfully.",
      redirectUrl: "/account/settings",
    });
  } catch (error) {
    logger.error("Confirm email change error:", error);

    return sendBadRequest(res, error.message || "Unable to update email address.");
  }
};

exports.postSendDisableTwoFactorOTP = async (req, res) => {
  try {
    const currentUser = getCurrentUser(req);

    if (!currentUser) {
      return sendBadRequest(res, "You must be logged in.");
    }

    await AccountService.sendDisableTwoFactorOTP(currentUser._id);

    return res.json({
      success: true,
      message: "OTP sent to your email address.",
    });
  } catch (error) {
    logger.error("Send disable 2FA OTP error:", error);

    return sendBadRequest(res, error.message || "Unable to send OTP.");
  }
};

exports.postDisableTwoFactor = async (req, res) => {
  try {
    const currentUser = getCurrentUser(req);

    if (!currentUser) {
      return sendBadRequest(res, "You must be logged in.");
    }

    const updatedUser = await AccountService.disableTwoFactor({
      userId: currentUser._id,
      otp: req.body.otp,
    });

    await refreshSessionUser(req, updatedUser);

    return res.json({
      success: true,
      message: "Two-factor authentication has been turned off.",
      redirectUrl: "/account/settings",
    });
  } catch (error) {
    logger.error("Disable 2FA error:", error);

    return sendBadRequest(res, error.message || "Unable to turn off two-factor authentication.");
  }
};

exports.postSendEnableTwoFactorOTP = async (req, res) => {
  try {
    const currentUser = getCurrentUser(req);

    if (!currentUser) {
      return sendBadRequest(res, "You must be logged in.");
    }

    await AccountService.sendEnableTwoFactorOTP(currentUser._id);

    return res.json({
      success: true,
      message: "OTP sent to your email address.",
    });
  } catch (error) {
    logger.error("Send enable 2FA OTP error:", error);

    return sendBadRequest(res, error.message || "Unable to send OTP.");
  }
};

exports.postEnableTwoFactor = async (req, res) => {
  try {
    const currentUser = getCurrentUser(req);

    if (!currentUser) {
      return sendBadRequest(res, "You must be logged in.");
    }

    const updatedUser = await AccountService.enableTwoFactor({
      userId: currentUser._id,
      otp: req.body.otp,
    });

    await refreshSessionUser(req, updatedUser);

    return res.json({
      success: true,
      message: "Two-factor authentication has been turned on.",
      redirectUrl: "/account/settings",
    });
  } catch (error) {
    logger.error("Enable 2FA error:", error);

    return sendBadRequest(res, error.message || "Unable to turn on two-factor authentication.");
  }
};

/* ---------- ACCOUNT CLOSURE ---------- */

exports.getAccountClosureEligibility = async (req, res, next) => {
  res.set("Cache-Control", "no-store");

  try {
    const user = getCurrentUser(req);

    if (!user?._id) {
      return res.status(401).json({
        success: false,
        message: "Authentication is required.",
      });
    }

    if (
      user.accountStatus !== "active" ||
      user.isVerified !== true ||
      !["professional", "employer"].includes(user.role)
    ) {
      return res.status(403).json({
        success: false,
        message: "This account is not eligible for closure.",
      });
    }

    const eligibility = await AccountService.getAccountClosureEligibility({
      userId: user._id,
    });

    return res.json({
      success: true,
      eligibility,
    });
  } catch (error) {
    return next(error);
  }
};

exports.postSendAccountClosureOTP = async (req, res, next) => {
  res.set("Cache-Control", "no-store");

  try {
    const user = getCurrentUser(req);

    if (!user?._id) {
      return res.status(401).json({
        success: false,
        message: "Authentication is required.",
      });
    }

    if (
      user.accountStatus !== "active" ||
      user.isVerified !== true ||
      !["employer", "professional"].includes(user.role)
    ) {
      return res.status(403).json({
        success: false,
        message: "This account is not eligible for closure.",
      });
    }

    const eligibility = await AccountService.getAccountClosureEligibility({
      userId: user._id,
    });

    if (!eligibility.canClose) {
      return res.status(409).json({
        success: false,
        eligibility,
        message: "Resolve outstanding commitments before closure.",
      });
    }

    const result = await SensitiveActionOTPService.issue({
      userId: user._id,
      sessionId: req.sessionID,
      purpose: "account_closure",
      target: String(user._id),
    });

    return res.json({ success: true, ...result });
  } catch (error) {
    if ([400, 403, 409, 429, 502, 503].includes(error.statusCode)) {
      return res.status(error.statusCode).json({
        success: false,
        code: error.code,
        message: error.message,
      });
    }

    return next(error);
  }
};

exports.postCloseAccount = async (req, res, next) => {
  res.set("Cache-Control", "no-store");

  try {
    const user = getCurrentUser(req);

    if (!user?._id) {
      return res.status(401).json({
        success: false,
        message: "Authentication is required.",
      });
    }

    if (
      user.accountStatus !== "active" ||
      user.isVerified !== true ||
      !["employer", "professional"].includes(user.role)
    ) {
      return res.status(403).json({
        success: false,
        message: "This account is not eligible for standard closure.",
      });
    }

    const result = await AccountService.closeAccount({
      userId: user._id,
      sessionId: req.sessionID,
      otp: req.body?.otp,
    });

    if (result?.closed !== true) {
      return res.status(409).json({
        success: false,
        message: "Account closure has not been completed.",
      });
    }

    // Closure has committed. Session cleanup must not reverse its outcome.
    try {
      if (typeof req.logout === "function") {
        await new Promise((resolve, reject) => {
          req.logout((error) => {
            if (error) return reject(error);
            resolve();
          });
        });
      }
    } catch (error) {
      logger.error("Closed account logout error:", error);
    }

    try {
      if (req.session) {
        await new Promise((resolve, reject) => {
          req.session.destroy((error) => {
            if (error) return reject(error);
            resolve();
          });
        });
      }
    } catch (error) {
      logger.error("Closed account session destruction error:", error);
    }

    res.clearCookie("connect.sid", {
      path: "/",
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
    });

    return res.json({
      success: true,
      closed: true,
      message: "Your account has been closed successfully.",
      redirectUrl: "/login",
    });
  } catch (error) {
    logger.error("Account closure error:", error);

    const statusCode = error?.statusCode;

    if ([400, 401, 403, 404, 409, 429, 503].includes(statusCode)) {
      return res.status(statusCode).json({
        success: false,
        code: error.code || "ACCOUNT_CLOSURE_FAILED",
        message: error.message,
        eligibility: error.details?.eligibility || null,
        retryable: error.retryable === true,
      });
    }

    return next(error);
  }
};
