// tests/frontend/recruitment-notifications.test.cjs

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { createRequire } = require("node:module");
const repositoryRoot = process.env.LOQUM_TEST_ROOT || path.resolve(__dirname, "../..");
const requireRepository = createRequire(path.join(repositoryRoot, "package.json"));

function loadService(relativePath, mocks) {
  const module = { exports: {} };
  const fileRequire = createRequire(path.join(repositoryRoot, relativePath));
  vm.runInNewContext(
    fs.readFileSync(path.join(repositoryRoot, relativePath), "utf8"),
    {
      module,
      exports: module.exports,
      Date,
      console,
      require(name) {
        return Object.hasOwn(mocks, name) ? mocks[name] : fileRequire(name);
      },
    },
    { filename: relativePath }
  );
  return module.exports;
}

function createFixture({ failNotification = false, retryTransaction = false } = {}) {
  const documents = {
    application: {
      _id: "111111111111111111111111",
      job: "222222222222222222222222",
      publication: "333333333333333333333333",
      business: "444444444444444444444444",
      professional: "555555555555555555555555",
      statusHistory: [{ toStatus: "submitted" }],
    },
    appointment: {
      _id: "666666666666666666666666",
      job: "222222222222222222222222",
      jobApplication: "111111111111111111111111",
      business: "444444444444444444444444",
      professional: "555555555555555555555555",
      rescheduleCount: 0,
      responseHistory: [],
    },
    publication: {
      _id: "333333333333333333333333",
      job: "222222222222222222222222",
      business: "444444444444444444444444",
      pauseHistory: [],
    },
  };
  const profiles = {
    employer: { _id: documents.application.business, user: "777777777777777777777777" },
    professional: { _id: documents.application.professional, user: "888888888888888888888888" },
  };
  const state = {
    notifications: [],
    domainStatus: "before",
    commits: 0,
    aborts: 0,
    starts: 0,
    ended: 0,
    reads: [],
  };
  const matches = (document, filter) =>
    document &&
    Object.entries(filter).every(([field, value]) => {
      const actual = field.split(".").reduce((current, key) => current?.[key], document);
      return String(actual) === String(value);
    });
  function query(resolveDocument) {
    let session;
    const query = {
      select() {
        return query;
      },
      session(value) {
        session = value;
        return query;
      },
      lean() {
        return query;
      },
      then(resolve, reject) {
        assert.equal(
          session?.inTransaction(),
          true,
          "every notification read must share the active transaction"
        );
        state.reads.push(session);
        return Promise.resolve(resolveDocument(session)).then(resolve, reject);
      },
    };
    return query;
  }
  const Notification = {
    findOne(filter) {
      return query(
        (session) =>
          [...state.notifications, ...session.pendingNotifications].find((record) =>
            matches(record, filter)
          ) || null
      );
    },
    async create(records, { session }) {
      assert.equal(session?.inTransaction(), true);
      if (failNotification) throw new Error("Notification persistence failed");
      const savedRecords = records.map((record) => ({
        ...record,
        _id: `notification-${session.pendingNotifications.length}`,
      }));
      session.pendingNotifications.push(...savedRecords);
      return savedRecords;
    },
  };
  const mongoose = {
    async startSession() {
      state.starts++;
      let active = false;
      const session = {
        pendingNotifications: [],
        inTransaction: () => active,
        async withTransaction(callback) {
          const before = state.domainStatus;
          for (let attempt = 0; attempt < 2; attempt++) {
            active = true;
            session.pendingNotifications = [];
            try {
              const result = await callback();
              if (retryTransaction && attempt === 0) {
                state.domainStatus = before;
                session.pendingNotifications = [];
                state.aborts++;
                continue;
              }
              state.notifications.push(...session.pendingNotifications);
              state.commits++;
              return result;
            } catch (error) {
              state.domainStatus = before;
              session.pendingNotifications = [];
              state.aborts++;
              throw error;
            } finally {
              active = false;
            }
          }
        },
        async endSession() {
          state.ended++;
        },
      };
      return session;
    },
  };
  const transactionHelper = loadService("services/helpers/transactionHelper.js", { mongoose });
  const notificationService = loadService("services/notificationService.js", {
    "../models/Notification": Notification,
  });
  const service = loadService("services/jobLifecycleNotificationService.js", {
    "../models/JobApplication": {
      findOne: (filter) =>
        query(() => (matches(documents.application, filter) ? documents.application : null)),
    },
    "../models/Appointment": {
      findOne: (filter) =>
        query(() => (matches(documents.appointment, filter) ? documents.appointment : null)),
    },
    "../models/JobPublication": {
      findOne: (filter) =>
        query(() => (matches(documents.publication, filter) ? documents.publication : null)),
    },
    "../models/EmployerProfile": {
      findById: (id) => query(() => (profiles.employer._id === id ? profiles.employer : null)),
    },
    "../models/ProfessionalProfile": {
      findById: (id) =>
        query(() => (profiles.professional._id === id ? profiles.professional : null)),
    },
    "./notificationService": notificationService,
    "./helpers/transactionHelper": transactionHelper,
  });
  function event(type) {
    const base = {
      type,
      jobId: documents.application.job,
      employerProfileId: profiles.employer._id,
    };
    if (type.startsWith("job_interview_"))
      return {
        ...base,
        appointmentId: documents.appointment._id,
        applicationId: documents.application._id,
        professionalId: profiles.professional._id,
      };
    if (type.startsWith("job_application_") || type === "job_offer_received")
      return {
        ...base,
        publicationId: documents.application.publication,
        applicationId: documents.application._id,
        professionalId: profiles.professional._id,
      };
    return { ...base, publicationId: documents.publication._id };
  }
  return { service, state, documents, profiles, event };
}

