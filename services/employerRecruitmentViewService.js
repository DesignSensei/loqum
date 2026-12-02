// services/employerRecruitmentViewService.js

const JobApplicationViewService = require("./jobs/applications/jobApplicationViewService");
const { JOB_CLOSE_REASONS } = require("../constants/jobPosting");
const {
  JOB_APPOINTMENT_FORMATS,
  JOB_APPOINTMENT_CANCELLATION_REASONS,
  JOB_APPOINTMENT_NO_SHOW_PARTIES,
} = require("../constants/jobAppointment");
const { formatStatus } = require("../utils/statusHelper");

class EmployerRecruitmentViewService {
  static buildOptions(values, selectedValue = null) {
    return values.map((value) => ({
      value,
      label: formatStatus(value),
      selected: value === selectedValue,
    }));
  }

  static buildApplicationInterviewLinks(applicationData) {
    const application = applicationData.application;
    const applicationId = JobApplicationViewService.toId(application);
    const canSchedule =
      applicationData.canManageApplications === true &&
      applicationData.job?.recruitmentStatus === "active" &&
      (application?.status === "interview" ||
        JobApplicationViewService.canTransition(application?.status, "interview"));

    return {
      interviewsUrl: `/employer/job-appointments?application=${applicationId}`,
      scheduleUrl: canSchedule
        ? `/employer/job-applications/${applicationId}/interviews/new`
        : null,
      canSchedule,
    };
  }

  static buildScheduleFields(schedule = {}) {
    const toIsoString = (value) => (value ? new Date(value).toISOString() : "");
    return {
      formats: this.buildOptions(JOB_APPOINTMENT_FORMATS, schedule.format || "onsite"),
      startAtISO: toIsoString(schedule.startAt),
      endAtISO: toIsoString(schedule.endAt),
      onsiteLocation: schedule.onsiteLocation || "",
      meetingLink: schedule.meetingLink || "",
      phoneNumber: schedule.phoneNumber || "",
    };
  }

  static buildInterviewInvitationView(applicationData) {
    const applicationView =
      JobApplicationViewService.buildEmployerApplicationDetailView(applicationData);
    const applicationId = applicationView.application.id;
    return {
      ...this.buildApplicationInterviewLinks(applicationData),
      candidateName: applicationView.application.candidate?.name || "Applicant",
      jobTitle: applicationView.job?.roleTitle || "Job application",
      applicationUrl: `/employer/job-applications/${applicationId}`,
      submitUrl: `/employer/job-applications/${applicationId}/interviews`,
      scheduleFields: this.buildScheduleFields(),
    };
  }

  static buildInterviewManagementView(appointmentView) {
    return {
      scheduleFields: this.buildScheduleFields(appointmentView.appointment?.currentSchedule || {}),
      cancellationReasons: this.buildOptions(
        JOB_APPOINTMENT_CANCELLATION_REASONS.filter((reason) => reason !== "candidate_declined")
      ),
      noShowParties: this.buildOptions(JOB_APPOINTMENT_NO_SHOW_PARTIES),
    };
  }

  static buildJobLifecycleView(jobView) {
    const job = jobView.job;
    const publication = job?.currentPublication;
    const canManage =
      jobView.permissions.canManageJobs === true && job?.recruitmentStatus === "active";
    const isCurrentPublication =
      publication?.id && ["live", "paused"].includes(job?.publicationStatus);
    const isExpired = publication?.timing?.hasExpiredByTime === true;
    const canManagePublication = canManage && isCurrentPublication && !isExpired;
    const publicationUrl = `/employer/job-publications/${publication?.id}`;

    return {
      canManage,
      canManagePublication: Boolean(canManagePublication),
      pauseUrl:
        canManagePublication && publication.status === "live" ? `${publicationUrl}/pause` : null,
      resumeUrl:
        canManagePublication && publication.status === "paused" ? `${publicationUrl}/resume` : null,
      endUrl: canManage && isCurrentPublication ? `${publicationUrl}/end` : null,
      deadlineUrl: canManagePublication ? `${publicationUrl}/application-deadline` : null,
      deadlineISO: job?.applicationDeadline ? new Date(job.applicationDeadline).toISOString() : "",
      closeUrl: canManage ? `/employer/jobs/${job.id}/close-recruitment` : null,
      closeReasons: this.buildOptions(JOB_CLOSE_REASONS.filter((reason) => reason !== "filled")),
    };
  }
}

module.exports = EmployerRecruitmentViewService;
