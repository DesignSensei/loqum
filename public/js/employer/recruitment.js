// public/js/employer/recruitment.js

"use strict";

var EmployerRecruitment = (function () {
  var MAX_INTERVIEWERS = 10;

  // ───────────────────── FEEDBACK AND LOADING ─────────────────────

  function showMessage(form, message, type) {
    var feedback = form.querySelector("[data-recruitment-feedback]");
    if (!feedback) return;
    feedback.className = "alert alert-" + (type || "info") + " mt-4";
    feedback.textContent = message;
    feedback.hidden = false;
    feedback.focus();
  }

  function setBusy(form, busy) {
    form.dataset.busy = String(busy);
    form.setAttribute("aria-busy", String(busy));
    form.querySelectorAll('button[type="submit"]').forEach(function (button) {
      button.disabled = busy || form.dataset.locked === "true";
      if (busy) button.setAttribute("data-kt-indicator", "on");
      else button.removeAttribute("data-kt-indicator");
    });
  }

  // ───────────────────── SCHEDULE INPUTS ─────────────────────

  function formatDeviceDateTime(value) {
    var date = new Date(value);
    if (Number.isNaN(date.getTime())) return "";
    function pad(number) {
      return String(number).padStart(2, "0");
    }
    return (
      date.getFullYear() +
      "-" +
      pad(date.getMonth() + 1) +
      "-" +
      pad(date.getDate()) +
      "T" +
      pad(date.getHours()) +
      ":" +
      pad(date.getMinutes())
    );
  }

  function updateInterviewFormat(form) {
    var format = form.querySelector("[data-interview-format]");
    if (!format) return;
    form.querySelectorAll("[data-format-fields]").forEach(function (section) {
      var active = section.dataset.formatFields === format.value;
      section.hidden = !active;
      section.querySelectorAll("input,textarea").forEach(function (field) {
        field.disabled = !active;
        field.required = active;
      });
    });
  }

  function initializeSchedule(form) {
    var timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    form.querySelectorAll("[data-device-time-zone]").forEach(function (label) {
      label.textContent = "Dates and times use your device time zone: " + timeZone + ".";
    });
    var zoneInput = form.querySelector("[data-schedule-time-zone]");
    if (zoneInput) zoneInput.value = timeZone;
    form.querySelectorAll("[data-date-time]").forEach(function (field) {
      if (field.dataset.initialIso) field.value = formatDeviceDateTime(field.dataset.initialIso);
    });
    var format = form.querySelector("[data-interview-format]");
    if (format)
      format.addEventListener("change", function () {
        updateInterviewFormat(form);
      });
    updateInterviewFormat(form);
  }

  function initializeInterviewers(form) {
    var addButton = form.querySelector("[data-add-interviewer]");
    var container = form.querySelector("[data-interviewers]");
    if (!addButton || !container) return;
    var nextInterviewerNumber = 1;
    addButton.addEventListener("click", function () {
      if (container.children.length >= MAX_INTERVIEWERS) return;
      var row = container.querySelector("[data-interviewer-row]").cloneNode(true);
      nextInterviewerNumber += 1;
      row.querySelectorAll("input").forEach(function (field) {
        var label = row.querySelector('label[for="' + field.id + '"]');
        field.id = field.id.replace(/-\d+$/, "-" + nextInterviewerNumber);
        field.value = "";
        if (label) label.htmlFor = field.id;
      });
      var removeButton = document.createElement("button");
      removeButton.type = "button";
      removeButton.className = "btn btn-light-danger btn-sm ms-3";
      removeButton.textContent = "Remove interviewer";
      removeButton.addEventListener("click", function () {
        row.remove();
        addButton.disabled = false;
      });
      row.appendChild(removeButton);
      container.appendChild(row);
      addButton.disabled = container.children.length >= MAX_INTERVIEWERS;
    });
  }

  function buildPayload(form) {
    var payload = Object.fromEntries(new FormData(form).entries());
    form.querySelectorAll("[data-date-time]").forEach(function (field) {
      payload[field.name] = field.value ? new Date(field.value).toISOString() : null;
    });
    if (payload.startAt && payload.endAt && new Date(payload.endAt) <= new Date(payload.startAt)) {
      throw new Error("The interview end must be later than its start.");
    }
    if (form.hasAttribute("data-invite-interview")) {
      payload.interviewers = Array.from(form.querySelectorAll("[data-interviewer-row]")).map(
        function (row) {
          return {
            name: row.querySelector("[data-interviewer-name]").value.trim(),
            role: row.querySelector("[data-interviewer-role]").value.trim() || null,
          };
        }
      );
    }
    if (payload.reason === "other" && !String(payload.reasonDetails || "").trim()) {
      throw new Error("Please provide details for Other.");
    }
    if (
      payload.cancellationReason === "other" &&
      !String(payload.cancellationReasonDetails || "").trim()
    ) {
      throw new Error("Please provide cancellation details for Other.");
    }
    return payload;
  }

  // ───────────────────── CONFIRMED MUTATIONS ─────────────────────

  function initializeForm(form) {
    if (form.dataset.initialized === "true") return;
    if (!window.axios || !form.querySelector('input[name="_csrf"]')?.value) {
      showMessage(
        form,
        "Actions could not initialize. Refresh this page before continuing.",
        "warning"
      );
      return;
    }
    initializeSchedule(form);
    initializeInterviewers(form);
    form.dataset.initialized = "true";
    setBusy(form, false);

    form.addEventListener("submit", async function (event) {
      event.preventDefault();
      if (form.dataset.busy === "true" || form.dataset.locked === "true" || !form.reportValidity())
        return;
      var payload;
      try {
        payload = buildPayload(form);
      } catch (error) {
        showMessage(form, error.message, "danger");
        return;
      }
      if (!window.confirm(form.dataset.confirm || "Confirm this action?")) return;
      setBusy(form, true);
      showMessage(form, "Saving…", "info");
      try {
        var response = await window.axios.post(form.action, payload, {
          headers: { Accept: "application/json", "X-CSRF-Token": payload._csrf },
        });
        if (response.data?.success !== true) throw new Error("The result could not be confirmed.");
        form.dataset.locked = "true";
        showMessage(form, response.data.message || "Saved successfully.", "success");
        var appointmentId = response.data.data?.appointment?._id;
        if (
          form.hasAttribute("data-invite-interview") &&
          typeof appointmentId === "string" &&
          /^[a-f0-9]{24}$/i.test(appointmentId)
        ) {
          window.location.assign("/employer/job-appointments/" + appointmentId);
        } else {
          window.location.assign(form.dataset.successUrl || window.location.href);
        }
      } catch (error) {
        var statusCode = Number(error.response?.status) || 0;
        var message =
          error.response?.data?.message || error.message || "The action could not be completed.";
        if (
          !statusCode ||
          statusCode === 401 ||
          statusCode === 403 ||
          statusCode === 409 ||
          statusCode >= 500
        ) {
          form.dataset.locked = "true";
          message += " Refresh this page and check the current record before trying again.";
        }
        showMessage(form, message, "danger");
      } finally {
        setBusy(form, false);
      }
    });
  }

  // ───────────────────── INITIALIZATION ─────────────────────

  return {
    init: function () {
      document.querySelectorAll("form[data-recruitment-action]").forEach(initializeForm);
    },
  };
})();

KTUtil.onDOMContentLoaded(function () {
  EmployerRecruitment.init();
});
