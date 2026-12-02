// routes/professionalRoutes.js

const express = require("express");

const router = express.Router();

const {
  isAuthenticated,
  isVerified,
  isAccountAllowed,
  hasRole,
  isOnboarded,
} = require("../middleware/authMiddleware");

const {
  attachProfessionalProfile,
  canApplyForShifts,
} = require("../middleware/professionalMiddleware");

const {
  parseProfessionalResumeUpload,
  parseProfessionalOvertimeEvidenceUpload,
  parseProfessionalLicenceUpload,
} = require("../middleware/uploadMiddleware");

const professionalController = require("../controllers/professionalController");
const professionalFinanceController = require("../controllers/professionalFinanceController");
const professionalResumeController = require("../controllers/professionalResumeController");
const professionalVerificationController = require("../controllers/professionalVerificationController");

const professionalJobController = require("../controllers/professionalJobController");
const professionalJobApplicationController = require("../controllers/professionalJobApplicationController");
const professionalJobAppointmentController = require("../controllers/professionalJobAppointmentController");

const professionalShiftController = require("../controllers/professionalShiftController");
const professionalShiftApplicationController = require("../controllers/professionalShiftApplicationController");
const professionalShiftAttendanceController = require("../controllers/professionalShiftAttendanceController");
const professionalShiftClaimController = require("../controllers/professionalShiftClaimController");

// ───────────────────── AUTHENTICATION ─────────────────────

router.use(
  isAuthenticated,
  isAccountAllowed,
  isVerified,
  hasRole("professional"),
  isOnboarded,
  attachProfessionalProfile
);

// ───────────────────── DASHBOARD ─────────────────────

router.get("/dashboard", professionalController.getDashboard);

// ───────────────────── PROFESSIONAL PROFILE ─────────────────────

router.get("/profile", professionalController.getProfile);

router.post("/profile/availability", professionalController.postUpdateAvailability);

// ───────────────────── PROFESSIONAL VERIFICATION ─────────────────────

// Licence verification reuses trusted NIN evidence from onboarding.
// Uploaded documents remain private and require independent admin review.
// Pending renewals preserve a current approved licence.
// Expired licences do not authorise work, including during the renewal grace period.
// Ownership and state transitions are enforced by controllers and services.
// The application's CSRF protection must be mounted before this router.

router.get(
  "/verification/:professionalProfileId",
  professionalVerificationController.getVerificationStatus
);

router.post(
  "/verification/:professionalProfileId/licence-document",
  parseProfessionalLicenceUpload,
  professionalVerificationController.submitLicenceDocument
);

router.post(
  "/verification/:professionalProfileId/licence-number",
  professionalVerificationController.changeLicenceNumber
);

// ───────────────────── PROFESSIONAL BILLING ─────────────────────

router.get("/billing", professionalFinanceController.getBilling);

router.post("/billing/payout-account", professionalFinanceController.saveBankAccount);

router.post("/billing/withdraw", professionalFinanceController.requestWithdrawal);

// ───────────────────── PROFESSIONAL RESUMES ─────────────────────

// Resume documents remain private.
// All resume actions are scoped to the authenticated owner.

router.get("/resumes", professionalResumeController.getResumes);

router.post("/resumes", parseProfessionalResumeUpload, professionalResumeController.uploadResume);

router.get("/resumes/:resumeId/document", professionalResumeController.getResumeDocument);

router.post("/resumes/:resumeId/default", professionalResumeController.setDefaultResume);

router.post("/resumes/:resumeId/label", professionalResumeController.renameResume);

router.post("/resumes/:resumeId/archive", professionalResumeController.archiveResume);

// ───────────────────── JOB MARKETPLACE ─────────────────────

router.get("/jobs", professionalJobController.getJobs);

// Fixed routes must precede dynamic job detail routes.
router.get("/jobs/saved", professionalJobController.getSavedJobs);

router.get("/jobs/:publicationId", professionalJobController.getJob);

// ───────────────────── SAVED JOBS ─────────────────────

router.post("/jobs/:jobId/save", professionalJobController.saveJob);