const EVENT_RECIPIENTS = {
  job_application_received: ["employer"],
  job_application_withdrawn: ["employer"],
  job_application_under_review: ["professional"],
  job_application_shortlisted: ["professional"],
  job_application_rejected: ["professional"],
  job_offer_received: ["professional"],
  job_application_hired: ["professional"],
  job_interview_invited: ["professional"],
  job_interview_rescheduled: ["professional"],
  job_interview_confirmed: ["employer"],
  job_interview_declined: ["employer"],
  job_interview_cancelled: ["professional", "employer"],
  job_interview_no_show: ["professional", "employer"],
  job_published: ["employer"],
  job_publication_paused: ["employer"],
  job_publication_resumed: ["employer"],
  job_publication_expired: ["employer"],
  job_publication_ended: ["employer"],
};

test("all recruitment event types resolve authoritative recipients, relationship links and private metadata", async () => {
  for (const [type, roles] of Object.entries(EVENT_RECIPIENTS)) {
    const fixture = createFixture();
    const event = {
      ...fixture.event(type),
      recipientUser: "attacker",
      employerPrivateNote: "private-secret",
      reasonDetails: "private-secret",
      meetingLink: "private-secret",
      screeningAnswers: ["private-secret"],
    };
    await fixture.service.runWithJobNotifications({}, async () => ({ events: [event] }));
    assert.equal(fixture.state.notifications.length, roles.length, type);
    roles.forEach((role, index) => {
      const notification = fixture.state.notifications[index];
      assert.equal(notification.recipientUser, fixture.profiles[role].user, type);
      assert.equal(notification[role], fixture.profiles[role]._id);
      assert.equal(notification.category, "job");
      assert.equal(notification.relatedJob, fixture.documents.application.job);
      const entity = type.startsWith("job_interview_")
        ? "job-appointments/666666666666666666666666"
        : type.startsWith("job_application_") || type === "job_offer_received"
          ? "job-applications/111111111111111111111111"
          : "jobs/222222222222222222222222";
      assert.equal(notification.actionUrl, `/${role}/${entity}`);
      assert.deepEqual(Object.keys(notification.metadata), ["notificationKey"]);
      assert.equal(JSON.stringify(notification).includes("private-secret"), false);
      assert.equal(notification.metadata.notificationKey.startsWith(`recruitment:${type}:`), true);
    });
    assert.equal(fixture.state.commits, 1);
    assert.equal(new Set(fixture.state.reads).size, 1);
  }
});

test("nested domain orchestration and replay reuse one notification and one transaction", async () => {
  const fixture = createFixture();
  const result = { events: [fixture.event("job_application_hired")] };
  await fixture.service.runWithJobNotifications({}, async (session) => {
    fixture.state.domainStatus = "hired";
    await fixture.service.runWithJobNotifications({ session }, async () => result);
    return result;
  });
  await fixture.service.runWithJobNotifications({}, async () => result);
  assert.equal(fixture.state.notifications.length, 1);
  assert.equal(fixture.state.starts, 2, "nested call must reuse its caller's session");
  assert.equal(
    fixture.state.notifications[0].metadata.notificationKey,
    "recruitment:job_application_hired:111111111111111111111111:0"
  );
});

