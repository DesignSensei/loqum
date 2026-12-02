// tests/frontend/clinical-readiness.test.cjs

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { createRequire } = require("node:module");

const repositoryRoot = process.env.LOQUM_TEST_ROOT || path.resolve(__dirname, "../..");
const requireRepository = createRequire(path.join(repositoryRoot, "package.json"));
const ProfessionalVerificationService = requireRepository(
  "./services/professionalVerificationService"
);
const professionalProfileId = "507f1f77bcf86cd799439011";
const currentTime = new Date();

function createAttendanceFixture({ daysUntilExpiry = 2, evidenceError = null } = {}) {
  const profile = {
    _id: professionalProfileId,
    user: "507f1f77bcf86cd799439012",
    type: "doctor",
    licenceVerificationStatus: "verified",
    licenceVerificationMethod: "manual",
    licenceVerificationSource: "uploaded_document",
    licenceValidityType: "expiry_date",
    licenceExpiryDate: new Date(currentTime.getTime() + daysUntilExpiry * 86400000),
    licenceNameOnRecord: "Ada Okafor",
    professionalApprovalStatus: "approved",
    accountStatus: "active",
    // Existing work must remain accessible while new applications are paused.
    availabilityStatus: "paused",
    marketplaceStatus: "hidden",
  };
  const counters = { readiness: 0, saved: 0, evidence: 0 };
  const session = { inTransaction: () => true };
  const occurrence = {
    _id: "507f1f77bcf86cd799439013",
    assignmentStatus: "assigned",
    assignedProfessional: professionalProfileId,
    assignment: "507f1f77bcf86cd799439014",
    assignedAt: new Date(currentTime.getTime() - 86400000),
    startTime: new Date(currentTime.getTime() - 30 * 60000),
    endTime: new Date(currentTime.getTime() + 30 * 60000),
    status: "scheduled",
    attendanceStatus: "not_started",
    save: async (options) => {
      assert.equal(options.session, session);
      counters.saved++;
    },
  };
  // Exercise the real verified-readiness orchestration and licence rules while
  // replacing only database evidence reads and renewal writes with fixtures.
  const verificationService = Object.create(ProfessionalVerificationService);
  verificationService.promoteUpcomingLicenceInSession = async () => false;
  verificationService.getTrustedOnboardingNIN = async () => {
    if (evidenceError) throw evidenceError;
    return { evidence: { _id: "nin-evidence" }, legalName: "Ada Okafor" };
  };
  verificationService.getVerifiedReviewEvidence = async () => {
    counters.evidence++;
  };
  verificationService.getVerifiedReadiness = async (options) => {
    assert.equal(options.session, session);
    assert.equal(options.profile, profile);
    counters.readiness++;
    return ProfessionalVerificationService.getVerifiedReadiness.call(verificationService, options);
  };

  const module = { exports: {} };
  const sourceFile = path.join(repositoryRoot, "services/shiftAttendanceService.js");
  vm.runInNewContext(
    fs.readFileSync(sourceFile, "utf8"),
    {
      module,
      exports: module.exports,
      Date,
      require: (dependency) => {
        if (dependency === "./professionalVerificationService") return verificationService;
        if (dependency === "../utils/logger") return { info() {}, warn() {}, error() {} };
        if (dependency === "../models/ProfessionalProfile") {
          return {
            findById: (id) => {
              assert.equal(id, professionalProfileId);
              return {
                select(fields) {
                  assert.match(fields, /\+licenceDocumentUrl/);
                  assert.match(fields, /\+upcomingLicence.documentUrl/);
                  return this;
                },
                session(actualSession) {
                  assert.equal(actualSession, session);
                  return Promise.resolve(profile);
                },
              };
            },
          };
        }
        return requireRepository(
          dependency.startsWith(".")
            ? path.resolve(path.dirname(sourceFile), dependency)
            : dependency
        );
      },
    },
    { filename: sourceFile }
  );

  const service = module.exports;
  service.runWithOptionalTransaction = async (options, callback) => callback(session);
  service.getProfessionalOccurrenceContext = async () => ({
    shift: { _id: "507f1f77bcf86cd799439015" },
    occurrence,
    professionalProfileId,
  });
  // Existing PIN, funding and location mechanisms are outside this focused
  // check. They retain their calls in the real check-in and checkout methods.
  for (const method of [
    "assertProtectedFundingActive",
    "assertParentAttendanceState",
    "assertBasePlatformFeeEstablished",
    "assertPinMatches",
    "assertAttendanceLocationAccepted",
    "assertNoPriorOvertimeFinancialState",
  ])
    service[method] = () => {};
  service.normalizePin = (pin) => pin;
  service.getAttendanceSettings = async () => ({
    checkInWindowBeforeMinutes: 60,
    noShowGraceMinutes: 30,
  });
  service.normalizeAttendanceLocationInput = (location) => location;
  service.getBranch = async () => ({});
  service.buildAttendanceLocationSnapshot = () => ({});
  service.reconcileParentShift = async () => ({});
  service.calculateNoShowDeadline = () => null;
  return { service, occurrence, counters, profile, session };
}

