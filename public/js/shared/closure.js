// public/js/shared/closure.js

"use strict";

window.LoqumClosure = {
  bind: function () {
    const panel = document.querySelector("[data-closure-panel]");

    if (!panel || panel.dataset.closureBound === "true") return;

    panel.dataset.closureBound = "true";

    const check = panel.querySelector("[data-closure-check]");
    const submit = panel.querySelector("[data-closure-submit]");
    const status = panel.querySelector("[data-closure-status]");
    const blockers = panel.querySelector("[data-closure-blockers]");
    const link = panel.querySelector("[data-closure-business-link]");
    const csrf = panel.querySelector("[data-closure-csrf]").value;

    const url = panel.dataset.closureUrl;
    const enabled = panel.dataset.executionEnabled === "true";
    const business = panel.dataset.closureKind === "business";
    const noun = business ? "business" : "account";

    const buttons = {
      buttonsStyling: false,
      customClass: {
        confirmButton: "btn btn-danger",
        cancelButton: "btn btn-light",
        denyButton: "btn btn-light-primary",
      },
    };

    let busy = false;
    let ready = false;
    let resume = false;

    panel.querySelector("[data-closure-unavailable]").hidden = enabled;

    function update() {
      check.disabled = busy;
      submit.disabled = busy || !enabled || !ready;
    }

    function display(eligibility) {
      ready = false;
      resume = false;

      blockers.replaceChildren();
      blockers.hidden = true;

      if (link) link.hidden = true;

      submit.textContent = business ? "Close Business" : "Close Account";

      if (
        !eligibility ||
        !Array.isArray(eligibility.blockers) ||
        !Array.isArray(eligibility.pendingChecks)
      ) {
        status.textContent = "Eligibility could not be confirmed.";
        return;
      }

      for (const blocker of eligibility.blockers) {
        const item = document.createElement("li");

        item.textContent = blocker.message || "An outstanding commitment requires review.";

        blockers.appendChild(item);
      }

      blockers.hidden = blockers.children.length === 0;

      if (link) {
        link.hidden = !eligibility.blockers.some(
          (b) => b.code === "ACCOUNT_CLOSURE_BUSINESS_OWNERSHIP"
        );
      }

      ready =
        eligibility.canClose === true &&
        !eligibility.blockers.length &&
        !eligibility.pendingChecks.length;

      resume = business && eligibility.requiresOtp === false;

      if (resume) {
        submit.textContent = "Resume Business Closure";
      }

      status.textContent = ready
        ? resume
          ? "Closure is already authorized. Resume outstanding closure steps."
          : "No outstanding closure blockers were reported."
        : "Resolve outstanding commitments before closure.";
    }

    async function post(endpoint, data = {}) {
      const response = await axios.post(
        endpoint,
        {
          ...data,
          _csrf: csrf,
        },
        {
          headers: {
            "X-CSRF-Token": csrf,
          },
        }
      );

      if (response.data?.success !== true) {
        throw new Error(response.data?.message || "Request could not be confirmed.");
      }

      return response.data;
    }

    function message(error) {
      return error?.response?.data?.message || error.message || "Unable to complete the request.";
    }

    async function checkEligibility() {
      if (busy) return;

      busy = true;
      ready = false;
      update();

      blockers.replaceChildren();
      blockers.hidden = true;

      if (link) link.hidden = true;

      status.textContent = "Checking eligibility...";

      try {
        const response = await axios.get(url + "/eligibility");

        display(response.data?.eligibility);
      } catch (error) {
        status.textContent = message(error);
      } finally {
        busy = false;
        update();
      }
    }

    async function enterCode(issued) {
      let timer;

      const until = Date.now() + Number(issued.resendAfter || 60) * 1000;

      return Swal.fire({
        ...buttons,

        title: "Verify " + noun + " closure",

        text: "Enter the six-digit code sent to your verified email. It expires in ten minutes.",

        input: "text",
        inputPlaceholder: "6-digit code",

        inputAttributes: {
          maxlength: 6,
          inputmode: "numeric",
          autocomplete: "one-time-code",
        },

        showCancelButton: true,
        showDenyButton: true,
        denyButtonText: "Resend code",
        confirmButtonText: "Verify & Close",
        showLoaderOnConfirm: true,

        allowOutsideClick: () => !Swal.isLoading(),
        allowEscapeKey: () => !Swal.isLoading(),

        didOpen: function () {
          const tick = () => {
            const button = Swal.getDenyButton();

            const seconds = Math.max(0, Math.ceil((until - Date.now()) / 1000));

            if (button) {
              button.disabled = seconds > 0 || Swal.isLoading();

              button.textContent = seconds ? "Resend in " + seconds + "s" : "Resend code";
            }
          };

          tick();

          timer = setInterval(tick, 1000);
        },

        willClose: () => clearInterval(timer),

        preConfirm: async (value) => {
          if (!/^\d{6}$/.test(value || "")) {
            Swal.showValidationMessage("Enter a six-digit code.");
            return false;
          }

          try {
            return {
              result: await post(url, { otp: value }),
            };
          } catch (error) {
            if (error.response?.data?.code === "SENSITIVE_OTP_INVALID") {
              Swal.showValidationMessage(message(error));
              return false;
            }

            return { error };
          }
        },
      });
    }

    async function requestClosure() {
      if (busy || !enabled || !ready) return;

      busy = true;
      update();

      try {
        const confirmation = await Swal.fire({
          ...buttons,
          icon: "warning",

          title: resume ? "Resume business closure?" : "Permanently close your " + noun + "?",

          text: resume
            ? "Continue previously authorized closure and financial reconciliation."
            : "Closure is permanent. Verify your identity before proceeding.",

          showCancelButton: true,

          confirmButtonText: resume ? "Resume Closure" : "Send Verification Code",
        });

        if (!confirmation.isConfirmed) return;

        let issued = await post(url + "/send-otp");
        let result;

        if (issued.requiresOtp === false) {
          result = await post(url);
        } else {
          for (;;) {
            const answer = await enterCode(issued);

            if (answer.isDenied) {
              issued = await post(url + "/send-otp");

              if (issued.requiresOtp === false) {
                result = await post(url);
                break;
              }

              continue;
            }

            if (!answer.isConfirmed) return;

            if (answer.value?.error) {
              throw answer.value.error;
            }

            result = answer.value?.result;
            break;
          }
        }

        if (result?.closed !== true) {
          throw new Error("Closure was not confirmed.");
        }

        ready = false;

        await Swal.fire({
          icon: "success",
          text: result.message || "Closure completed successfully.",
        });

        window.location.assign(panel.dataset.redirect);
      } catch (error) {
        if (error.response?.data?.eligibility) {
          display(error.response.data.eligibility);
        }

        ready = false;

        status.textContent = "Check eligibility before retrying.";

        await Swal.fire({
          icon: "error",
          text: message(error),
        });
      } finally {
        busy = false;
        update();
      }
    }

    check.addEventListener("click", checkEligibility);
    submit.addEventListener("click", requestClosure);

    update();
  },
};
