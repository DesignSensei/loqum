// services/jobLifecycleNotificationService.js

const JobApplication = require("../models/JobApplication");
const Appointment = require("../models/Appointment");
const JobPublication = require("../models/JobPublication");
const EmployerProfile = require("../models/EmployerProfile");
const ProfessionalProfile = require("../models/ProfessionalProfile");
const NotificationService = require("./notificationService");
const { runWithOptionalTransaction } = require("./helpers/transactionHelper");

const JOB_LIFECYCLE_EVENT_PRESENTATION = Object.freeze({
  job_application_received: {
    recipients: ["employer"],
    title: "New job application",
    message: "A professional has applied for your vacancy. Review the application in your account.",
  },
  job_application_withdrawn: {
    recipients: ["employer"],
    title: "Application withdrawn",
    message:
      "A professional has withdrawn their application. Open the application for its current status.",
  },
  job_application_under_review: {
    recipients: ["professional"],
    title: "Application under review",
    message: "An employer is reviewing your job application.",
  },
  job_application_shortlisted: {
    recipients: ["professional"],
    title: "Application shortlisted",
    message: "Your job application has been shortlisted.",
  },
  job_application_rejected: {
    recipients: ["professional"],
    title: "Application update",
    message:
      "Your job application was not successful. Open the application for its current status.",
  },
  job_offer_received: {
    recipients: ["professional"],
    title: "Job offer received",
    message:
      "An employer has marked your application as offered. Open the application for details.",
  },
  job_application_hired: {
    recipients: ["professional"],
    title: "Application marked hired",
    message: "An employer has marked your job application as hired.",
  },
  job_interview_invited: {
    recipients: ["professional"],
    title: "Interview invitation",
    message:
      "You have a new interview invitation. Review the schedule and respond in your account.",
  },
  job_interview_rescheduled: {
    recipients: ["professional"],
    title: "Interview rescheduled",
    message: "Your interview schedule has changed. Review the updated details and respond again.",
  },
  job_interview_confirmed: {
    recipients: ["employer"],
    title: "Interview confirmed",
    message: "A professional has confirmed their interview invitation.",
  },
  job_interview_declined: {
    recipients: ["employer"],
    title: "Interview declined",
    message: "A professional has declined their interview invitation.",
  },
  job_interview_cancelled: {
    recipients: ["professional", "employer"],
    title: "Interview cancelled",
    message: "An interview has been cancelled. Open the appointment for its current status.",
  },
  job_interview_no_show: {
    recipients: ["professional", "employer"],
    title: "Interview attendance update",
    message:
      "A no-show outcome has been recorded for an interview. Open the appointment for details.",
  },
  job_published: {
    recipients: ["employer"],
    title: "Vacancy published",
    message: "Your vacancy has been published.",
  },
  job_publication_paused: {
    recipients: ["employer"],
    title: "Vacancy paused",
    message: "Your vacancy publication has been paused.",
  },
  job_publication_resumed: {
    recipients: ["employer"],
    title: "Vacancy resumed",
    message: "Your vacancy publication has resumed.",
  },
  job_publication_expired: {
    recipients: ["employer"],
    title: "Vacancy expired",
    message: "Your vacancy publication has expired. Review the job to manage its next publication.",
  },
  job_publication_ended: {
    recipients: ["employer"],
    title: "Vacancy publication ended",
    message: "Your vacancy publication has ended. Open the job for details.",
  },
});