function checkIn(fixture) {
  return fixture.service.checkIn({
    professionalProfileId,
    pin: "123456",
    location: {},
    currentTime,
  });
}

test("clinical check-in rechecks current trusted licence evidence without new-application availability rules", async () => {
  const fixture = createAttendanceFixture();
  const result = await checkIn(fixture);
  assert.equal(result.attendanceStatus, "checked_in");
  assert.equal(fixture.counters.readiness, 1);
  assert.equal(fixture.counters.evidence, 1);
  assert.equal(fixture.counters.saved, 1);
});

for (const daysUntilExpiry of [-2, -60]) {
  test(`expired licence ${daysUntilExpiry === -2 ? "within" : "outside"} renewal grace blocks check-in before attendance writes`, async () => {
    const fixture = createAttendanceFixture({ daysUntilExpiry });
    const validity = ProfessionalVerificationService.getLicenceValidityState(fixture.profile);
    assert.equal(validity.expired, true);
    assert.equal(validity.withinGrace, daysUntilExpiry === -2);
    await assert.rejects(checkIn(fixture), {
      statusCode: 403,
      code: "PROFESSIONAL_VERIFICATION_NOT_READY_FOR_CHECK_IN",
    });
    assert.equal(fixture.occurrence.status, "scheduled");
    assert.equal(fixture.counters.saved, 0);
  });
}

test("missing trusted identity evidence prevents check-in with actionable service feedback", async () => {
  const evidenceError = Object.assign(new Error("Evidence unavailable"), {
    name: "ProfessionalVerificationServiceError",
    statusCode: 409,
    code: "PROFESSIONAL_VERIFICATION_NIN_EVIDENCE_REQUIRED",
  });
  const fixture = createAttendanceFixture({ evidenceError });
  await assert.rejects(checkIn(fixture), {
    statusCode: 403,
    code: "PROFESSIONAL_VERIFICATION_EVIDENCE_NOT_READY",
  });
  assert.equal(fixture.counters.saved, 0);
});

test("checkout of work already performed remains available after licence expiry", async () => {
  const fixture = createAttendanceFixture({ daysUntilExpiry: -2 });
  fixture.occurrence.status = "in_progress";
  fixture.occurrence.attendanceStatus = "checked_in";
  fixture.occurrence.checkedInAt = new Date(currentTime.getTime() - 30 * 60000);
  const result = await fixture.service.checkOut({
    professionalProfileId,
    pin: "123456",
    location: {},
    currentTime,
  });
  assert.equal(result.attendanceStatus, "checked_out");
  assert.equal(fixture.counters.saved, 1);
  assert.equal(fixture.counters.readiness, 0);
});
