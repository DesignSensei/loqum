// controllers/professionalResumeController.js

const { pipeline } = require("node:stream/promises");

const ProfessionalResumeService = require("../services/professionalResumeService");

const UploadStorageService = require("../services/storage/uploadStorageService");

const {
  PROFESSIONAL_RESUME_MAX_BYTES,
  PROFESSIONAL_RESUME_STORAGE_CATEGORY,
  PROFESSIONAL_RESUME_MIME_TYPES,
} = require("../constants/professionalResume");

const logger = require("../utils/logger");

// ───────────────────── CONTROLLER HELPERS ─────────────────────

function getProfessionalContext(req) {
  return {
    actorUser: req.user,
    professionalProfile: req.professionalProfile,
  };
}

function setNoStoreHeaders(res) {
  res.set({
    "Cache-Control": "no-store, no-cache, must-revalidate, private",
    Pragma: "no-cache",
    Expires: "0",
  });
}

function isOperationalServiceError(error) {
  return error?.name === "ProfessionalResumeError";
}

function isDefaultResumeConflict(error) {
  return (
    error?.code === 11000 &&
    error.keyPattern?.professional === 1 &&
    error.keyPattern?.isDefault === 1 &&
    Object.keys(error.keyPattern).length === 2
  );
}

function handleJsonError(res, error) {
  let statusCode = 500;

  let message = "The resume could not be updated. Please try again.";

  if (isDefaultResumeConflict(error)) {
    statusCode = 409;

    message = "Your default resume changed. Refresh the page and try again.";
  } else if (error?.code === 11000) {
    statusCode = 409;

    message = "The resume could not be updated because of a conflicting record.";
  } else if (isOperationalServiceError(error)) {
    statusCode = error.statusCode || 400;

    if (statusCode < 500) {
      message = error.message;
    }
  } else if (error?.name === "ValidationError") {
    statusCode = 400;

    message = "Check the resume details and try again.";
  }

  if (statusCode >= 500) {
    logger.error("Professional resume request failed", error);
  }

  return res.status(statusCode).json({
    success: false,
    message,
  });
}

// ───────────────────── RESUME PAGE ─────────────────────

exports.getResumes = async (req, res, next) => {
  setNoStoreHeaders(res);

  try {
    const resumes = await ProfessionalResumeService.getResumes(getProfessionalContext(req));

    return res.render("professional/resumes/index", {
      layout: "layouts/app-layout",

      title: "My Resumes",

      breadcrumbs: [
        {
          label: "Home",
          url: "/professional/dashboard",
        },
        {
          label: "My Resumes",
          url: null,
        },
      ],

      resumes,

      csrfToken: req.csrfToken(),
    });
  } catch (error) {
    return next(error);
  }
};

// ───────────────────── UPLOAD RESUME ─────────────────────

exports.uploadResume = async (req, res) => {
  setNoStoreHeaders(res);

  try {
    await ProfessionalResumeService.uploadResume(
      getProfessionalContext(req),
      req.professionalResumeUpload,
      req.body?.label,
      req.body?.makeDefault === "true" || req.body?.makeDefault === "on"
    );

    req.cleanupProfessionalResumeUpload = null;

    return res.json({
      success: true,
      message: "Resume uploaded.",
    });
  } catch (error) {
    // Delete only when the service confirms that persistence
    // was never attempted.
    if (error?.resumeUploadSafeToDelete === true) {
      try {
        await req.cleanupProfessionalResumeUpload?.();
      } catch (cleanupError) {
        logger.error("Resume upload cleanup failed", cleanupError);
      }
    }

    return handleJsonError(res, error);
  }
};

// ───────────────────── UPDATE RESUME ─────────────────────

function createResumeUpdateHandler(action) {
  return async (req, res) => {
    setNoStoreHeaders(res);

    try {
      await ProfessionalResumeService.updateResume(
        getProfessionalContext(req),
        req.params.resumeId,
        action,
        req.body?.label
      );

      return res.json({
        success: true,
        message: "Resume updated.",
      });
    } catch (error) {
      return handleJsonError(res, error);
    }
  };
}

exports.setDefaultResume = createResumeUpdateHandler("default");

exports.archiveResume = createResumeUpdateHandler("archive");

exports.renameResume = createResumeUpdateHandler("label");

// ───────────────────── PRIVATE RESUME DOCUMENT ─────────────────────

exports.getResumeDocument = async (req, res, next) => {
  setNoStoreHeaders(res);

  let openedFile;

  try {
    const resume = await ProfessionalResumeService.getOwnedResume(
      getProfessionalContext(req),
      req.params.resumeId
    );

    if (
      !PROFESSIONAL_RESUME_MIME_TYPES.includes(resume.mimeType) ||
      !Number.isSafeInteger(resume.fileSizeBytes) ||
      resume.fileSizeBytes < 1 ||
      resume.fileSizeBytes > PROFESSIONAL_RESUME_MAX_BYTES
    ) {
      throw ProfessionalResumeService.createError({
        message: "The resume has invalid document metadata.",
        code: "PROFESSIONAL_RESUME_METADATA_INVALID",
        statusCode: 500,
      });
    }

    openedFile = await UploadStorageService.openPrivateFile({
      fileUrl: resume.fileUrl,

      expectedCategory: PROFESSIONAL_RESUME_STORAGE_CATEGORY,

      expectedOwnerId: String(req.professionalProfile._id),
    });

    if (
      openedFile.visibility !== "private" ||
      openedFile.mimeType !== resume.mimeType ||
      openedFile.fileSizeBytes !== resume.fileSizeBytes ||
      openedFile.contentLength !== resume.fileSizeBytes ||
      openedFile.partial !== false ||
      !openedFile.stream?.pipe
    ) {
      throw ProfessionalResumeService.createError({
        message: "The stored resume failed document checks.",
        code: "PROFESSIONAL_RESUME_DOCUMENT_INVALID",
        statusCode: 500,
      });
    }

    const isPdfDocument = resume.mimeType === "application/pdf";

    const extension = isPdfDocument
      ? "pdf"
      : resume.mimeType === "application/msword"
        ? "doc"
        : "docx";

    const disposition = isPdfDocument ? "inline" : "attachment";

    const fileName = `resume-${resume._id}.${extension}`;

    res.set({
      "Content-Type": resume.mimeType,

      "Content-Length": String(openedFile.contentLength),

      "Content-Disposition": `${disposition}; filename="${fileName}"`,

      "X-Content-Type-Options": "nosniff",

      "Content-Security-Policy": "sandbox",

      "Accept-Ranges": "none",
    });

    await pipeline(openedFile.stream, res);
  } catch (error) {
    openedFile?.stream?.destroy?.();

    if (res.destroyed) {
      return;
    }

    if (res.headersSent) {
      return res.destroy();
    }

    for (const header of ["Content-Type", "Content-Length", "Content-Disposition"]) {
      res.removeHeader(header);
    }

    return next(error);
  }
};