router.delete("/jobs/:jobId/save", professionalJobController.unsaveJob);

// ───────────────────── JOB APPLICATIONS ─────────────────────

router.get("/job-applications", professionalJobApplicationController.getApplications);

router.get("/job-applications/:applicationId", professionalJobApplicationController.getApplication);

// Applications belong to a publication cycle.
// Resume metadata must originate from the upload middleware.
router.post(
  "/job-publications/:publicationId/apply",
  parseProfessionalResumeUpload,
  professionalJobApplicationController.submitApplication
);

router.post(
  "/job-applications/:applicationId/withdraw",
  professionalJobApplicationController.withdrawApplication
);

// ───────────────────── JOB APPOINTMENTS ─────────────────────

router.get("/job-appointments", professionalJobAppointmentController.getAppointments);

router.get("/job-appointments/:appointmentId", professionalJobAppointmentController.getAppointment);

router.post(
  "/job-appointments/:appointmentId/confirm",
  professionalJobAppointmentController.confirmAppointment
);

router.post(
  "/job-appointments/:appointmentId/decline",
  professionalJobAppointmentController.declineAppointment
);

// ───────────────────── SHIFT MARKETPLACE ─────────────────────

router.get("/shifts", professionalShiftController.getShifts);

// Fixed routes must precede dynamic shift detail routes.
router.get("/shifts/my-shifts", professionalShiftController.getMyShifts);

router.get("/shifts/:shiftId/occurrences", professionalShiftController.getShiftOccurrences);

router.get("/shifts/:shiftId", professionalShiftController.getShiftDetails);

// ───────────────────── SHIFT APPLICATIONS ─────────────────────

// Middleware checks current professional eligibility.
// Services recheck licence evidence, approval and eligibility in transactions.

router.post(
  "/shifts/:shiftId/apply",
  canApplyForShifts,
  professionalShiftApplicationController.createApplication
);

router.post(
  "/shifts/:shiftId/occurrences/:occurrenceId/apply",
  canApplyForShifts,
  professionalShiftApplicationController.createApplication
);

// Withdrawal must not cancel an accepted assignment.
router.post(
  "/shifts/:shiftId/applications/:applicationId/withdraw",
  professionalShiftApplicationController.withdrawApplication
);

// ───────────────────── SHIFT ATTENDANCE ─────────────────────

// Check-in verifies the occurrence PIN and professional's location.
router.post(
  "/shifts/:shiftId/occurrences/:occurrenceId/check-in",
  professionalShiftAttendanceController.checkIn
);

// Checkout may include privately stored overtime evidence.
// Attendance and overtime rules remain service-owned.
router.post(
  "/shifts/:shiftId/occurrences/:occurrenceId/check-out",
  parseProfessionalOvertimeEvidenceUpload,
  professionalShiftAttendanceController.checkOut
);

// Checkout fallback requires attendance review.
router.post(
  "/shifts/:shiftId/occurrences/:occurrenceId/checkout-fallback",
  professionalShiftAttendanceController.requestCheckoutFallback
);

// Worked-but-recorded-absent cases require an attendance_correction claim.
router.post(
  "/shifts/:shiftId/occurrences/:occurrenceId/absence-explanation",
  professionalShiftAttendanceController.submitAbsenceExplanation
);

// ───────────────────── PROFESSIONAL CASES ─────────────────────

router.get("/cases", professionalShiftClaimController.getCases);

// ───────────────────── SHIFT CLAIMS ─────────────────────

// Claim scope and settlement rules remain service-owned.
// Rejected claims proceed to admin review.

router.post(
  "/shifts/:shiftId/occurrences/:occurrenceId/claims",
  professionalShiftClaimController.submitClaim
);

// Withdrawal consumes the claim right for the relevant case.
router.post("/claims/:claimId/withdraw", professionalShiftClaimController.withdrawClaim);

// ───────────────────── EMPLOYER DISPUTE RESPONSES ─────────────────────

// Employer dispute responses are separate from professional claims.

router.post(
  "/disputes/:disputeId/issues/:issueId/respond",
  professionalShiftClaimController.respondToDispute
);

module.exports = router;
