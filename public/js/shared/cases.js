// public/js/shared/cases.js

"use strict";

var Cases = (function () {
  var submittingForms = new WeakSet();

  /* Messages */

  function showMessage(form, message, success) {
    var messageElement = form.querySelector("[data-case-action-message]");

    if (!messageElement) {
      return;
    }

    messageElement.className = success
      ? "alert alert-success py-3 px-4 mt-3"
      : "alert alert-danger py-3 px-4 mt-3";

    messageElement.textContent = message;
  }

  function clearMessage(form) {
    var messageElement = form.querySelector("[data-case-action-message]");

    if (!messageElement) {
      return;
    }

    messageElement.className = "mt-3 d-none";
    messageElement.textContent = "";
  }

  /* Form field state */

  function setFieldsEnabled(container, enabled) {
    if (!container) {
      return;
    }

    container.querySelectorAll("input, textarea, select").forEach(function (field) {
      field.disabled = !enabled;
    });
  }

  /* Employer counter-position */

  function synchronizeEmployerCounterPosition(form) {
    var decisionSelect = form.querySelector("[data-employer-review-decision]");

    var counterPosition = form.querySelector("[data-employer-counter-position]");

    if (!decisionSelect || !counterPosition) {
      return;
    }

    var counterPositionDecision = decisionSelect.dataset.counterPositionDecision || "";

    var enabled =
      Boolean(counterPositionDecision) && decisionSelect.value === counterPositionDecision;

    counterPosition.classList.toggle("d-none", !enabled);

    setFieldsEnabled(counterPosition, enabled);
  }

  function bindEmployerDecisionFields() {
    document.querySelectorAll("[data-employer-claim-review]").forEach(function (form) {
      var decisionSelect = form.querySelector("[data-employer-review-decision]");

      if (!decisionSelect) {
        return;
      }

      decisionSelect.addEventListener("change", function () {
        synchronizeEmployerCounterPosition(form);
      });

      synchronizeEmployerCounterPosition(form);
    });
  }

  /* Admin authoritative outcome */

  function getAdminOutcomeDecisions(decisionSelect) {
    var rawValue = decisionSelect.dataset.adminOutcomeDecisions || "";

    return rawValue
      .split(",")
      .map(function (value) {
        return value.trim();
      })
      .filter(Boolean);
  }

  function synchronizeAdminOutcome(form) {
    var decisionSelect = form.querySelector("[data-admin-decision]");

    var adminOutcome = form.querySelector("[data-admin-outcome]");

    if (!decisionSelect || !adminOutcome) {
      return;
    }

    var outcomeDecisions = getAdminOutcomeDecisions(decisionSelect);

    var enabled = Boolean(decisionSelect.value) && outcomeDecisions.includes(decisionSelect.value);

    adminOutcome.classList.toggle("d-none", !enabled);

    adminOutcome.querySelectorAll("[data-admin-outcome-input]").forEach(function (field) {
      field.disabled = !enabled;
    });
  }

  function bindAdminDecisionFields() {
    document.querySelectorAll("[data-admin-adjudication]").forEach(function (form) {
      var decisionSelect = form.querySelector("[data-admin-decision]");

      if (!decisionSelect) {
        return;
      }

      decisionSelect.addEventListener("change", function () {
        synchronizeAdminOutcome(form);
      });

      synchronizeAdminOutcome(form);
    });
  }

  /* Evidence */

  function getEvidenceRows(container) {
    var list = container.querySelector("[data-evidence-list]");

    if (!list) {
      return [];
    }

    return Array.from(list.querySelectorAll("[data-evidence-row]"));
  }

  function getEvidenceMaxItems(container) {
    var value = Number.parseInt(container.dataset.evidenceMaxItems || "0", 10);

    return Number.isSafeInteger(value) && value > 0 ? value : 0;
  }

  function updateEvidenceLimitState(container) {
    var rows = getEvidenceRows(container);

    var maxItems = getEvidenceMaxItems(container);

    var addButton = container.querySelector("[data-add-evidence]");

    var limitMessage = container.querySelector("[data-evidence-limit-message]");

    var atLimit = maxItems > 0 && rows.length >= maxItems;

    if (addButton) {
      addButton.disabled = atLimit;
    }

    if (limitMessage) {
      limitMessage.classList.toggle("d-none", !atLimit);
    }
  }

  function replaceEvidenceIndex(value, index) {
    if (!value) {
      return value;
    }

    return value
      .replace(/evidence\[(?:__INDEX__|\d+)\]/g, "evidence[" + index + "]")
      .replace(/__INDEX__/g, String(index));
  }

  function updateEvidenceRowIndex(row, index) {
    var numberElement = row.querySelector("[data-evidence-number]");

    if (numberElement) {
      numberElement.textContent = String(index + 1);
    }

    row.querySelectorAll("[name]").forEach(function (field) {
      field.name = replaceEvidenceIndex(field.name, index);
    });

    row.querySelectorAll("[id]").forEach(function (field) {
      field.id = replaceEvidenceIndex(field.id, index);
    });

    row.querySelectorAll("label[for]").forEach(function (label) {
      label.htmlFor = replaceEvidenceIndex(label.htmlFor, index);
    });
  }

  function renumberEvidenceRows(container) {
    getEvidenceRows(container).forEach(function (row, index) {
      updateEvidenceRowIndex(row, index);
    });

    updateEvidenceLimitState(container);
  }

  function createEvidenceRow(container) {
    var template = container.querySelector("[data-evidence-template]");

    var list = container.querySelector("[data-evidence-list]");

    if (!template || !list) {
      return;
    }

    var maxItems = getEvidenceMaxItems(container);

    var rows = getEvidenceRows(container);

    if (maxItems > 0 && rows.length >= maxItems) {
      updateEvidenceLimitState(container);

      return;
    }

    var fragment = template.content.cloneNode(true);

    var row = fragment.querySelector("[data-evidence-row]");

    if (!row) {
      return;
    }

    list.appendChild(fragment);

    renumberEvidenceRows(container);

    var firstField = row.querySelector("select, input, textarea");

    if (firstField) {
      firstField.focus();
    }
  }

  function removeEvidenceRow(container, row) {
    if (!row) {
      return;
    }

    row.remove();

    renumberEvidenceRows(container);
  }

  function bindEvidenceCollection(container) {
    var addButton = container.querySelector("[data-add-evidence]");

    if (addButton) {
      addButton.addEventListener("click", function () {
        createEvidenceRow(container);
      });
    }

    container.addEventListener("click", function (event) {
      var removeButton = event.target.closest("[data-remove-evidence]");

      if (!removeButton || !container.contains(removeButton)) {
        return;
      }

      var row = removeButton.closest("[data-evidence-row]");

      removeEvidenceRow(container, row);
    });

    renumberEvidenceRows(container);
  }

  function bindEvidenceCollections() {
    document.querySelectorAll("[data-case-evidence]").forEach(function (container) {
      bindEvidenceCollection(container);
    });
  }

  /* New claims and disputes */

  function bindSubmissionIssues() {
    document.querySelectorAll("[data-case-issue]").forEach(function (container) {
      var checkbox = container.querySelector("[data-case-issue-selected]");
      var fields = container.querySelector("[data-case-issue-fields]");
      function synchronizeIssue() {
        fields.disabled = !checkbox.checked;
        fields.classList.toggle("d-none", !checkbox.checked);
      }
      checkbox.addEventListener("change", synchronizeIssue);
      synchronizeIssue();
    });
  }

  function parseCaseMajorAmount(value) {
    var amountText = String(value).trim();

    if (
      amountText.length > 32 ||
      !/^\d+(?:\.\d{1,2})?$/.test(amountText)
    ) {
      throw new Error(
        "Enter a non-negative pay amount with no more than two decimal places."
      );
    }

    var amountParts = amountText.split(".");

    var minorAmount = BigInt(
      amountParts[0] + (amountParts[1] || "").padEnd(2, "0")
    );

    if (minorAmount > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new Error("The pay amount is too large.");
    }

    return Number(minorAmount);
  }

  function prepareProfessionalCounterPosition(form, formData) {
    if (!form.hasAttribute("data-professional-dispute-response")) {
      return;
    }

    form.querySelectorAll("[data-case-counter-input]").forEach(function (field) {
      if (field.disabled) {
        return;
      }

      var target = field.dataset.caseCounterInput;
      var value = field.value.trim();

      // Omitted counter-position fields remain optional.
      if (!value) {
        return;
      }

      if (
        target === "counterPosition[correctedCheckInAt]" ||
        target === "counterPosition[correctedCheckOutAt]"
      ) {
        if (field.type !== "datetime-local") {
          throw new Error("The attendance correction field is invalid.");
        }

        var date = new Date(value);

        if (!Number.isFinite(date.getTime())) {
          throw new Error("Enter a valid corrected attendance time.");
        }

        // Convert the explicitly selected device-local time to UTC.
        formData.set(target, date.toISOString());

        return;
      }

      if (target === "counterPosition[proposedBaseProfessionalPay]") {
        if (field.type !== "number") {
          throw new Error("The proposed pay field is invalid.");
        }

        // Preserve the service contract of integer minor units.
        formData.set(target, String(parseCaseMajorAmount(value)));

        return;
      }

      throw new Error("The counter-position field is unsupported.");
    });
  }

  function buildSubmissionPayload(form) {
    var issues = [];
    form.querySelectorAll("[data-case-issue]").forEach(function (container) {
      if (!container.querySelector("[data-case-issue-selected]").checked) return;

      var issue = {
        type: container.dataset.caseIssue,
        statement: container.querySelector("[data-case-statement]").value.trim(),
        evidence: getEvidenceRows(container).map(function (row) {
          return {
            type: row.querySelector("[data-evidence-type]").value,
            reference: row.querySelector("[data-evidence-reference]").value.trim(),
            description: row.querySelector("[data-evidence-description]").value.trim(),
          };
        }),
      };

      if (issue.type === "attendance_correction") {
        issue.attendanceCorrection = {};
        container.querySelectorAll("[data-case-attendance]").forEach(function (field) {
          if (field.value)
            issue.attendanceCorrection[field.dataset.caseAttendance] = new Date(
              field.value
            ).toISOString();
        });
        if (!Object.keys(issue.attendanceCorrection).length) {
          throw new Error("Enter at least one corrected attendance time.");
        }
      } else {
        var amountField = container.querySelector("[data-case-amount]");
        var amountText = amountField.value.trim();
        if (amountText) {
          issue[amountField.dataset.caseAmount] =
            parseCaseMajorAmount(amountText);
        }
      }
      issues.push(issue);
    });
    if (!issues.length) throw new Error("Select at least one issue to submit.");
    return {
      issues,
      idempotencyKey: form.querySelector('[name="idempotencyKey"]').value,
      _csrf: form.querySelector('[name="_csrf"]').value,
    };
  }

  /* Submission */

  function setSubmitting(submitButton, submitting, originalText) {
    if (!submitButton) {
      return;
    }

    submitButton.disabled = submitting;
    if (submitting) submitButton.setAttribute("data-kt-indicator", "on");
    else submitButton.removeAttribute("data-kt-indicator");

    submitButton.textContent = submitting ? "Submitting…" : originalText;
  }

  async function readResponsePayload(response) {
    var contentType = response.headers.get("content-type") || "";

    if (
      response.redirected ||
      !contentType.toLowerCase().includes("application/json")
    ) {
      throw new Error("The server did not return a valid case action response.");
    }

    var payload = await response.json();

    if (
      !payload ||
      typeof payload !== "object" ||
      Array.isArray(payload) ||
      typeof payload.success !== "boolean"
    ) {
      throw new Error("The server returned an invalid case action response.");
    }

    return payload;
  }

  async function submitCaseAction(form) {
    if (submittingForms.has(form)) {
      return;
    }

    submittingForms.add(form);

    var submitButton = form.querySelector('[type="submit"]');

    var originalButtonText = submitButton
      ? submitButton.textContent.trim()
      : "";

    var requestStarted = false;
    var confirmedRejection = false;

    clearMessage(form);

    setSubmitting(submitButton, true, originalButtonText);

    try {
      var formData = new FormData(form);

      prepareProfessionalCounterPosition(form, formData);

      var submissionPayload = form.hasAttribute("data-case-submission")
        ? buildSubmissionPayload(form)
        : null;

      requestStarted = true;

      var response = await fetch(form.action, {
        method: (form.method || "POST").toUpperCase(),

        headers: {
          Accept: "application/json",

          "Content-Type": submissionPayload
            ? "application/json"
            : "application/x-www-form-urlencoded;charset=UTF-8",
        },

        credentials: "same-origin",

        body: submissionPayload
          ? JSON.stringify(submissionPayload)
          : new URLSearchParams(formData),
      });

      var payload = await readResponsePayload(response);

      if (!response.ok || payload.success !== true) {
        confirmedRejection =
          response.status >= 400 &&
          response.status < 500 &&
          payload.success === false;

        throw new Error(
          confirmedRejection && typeof payload.message === "string"
            ? payload.message
            : "The case action could not be completed."
        );
      }

      showMessage(
        form,
        typeof payload.message === "string"
          ? payload.message
          : "The case was updated.",
        true
      );

      // Keep the form locked until navigation or refresh completes.
      window.setTimeout(function () {
        if (form.dataset.successUrl) {
          window.location.assign(form.dataset.successUrl);
        } else {
          window.location.reload();
        }
      }, 700);
    } catch (error) {
      var message =
        requestStarted && !confirmedRejection
          ? "The case action outcome could not be confirmed. " +
            "Refresh the page and check the current case status " +
            "before submitting again."
          : error.message || "The case action could not be completed.";

      showMessage(form, message, false);

      submittingForms.delete(form);

      setSubmitting(submitButton, false, originalButtonText);
    }
  }

  /* Case action forms */

  function bindCaseActionForms() {
    document.querySelectorAll("[data-case-action-form]").forEach(function (form) {
      form.addEventListener("submit", function (event) {
        event.preventDefault();

        submitCaseAction(form);
      });

      // Professional response inputs require JavaScript conversion before submission.
      if (form.hasAttribute("data-professional-dispute-response")) {
        var submitButton = form.querySelector('[type="submit"]');

        if (submitButton) {
          submitButton.disabled = false;
        }
      }
    });
  }

  /* Public */

  return {
    init: function () {
      bindSubmissionIssues();
      bindEmployerDecisionFields();
      bindAdminDecisionFields();
      bindEvidenceCollections();
      bindCaseActionForms();
    },
  };
})();

KTUtil.onDOMContentLoaded(function () {
  Cases.init();
});
