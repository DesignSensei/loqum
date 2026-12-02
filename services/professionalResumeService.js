// services/professionalResumeService.js

const ProfessionalResume = require("../models/ProfessionalResume");

const {
  PROFESSIONAL_RESUME_MAX_BYTES,
  PROFESSIONAL_RESUME_MAX_LABEL_LENGTH,
  PROFESSIONAL_RESUME_STORAGE_CATEGORY,
  PROFESSIONAL_RESUME_MIME_TYPES,
} = require("../constants/professionalResume");

const { runWithOptionalTransaction } = require("./helpers/transactionHelper");

const { createServiceError } = require("./helpers/serviceErrorHelper");

const { normalizeObjectId } = require("./helpers/serviceValidationHelpers");

const ERROR_NAME = "ProfessionalResumeError";

class ProfessionalResumeService {
  /* ─────────────────────────────── CORE HELPERS ─────────────────────────────── */

  static createError({
    message,
    statusCode = 400,
    code = "PROFESSIONAL_RESUME_ERROR",
    details = null,
  }) {
    return createServiceError({
      name: ERROR_NAME,
      message,
      statusCode,
      code,
      details,
    });
  }

  static normalizeObjectId(value, fieldName) {
    return normalizeObjectId({
      value,
      fieldName,
      required: true,
      createError: ProfessionalResumeService.createError,
    });
  }

  static withSession(query, session) {
    if (session) {
      query.session(session);
    }

    return query;
  }

  static assertActiveTransaction(session) {
    if (
      !session ||
      typeof session.inTransaction !== "function" ||
      session.inTransaction() !== true
    ) {
      throw this.createError({
        message: "An active transaction is required.",
        code: "PROFESSIONAL_RESUME_TRANSACTION_REQUIRED",
        statusCode: 500,
      });
    }
  }

  static assertProfessionalOwner({ actorUser, professionalProfile }) {
    const actorUserId = actorUser?._id;
    const professionalProfileId = professionalProfile?._id;

    const ownerUserId = professionalProfile?.user?._id || professionalProfile?.user;

    if (
      actorUser?.role !== "professional" ||
      !actorUserId ||
      !professionalProfileId ||
      !ownerUserId ||
      String(actorUserId) !== String(ownerUserId)
    ) {
      throw this.createError({
        message: "You cannot access these resumes.",
        code: "PROFESSIONAL_RESUME_ACCESS_DENIED",
        statusCode: 403,
      });
    }

    return this.normalizeObjectId(professionalProfileId, "professional profile ID");
  }

  /* ─────────────────────────────── NORMALIZATION ─────────────────────────────── */

  static normalizeResumeLabel(value, fallbackFileName = "CV") {
    const fallback = String(fallbackFileName || "CV")
      .trim()
      .replace(/\.[^.]+$/, "")
      .slice(0, PROFESSIONAL_RESUME_MAX_LABEL_LENGTH);

    const label = String(value || "")
      .trim()
      .slice(0, PROFESSIONAL_RESUME_MAX_LABEL_LENGTH);

    return label || fallback || "CV";
  }

  static normalizeResumeDocument(resume) {
    if (resume === null || resume === undefined || resume === "") {
      return undefined;
    }

    if (typeof resume !== "object" || Array.isArray(resume)) {
      throw this.createError({
        message: "Resume must be a valid document.",
        code: "INVALID_PROFESSIONAL_RESUME",
      });
    }

    const documentUrl = String(resume.documentUrl || resume.fileUrl || "").trim();

    const fileName = String(resume.fileName || "").trim();

    const mimeType = String(resume.mimeType || "")
      .trim()
      .toLowerCase();

    const sizeBytes = Number(
      resume.sizeBytes === null || resume.sizeBytes === undefined
        ? resume.fileSizeBytes
        : resume.sizeBytes
    );

    if (!documentUrl || !fileName || !mimeType) {
      throw this.createError({
        message: "Resume documentUrl, fileName and mimeType are required.",
        code: "INCOMPLETE_PROFESSIONAL_RESUME",
      });
    }

    if (!PROFESSIONAL_RESUME_MIME_TYPES.includes(mimeType)) {
      throw this.createError({
        message: "Resume must be a PDF, DOC or DOCX file.",
        code: "UNSUPPORTED_PROFESSIONAL_RESUME_TYPE",
      });
    }

    if (!Number.isSafeInteger(sizeBytes) || sizeBytes < 1) {
      throw this.createError({
        message: "Resume sizeBytes must be a positive whole number.",
        code: "INVALID_PROFESSIONAL_RESUME_SIZE",
      });
    }

    return {
      documentUrl,
      fileName,
      mimeType,
      sizeBytes,
    };
  }