test("driver transaction retry discards uncommitted notifications before retry", async () => {
  const fixture = createFixture({ retryTransaction: true });
  let callbacks = 0;
  await fixture.service.runWithJobNotifications({}, async () => {
    callbacks++;
    fixture.state.domainStatus = "submitted";
    return { events: [fixture.event("job_application_received")] };
  });
  assert.equal(callbacks, 2);
  assert.equal(fixture.state.notifications.length, 1);
  assert.equal(fixture.state.domainStatus, "submitted");
  assert.equal(fixture.state.commits, 1);
  assert.equal(fixture.state.aborts, 1);
});

test("notification persistence failure aborts the domain mutation and closes the session", async () => {
  const fixture = createFixture({ failNotification: true });
  await assert.rejects(
    fixture.service.runWithJobNotifications({}, async () => {
      fixture.state.domainStatus = "hired";
      return { events: [fixture.event("job_application_hired")] };
    }),
    /Notification persistence failed/
  );
  assert.equal(fixture.state.domainStatus, "before");
  assert.equal(fixture.state.notifications.length, 0);
  assert.equal(fixture.state.commits, 0);
  assert.equal(fixture.state.aborts, 1);
  assert.equal(fixture.state.ended, 1);
});

test("a later outer failure rolls back an already-persisted nested notification", async () => {
  const fixture = createFixture();
  await assert.rejects(
    fixture.service.runWithJobNotifications({}, async (session) => {
      fixture.state.domainStatus = "hired";
      await fixture.service.runWithJobNotifications({ session }, async () => ({
        events: [fixture.event("job_application_hired")],
      }));
      throw new Error("publication closure failed");
    }),
    /publication closure failed/
  );
  assert.equal(fixture.state.domainStatus, "before");
  assert.equal(fixture.state.notifications.length, 0);
});

test("new schedule, response and pipeline revisions produce new notifications while replay deduplicates", async () => {
  const fixture = createFixture();
  const types = [
    "job_interview_rescheduled",
    "job_interview_confirmed",
    "job_application_shortlisted",
    "job_publication_paused",
  ];
  const send = () =>
    fixture.service.runWithJobNotifications({}, async () => ({ events: types.map(fixture.event) }));
  await send();
  await send();
  assert.equal(fixture.state.notifications.length, 4);
  fixture.documents.appointment.rescheduleCount++;
  fixture.documents.appointment.responseHistory.push({ status: "confirmed" });
  fixture.documents.application.statusHistory.push({ toStatus: "shortlisted" });
  fixture.documents.publication.pauseHistory.push({ pausedAt: new Date() });
  await send();
  await send();
  assert.equal(fixture.state.notifications.length, 8);
  assert.equal(
    new Set(
      fixture.state.notifications.map((notification) => notification.metadata.notificationKey)
    ).size,
    8
  );
});

test("cross-business event identity and missing recipients fail without committing a notification", async () => {
  const fixture = createFixture();
  const event = {
    ...fixture.event("job_application_received"),
    employerProfileId: "999999999999999999999999",
  };
  await assert.rejects(
    fixture.service.runWithJobNotifications({}, async () => ({ events: [event] })),
    /relationships do not match/
  );
  fixture.profiles.employer.user = null;
  await assert.rejects(
    fixture.service.runWithJobNotifications({}, async () => ({
      events: [fixture.event("job_application_received")],
    })),
    /recipient was not found/
  );
  assert.equal(fixture.state.notifications.length, 0);
  assert.equal(fixture.state.commits, 0);
});

test("active transaction is mandatory and internal capacity events are not delivered", async () => {
  const fixture = createFixture();
  await assert.rejects(
    fixture.service.persistEvents([fixture.event("job_application_received")], null),
    /active transaction/
  );
  await assert.rejects(
    fixture.service.runWithJobNotifications(
      { session: { inTransaction: () => false } },
      async () => ({})
    ),
    /active transaction/
  );
  await fixture.service.runWithJobNotifications({}, async () => ({
    events: [{ type: "job_capacity_filled" }],
  }));
  assert.equal(fixture.state.notifications.length, 0);
});

test("application and publication domain transaction entry points persist their returned events", async () => {
  for (const servicePath of [
    "services/jobApplicationService.js",
    "services/jobPublicationService.js",
  ]) {
    const fixture = createFixture();
    const domainService = loadService(servicePath, {
      "./jobLifecycleNotificationService": fixture.service,
    });
    await domainService.runWithOptionalTransaction({}, async () => ({
      events: [fixture.event("job_application_received")],
    }));
    assert.equal(fixture.state.notifications.length, 1, servicePath);
  }
});
