// services/professionalMarketplaceViewService.js

const ProfessionalProfile = require("../models/ProfessionalProfile");
const JobViewService = require("./jobs/jobViewService");
const { JOB_EMPLOYMENT_TYPES, JOB_WORKPLACE_TYPES } = require("../constants/jobPosting");
const { formatStatus } = require("../utils/statusHelper");

const PUBLIC_MARKETPLACE_URL = "/jobs";
const PROFESSIONAL_MARKETPLACE_URL = "/professional/jobs";

class ProfessionalMarketplaceViewService {
  // ───────────────────── FILTERS AND NAVIGATION ─────────────────────

  static buildFilterOptions(values, selectedValue) {
    return [
      { value: "all", label: "All", selected: !selectedValue || selectedValue === "all" },
      ...values.map((value) => ({
        value,
        label: formatStatus(value),
        selected: value === selectedValue,
      })),
    ];
  }

  static getMarketplaceUrlForContext(url, isProfessionalMarketplace) {
    if (isProfessionalMarketplace && typeof url === "string" && /^\/jobs(?:[/?]|$)/.test(url)) {
      return url.replace(/^\/jobs/, PROFESSIONAL_MARKETPLACE_URL);
    }

    return url;
  }

  // ───────────────────── MARKETPLACE LIST ─────────────────────

  static prepareMarketplaceJobsPageView(jobsView, isProfessionalMarketplace) {
    jobsView.marketplaceUrl = isProfessionalMarketplace
      ? PROFESSIONAL_MARKETPLACE_URL
      : PUBLIC_MARKETPLACE_URL;
    jobsView.filters.professionalType.options = this.buildFilterOptions(
      ProfessionalProfile.schema.path("type").enumValues,
      jobsView.filters.professionalType.value
    );
    jobsView.filters.employmentType.options = this.buildFilterOptions(
      JOB_EMPLOYMENT_TYPES,
      jobsView.filters.employmentType.value
    );
    jobsView.filters.workplaceType.options = this.buildFilterOptions(
      JOB_WORKPLACE_TYPES,
      jobsView.filters.workplaceType.value
    );

    jobsView.jobs.forEach((job) => {
      job.detailsUrl = this.getMarketplaceUrlForContext(job.detailsUrl, isProfessionalMarketplace);
    });
    jobsView.pagination.previous.url = this.getMarketplaceUrlForContext(
      jobsView.pagination.previous.url,
      isProfessionalMarketplace
    );
    jobsView.pagination.next.url = this.getMarketplaceUrlForContext(
      jobsView.pagination.next.url,
      isProfessionalMarketplace
    );

    jobsView.filters.clearAction.url = this.getMarketplaceUrlForContext(
      jobsView.filters.clearAction.url,
      isProfessionalMarketplace
    );

    jobsView.emptyState.action.url = this.getMarketplaceUrlForContext(
      jobsView.emptyState.action.url,
      isProfessionalMarketplace
    );

    jobsView.actions.marketplaceUrl = jobsView.marketplaceUrl;

    return jobsView;
  }

  // ───────────────────── MARKETPLACE DETAIL ─────────────────────

  static prepareMarketplaceJobDetailView(jobView, isProfessionalMarketplace) {
    const job = jobView.job;

    if (!job) return jobView;

    const listingSnapshot = job.listingSnapshot;
    const compensationView = JobViewService.buildEmployerJobCompensationView(
      listingSnapshot.compensation,
      listingSnapshot.currency
    );

    // Share the established validated minor-unit formatter with employer views.
    job.compensationDisplay = compensationView?.available
      ? `${compensationView.display}${compensationView.negotiable ? " (negotiable)" : ""}`
      : "Compensation not specified";
    job.sections = [
      ["Responsibilities", listingSnapshot.responsibilities],
      ["Requirements", listingSnapshot.requirements],
      ["Preferred qualifications", listingSnapshot.preferredQualifications],
      ["Skills", listingSnapshot.skills],
      ["Benefits", listingSnapshot.benefits],
    ].map(([title, items]) => ({ title, items: items || [] }));

    jobView.marketplaceUrl = isProfessionalMarketplace
      ? PROFESSIONAL_MARKETPLACE_URL
      : PUBLIC_MARKETPLACE_URL;
    jobView.actions.marketplaceUrl = jobView.marketplaceUrl;

    jobView.startApplicationUrl = `${PUBLIC_MARKETPLACE_URL}/${job.publicationId}/apply`;

    return jobView;
  }
}

module.exports = ProfessionalMarketplaceViewService;