  static validateUploadedResume(uploadedResume, professionalProfileId) {
    if (!uploadedResume) {
      throw this.createError({
        message: "Choose a PDF, DOC or DOCX resume (maximum 5 MB).",
        code: "PROFESSIONAL_RESUME_UPLOAD_REQUIRED",
      });
    }

    const normalizedResume = this.normalizeResumeDocument(uploadedResume);

    if (!normalizedResume) {
      throw this.createError({
        message: "A valid resume document is required.",
        code: "PROFESSIONAL_RESUME_UPLOAD_REQUIRED",
      });
    }

    if (normalizedResume.sizeBytes > PROFESSIONAL_RESUME_MAX_BYTES) {
      throw this.createError({
        message: "Resume files cannot exceed 5 MB.",
        code: "PROFESSIONAL_RESUME_TOO_LARGE",
      });
    }

    const expectedPrefix =
      `private://${PROFESSIONAL_RESUME_STORAGE_CATEGORY}/` + `${professionalProfileId}/`;

    if (!normalizedResume.documentUrl.startsWith(expectedPrefix)) {
      throw this.createError({
        message: "The resume file does not belong to your profile.",
        code: "PROFESSIONAL_RESUME_STORAGE_ACCESS_DENIED",
        statusCode: 403,
      });
    }

    return normalizedResume;
  }

  /* ─────────────────────────────── RESUME LOADERS ─────────────────────────────── */

  static async getProfessionalResume({ resumeId, professionalProfileId, session = null }) {
    const resume = await this.withSession(
      ProfessionalResume.findOne({
        _id: this.normalizeObjectId(resumeId, "professional resume ID"),

        professional: this.normalizeObjectId(professionalProfileId, "professional profile ID"),

        status: "active",
      }).select("+fileUrl"),
      session
    );

    if (!resume) {
      throw this.createError({
        message: "Professional resume was not found or is not available to you.",
        code: "PROFESSIONAL_RESUME_NOT_FOUND",
        statusCode: 404,
      });
    }

    return resume;
  }

  static async getDefaultProfessionalResume(professionalProfileId, session = null) {
    return this.withSession(
      ProfessionalResume.findOne({
        professional: this.normalizeObjectId(professionalProfileId, "professional profile ID"),

        status: "active",
        isDefault: true,
      }).select("+fileUrl"),
      session
    );
  }

  static async getOwnedResume(professionalContext, resumeId, session = null) {
    const professionalProfileId = this.assertProfessionalOwner(professionalContext);

    return this.getProfessionalResume({
      resumeId,
      professionalProfileId,
      session,
    });
  }

  /* ─────────────────────────────── RESUME LISTING ─────────────────────────────── */

  static async getResumes(professionalContext) {
    const professionalProfileId = this.assertProfessionalOwner(professionalContext);

    const resumes = await ProfessionalResume.find({
      professional: professionalProfileId,
      status: "active",
    })
      .select("label fileName mimeType fileSizeBytes isDefault createdAt")
      .sort({
        isDefault: -1,
        createdAt: -1,
      })
      .lean();

    const dateFormatter = new Intl.DateTimeFormat("en-NG", {
      dateStyle: "medium",
      timeZone: "Africa/Lagos",
    });

    return resumes.map((resume) => ({
      id: String(resume._id),

      label: resume.label,

      fileName: resume.fileName,

      size: `${Math.ceil(resume.fileSizeBytes / 1024)} KB`,

      isDefault: resume.isDefault,

      uploadedAt: dateFormatter.format(resume.createdAt),

      documentUrl: `/professional/resumes/${resume._id}/document`,

      canPreview: resume.mimeType === "application/pdf",
    }));
  }

  /* ─────────────────────────────── DEFAULT RESUME ─────────────────────────────── */

