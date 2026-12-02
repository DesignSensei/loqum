// constants/professionalResume.js

const PROFESSIONAL_RESUME_MAX_BYTES = 5 * 1024 * 1024;

const PROFESSIONAL_RESUME_MAX_LABEL_LENGTH = 120;

const PROFESSIONAL_RESUME_MAX_FILENAME_LENGTH = 255;

const PROFESSIONAL_RESUME_STORAGE_CATEGORY = "professional_resume";

const PROFESSIONAL_RESUME_TYPES = Object.freeze({
  ".pdf": "application/pdf",
  ".doc": "application/msword",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
});

const PROFESSIONAL_RESUME_MIME_TYPES = Object.freeze(Object.values(PROFESSIONAL_RESUME_TYPES));

module.exports = {
  PROFESSIONAL_RESUME_MAX_BYTES,
  PROFESSIONAL_RESUME_MAX_LABEL_LENGTH,
  PROFESSIONAL_RESUME_MAX_FILENAME_LENGTH,
  PROFESSIONAL_RESUME_STORAGE_CATEGORY,
  PROFESSIONAL_RESUME_TYPES,
  PROFESSIONAL_RESUME_MIME_TYPES,
};
