// tests/frontend/interviews-resumes.test.cjs

const fs = require("fs");
const path = require("path");
const assert = require("node:assert/strict");
const { createRequire } = require("module");
const repositoryRoot = path.resolve(__dirname, "../..");
const requireRepository = createRequire(repositoryRoot + "/package.json");
const ejs = requireRepository("ejs");
const JobAppointmentViewService = requireRepository(
  "./services/jobs/appointments/jobAppointmentViewService"
);
const JobViewService = requireRepository("./services/jobs/jobViewService");
const JobApplicationViewService = requireRepository(
  "./services/jobs/applications/jobApplicationViewService"
);
const ProfessionalResumeService = requireRepository("./services/professionalResumeService");
const id = "507f1f77bcf86cd799439011";
const userId = "507f1f77bcf86cd799439012";
const date = new Date("2026-12-01T10:00:00Z");
const job = {
  _id: id,
  roleTitle: "<script>Unsafe title</script>",
  business: { _id: id, businessName: "Clinical Centre" },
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
  candidateSnapshot: { firstName: "Ada", lastName: "Okafor" },
  statusHistory: [{ toStatus: "submitted", changedAt: date }],
  screeningAnswers: [
    { promptSnapshot: "Registered?", questionType: "boolean", booleanAnswer: true },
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
  meetingLink: "javascript:alert(1)",
  jobApplication: application,
  responseHistory: [{ responseStatus: "pending", respondedAt: date }],
};
const publication = { _id: id, status: "published", cycleNumber: 1, createdAt: date };
const pagination = { currentPage: 1, totalPages: 2, totalItems: 15, perPage: 10 };
const base = {
  csrfToken: "test-token",
  title: "Track 4 local validation",
  breadcrumbs: [],
  user: { role: "professional" },
  currentUser: { role: "professional" },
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
// Optional local HTML previews; no network, application server, or database.
const previewOutputDirectory = process.env.LOQUM_PREVIEW_OUTPUT || null;
if (previewOutputDirectory) fs.mkdirSync(previewOutputDirectory, { recursive: true });
let count = 0;
function render(view, data, audience = "professional") {
  const locals = {
    ...base,
    ...data,
    user: { role: audience },
    currentUser: { role: audience },
    currentPath: `/${audience}/job-appointments`,
    userHome: `/${audience}/dashboard`,
  };
  const filename = path.join(repositoryRoot, "views", view + ".ejs");
  const body = ejs.render(fs.readFileSync(filename, "utf8"), locals, { filename });
  const layout = path.join(repositoryRoot, "views/layouts/app-layout.ejs");
  const html = ejs.render(
    fs.readFileSync(layout, "utf8"),
    { ...locals, body },
    { filename: layout }
  );
  assert(!html.includes("<script>Unsafe title</script>"));
  assert(!html.includes('href="javascript:'));
  if (previewOutputDirectory)
    fs.writeFileSync(
      path.join(previewOutputDirectory, view.replaceAll("/", "-") + "-" + count + ".html"),
      html
    );
  count++;
  return html;
}
for (const audience of ["professional", "admin"]) {
  const prefix = audience === "admin" ? "Admin" : "Professional";
  render(
    `${audience}/job-appointments/index`,
    { appointmentsView: JobAppointmentViewService[`build${prefix}AppointmentsPageView`]({}) },
    audience
  );
  render(
    `${audience}/job-appointments/index`,
    {
      appointmentsView: JobAppointmentViewService[`build${prefix}AppointmentsPageView`]({
        appointments: [appointment],
        pagination,
      }),
    },
    audience
  );
  const html = render(
    `${audience}/job-appointments/show`,
    {
      appointmentView: JobAppointmentViewService[`build${prefix}AppointmentDetailView`]({
        appointment,
        application,
      }),
    },
    audience
  );
  assert.equal(html.includes("data-interview-response"), audience === "professional");
  const past = JobAppointmentViewService[`build${prefix}AppointmentDetailView`]({
    appointment: { ...appointment, awaitingEmployerUpdate: true },
    application,
  });
  assert(
    !render(`${audience}/job-appointments/show`, { appointmentView: past }, audience).includes(
      "data-interview-response"
    )
  );
}
render("admin/jobs/index", { jobsView: JobViewService.buildAdminJobsPageView({}) }, "admin");
render(
  "admin/jobs/index",
  { jobsView: JobViewService.buildAdminJobsPageView({ jobs: [job], pagination }) },
  "admin"
);
render(
  "admin/jobs/show",
  { jobView: JobViewService.buildAdminJobDetailView({ job, publications: [publication] }) },
  "admin"
);
render(
  "admin/job-applications/index",
  { applicationsView: JobApplicationViewService.buildAdminApplicationsPageView({}) },
  "admin"
);
render(
  "admin/job-applications/index",
  {
    applicationsView: JobApplicationViewService.buildAdminApplicationsPageView({
      applications: [application],
      pagination,
    }),
  },
  "admin"
);
render(
  "admin/job-applications/show",
  {
    applicationView: JobApplicationViewService.buildAdminApplicationDetailView({
      application,
      job,
    }),
  },
  "admin"
);
render("professional/resumes/index", { resumes: [] });
render("professional/resumes/index", {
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
});
assert.equal(
  ProfessionalResumeService.assertProfessionalOwner({
    actorUser: { _id: userId, role: "professional" },
    professionalProfile: { _id: id, user: userId },
  }),
  id
);
assert.throws(
  () =>
    ProfessionalResumeService.assertProfessionalOwner({
      actorUser: { _id: userId, role: "professional" },
      professionalProfile: { _id: id, user: id },
    }),
  /cannot access/
);
assert.throws(
  () =>
    ProfessionalResumeService.assertProfessionalOwner({
      actorUser: { _id: userId, role: "employer" },
      professionalProfile: { _id: id, user: userId },
    }),
  /cannot access/
);
console.log(
  `PASS: ${count} full-layout empty/populated interview/admin/resume renders; escaped hostile title/link; no response actions on stale/admin appointments; resume ownership guards. Previews: ${previewOutputDirectory || "not requested"}`
);
