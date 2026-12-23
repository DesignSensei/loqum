// tests/frontend/case-submission.test.cjs

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const repositoryRoot = process.env.LOQUM_TEST_ROOT || path.resolve(__dirname, "../..");
const ejs = require(path.join(repositoryRoot, "node_modules/ejs"));
const currentTime = new Date("2026-11-29T10:00:00Z");
const shiftId = "507f1f77bcf86cd799439011";
const occurrenceId = "507f1f77bcf86cd799439012";
const professionalId = "507f1f77bcf86cd799439013";

// Load actual presentation and pure eligibility methods without connecting any infrastructure.
function loadModule(relativePath, dependencies = {}) {
  const filename = path.join(repositoryRoot, relativePath);
  const module = { exports: {} };
  vm.runInNewContext(
    fs.readFileSync(filename, "utf8"),
    {
      module,
      exports: module.exports,
      Date,
      Intl,
      Buffer,
      require(name) {
        if (name in dependencies) return dependencies[name];
        if (name === "node:crypto" || name === "crypto") return require(name);
        if (name === "mongoose") return require(path.join(repositoryRoot, "node_modules/mongoose"));
        if (
          name.includes("/constants/") ||
          name.endsWith("/money") ||
          name.endsWith("/statusHelper") ||
          name.endsWith("/serviceErrorHelper")
        )
          return require(path.resolve(path.dirname(filename), name));
        if (name.endsWith("/logger")) return { info() {}, warn() {}, error() {} };
        return {};
      },
    },
    { filename }
  );
  return module.exports;
}

const claimService = loadModule("services/shiftOccurrenceClaimService.js");
const disputeService = loadModule("services/shiftOccurrenceDisputeService.js");
const casePageService = loadModule("services/shiftCasePageService.js", {
  "./shiftOccurrenceClaimService": claimService,
  "./shiftOccurrenceDisputeService": disputeService,
});

function occurrence(overrides = {}) {
  return {
    _id: occurrenceId,
    id: occurrenceId,
    shiftId,
    shift: shiftId,
    assignedProfessional: professionalId,
    assignedToProfessional: true,
    slotNumber: 1,
    sequenceNumber: 1,
    scheduleTimeZone: "Africa/Lagos",
    challengeWindowOpenedAt: new Date("2026-11-29T09:00:00Z"),
    challengeDeadlineAt: new Date("2026-11-30T09:00:00Z"),
    challengeableSettlementComponents: ["base"],
    status: "pending_settlement",
    attendanceStatus: "checked_out",
    startTime: new Date("2026-11-28T09:00:00Z"),
    endTime: new Date("2026-11-28T17:00:00Z"),
    ...overrides,
  };
}

function submission(audience, overrides = {}, canManage = true) {
  return casePageService.buildOccurrenceSubmissionView({
    audience,
    occurrence: occurrence(overrides),
    shiftId,
    canManage,
    currentTime,
    currency: "NGN",
  });
}

test("case creation offers service-supported issues only inside the shared challenge window", () => {
  for (const audience of ["professional", "employer"]) {
    const view = submission(audience);
    assert.equal(view.allowed, true);
    assert.equal(view.issueOptions.length, 3);
    assert.match(
      view.actionUrl,
      new RegExp(`/${audience}/shifts/${shiftId}/occurrences/${occurrenceId}/`)
    );
    assert.match(view.idempotencyKey, /^[0-9a-f-]{36}$/);
    assert.equal(submission(audience, { challengeDeadlineAt: currentTime }).allowed, false);
    assert.equal(submission(audience, { challengeWindowClosedAt: currentTime }).allowed, false);
    assert.equal(
      submission(audience, { challengeWindowOpenedAt: new Date(currentTime.getTime() + 60000) })
        .allowed,
      false
    );
    assert.equal(
      submission(audience, { challengeableSettlementComponents: ["overtime"] }).allowed,
      false
    );
    assert.equal(submission(audience, {}, false).allowed, false);
  }
});

