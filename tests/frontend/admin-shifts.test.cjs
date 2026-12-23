// tests/frontend/admin-shifts.test.cjs

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const crypto = require("node:crypto");
const ejs = require("ejs");
const ShiftQueryService = require("../../services/shifts/shiftQueryService");
const ShiftViewService = require("../../services/shifts/shiftViewService");
const EmployerCancellationRequestService = require("../../services/employerCancellationRequestService");
const adminShiftController = require("../../controllers/adminShiftController");
const adminShiftApplicationController = require("../../controllers/adminShiftApplicationController");

const repository = path.resolve(__dirname, "../..");
const previewOutput = process.env.LOQUM_PREVIEW_OUTPUT;
const ids = {
  shift: "507f1f77bcf86cd799439011",
  employer: "507f1f77bcf86cd799439012",
  admin: "507f1f77bcf86cd799439013",
  occurrence: "507f1f77bcf86cd799439014",
  professional: "507f1f77bcf86cd799439015",
  application: "507f1f77bcf86cd799439016",
  request: "507f1f77bcf86cd799439017",
  requester: "507f1f77bcf86cd799439018",
  evidence: "507f1f77bcf86cd799439019",
};
const date = new Date("2026-11-01T10:00:00Z");
const unsafe = "<script>unsafe-fixture</script>";
const shift = {
  _id: ids.shift,
  business: ids.employer,
  branch: ids.employer,
  roleTitle: unsafe,
  referenceCode: "SHIFT-EXAMPLE",
  status: "open",
  paymentStatus: "funded",
  scheduleTimeZone: "Africa/Lagos",
  startTime: date,
  endTime: new Date(date.getTime() + 3600000),
  currency: "NGN",
  fundedAmount: 100000,
};
const occurrence = {
  _id: ids.occurrence,
  shift: ids.shift,
  business: ids.employer,
  assignedProfessional: ids.professional,
  status: "scheduled",
  assignmentStatus: "assigned",
  attendanceStatus: "pending",
  settlementStatus: "on_hold",
  activeClaim: ids.application,
  activeDispute: ids.application,
  referenceCode: "OCC-EXAMPLE",
  startTime: date,
  endTime: new Date(date.getTime() + 3600000),
  currency: "NGN",
  refundableAmount: 50000,
  refundHoldReason: "claim_review",
  slotNumber: 1,
  sequenceNumber: 2,
};
const professional = {
  _id: ids.professional,
  type: "doctor",
  specialty: unsafe,
  yearsOfExperience: 5,
  professionalApprovalStatus: "approved",
  licenceVerificationStatus: "verified",
};
const application = {
  _id: ids.application,
  shift: ids.shift,
  professional: ids.professional,
  occurrence: ids.occurrence,
  applicationType: "replacement",
  applicationRound: 2,
  slotNumber: 1,
  status: "shortlisted",
  note: unsafe,
  employerPrivateNote: unsafe,
  createdAt: date,
  shortlistedAt: new Date(date.getTime() + 1000),
  professionalSummary: professional,
};
const cancellationRequest = {
  _id: ids.request,
  business: ids.employer,
  shift: ids.shift,
  occurrence: ids.occurrence,
  scope: "occurrence",
  status: "fulfilled",
  cancellationReasonCode: "other",
  cancellationReason: unsafe,
  requestedBy: ids.requester,
  recordedBy: ids.admin,
  requestedAt: date,
  recordedAt: date,
  evidenceReviewNotes: unsafe,
  consent: { confirmedAt: date, evidenceId: ids.evidence },
  evidence: [
    {
      _id: ids.evidence,
      type: "message",
      reference: "javascript:alert(1)",
      description: unsafe,
      recordedAt: date,
    },
  ],
  execution: {
    adminUserId: ids.admin,
    executedAt: date,
    reason: unsafe,
    professionalCompensationMinor: 10000,
    currency: "NGN",
  },
  withdrawal: { adminUserId: ids.admin, withdrawnAt: date, reason: unsafe },
};
const pagination = { page: 2, pageSize: 10, totalItems: 30 };
const baseLocals = {
  csrfToken: "fixture-csrf",
  title: "Admin shift fixtures",
  breadcrumbs: [],
  user: { _id: ids.admin, role: "admin" },
  currentUser: { _id: ids.admin, role: "admin" },
  currentPath: "/admin/shifts",
  userHome: "/admin/dashboard",
  userPhoto: null,
  userDisplayName: "Admin Fixture",
  userInitials: "AF",
  userEmail: "fixture@example.test",
  userRoleBadge: null,
  userAccountUrl: "/account/settings",
  headerNotificationView: {
    hasUnread: false,
    hasItems: false,
    title: "Notifications",
    subtitle: "Updates",
    unreadBadgeText: "0 unread",
    emptyTitle: "No notifications",
    emptyMessage: "No new notifications",
  },
  noticeView: null,
};
let renderCount = 0;

