// public/js/admin/platform-settings.js

(function () {
  "use strict";

  function initialize() {
    const root = document.getElementById(
      "adminPlatformSettings"
    );

    if (!root || root.dataset.initialized === "true") return;

    root.dataset.initialized = "true";

    const feedback = document.getElementById(
      "platformSettingsFeedback"
    );

    const forms = [
      ...root.querySelectorAll("form[data-settings-action]"),
    ];

    const csrfToken = root.dataset.csrfToken;
    const revisionText = root.dataset.revision || "";

    const revision = /^[0-9]+$/.test(revisionText)
      ? Number(revisionText)
      : null;

    const editable =
      root.dataset.editable === "true" &&
      Number.isSafeInteger(revision) &&
      revision >= 0 &&
      Boolean(csrfToken) &&
      Boolean(feedback);

    let busy = false;
    let refreshRequired = false;

    function message(text, type = "info") {
      if (!feedback) return;

      feedback.textContent = text;
      feedback.className = "alert alert-" + type + " mb-6";

      feedback.scrollIntoView({
        block: "nearest",
      });
    }

    function actionUrl(form) {
      let url;

      try {
        url = new URL(form.action, window.location.origin);
      } catch {
        return null;
      }

      if (
        url.origin !== window.location.origin ||
        url.search ||
        url.hash
      ) {
        return null;
      }

      const pathname = url.pathname;
      const method = form.dataset.method;

      if (method === "POST") {
        return (
          pathname === "/admin/platform-settings/countries" ||
          /^\/admin\/platform-settings\/countries\/[A-Z]{2}\/(activate|deactivate|default)$/.test(pathname)
        ) ? url : null;
      }

      if (method === "PATCH") {
        return (
          /^\/admin\/platform-settings\/countries\/[A-Z]{2}\/(platform-fee|financial-limits)$/.test(pathname) ||
          /^\/admin\/platform-settings\/countries\/[A-Z]{2}\/protected-shift-limits\/(pharmacy|clinic|hospital|laboratory)$/.test(pathname) ||
          /^\/admin\/platform-settings\/(attendance|location|shift-cancellation|occurrence-challenges|overtime|job-board)$/.test(pathname)
        ) ? url : null;
      }

      return null;
    }

    function updateControls() {
      for (const form of forms) {
        const button = form.querySelector(
          'button[type="submit"]'
        );

        if (!button) continue;

        button.disabled =
          !editable ||
          busy ||
          refreshRequired ||
          !actionUrl(form) ||
          !form.checkValidity();

        form.setAttribute(
          "aria-busy",
          busy ? "true" : "false"
        );
      }

      const addButton = root.querySelector(
        "[data-settings-add-country]"
      );

      if (addButton) {
        addButton.disabled =
          !editable ||
          busy ||
          refreshRequired;
      }
    }

    function amountToMinor(value) {
      if (
        value.length > 32 ||
        !/^[0-9]+(?:\.[0-9]{1,2})?$/.test(value)
      ) {
        throw new Error(
          "Enter a valid amount with up to two decimal places."
        );
      }

      const [whole, decimal = ""] = value.split(".");

      const amount =
        BigInt(whole) * 100n +
        BigInt(decimal.padEnd(2, "0"));

      if (
        amount <= 0n ||
        amount > BigInt(Number.MAX_SAFE_INTEGER)
      ) {
        throw new Error(
          "The monetary amount is outside the supported range."
        );
      }

      return Number(amount);
    }

    function normalizeValue(input) {
      const value = input.value.trim();

      switch (input.dataset.kind) {
        case "money":
          return amountToMinor(value);

        case "integer": {
          if (!/^[0-9]+$/.test(value)) {
            throw new Error("Enter a valid whole number.");
          }

          const number = Number(value);

          if (!Number.isSafeInteger(number)) {
            throw new Error(
              "The whole number is outside the supported range."
            );
          }

          return number;
        }

        case "rate": {
          if (
            value.length > 20 ||
            !/^[0-9]+(?:\.[0-9]+)?$/.test(value) ||
            Number(value) < 0 ||
            Number(value) > 100
          ) {
            throw new Error(
              "Enter a percentage between 0 and 100."
            );
          }

          return Number(value + "e-2");
        }

        case "boolean":
          if (!["true", "false"].includes(value)) {
            throw new Error(
              "Select an enabled or disabled value."
            );
          }

          return value === "true";

        case "select":
          if (!value) {
            throw new Error("Select a required option.");
          }

          return value;

        default:
          throw new Error(
            "An unsupported settings field was encountered."
          );
      }
    }

    function assignValue(object, name, value) {
      const parts = name.split(".");

      if (
        parts.some((part) =>
          !/^[A-Za-z][A-Za-z0-9]*$/.test(part) ||
          ["constructor", "prototype", "__proto__"].includes(part)
        )
      ) {
        throw new Error("Invalid configuration field.");
      }

      let target = object;

      for (let index = 0; index < parts.length - 1; index++) {
        const part = parts[index];

        if (!Object.prototype.hasOwnProperty.call(target, part)) {
          target[part] = {};
        }

        target = target[part];
      }

      target[parts[parts.length - 1]] = value;
    }

    function requestBody(form) {
      const body = {
        expectedVersion: revision,
      };

      form.querySelectorAll("[data-kind]").forEach((input) => {
        assignValue(
          body,
          input.name,
          normalizeValue(input)
        );
      });

      return body;
    }

    function updateSelectedCurrency(form) {
      const select = form.querySelector(
        'select[name="countryCode"]'
      );

      const output = form.querySelector(
        "[data-selected-currency]"
      );

      if (!select || !output) return;

      output.textContent =
        select.selectedOptions[0]?.dataset.currency ||
        "Select a country";
    }

    async function confirmChange(form) {
      const title =
        form.dataset.confirmation || "Platform Settings";

      if (typeof Swal !== "undefined") {
        const result = await Swal.fire({
          title: "Confirm Configuration Update",
          text: "Save changes to " + title + "?",
          icon: "warning",
          showCancelButton: true,
          confirmButtonText: "Confirm",
          cancelButtonText: "Cancel",
          buttonsStyling: false,
          customClass: {
            confirmButton: "btn btn-primary",
            cancelButton: "btn btn-light",
          },
        });

        return result.isConfirmed === true;
      }

      return window.confirm(
        "Save changes to " + title + "?"
      );
    }

    function requireRefresh(text) {
      refreshRequired = true;

      message(
        text + " Refresh the settings before continuing.",
        "warning"
      );

      const button = document.createElement("button");

      button.type = "button";
      button.className = "btn btn-sm btn-light-primary ms-3";
      button.textContent = "Refresh Settings";

      button.addEventListener(
        "click",
        () => window.location.reload()
      );

      feedback.appendChild(button);

      updateControls();
    }

    async function submit(event) {
      event.preventDefault();

      const form = event.currentTarget;

      if (
        !editable ||
        busy ||
        refreshRequired ||
        !form.reportValidity()
      ) {
        return;
      }

      const url = actionUrl(form);

      if (!url) {
        message("Invalid settings action.", "danger");
        return;
      }

      let body;

      try {
        body = requestBody(form);
      } catch (error) {
        message(error.message, "danger");
        return;
      }

      busy = true;

      updateControls();

      let requestStarted = false;

      try {
        if (!(await confirmChange(form))) return;

        if (
          !form.checkValidity() ||
          JSON.stringify(requestBody(form)) !== JSON.stringify(body)
        ) {
          message(
            "The form changed during confirmation. Review it and submit again.",
            "warning"
          );

          return;
        }

        requestStarted = true;

        message("Saving platform configuration...");

        const response = await fetch(url.toString(), {
          method: form.dataset.method,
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

        const contentType =
          response.headers.get("content-type") || "";

        if (!contentType.includes("application/json")) {
          throw new Error("Unexpected settings response.");
        }

        const result = await response.json();

        if (!response.ok || result?.success !== true) {
          if (
            response.status === 400 &&
            result?.success === false &&
            typeof result.message === "string"
          ) {
            message(result.message, "danger");
            return;
          }

          if (
            response.status >= 400 &&
            response.status < 500 &&
            result?.success === false &&
            typeof result.message === "string"
          ) {
            requireRefresh(result.message);
            return;
          }

          throw new Error(
            "Configuration outcome could not be confirmed."
          );
        }

        refreshRequired = true;

        message(
          "Configuration saved. Reloading settings.",
          "success"
        );

        if (
          form.dataset.addCountry === "true" &&
          /^[A-Z]{2}$/.test(body.countryCode || "")
        ) {
          const destination = new URL(
            "/admin/platform-settings/manage",
            window.location.origin
          );

          destination.searchParams.set(
            "country",
            body.countryCode
          );

          destination.hash = "country-configuration";

          window.location.assign(destination.toString());
        } else {
          window.location.reload();
        }
      } catch (error) {
        if (requestStarted) {
          requireRefresh(
            "The settings update could not be confirmed."
          );
        } else {
          message(
            "The configuration confirmation was unavailable.",
            "warning"
          );
        }
      } finally {
        busy = false;
        updateControls();
      }
    }

    forms.forEach((form) => {
      form.addEventListener("submit", submit);

      form.addEventListener("input", () => {
        updateSelectedCurrency(form);
        updateControls();
      });

      form.addEventListener("change", () => {
        updateSelectedCurrency(form);
        updateControls();
      });

      updateSelectedCurrency(form);
    });

    root.querySelectorAll(
      "[data-settings-refresh]"
    ).forEach((control) => {
      control.addEventListener("click", (event) => {
        event.preventDefault();

        if (!busy) {
          window.location.reload();
        }
      });
    });

    const addButton = root.querySelector(
      "[data-settings-add-country]"
    );

    if (addButton) {
      addButton.addEventListener("click", () => {
        const section = document.getElementById(
          "add-country"
        );

        if (!section) return;

        section.open = true;

        section.scrollIntoView({
          block: "start",
        });

        section.querySelector(
          'select[name="countryCode"]'
        )?.focus();
      });
    }

    const selectedHash = window.location.hash;

    if (/^#[a-z0-9-]+$/i.test(selectedHash)) {
      const section = document.getElementById(
        selectedHash.slice(1)
      );

      if (section?.tagName === "DETAILS") {
        section.open = true;
      }
    }

    updateControls();
  }

  if (document.readyState === "loading") {
    document.addEventListener(
      "DOMContentLoaded",
      initialize,
      { once: true }
    );
  } else {
    initialize();
  }
})();
