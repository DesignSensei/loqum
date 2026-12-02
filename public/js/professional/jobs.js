// public/js/professional/jobs.js

"use strict";

var ProfessionalJobs = (function () {
  // ───────────────────── FEEDBACK AND LOADING ─────────────────────

  function showMessage(feedback, message, type) {
    if (!feedback) return;
    feedback.className = "alert alert-" + (type || "info") + " mt-4";
    feedback.textContent = message;
    feedback.hidden = false;
    feedback.focus();
  }

  function setBusy(form, button, busy) {
    form.dataset.busy = String(busy);
    form.setAttribute("aria-busy", String(busy));
    if (!button) return;
    button.disabled = busy || form.dataset.completed === "true";
    if (busy) button.setAttribute("data-kt-indicator", "on");
    else button.removeAttribute("data-kt-indicator");
  }

  // ───────────────────── APPLICATION INPUTS ─────────────────────

  function prepareApplication(form, data) {
    var file = data.get("resume");
    var hasFile = file && file.size > 0;
    if (!hasFile && !data.get("resumeId"))
      throw new Error("Choose a saved CV or upload a new one.");
    if (hasFile && data.get("resumeId"))
      throw new Error("Choose either a saved CV or a new upload, not both.");
    if (hasFile && file.size > 5 * 1024 * 1024) throw new Error("CV files cannot exceed 5 MB.");
    if (data.get("saveResumeAsDefault")) data.set("saveResumeToProfile", "true");
    var answers = Array.from(form.querySelectorAll("[data-question]")).map(function (group) {
      var field = group.querySelector("input,select,textarea");
      var answer = { questionId: group.dataset.question };
      if (group.dataset.questionType === "yes_no" && field.value !== "")
        answer.booleanAnswer = field.value === "true";
      else if (group.dataset.questionType === "number" && field.value !== "")
        answer.numberAnswer = Number(field.value);
      else if (
        group.dataset.questionType === "single_select" ||
        group.dataset.questionType === "multi_select"
      ) {
        answer.selectedOptions = Array.from(field.selectedOptions)
          .map(function (option) {
            return option.value;
          })
          .filter(Boolean);
      } else if (group.dataset.questionType === "short_text") answer.textAnswer = field.value;
      return answer;
    });
    data.set("screeningAnswers", JSON.stringify(answers));
  }

  function showApplicationConfirmation(form, result) {
    form.dataset.completed = "true";
    form.querySelectorAll("input,select,textarea,button").forEach(function (field) {
      field.disabled = true;
    });
    var link = document.createElement("a");
    var id = result.data?.application?._id;
    link.href =
      typeof id === "string" && /^[a-f0-9]{24}$/i.test(id)
        ? "/professional/job-applications/" + id
        : "/professional/job-applications";
    link.textContent = "View your application";
    link.className = "btn btn-light-primary mt-4";
    form.appendChild(link);
  }

  // ───────────────────── JOB ACTIONS ─────────────────────

  function initializeForm(form) {
    if (form.dataset.initialized === "true") return;
    form.dataset.initialized = "true";
    form.addEventListener("submit", async function (event) {
      event.preventDefault();
      if (
        !form.reportValidity() ||
        form.dataset.busy === "true" ||
        form.dataset.completed === "true"
      )
        return;
      if (form.dataset.confirm && !window.confirm(form.dataset.confirm)) return;
      var feedback = form.querySelector("[data-feedback]");
      var button = form.querySelector("button[type=submit]");
      var data = new FormData(form);
      var multipart = form.enctype === "multipart/form-data";
      try {
        if (form.hasAttribute("data-application-form")) prepareApplication(form, data);
        setBusy(form, button, true);
        showMessage(feedback, "Saving…", "info");
        var headers = { Accept: "application/json", "X-CSRF-Token": data.get("_csrf") || "" };
        var response = await fetch(form.action, {
          method: form.dataset.method || form.method || "POST",
          credentials: "same-origin",
          headers: headers,
          body: multipart ? data : new URLSearchParams(data),
        });
        var contentType = response.headers.get("content-type") || "";
        if (!contentType.includes("application/json"))
          throw new Error("Your session may have expired. Refresh this page and sign in again.");
        var result = await response.json();
        if (!response.ok || result.success !== true)
          throw new Error(
            result.message || "The request could not be completed. Please try again."
          );
        showMessage(feedback, result.message || "Saved successfully.", "success");
        if (form.hasAttribute("data-application-form")) {
          showApplicationConfirmation(form, result);
          return;
        }
        window.location.assign(form.dataset.successUrl || window.location.href);
      } catch (error) {
        showMessage(feedback, error.message || "Unable to save. Please try again.", "danger");
      } finally {
        setBusy(form, button, false);
      }
    });
  }

  // ───────────────────── INITIALIZATION ─────────────────────

  return {
    init: function () {
      document.querySelectorAll("form[data-job-action]").forEach(initializeForm);
    },
  };
})();

KTUtil.onDOMContentLoaded(function () {
  ProfessionalJobs.init();
});
