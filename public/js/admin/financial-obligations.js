// public/js/admin/financial-obligations.js

(function () {
  "use strict";

  function initialize() {
    const root = document.getElementById("adminFinancialObligationDetails");
    if (!root) return;

    const feedback = document.getElementById("financialActionFeedback");
    const forms = [...root.querySelectorAll("form[data-financial-action]")];

    const csrfToken = root.dataset.csrfToken || "";

    const obligationMatch =
      /^\/admin\/financial-obligations\/([a-f0-9]{24})\/?$/i.exec(
        window.location.pathname
      );

    const obligationId = obligationMatch?.[1] || null;

    let busy = false;
    let refreshRequired = false;

    if (!feedback || !csrfToken || !obligationId) {
      forms.forEach((form) => {
        const button = form.querySelector('button[type="submit"]');

        if (button) button.disabled = true;

        form.addEventListener("submit", (event) => {
          event.preventDefault();
        });
      });

      if (feedback) {
        feedback.textContent =
          "Financial controls are unavailable. Refresh this page.";

        feedback.className = "alert alert-warning mb-6";
      }

      return;
    }

    function validate(form) {
      const confirmation = form.querySelector("[data-confirmation]");

      form.querySelector('button[type="submit"]').disabled =
        busy ||
        refreshRequired ||
        !form.checkValidity() ||
        Boolean(confirmation && confirmation.value !== confirmation.dataset.confirmation);
    }

    function validateAll() {
      forms.forEach(validate);
    }

    function message(text, error = false) {
      feedback.textContent = text;
      feedback.className = "alert mb-6 " + (error ? "alert-danger" : "alert-info");
      feedback.scrollIntoView({ block: "nearest" });
    }

    function clearOtp() {
      root.querySelectorAll('input[name="otp"]').forEach((input) => {
        input.value = "";
      });
    }

    forms.forEach((form) => {
      form.addEventListener("input", () => validate(form));

      form.addEventListener("submit", async (event) => {
        event.preventDefault();

        if (busy || refreshRequired) return;

        validate(form);

        if (form.querySelector('button[type="submit"]').disabled) return;

        const url = new URL(form.action, window.location.origin);

        const actionMatch =
          /^\/admin\/financial-obligations\/([a-f0-9]{24})\/(refund|reconcile|recover-refund|payout|reconcile-payout|retry-payout|payout-otp)$/i.exec(
            url.pathname
          );

        if (
          url.origin !== window.location.origin ||
          url.search ||
          url.hash ||
          !actionMatch ||
          actionMatch[1].toLowerCase() !== obligationId.toLowerCase()
        ) {
          message("Invalid financial action.", true);
          return;
        }

        const body = {};

        for (const name of ["reason", "refundId", "confirmation", "otp"]) {
          const control = form.elements.namedItem(name);

          if (control) {
            body[name] = name === "otp" ? control.value : control.value.trim();
          }
        }

        busy = true;
        clearOtp();
        validateAll();

        message("Verifying financial action...");

        try {
          const response = await fetch(url.toString(), {
            method: "POST",
            credentials: "same-origin",
            cache: "no-store",
            redirect: "error",
            headers: {
              Accept: "application/json",
              "Content-Type": "application/json",
              "X-CSRF-Token": csrfToken,
            },
            body: JSON.stringify(body),
          });

          if (!(response.headers.get("content-type") || "").includes("application/json")) {
            throw new Error("Unexpected server response.");
          }

          const result = await response.json();

          if (!response.ok || result?.success !== true) {
            const error = new Error(
              "The financial action could not be confirmed."
            );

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

          message(
            "Request processed. Reloading the current obligation status."
          );
          window.location.reload();
        } catch (error) {
          refreshRequired = true;

          message(
            (error.clientMessage ||
              "The financial action outcome could not be confirmed.") +
              " Refresh the obligation before performing another financial action.",
            true
          );

          const button = document.createElement("button");
          button.type = "button";
          button.className = "btn btn-sm btn-light-primary ms-3";
          button.textContent = "Refresh Obligation";
          button.addEventListener("click", () => window.location.reload());

          feedback.appendChild(button);
        } finally {
          busy = false;
          clearOtp();
          validateAll();
        }
      });
    });

    validateAll();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initialize, { once: true });
  } else {
    initialize();
  }
})();