  static async setDefaultProfessionalResume(resume, professionalProfileId, session = null) {
    this.assertActiveTransaction(session);

    if (!resume?._id) {
      throw this.createError({
        message: "Professional resume is required before it can be set as default.",
        code: "PROFESSIONAL_RESUME_REQUIRED",
        statusCode: 500,
      });
    }

    const professionalId = this.normalizeObjectId(professionalProfileId, "professional profile ID");

    if (String(resume.professional) !== String(professionalId) || resume.status !== "active") {
      throw this.createError({
        message: "Only an active resume belonging to your profile can be set as default.",
        code: "PROFESSIONAL_RESUME_ACCESS_DENIED",
        statusCode: 403,
      });
    }

    await ProfessionalResume.updateMany(
      {
        professional: professionalId,
        status: "active",
        isDefault: true,

        _id: {
          $ne: resume._id,
        },
      },
      {
        $set: {
          isDefault: false,
        },
      },
      {
        session,
      }
    );

    if (resume.isDefault !== true) {
      resume.isDefault = true;

      await resume.save({
        session,
      });
    }

    return resume;
  }

  /* ─────────────────────────────── RESUME CREATION ─────────────────────────────── */

  static async createStoredResume({
    professionalProfileId,
    uploadedResume,
    label = null,
    makeDefault = false,
    source,
    session,
  }) {
    this.assertActiveTransaction(session);

    const professionalId = this.normalizeObjectId(professionalProfileId, "professional profile ID");

    if (!["profile_upload", "application_upload"].includes(source)) {
      throw this.createError({
        message: "Unsupported resume source.",
        code: "PROFESSIONAL_RESUME_SOURCE_INVALID",
        statusCode: 500,
      });
    }

    const normalizedResume = this.validateUploadedResume(uploadedResume, professionalId);

    const [resume] = await ProfessionalResume.create(
      [
        {
          professional: professionalId,

          label: this.normalizeResumeLabel(label, normalizedResume.fileName),

          fileName: normalizedResume.fileName,

          mimeType: normalizedResume.mimeType,

          fileSizeBytes: normalizedResume.sizeBytes,

          fileUrl: normalizedResume.documentUrl,

          source,

          status: "active",

          isDefault: false,
        },
      ],
      {
        session,
      }
    );

    if (makeDefault === true) {
      await this.setDefaultProfessionalResume(resume, professionalId, session);
    }

    return resume;
  }

  /* ─────────────────────────────── PROFILE UPLOAD ─────────────────────────────── */

  static async uploadResume(professionalContext, uploadedResume, label, makeDefault) {
    let professionalProfileId;

    // Validation here occurs before any database write.
    try {
      professionalProfileId = this.assertProfessionalOwner(professionalContext);

      this.validateUploadedResume(uploadedResume, professionalProfileId);
    } catch (error) {
      error.resumeUploadSafeToDelete = true;

      throw error;
    }

    // Do not mark an uncertain transaction outcome as safe
    // for private-file deletion.
    return runWithOptionalTransaction({}, async (session) => {
      return this.createStoredResume({
        professionalProfileId,
        uploadedResume,
        label,
        makeDefault,
        source: "profile_upload",
        session,
      });
    });
  }

  /* ─────────────────────────────── RESUME UPDATES ─────────────────────────────── */

  static async updateResume(professionalContext, resumeId, action, label) {
    const professionalProfileId = this.assertProfessionalOwner(professionalContext);

    return runWithOptionalTransaction({}, async (session) => {
      const resume = await this.getOwnedResume(professionalContext, resumeId, session);

      switch (action) {
        case "default":
          return this.setDefaultProfessionalResume(resume, professionalProfileId, session);

        case "archive":
          // Preserve files used by historical applications.
          resume.status = "archived";
          resume.isDefault = false;
          resume.archivedAt = new Date();

          break;

        case "label":
          resume.label = this.normalizeResumeLabel(label, resume.fileName);

          break;

        default:
          throw this.createError({
            message: "Unsupported resume action.",
            code: "PROFESSIONAL_RESUME_ACTION_INVALID",
          });
      }

      await resume.save({
        session,
      });

      return resume;
    });
  }
}

module.exports = ProfessionalResumeService;