function render(view, locals) {
  const filename = path.join(repository, "views", view + ".ejs");
  const body = renderWithSocialMetadata(
    fs.readFileSync(filename, "utf8"),
    { ...baseLocals, ...locals },
    { filename }
  );
  const layoutFilename = path.join(repository, "views/layouts/app-layout.ejs");
  const html = renderWithSocialMetadata(
    fs.readFileSync(layoutFilename, "utf8"),
    { ...baseLocals, ...locals, body },
    { filename: layoutFilename }
  );
  assert(!html.includes(unsafe), "Fixture text must be escaped");
  assert(!html.includes('href="javascript:'), "Evidence references are text, not executable links");
  if (previewOutput) {
    fs.mkdirSync(previewOutput, { recursive: true });
    fs.writeFileSync(
      path.join(previewOutput, view.replaceAll("/", "-") + "-" + renderCount + ".html"),
      html
    );
  }
  renderCount++;
  return html;
}

function responseStub() {
  return {
    headers: {},
    statusCode: 200,
    set(headers) {
      Object.assign(this.headers, headers);
      return this;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
    render(view, locals) {
      this.view = view;
      this.locals = locals;
      this.html = render(view, locals);
      return this;
    },
  };
}

async function renderControllerFixture(controller, method, queryMethod, data, request = {}) {
  const original = ShiftQueryService[queryMethod];
  let receivedInput;
  ShiftQueryService[queryMethod] = async function (input) {
    receivedInput = input;
    return data;
  };
  try {
    const response = responseStub();
    await controller[method](
      {
        user: baseLocals.user,
        params: {},
        query: {},
        csrfToken: function () {
          return "fixture-csrf";
        },
        ...request,
      },
      response,
      function (failure) {
        throw failure;
      }
    );
    assert.equal(receivedInput.adminUserId, ids.admin);
    assert.match(response.headers["Cache-Control"], /no-store/);
    return response;
  } finally {
    ShiftQueryService[queryMethod] = original;
  }
}

async function checkPages() {
  for (const items of [[], [shift]]) {
    const response = await renderControllerFixture(
      adminShiftController,
      "getShifts",
      "getAdminShiftsPageData",
      { items, pagination },
      { query: { referenceCode: "SHIFT-EXAMPLE", page: "2", pageSize: "10" } }
    );
    assert(response.html.includes("referenceCode=SHIFT-EXAMPLE&amp;pageSize=10&amp;page=3"));
  }
  for (const category of [
    "claims",
    "disputes",
    "refund_holds",
    "overdue_funding",
    "funding_integrity",
  ]) {
    const item =
      category === "overdue_funding"
        ? shift
        : category === "funding_integrity"
          ? {
              _id: ids.request,
              shift: ids.shift,
              status: "success",
              amount: 1000,
              currency: "NGN",
              metadata: { fundingIntegrityReason: unsafe, fundingIntegrityDetectedAt: date },
            }
          : occurrence;
    for (const items of [[], [item]]) {
      const response = await renderControllerFixture(
        adminShiftController,
        "getAttentionQueue",
        "getAdminAttentionQueuePageData",
        { category, items, pagination },
        { query: { category } }
      );
      if (items.length && category === "funding_integrity")
        assert(response.html.includes("Shift record unavailable"));
      if (items.length && category === "claims")
        assert(response.html.includes("/admin/cases?type=claims"));
    }
  }
  for (const occurrences of [[], [occurrence]]) {
    const response = await renderControllerFixture(
      adminShiftController,
      "getShiftDetails",
      "getAdminShiftDetailsPageData",
      { shift, occurrences, occurrencePagination: pagination },
      { params: { shiftId: ids.shift } }
    );
    assert(response.html.includes('id="adminShiftCancellationForm"'));
    assert(response.html.includes("/admin/shifts/" + ids.shift + "/applications"));
  }
  const cancelled = await renderControllerFixture(
    adminShiftController,
    "getShiftDetails",
    "getAdminShiftDetailsPageData",
    { shift: { ...shift, status: "cancelled" }, occurrences: [] },
    { params: { shiftId: ids.shift } }
  );
  assert(!cancelled.html.includes('id="adminShiftCancellationForm"'));
  for (const items of [[], [cancellationRequest]]) {
    await renderControllerFixture(
      adminShiftController,
      "getCancellationRequests",
      "getAdminCancellationRequestsPageData",
      { items, pagination }
    );
  }
  for (const request of [{ _id: ids.request, shift: ids.shift }, cancellationRequest]) {
    await renderControllerFixture(
      adminShiftController,
      "getCancellationRequestDetails",
      "getAdminCancellationRequestDetails",
      { request },
      { params: { requestReference: ids.request } }
    );
  }
  for (const items of [[], [application]]) {
    const response = await renderControllerFixture(
      adminShiftApplicationController,
      "getApplications",
      "getAdminShiftApplicationsPageData",
      { shift, items, pagination },
      {
        params: { shiftId: ids.shift },
        query: { status: "shortlisted", applicationType: "replacement", page: "2" },
      }
    );
    assert(response.html.includes("status=shortlisted&amp;applicationType=replacement&amp;page=3"));
    assert(!response.html.includes('method="post"'));
  }
  for (const details of [
    { application: { ...application, occurrence: null } },
    { application },
    { application, professional, occurrence },
  ]) {
    const response = await renderControllerFixture(
      adminShiftApplicationController,
      "getApplicationDetails",
      "getAdminShiftApplicationDetailsPageData",
      { shift, ...details },
      { params: { shiftId: ids.shift, applicationId: ids.application } }
    );
    assert(response.html.includes("Recorded application milestones"));
    if (details.application.occurrence && !details.occurrence)
      assert(response.html.includes("could not be resolved"));
    assert(!response.html.includes('method="post"'));
  }
  const controls = ShiftViewService.buildAdminPageControls(
    { status: "open", providerSecret: "do-not-copy", pageSize: "10" },
    pagination,
    "/admin/shifts",
    ["status", "pageSize"]
  );
  assert(!controls.pagination.next.url.includes("providerSecret"));
  assert(controls.pagination.next.url.includes("status=open"));
}

function browserFixture(responses) {
  function element(value = "") {
    return {
      value,
      checked: false,
      dataset: {},
      hidden: false,
      disabled: false,
      textContent: "",
      handlers: {},
      attributes: {},
      addEventListener(event, handler) {
        this.handlers[event] = handler;
      },
      setAttribute(name, value) {
        this.attributes[name] = value;
      },
    };
  }
  const form = element();
  const fields = element();
  const nodes = {};
  const values = {
    _csrf: "fixture-csrf",
    occurrenceId: "",
    requestedBy: ids.requester,
    requestedAt: "2026-11-01T09:00",
    confirmedAt: "2026-11-01T10:00",
    cancellationReasonCode: "other",
    cancellationReason: "Employer has requested cancellation.",
    evidenceType: "message",
    evidenceReference: "SUPPORT-EXAMPLE",
    evidenceDescription: "Written employer instruction",
    evidenceReviewNotes: "Authority and written instructions reviewed.",
    evidenceReviewed: "on",
  };
  const inputs = Object.fromEntries(
    Object.entries(values).map(function ([name, value]) {
      return [name, element(value)];
    })
  );
  inputs.evidenceReviewed.checked = true;
  form.elements = {
    namedItem(name) {
      return inputs[name];
    },
  };
  form.querySelector = function () {
    return fields;
  };
  form.reportValidity = function () {
    return true;
  };
  form.action = "/admin/employers/" + ids.employer + "/shifts/" + ids.shift + "/cancel";
  form.dataset.previewUrl = form.action.replace("/cancel", "/cancellation-preview");
  nodes.adminShiftCancellationForm = form;
  for (const name of ["Feedback", "Preview", "PreviewButton", "ConfirmButton", "Reference"])
    nodes["adminShiftCancellation" + name] = element();
  const labels = {};
  nodes.adminShiftCancellationPreview.querySelector = function (selector) {
    return labels[selector] || (labels[selector] = element());
  };
  nodes.adminShiftCancellationConfirmButton.querySelector = function () {
    return labels.confirm || (labels.confirm = element());
  };
  const requests = [];
  const navigations = [];
  vm.runInNewContext(
    fs.readFileSync(path.join(repository, "public/js/admin/shift-cancellation.js"), "utf8"),
    {
      document: {
        getElementById(name) {
          return nodes[name];
        },
      },
      window: {
        crypto: crypto.webcrypto,
        location: {
          assign(url) {
            navigations.push(url);
          },
        },
      },
      KTUtil: {
        onDOMContentLoaded(callback) {
          callback();
        },
      },
      URLSearchParams,
      Uint8Array,
      fetch: async function (url, options) {
        requests.push({ url, options });
        const result = responses.shift();
        if (result instanceof Error) throw result;
        return {
          ok: result.status < 400,
          status: result.status,
          json: async function () {
            return result.body;
          },
        };
      },
    }
  );
  return {
    form,
    inputs,
    fields,
    nodes,
    requests,
    navigations,
    preview: function () {
      return nodes.adminShiftCancellationPreviewButton.handlers.click();
    },
    submit: function () {
      return form.handlers.submit({ preventDefault() {} });
    },
  };
}

function previewResponse(mode = "cancellation") {
  return {
    status: 200,
    body: {
      success: true,
      cancellationPreview: {
        mode,
        scope: mode === "occurrence_cancellation" ? "occurrence" : "shift",
        affectedOccurrenceCount: 1,
        message: "Review cancellation",
        professionalPay: { display: "NGN 100" },
        retainedPlatformFee: { display: "NGN 20" },
        refund: { display: "NGN 80" },
      },
    },
  };
}

async function checkCancellation() {
  const browser = browserFixture([
    previewResponse(),
    new Error("Response lost after commit"),
    { status: 200, body: { success: true, idempotent: true } },
  ]);
  await browser.preview();
  assert.equal(browser.nodes.adminShiftCancellationConfirmButton.disabled, false);
  await browser.submit();
  assert.equal(browser.fields.disabled, true, "An uncertain result must retain a frozen command");
  await browser.submit();
  assert.equal(
    browser.requests[1].options.body,
    browser.requests[2].options.body,
    "A retry must send the identical command"
  );
  const command = JSON.parse(browser.requests[1].options.body);
  assert.match(command.requestReference, /^[a-f0-9]{24}$/);
  assert.equal(command.consent.evidenceId, command.evidence[0]._id);
  assert.equal(command.action, "cancel_engagement");
  assert.equal(browser.requests[1].options.headers["X-CSRF-Token"], "fixture-csrf");
  assert.equal(browser.navigations[0], "/admin/shifts/cancellations/" + command.requestReference);
  EmployerCancellationRequestService.normalizeImmediateCommand({
    ...command,
    adminUserId: ids.admin,
    employerProfileId: ids.employer,
    shiftId: ids.shift,
  });

  const stale = browserFixture([previewResponse()]);
  await stale.preview();
  stale.inputs.cancellationReason.value = "An altered employer instruction.";
  await stale.submit();
  assert.equal(stale.requests.length, 1, "Changed instructions need a fresh preview");
  assert.equal(stale.nodes.adminShiftCancellationConfirmButton.disabled, true);

  const occurrenceBrowser = browserFixture([
    previewResponse("occurrence_cancellation"),
    {
      status: 409,
      body: {
        success: false,
        message: "This work has already started.",
        code: "OCCURRENCE_ALREADY_STARTED",
      },
    },
  ]);
  occurrenceBrowser.inputs.occurrenceId.value = ids.occurrence;
  await occurrenceBrowser.preview();
  assert(occurrenceBrowser.requests[0].url.includes("occurrenceId=" + ids.occurrence));
  await occurrenceBrowser.submit();
  const occurrenceCommand = JSON.parse(occurrenceBrowser.requests[1].options.body);
  assert.equal(occurrenceCommand.action, "cancel_occurrence");
  assert.equal(occurrenceCommand.scope, "occurrence");
  assert.equal(occurrenceBrowser.fields.disabled, false);
  assert.equal(occurrenceBrowser.nodes.adminShiftCancellationConfirmButton.disabled, true);

  const original = EmployerCancellationRequestService.recordAndExecute;
  let forwarded;
  EmployerCancellationRequestService.recordAndExecute = async function (input) {
    forwarded = input;
    return {
      request: cancellationRequest,
      currency: "NGN",
      professionalCompensation: 10000,
      idempotent: true,
    };
  };
  try {
    const response = responseStub();
    await adminShiftController.cancelOnEmployerBehalf(
      {
        user: baseLocals.user,
        params: { employerProfileId: ids.employer, shiftId: ids.shift },
        query: {},
        adminEmployerContext: {
          adminUserId: ids.admin,
          employerProfileId: ids.employer,
          employerProfile: { _id: ids.employer },
        },
        body: { ...command, adminUserId: ids.requester, refundedAmount: 999999 },
      },
      response
    );
    assert.equal(response.statusCode, 200);
    assert.equal(forwarded.adminUserId, ids.admin, "Executing admin comes from authentication");
    assert.equal(
      forwarded.refundedAmount,
      undefined,
      "Client amounts never determine cancellation finances"
    );
    assert.equal(forwarded.requestReference, command.requestReference);
    assert.deepEqual(forwarded.evidence, command.evidence);
  } finally {
    EmployerCancellationRequestService.recordAndExecute = original;
  }
}

(async function () {
  await checkPages();
  await checkCancellation();
  console.log(
    "Admin shifts: " +
      renderCount +
      " full-layout controller fixtures passed; escaped evidence, pagination, missing records, read-only applications, preview invalidation, exact retries, CSRF and authenticated command mapping verified offline."
  );
})().catch(function (failure) {
  console.error(failure);
  process.exitCode = 1;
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