class JobLifecycleNotificationService {
  static async getEventRecord(event, session) {
    if (event.appointmentId) {
      const appointment = await Appointment.findOne({
        _id: event.appointmentId,
        job: event.jobId,
        jobApplication: event.applicationId,
        business: event.employerProfileId,
        professional: event.professionalId,
      })
        .select("_id job jobApplication business professional rescheduleCount responseHistory")
        .session(session)
        .lean();
      if (!appointment) throw new Error("Notification appointment relationships do not match.");
      const revision =
        event.type === "job_interview_rescheduled"
          ? appointment.rescheduleCount || 0
          : ["job_interview_confirmed", "job_interview_declined"].includes(event.type)
            ? appointment.responseHistory?.length || 0
            : 0;
      return {
        record: appointment,
        revision,
        applicationId: appointment.jobApplication,
        appointmentId: appointment._id,
      };
    }
    if (event.applicationId) {
      const application = await JobApplication.findOne({
        _id: event.applicationId,
        job: event.jobId,
        publication: event.publicationId,
        business: event.employerProfileId,
        professional: event.professionalId,
      })
        .select("_id job publication business professional statusHistory")
        .session(session)
        .lean();
      if (!application) throw new Error("Notification application relationships do not match.");
      const revision = [
        "job_application_under_review",
        "job_application_shortlisted",
        "job_offer_received",
      ].includes(event.type)
        ? application.statusHistory?.length || 0
        : 0;
      return {
        record: application,
        revision,
        applicationId: application._id,
        publicationId: application.publication,
      };
    }
    const publication = await JobPublication.findOne({
      _id: event.publicationId,
      job: event.jobId,
      business: event.employerProfileId,
    })
      .select("_id job business pauseHistory")
      .session(session)
      .lean();
    if (!publication) throw new Error("Notification publication relationships do not match.");
    const revision = ["job_publication_paused", "job_publication_resumed"].includes(event.type)
      ? publication.pauseHistory?.length || 0
      : 0;
    return { record: publication, revision, publicationId: publication._id };
  }

  static async persistEvents(events, session) {
    if (!events?.length) return;
    if (!session || typeof session.inTransaction !== "function" || !session.inTransaction()) {
      throw new Error("Recruitment notification persistence requires an active transaction.");
    }
    for (const event of events) {
      const presentation = JOB_LIFECYCLE_EVENT_PRESENTATION[event.type];
      // Capacity-filled is an internal orchestration signal, not a supported
      // Notification type. The related hired/publication events are delivered.
      if (!presentation) continue;
      const identity = await this.getEventRecord(event, session);
      for (const recipientRole of presentation.recipients) {
        const ownerId =
          recipientRole === "employer" ? identity.record.business : identity.record.professional;
        const ProfileModel = recipientRole === "employer" ? EmployerProfile : ProfessionalProfile;
        const profile = await ProfileModel.findById(ownerId)
          .select("_id user")
          .session(session)
          .lean();
        if (!profile?.user) throw new Error("Recruitment notification recipient was not found.");
        const entityPath = identity.appointmentId
          ? `job-appointments/${identity.appointmentId}`
          : identity.applicationId
            ? `job-applications/${identity.applicationId}`
            : `jobs/${identity.record.job}`;
        const payload = {
          notificationKey: NotificationService.buildNotificationKey(
            "recruitment",
            event.type,
            identity.record._id,
            identity.revision
          ),
          recipientUser: profile.user,
          [recipientRole]: profile._id,
          type: event.type,
          title: presentation.title,
          message: presentation.message,
          actionUrl: `/${recipientRole}/${entityPath}`,
          relatedJob: identity.record.job,
          relatedJobPublication: identity.publicationId || null,
          relatedJobApplication: identity.applicationId || null,
          relatedAppointment: identity.appointmentId || null,
          // No event spread: private notes, screening answers, contact details,
          // reasons and meeting credentials never enter notification metadata.
          metadata: {},
        };
        const createNotification =
          recipientRole === "employer"
            ? NotificationService.createEmployerJobLifecycleNotification
            : NotificationService.createProfessionalJobLifecycleNotification;
        await createNotification.call(NotificationService, payload, { session });
      }
    }
  }

  static async runWithJobNotifications(options, callback) {
    return runWithOptionalTransaction(options, async (session) => {
      const result = await callback(session);
      // Domain writes and notifications commit together. A persistence failure
      // propagates to abort the mutation. Existing NotificationService lookups
      // deduplicate repeated event returns from nested domain orchestration.
      await JobLifecycleNotificationService.persistEvents(result?.events, session);
      return result;
    });
  }
}

module.exports = JobLifecycleNotificationService;