test("opposite-side cases do not hide distinct controversies; same-side active cases do", () => {
  assert.equal(submission("professional", { activeClaim: "claim" }).allowed, false);
  assert.equal(submission("employer", { activeDispute: "dispute" }).allowed, false);
  assert.equal(submission("professional", { activeDispute: "dispute" }).allowed, true);
  assert.equal(submission("employer", { activeClaim: "claim" }).allowed, true);
  assert.throws(() => submission("professional", { challengeDeadlineAt: "invalid" }), /invalid/i);
});

test("professional occurrence DTO retains eligibility evidence after checking ownership", () => {
  const queryService = loadModule("services/shifts/shiftQueryService.js");
  const result = queryService.buildProfessionalOccurrenceView(
    occurrence({ activeClaim: "claim" }),
    professionalId
  );
  assert.equal(result.activeClaim, "claim");
  assert.equal(result.challengeableSettlementComponents[0], "base");
  assert.throws(
    () => queryService.buildProfessionalOccurrenceView(occurrence(), "another-professional"),
    /assigned/i
  );
});

test("case form escapes content, exposes all three issue forms, and hides unavailable controls", () => {
  const filename = path.join(repositoryRoot, "views/partials/cases/occurrence-submission.ejs");
  for (const audience of ["professional", "employer"]) {
    const html = renderWithSocialMetadata(
      fs.readFileSync(filename, "utf8"),
      {
        csrfToken: "test-csrf",
        submissionView: submission(audience, { referenceCode: "<script>alert(1)</script>" }),
      },
      { filename }
    );
    assert(!html.includes("<script>alert(1)</script>"));
    assert.equal((html.match(/data-case-issue="/g) || []).length, 3);
    assert(html.includes('name="_csrf"'));
    assert(html.includes('name="idempotencyKey"'));
    assert(html.includes("data-evidence-reference"));
    const unavailable = renderWithSocialMetadata(
      fs.readFileSync(filename, "utf8"),
      { csrfToken: "test-csrf", submissionView: submission(audience, {}, false) },
      { filename }
    );
    assert(!unavailable.includes("<form"));
  }
});

function browserFixture({
  amount = "123.45",
  type = "payment_calculation",
  selected = true,
  responseOk = true,
} = {}) {
  const requests = [];
  const message = { className: "", textContent: "" };
  const button = { textContent: "Submit claim", setAttribute() {}, removeAttribute() {} };
  const checkbox = { checked: selected, addEventListener() {} };
  const fields = { disabled: false, classList: { toggle() {} } };
  const attendance = {
    value: "2026-11-28T10:00",
    dataset: { caseAttendance: "correctedCheckInAt" },
  };
  const issue = {
    dataset: { caseIssue: type },
    querySelector(selector) {
      if (selector === "[data-case-issue-selected]") return checkbox;
      if (selector === "[data-case-issue-fields]") return fields;
      if (selector === "[data-case-statement]")
        return { value: "The recorded pay does not match the hours worked." };
      if (selector === "[data-case-amount]")
        return { value: amount, dataset: { caseAmount: "expectedBaseProfessionalPay" } };
      if (selector === "[data-evidence-list]") return null;
      throw new Error(selector);
    },
    querySelectorAll(selector) {
      return selector === "[data-case-attendance]" ? [attendance] : [];
    },
  };
  const form = {
    action: "/professional/shifts/shift/occurrences/occurrence/claims",
    method: "post",
    dataset: { successUrl: "/professional/cases" },
    hasAttribute(name) {
      return name === "data-case-submission";
    },
    addEventListener(name, handler) {
      this.submitHandler = handler;
    },
    querySelectorAll() {
      return [issue];
    },
    querySelector(selector) {
      if (selector === '[type="submit"]') return button;
      if (selector === "[data-case-action-message]") return message;
      if (selector === '[name="idempotencyKey"]') return { value: "stable-request-key" };
      if (selector === '[name="_csrf"]') return { value: "test-csrf" };
      throw new Error(selector);
    },
  };
  const context = {
    Date,
    URLSearchParams,
    FormData: function () {
      return [];
    },
    document: {
      querySelectorAll(selector) {
        if (selector === "[data-case-issue]") return [issue];
        if (selector === "[data-case-action-form]") return [form];
        return [];
      },
    },
    window: { setTimeout() {}, location: { reload() {}, assign() {} } },
    KTUtil: {
      onDOMContentLoaded(callback) {
        callback();
      },
    },
    fetch: async (url, options) => {
      requests.push({ url, ...options });
      return {
        ok: responseOk,
        headers: {
          get() {
            return "application/json";
          },
        },
        json: async () => ({
          success: responseOk,
          message: responseOk ? "Submitted" : "Please retry",
        }),
      };
    },
  };
  vm.runInNewContext(
    fs.readFileSync(path.join(repositoryRoot, "public/js/shared/cases.js"), "utf8"),
    context
  );
  return { requests, form, message, button };
}

test("actual browser submission converts currency exactly, preserves CSRF and retry identity", async () => {
  const fixture = browserFixture({ responseOk: false });
  for (let attempt = 0; attempt < 2; attempt++) {
    fixture.form.submitHandler({ preventDefault() {} });
    await new Promise(setImmediate);
  }
  assert.equal(fixture.requests.length, 2);
  const payload = JSON.parse(fixture.requests[0].body);
  assert.equal(payload.issues[0].expectedBaseProfessionalPay, 12345);
  assert.equal(payload._csrf, "test-csrf");
  assert.equal(payload.idempotencyKey, "stable-request-key");
  assert.equal(fixture.requests[0].body, fixture.requests[1].body);
  assert.equal(fixture.button.disabled, false);
});

test("browser rejects empty selection and unsafe precision before sending", async () => {
  for (const options of [
    { selected: false },
    { amount: "1.001" },
    { amount: "9007199254740992" },
  ]) {
    const fixture = browserFixture(options);
    fixture.form.submitHandler({ preventDefault() {} });
    await new Promise(setImmediate);
    assert.equal(fixture.requests.length, 0);
    assert.equal(fixture.button.disabled, false);
    assert(fixture.message.textContent);
  }
});

test("attendance submission converts local dates to explicit instants without pay overrides", async () => {
  const fixture = browserFixture({ type: "attendance_correction" });
  fixture.form.submitHandler({ preventDefault() {} });
  await new Promise(setImmediate);
  const issue = JSON.parse(fixture.requests[0].body).issues[0];
  assert.equal(
    issue.attendanceCorrection.correctedCheckInAt,
    new Date("2026-11-28T10:00").toISOString()
  );
  assert(!("expectedBaseProfessionalPay" in issue));
});

test("background registry starts and cleans up schedulers without executing real jobs", () => {
  const schedulerNames = [
    "shiftCaseDeadlineScheduler",
    "shiftLifecycleScheduler",
    "shiftSettlementScheduler",
    "withdrawalReversalScheduler",
    "employerRefundBatchScheduler",
    "providerEventRetryScheduler",
    "dvaReconciliationScheduler",
    "subscriptionLifecycleScheduler",
    "facilityPermitActivationScheduler",
    "jobPublicationExpiryScheduler",
  ];

  for (const failStartup of [false, true]) {
    const started = [];
    const stopped = [];
    const dependencies = {
      "./databaseAvailability": { startMonitoring() {}, stopMonitoring() {} },
    };

    for (const name of schedulerNames) {
      dependencies[`./${name}`] = {
        start(options) {
          started.push({ name, options });

          if (failStartup && name === "shiftSettlementScheduler") {
            throw new Error("Fixture startup failure");
          }
        },

        stop() {
          stopped.push(name);
        },
      };
    }

    const registry = loadModule("jobs/index.js", dependencies);

    if (failStartup) {
      assert.throws(() => registry.startBackgroundJobs(), /Fixture/);

      assert.deepEqual(
        started.map((entry) => entry.name),
        schedulerNames.slice(0, 3)
      );
    } else {
      registry.startBackgroundJobs();

      assert.deepEqual(
        started.map((entry) => entry.name),
        schedulerNames
      );

      const dva = started.find((entry) => entry.name === "dvaReconciliationScheduler");

      assert.equal(dva.options.intervalMinutes, 2);
      assert.equal(dva.options.limit, 20);
      assert.equal(dva.options.runImmediately, true);

      const jobPublication = started.find(
        (entry) => entry.name === "jobPublicationExpiryScheduler"
      );

      assert.equal(jobPublication.options.intervalMinutes, 5);
      assert.equal(jobPublication.options.limit, 100);
      assert.equal(jobPublication.options.runImmediately, false);

      registry.stopBackgroundJobs();
    }

    const deadline = started.find((entry) => entry.name === "shiftCaseDeadlineScheduler");

    assert.equal(deadline.options.runImmediately, false);
    assert.equal(deadline.options.claimEmployerReviewLimit, 100);

    assert.deepEqual(stopped, schedulerNames);
  }
});

test("professional shift details render the selected owned occurrence submission in the real layout", () => {
  const viewService = loadModule("services/shifts/shiftViewService.js", {
    "../shiftCasePageService": casePageService,
    "./shiftScheduleService": { getTimeZone: () => "Africa/Lagos" },
  });
  const shiftDetailsView = viewService.buildProfessionalShiftDetailsView(
    {
      shift: {
        id: shiftId,
        referenceCode: "SHIFT-TEST",
        roleTitle: "Doctor",
        professionalType: "doctor",
        scheduleTimeZone: "Africa/Lagos",
        currency: "NGN",
        status: "completed",
        hourlyRate: 100000,
        occurrences: [occurrence()],
        applications: [],
        opportunities: [],
      },
      selectedOccurrenceId: occurrenceId,
    },
    currentTime
  );
  assert.equal(shiftDetailsView.selectedOccurrence.caseSubmission.allowed, true);
  const locals = {
    shiftDetailsView,
    csrfToken: "fixture-csrf",
    title: "Shift",
    breadcrumbs: [],
    user: { role: "professional" },
    currentUser: { role: "professional" },
    userHome: "/professional/dashboard",
    currentPath: "/professional/shifts/" + shiftId,
    userPhoto: null,
    userDisplayName: "Test Professional",
    userInitials: "TP",
    userEmail: "test@example.test",
    userRoleBadge: null,
    userAccountUrl: "/professional/profile",
    noticeView: null,
    headerNotificationView: {
      hasUnread: false,
      hasItems: false,
      title: "Notifications",
      subtitle: "Updates",
      unreadBadgeText: "0 unread",
      emptyTitle: "No notifications",
      emptyMessage: "No new notifications",
    },
    scripts:
      '<script src="/js/professional/shift-details.js"></script><script src="/js/shared/cases.js"></script>',
  };
  const filename = path.join(repositoryRoot, "views/professional/shifts/show.ejs");
  const body = renderWithSocialMetadata(fs.readFileSync(filename, "utf8"), locals, { filename });
  const layout = path.join(repositoryRoot, "views/layouts/app-layout.ejs");
  const html = renderWithSocialMetadata(
    fs.readFileSync(layout, "utf8"),
    { ...locals, body },
    { filename: layout }
  );
  assert(html.includes("data-case-submission"));
  assert(html.includes('src="/js/shared/cases.js"'));
});


function renderWithSocialMetadata(template, data, options) {
  return ejs.render(
    template,
    {
      socialMetadata: require("../../config/socialMetadata"),
      ...data,
    },
    options
  );
}
