// public/js/professional/interviews.js

"use strict";

var ProfessionalInterviews = (function () {
  var forms = [];
  var isSubmitting = false;

  /* ───────────────────── SUBMISSION FEEDBACK ───────────────────── */

  function setBusy(busy, activeForm) {
    isSubmitting = busy;

    forms.forEach(function (form) {
      form.querySelectorAll('button[type="submit"]').forEach(function (button) {
        button.disabled = busy;

        if (busy && form === activeForm) {
          button.setAttribute("data-kt-indicator", "on");
        } else {
          button.removeAttribute("data-kt-indicator");
        }
      });
    });
  }

  function showFeedback(form, message, isError) {
    var feedback = form.querySelector("[data-response-feedback]");

    if (!feedback) return;

    feedback.textContent = message;
    feedback.classList.toggle("text-danger", isError);
    feedback.classList.toggle("text-success", !isError);
  }

  /* ───────────────────── FORM SUBMISSION ───────────────────── */

  async function submitForm(event) {
    event.preventDefault();

    if (isSubmitting) return;

    var form = event.currentTarget;
    var body = new FormData(form);
    var requestStarted = false;
    var confirmedRejection = false;
    var requiresRefresh = false;

    setBusy(true, form);
    showFeedback(form, "Saving your response...", false);

    try {
      requestStarted = true;

      var response = await fetch(form.action, {
        method: "POST",
        credentials: "same-origin",

        headers: {
          Accept: "application/json",
          "X-Requested-With": "XMLHttpRequest",
          "X-CSRF-Token": body.get("_csrf"),
          "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
        },

        body: new URLSearchParams(body),
      });

      var contentType = response.headers.get("content-type") || "";

      if (
        response.redirected ||
        !contentType.toLowerCase().includes("application/json")
      ) {
        throw new Error("The server returned an unexpected response.");
      }

      var result = await response.json();

      if (
        !result ||
        typeof result !== "object" ||
        Array.isArray(result) ||
        typeof result.success !== "boolean"
      ) {
        throw new Error("The interview response could not be verified.");
      }

      if (!response.ok || result.success !== true) {
        confirmedRejection =
          response.status >= 400 &&
          response.status < 500 &&
          result.success === false;

        requiresRefresh = [
          "INTERVIEW_SCHEDULE_CHANGED",
          "INTERVIEW_RESPONSE_UNAVAILABLE",
          "INVALID_INTERVIEW_SCHEDULE_REVISION",
        ].includes(result.code);

        throw new Error(
          confirmedRejection && typeof result.message === "string"
            ? result.message
            : "The interview response could not be saved."
        );
      }

      showFeedback(
        form,
        result.message || "Your interview response has been saved.",
        false
      );

      window.location.reload();
    } catch (error) {
      var uncertain = requestStarted && !confirmedRejection;

      showFeedback(
        form,
        uncertain
          ? "Your response outcome could not be confirmed. Refresh the page and check the interview status before trying again."
          : error.message,
        true
      );

      // Do not let another response overwrite an uncertain or stale action.
      if (!uncertain && !requiresRefresh) {
        setBusy(false);
      }
    }
  }

  /* ───────────────────── INITIALIZATION ───────────────────── */

  function initialize() {
    forms = Array.from(
      document.querySelectorAll("form[data-interview-response]")
    );

    forms.forEach(function (form) {
      if (form.dataset.initialized === "true") return;

      form.dataset.initialized = "true";
      form.addEventListener("submit", submitForm);

      form.querySelectorAll('button[type="submit"]').forEach(function (button) {
        button.disabled = false;
      });
    });
  }

  return {
    init: initialize,
  };
})();

KTUtil.onDOMContentLoaded(function () {
  ProfessionalInterviews.init();
});
