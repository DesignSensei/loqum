// public/js/employer/refund-recovery.js

"use strict";

var EmployerRefundRecovery = (function () {
  var forms = [];
  var busy = false;
  var refreshRequired = false;
  var initialized = false;

  function getSecurityToken(form) {
    var input = form.querySelector('input[name="_csrf"]');

    return input ? input.value.trim() : "";
  }

  function getActionUrl(form) {
    var url;

    try {
      url = new URL(form.action, window.location.origin);
    } catch (error) {
      return null;
    }

    if (
      url.origin !== window.location.origin ||
      url.search ||
      url.hash ||
      form.method.toLowerCase() !== "post"
    ) {
      return null;
    }

    var employerMatch =
      /^\/employer\/billing\/refund-recovery\/[a-f0-9]{24}\/lines\/[a-f0-9]{24}\/(consent|retry)$/i.test(
        url.pathname
      );

    var adminMatch =
      /^\/admin\/refund-recovery\/[a-f0-9]{24}\/lines\/[a-f0-9]{24}\/retry$/i.test(
        url.pathname
      );

    var currentPath = window.location.pathname.replace(/\/$/, "");

    if (
      currentPath === "/employer/billing/refund-recovery" &&
      employerMatch
    ) {
      return url;
    }

    if (
      currentPath === "/admin/refund-recovery" &&
      adminMatch
    ) {
      return url;
    }

    return null;
  }

  function updateControls() {
    forms.forEach(function (form) {
      var button = form.querySelector('button[type="submit"]');

      if (!button) return;

      button.disabled =
        busy ||
        refreshRequired ||
        !getSecurityToken(form) ||
        !getActionUrl(form) ||
        !form.checkValidity();

      form.setAttribute("aria-busy", busy ? "true" : "false");
    });
  }

  function showFeedback(form, message, type) {
    var feedback = form.querySelector("[data-refund-feedback]");

    if (!feedback) return null;

    feedback.className = "alert alert-" + type + " mt-3";
    feedback.textContent = message;

    return feedback;
  }

  function showRefreshRequired(form, message) {
    refreshRequired = true;

    var feedback = showFeedback(
      form,
      message + " Refresh the refund record before continuing.",
      "warning"
    );

    if (feedback) {
      var button = document.createElement("button");

      button.type = "button";
      button.className = "btn btn-sm btn-light-primary mt-3";
      button.textContent = "Refresh Refund Record";

      button.addEventListener("click", function () {
        window.location.reload();
      });

      var controls = document.createElement("div");

      controls.appendChild(button);
      feedback.appendChild(controls);
    }

    updateControls();
  }

  async function submitRefundAction(event) {
    event.preventDefault();

    var form = event.currentTarget;

    if (
      busy ||
      refreshRequired ||
      !form.reportValidity()
    ) {
      return;
    }

    var url = getActionUrl(form);
    var csrfToken = getSecurityToken(form);

    if (!url || !csrfToken) {
      showRefreshRequired(
        form,
        "The refund action or security token is unavailable."
      );

      return;
    }

    var data = new FormData(form);
    var body = new URLSearchParams();

    body.set("_csrf", csrfToken);

    if (url.pathname.endsWith("/consent")) {
      var bankAccountId = data.get("bankAccountId");
      var confirmed = data.get("confirmed");

      if (
        typeof bankAccountId !== "string" ||
        !/^[a-f0-9]{24}$/i.test(bankAccountId) ||
        confirmed !== "yes"
      ) {
        showFeedback(
          form,
          "Confirm the displayed refund bank details before continuing.",
          "warning"
        );

        return;
      }

      body.set("bankAccountId", bankAccountId);
      body.set("confirmed", confirmed);
    }

    busy = true;
    updateControls();

    showFeedback(form, "Checking refund status...", "info");

    try {
      var response = await fetch(url.toString(), {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
        headers: {
          Accept: "application/json",
          "X-CSRF-Token": csrfToken,
        },
        body: body,
      });

      var contentType =
        response.headers.get("content-type") || "";

      if (!contentType.includes("application/json")) {
        throw new Error("Unexpected refund response.");
      }

      var result = await response.json();

      if (!response.ok || result?.success !== true) {
        var error = new Error("Refund action not confirmed.");

        if (
          response.status >= 400 &&
          response.status < 500 &&
          result?.success === false &&
          typeof result.message === "string"
        ) {
          error.clientMessage = result.message;
        }

        throw error;
      }

      refreshRequired = true;

      showFeedback(
        form,
        "Request processed. Reloading the latest refund record.",
        "info"
      );

      window.location.reload();
    } catch (error) {
      showRefreshRequired(
        form,
        error.clientMessage ||
          "The refund operation outcome could not be confirmed."
      );
    } finally {
      busy = false;
      updateControls();
    }
  }

  return {
    init: function () {
      if (initialized) return;

      initialized = true;

      forms = Array.from(
        document.querySelectorAll("form[data-refund-action]")
      );

      forms.forEach(function (form) {
        form.addEventListener("submit", submitRefundAction);
        form.addEventListener("input", updateControls);
        form.addEventListener("change", updateControls);
      });

      updateControls();
    },
  };
})();

if (document.readyState === "loading") {
  document.addEventListener(
    "DOMContentLoaded",
    EmployerRefundRecovery.init,
    { once: true }
  );
} else {
  EmployerRefundRecovery.init();
}
