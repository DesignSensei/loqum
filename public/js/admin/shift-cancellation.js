// public/js/admin/shift-cancellation.js

"use strict";

var AdminShiftCancellation = (function () {
  var ACTION_BY_PREVIEW_MODE = {
    pending_funding_cancellation: "cancel_pending_funding",
    cancellation: "cancel_engagement",
    active_work_cancellation: "terminate_active_work",
    occurrence_cancellation: "cancel_occurrence",
  };

  /* ─────────────────────────────── INITIALIZATION ─────────────────────────────── */

  function initialize() {
    var form = document.getElementById("adminShiftCancellationForm");
    if (!form || form.dataset.initialized === "true") return;

    var fields = form.querySelector("[data-cancellation-fields]");
    var feedback = document.getElementById("adminShiftCancellationFeedback");
    var previewPanel = document.getElementById("adminShiftCancellationPreview");
    var previewButton = document.getElementById("adminShiftCancellationPreviewButton");
    var confirmButton = document.getElementById("adminShiftCancellationConfirmButton");
    var reference = document.getElementById("adminShiftCancellationReference");
    var reviewedInput = null;
    var preview = null;
    var pendingCommand = null;
    var requestReference = createReference();
    var evidenceId = createReference();
    var busy = false;

    function createReference() {
      var bytes = new Uint8Array(12);
      window.crypto.getRandomValues(bytes);
      return Array.from(bytes, function (byte) {
        return byte.toString(16).padStart(2, "0");
      }).join("");
    }

    function value(name) {
      return form.elements.namedItem(name).value.trim();
    }

    function showFeedback(message, type) {
      feedback.textContent = message;
      feedback.className = "alert alert-" + (type || "danger");
      feedback.hidden = false;
    }

    function setBusy(button, isBusy) {
      busy = isBusy;
      button.setAttribute("data-kt-indicator", isBusy ? "on" : "off");
      fields.disabled = isBusy || Boolean(pendingCommand);
      previewButton.disabled = isBusy || Boolean(pendingCommand);
      confirmButton.disabled = isBusy || (!preview && !pendingCommand);
    }

    function clearPreview() {
      if (pendingCommand || busy) return;
      reviewedInput = null;
      preview = null;
      previewPanel.hidden = true;
      confirmButton.disabled = true;
      feedback.hidden = true;
    }

    function collectInstruction() {
      var occurrenceId = value("occurrenceId");
      return {
        scope: occurrenceId ? "occurrence" : "shift",
        occurrenceId: occurrenceId || undefined,
        requestedBy: value("requestedBy"),
        requestedAt: new Date(value("requestedAt")).toISOString(),
        confirmedAt: new Date(value("confirmedAt")).toISOString(),
        cancellationReasonCode: value("cancellationReasonCode"),
        cancellationReason: value("cancellationReason"),
        evidenceType: value("evidenceType"),
        evidenceReference: value("evidenceReference"),
        evidenceDescription: value("evidenceDescription"),
        evidenceReviewNotes: value("evidenceReviewNotes"),
        evidenceReviewed: form.elements.namedItem("evidenceReviewed").checked,
      };
    }

    async function readResponse(response) {
      var result;
      try {
        result = await response.json();
      } catch (failure) {
        throw new Error(
          "The response could not be confirmed. Check the cancellation history before leaving this page."
        );
      }
      if (!response.ok || !result.success) {
        var failure = new Error(result.message || "Unable to complete this request.");
        failure.status = response.status;
        failure.code = result.code;
        throw failure;
      }
      return result;
    }

    /* ─────────────────────────────── PREVIEW ─────────────────────────────── */

    async function reviewCancellation() {
      if (busy || pendingCommand || !form.reportValidity()) return;
      clearPreview();
      setBusy(previewButton, true);

      try {
        var instruction = collectInstruction();
        var parameters = new URLSearchParams({
          requestedBy: instruction.requestedBy,
          scope: instruction.scope,
          mode: "employer_assisted",
        });
        if (instruction.occurrenceId) parameters.set("occurrenceId", instruction.occurrenceId);

        var response = await fetch(form.dataset.previewUrl + "?" + parameters.toString(), {
          method: "GET",
          credentials: "same-origin",
          headers: { Accept: "application/json" },
          cache: "no-store",
        });
        var result = await readResponse(response);
        var currentPreview = result.cancellationPreview;

        if (currentPreview.alreadyFinalized || !ACTION_BY_PREVIEW_MODE[currentPreview.mode]) {
          throw new Error(
            "This work cannot be cancelled from its current state. Refresh the shift and review its history."
          );
        }

        previewPanel.querySelector("[data-cancellation-message]").textContent =
          currentPreview.message;
        previewPanel.querySelector("[data-cancellation-count]").textContent =
          currentPreview.affectedOccurrenceCount ?? "Not available";
        previewPanel.querySelector("[data-cancellation-pay]").textContent =
          currentPreview.professionalPay.display;
        previewPanel.querySelector("[data-cancellation-fee]").textContent =
          currentPreview.retainedPlatformFee.display;
        previewPanel.querySelector("[data-cancellation-refund]").textContent =
          currentPreview.refund.display;
        previewPanel.hidden = false;
        reviewedInput = JSON.stringify(instruction);
        preview = currentPreview;
      } catch (failure) {
        showFeedback(failure.message || "Unable to review the cancellation.");
      } finally {
        setBusy(previewButton, false);
      }
    }

    /* ─────────────────────────────── CONFIRM / RETRY ─────────────────────────────── */

    async function confirmCancellation(event) {
      event.preventDefault();
      if (busy) return;

      if (!pendingCommand) {
        if (!form.reportValidity()) return;
        var instruction;
        try {
          instruction = collectInstruction();
        } catch (failure) {
          showFeedback("Review the request and written instruction times.");
          return;
        }
        if (!preview || reviewedInput !== JSON.stringify(instruction)) {
          clearPreview();
          showFeedback("Review the current cancellation consequences before confirming.");
          return;
        }

        // Keep this exact command and its identifiers for ambiguous-response retries.
        pendingCommand = {
          requestReference: requestReference,
          mode: "employer_assisted",
          scope: instruction.scope,
          occurrenceId: instruction.occurrenceId,
          action: ACTION_BY_PREVIEW_MODE[preview.mode],
          requestedBy: instruction.requestedBy,
          requestedAt: instruction.requestedAt,
          cancellationReasonCode: instruction.cancellationReasonCode,
          cancellationReason: instruction.cancellationReason,
          evidenceReviewed: instruction.evidenceReviewed,
          evidenceReviewNotes: instruction.evidenceReviewNotes,
          evidence: [
            {
              _id: evidenceId,
              type: instruction.evidenceType,
              reference: instruction.evidenceReference,
              description: instruction.evidenceDescription || null,
            },
          ],
          consent: { confirmedAt: instruction.confirmedAt, evidenceId: evidenceId },
        };
      }

      feedback.hidden = true;
      reference.textContent = "Cancellation request reference: " + requestReference;
      reference.hidden = false;
      setBusy(confirmButton, true);
      var requiresManualReview = false;

      try {
        var response = await fetch(form.action, {
          method: "POST",
          credentials: "same-origin",
          headers: {
            Accept: "application/json",
            "Content-Type": "application/json",
            "X-CSRF-Token": value("_csrf"),
          },
          body: JSON.stringify(pendingCommand),
        });
        await readResponse(response);
        window.location.assign("/admin/shifts/cancellations/" + requestReference);
      } catch (failure) {
        requiresManualReview = [
          "REQUEST_IDEMPOTENCY_CONFLICT",
          "REQUEST_EXECUTION_CONFLICT",
        ].includes(failure.code);
        if (requiresManualReview) {
          showFeedback(
            failure.message + " Review the cancellation history using the request reference above."
          );
        } else if (failure.status >= 400 && failure.status < 500) {
          // A definite rejection may be corrected and previewed again.
          pendingCommand = null;
          preview = null;
          reviewedInput = null;
          previewPanel.hidden = true;
          confirmButton.querySelector(".indicator-label").textContent = "Confirm cancellation";
          showFeedback(failure.message);
        } else {
          // The server may have committed. Never create a fresh command on retry.
          confirmButton.querySelector(".indicator-label").textContent = "Retry same cancellation";
          showFeedback(
            "The cancellation result is uncertain. Stay on this page and retry the same request, or check cancellation history using the reference above."
          );
        }
      } finally {
        setBusy(confirmButton, false);
        if (requiresManualReview) confirmButton.disabled = true;
      }
    }

    form.addEventListener("input", clearPreview);
    form.addEventListener("change", clearPreview);
    form.addEventListener("submit", confirmCancellation);
    previewButton.addEventListener("click", reviewCancellation);
    form.dataset.initialized = "true";
  }

  return { init: initialize };
})();

KTUtil.onDOMContentLoaded(function () {
  AdminShiftCancellation.init();
});
