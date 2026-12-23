// tests/frontend/interviews-resumes.test.cjs

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const { createRequire } = require("node:module");

const repositoryRoot = path.resolve(__dirname, "../..");

const requireRepository = createRequire(path.join(repositoryRoot, "package.json"));

const ejs = requireRepository("ejs");

const JobAppointmentViewService = requireRepository(
  "./services/jobs/appointments/jobAppointmentViewService"
);

const JobViewService = requireRepository("./services/jobs/jobViewService");

const JobApplicationViewService = requireRepository(
  "./services/jobs/applications/jobApplicationViewService"
);

const ProfessionalResumeService = requireRepository("./services/professionalResumeService");

/* ─────────────────────────────── FIXTURES ─────────────────────────────── */

const id = "507f1f77bcf86cd799439011";

const userId = "507f1f77bcf86cd799439012";

const date = new Date("2026-12-01T10:00:00Z");

const job = {
  _id: id,

  // Intentionally unsafe content used to verify HTML escaping.
  roleTitle: "<script>Unsafe title</script>",

  business: {
    _id: id,
    businessName: "Clinical Centre",
  },

  professionalType: "doctor",
  recruitmentStatus: "open",
  publicationStatus: "published",
};

const application = {
  _id: id,

  job,

  status: "submitted",

  createdAt: date,
  submittedAt: date,

  candidateSnapshot: {
    firstName: "Ada",
    lastName: "Okafor",
  },

  statusHistory: [
    {
      toStatus: "submitted",
      changedAt: date,
    },
  ],

  screeningAnswers: [
    {
      promptSnapshot: "Registered?",
      questionType: "boolean",
      booleanAnswer: true,
    },
  ],
};

const appointment = {
  _id: id,

  title: "Clinical interview",

  status: "scheduled",
  responseStatus: "pending",

  startAt: date,
  endAt: new Date(date.getTime() + 3600000),

  timeZone: "Africa/Lagos",
  format: "video",

  // Intentionally unsafe URL used to verify link sanitization.
  meetingLink: "javascript:alert(1)",

  jobApplication: application,

  responseHistory: [
    {
      responseStatus: "pending",
      respondedAt: date,
    },
  ],
};

const publication = {
  _id: id,
  status: "published",
  cycleNumber: 1,
  createdAt: date,
};

const pagination = {
  currentPage: 1,
  totalPages: 2,
  totalItems: 15,
  perPage: 10,
};

/* ─────────────────────────────── SHARED LAYOUT FIXTURES ─────────────────────────────── */

