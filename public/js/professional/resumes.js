// public/js/professional/resumes.js

"use strict";

var ProfessionalResumes = (function () {
  // ───────────────────── SUBMISSION FEEDBACK ─────────────────────

  function setBusy(form, busy) {
    form.dataset.busy = busy ? "true" : "false";
    form.querySelectorAll("button").forEach(function (button) {
      button.disabled = busy;
      if (busy) button.setAttribute("data-kt-indicator", "on");
      else button.removeAttribute("data-kt-indicator");
    });
  }

  // ───────────────────── FORM SUBMISSION ─────────────────────

  async function submitForm(event) {
    event.preventDefault();
    var form = event.currentTarget;
    if (form.dataset.busy === "true") return;
    var feedback = form.querySelector("[data-resume-feedback]");
    var body = new FormData(form);
    if (
      form.hasAttribute("data-confirm-archive") &&
      !window.confirm("Archive this resume? Previous applications retain their submitted document.")
    )
      return;
    var file = body.get("resume");
    if (file && file.size > 5 * 1024 * 1024) {
      feedback.textContent = "Resume files cannot exceed 5 MB.";
      feedback.classList.add("text-danger");
      return;
    }
    var multipart = form.enctype === "multipart/form-data";
    feedback.classList.remove("text-danger");
    feedback.textContent = "Saving…";
    setBusy(form, true);
    try {
      var headers = { Accept: "application/json", "X-CSRF-Token": body.get("_csrf") };
      if (!multipart) headers["Content-Type"] = "application/x-www-form-urlencoded";
      var response = await fetch(form.action, {
        method: "POST",
        credentials: "same-origin",
        headers: headers,
        body: multipart ? body : new URLSearchParams(body),
      });
      if (!(response.headers.get("content-type") || "").includes("application/json")) {
        throw new Error("Your session may have expired. Refresh this page and try again.");
      }
      var result = await response.json();
      if (!response.ok || !result.success)
        throw new Error(result.message || "The request could not be saved.");
      feedback.textContent = result.message;
      window.location.reload();
    } catch (error) {
      feedback.textContent = error.message || "Unable to save. Please try again.";
      feedback.classList.add("text-danger");
      setBusy(form, false);
    }
  }

  // ───────────────────── INITIALIZATION ─────────────────────

  function initialize() {
    document.querySelectorAll("form[data-resume-action]").forEach(function (form) {
      if (form.dataset.initialized === "true") return;
      form.dataset.initialized = "true";
      form.addEventListener("submit", submitForm);
    });
  }

  return { init: initialize };
})();

KTUtil.onDOMContentLoaded(function () {
  ProfessionalResumes.init();
});