const baseLocals = {
  csrfToken: "test-token",

  title: "Track 4 local validation",

  breadcrumbs: [],

  user: {
    role: "professional",
  },

  currentUser: {
    role: "professional",
  },

  userHome: "/professional/dashboard",
  currentPath: "/professional/job-appointments",

  userPhoto: null,
  userDisplayName: "Ada Okafor",
  userInitials: "AO",
  userEmail: "fixture@example.test",
  userRoleBadge: null,
  userAccountUrl: "/professional/profile",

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

/* ─────────────────────────────── OPTIONAL HTML PREVIEWS ─────────────────────────────── */

const previewOutputDirectory = process.env.LOQUM_PREVIEW_OUTPUT || null;

if (previewOutputDirectory) {
  fs.mkdirSync(previewOutputDirectory, {
    recursive: true,
  });
}

let renderCount = 0;

/* ─────────────────────────────── RENDERING HELPER ─────────────────────────────── */

// Render application views inside the real shared layout.
// No HTTP server or database connection is required.
function renderPage(view, data, audience = "professional") {
  const locals = {
    ...baseLocals,
    ...data,

    user: {
      role: audience,
    },

    currentUser: {
      role: audience,
    },

    currentPath: `/${audience}/job-appointments`,
    userHome: `/${audience}/dashboard`,
  };

  const filename = path.join(repositoryRoot, "views", `${view}.ejs`);

  const body = renderWithSocialMetadata(
    fs.readFileSync(filename, "utf8"),
    locals,

    {
      filename,
    }
  );

  const layout = path.join(repositoryRoot, "views/layouts/app-layout.ejs");

  const html = renderWithSocialMetadata(
    fs.readFileSync(layout, "utf8"),

    {
      ...locals,
      body,
    },

    {
      filename: layout,
    }
  );

  // Hostile titles must not be rendered as executable scripts.
  assert.ok(!html.includes("<script>Unsafe title</script>"));

  // Unsafe meeting links must not become executable hyperlinks.
  assert.ok(!html.includes('href="javascript:'));

  if (previewOutputDirectory) {
    const previewFilename = `${view.replaceAll("/", "-")}-${renderCount}.html`;

    fs.writeFileSync(path.join(previewOutputDirectory, previewFilename), html);
  }

  renderCount += 1;

  return html;
}

/* ─────────────────────────────── INTERVIEW VIEWS ─────────────────────────────── */

function checkAppointmentViews(audience) {
  const prefix = audience === "admin" ? "Admin" : "Professional";

  const pageMethod = `build${prefix}AppointmentsPageView`;

  const detailMethod = `build${prefix}AppointmentDetailView`;

  // Empty appointments page.
  renderPage(
    `${audience}/job-appointments/index`,

    {
      appointmentsView: JobAppointmentViewService[pageMethod]({}),
    },

    audience
  );

  // Appointments page containing a scheduled interview.
  renderPage(
    `${audience}/job-appointments/index`,

    {
      appointmentsView: JobAppointmentViewService[pageMethod]({
        appointments: [appointment],
        pagination,
      }),
    },

    audience
  );

  // Appointment detail page.
  const html = renderPage(
    `${audience}/job-appointments/show`,

    {
      appointmentView: JobAppointmentViewService[detailMethod]({
        appointment,
        application,
      }),
    },

    audience
  );

  // Only the professional may respond to an eligible interview.
  assert.equal(html.includes("data-interview-response"), audience === "professional");

  // An appointment awaiting an employer update cannot be responded to.
  const staleAppointment = JobAppointmentViewService[detailMethod]({
    appointment: {
      ...appointment,
      awaitingEmployerUpdate: true,
    },

    application,
  });

  const staleHtml = renderPage(
    `${audience}/job-appointments/show`,

    {
      appointmentView: staleAppointment,
    },

    audience
  );

  assert.ok(!staleHtml.includes("data-interview-response"));
}

/* ─────────────────────────────── ADMIN JOB VIEWS ─────────────────────────────── */

function checkAdminJobViews() {
  // Empty jobs page.
  renderPage(
    "admin/jobs/index",

    {
      jobsView: JobViewService.buildAdminJobsPageView({}),
    },

    "admin"
  );

  // Populated jobs page.
  renderPage(
    "admin/jobs/index",

    {
      jobsView: JobViewService.buildAdminJobsPageView({
        jobs: [job],
        pagination,
      }),
    },

    "admin"
  );

  // Job details and publication history.
  renderPage(
    "admin/jobs/show",

    {
      jobView: JobViewService.buildAdminJobDetailView({
        job,
        publications: [publication],
      }),
    },

    "admin"
  );
}

/* ─────────────────────────────── ADMIN APPLICATION VIEWS ─────────────────────────────── */

function checkAdminApplicationViews() {
  // Empty applications page.
  renderPage(
    "admin/job-applications/index",

    {
      applicationsView: JobApplicationViewService.buildAdminApplicationsPageView({}),
    },

    "admin"
  );

  // Populated applications page.
  renderPage(
    "admin/job-applications/index",

    {
      applicationsView: JobApplicationViewService.buildAdminApplicationsPageView({
        applications: [application],
        pagination,
      }),
    },

    "admin"
  );

  // Application detail page.
  renderPage(
    "admin/job-applications/show",

    {
      applicationView: JobApplicationViewService.buildAdminApplicationDetailView({
        application,
        job,
      }),
    },

    "admin"
  );
}

/* ─────────────────────────────── RESUME VIEWS ─────────────────────────────── */

function checkResumeViews() {
  // Professional without an uploaded resume.
  renderPage(
    "professional/resumes/index",

    {
      resumes: [],
    }
  );

  // Professional with a default resume.
  renderPage(
    "professional/resumes/index",

    {
      resumes: [
        {
          id,

          label: "Clinical CV",
          fileName: "resume.pdf",
          size: "10 KB",

          isDefault: true,

          uploadedAt: "1 Dec 2026",

          documentUrl: `/professional/resumes/${id}/document`,

          canPreview: true,
        },
      ],
    }
  );
}

/* ─────────────────────────────── RESUME OWNERSHIP ─────────────────────────────── */

function checkResumeOwnership() {
  // The authenticated professional may access their own resume.
  const ownerId = ProfessionalResumeService.assertProfessionalOwner({
    actorUser: {
      _id: userId,
      role: "professional",
    },

    professionalProfile: {
      _id: id,
      user: userId,
    },
  });

  // Compare the underlying identifier rather than its storage type.
  assert.equal(String(ownerId), id);

  // A professional cannot access another professional's resume.
  assert.throws(
    () =>
      ProfessionalResumeService.assertProfessionalOwner({
        actorUser: {
          _id: userId,
          role: "professional",
        },

        professionalProfile: {
          _id: id,
          user: id,
        },
      }),

    /cannot access/
  );

  // An employer cannot use the professional resume ownership guard.
  assert.throws(
    () =>
      ProfessionalResumeService.assertProfessionalOwner({
        actorUser: {
          _id: userId,
          role: "employer",
        },

        professionalProfile: {
          _id: id,
          user: userId,
        },
      }),

    /cannot access/
  );
}

/* ─────────────────────────────── REGRESSION TEST ─────────────────────────────── */

test("interview, recruitment and resume views enforce rendering and ownership safeguards", () => {
  for (const audience of ["professional", "admin"]) {
    checkAppointmentViews(audience);
  }

  checkAdminJobViews();

  checkAdminApplicationViews();

  checkResumeViews();

  checkResumeOwnership();

  console.log(`PASS: ${renderCount} full-layout interview, admin and resume renders.`);

  console.log(
    "PASS: Hostile content escaping, interview response restrictions and resume ownership guards."
  );

  console.log(`Previews: ${previewOutputDirectory || "not requested"}`);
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
