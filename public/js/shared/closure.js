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
      let inputs = [];

      const until = Date.now() + Number(issued.resendAfter || 60) * 1000;

      return Swal.fire({
        ...buttons,

        title: "Verify " + noun + " closure",

        html: `
      <div
        role="group"
        aria-label="Six-digit verification code"
        style="
          display: grid;
          grid-template-columns: repeat(6, minmax(0, 1fr));
          gap: 8px;
          width: 100%;
          max-width: 340px;
          margin: 24px auto;
        "
      >
        ${Array.from(
          { length: 6 },
          (_, index) => `
            <input
              type="text"
              inputmode="numeric"
              pattern="[0-9]*"
              maxlength="6"
              autocomplete="${index === 0 ? "one-time-code" : "off"}"
              aria-label="Digit ${index + 1} of 6"
              class="form-control js-closure-otp-digit"
              style="
                width: 100%;
                min-width: 0;
                height: 54px;
                margin: 0;
                padding: 0;
                box-sizing: border-box;
                border: 1px solid #d1d5db;
                border-radius: 8px;
                background-color: #ffffff;
                color: #4b5563;
                font-size: 24px;
                font-weight: 500;
                text-align: center;
              "
            />
          `
        ).join("")}
      </div>
    `,

        showCancelButton: true,

        showDenyButton: true,
        denyButtonText: "Resend code",

        confirmButtonText: "Verify & Close",

        focusConfirm: false,
        showLoaderOnConfirm: true,

        allowOutsideClick: () => !Swal.isLoading(),
        allowEscapeKey: () => !Swal.isLoading(),

        didOpen: function () {
          inputs = Array.from(Swal.getPopup().querySelectorAll(".js-closure-otp-digit"));

          function distributeDigits(value, startIndex) {
            const digits = value.replace(/\D/g, "").slice(0, inputs.length - startIndex);

            if (!digits.length) return;

            digits.split("").forEach((digit, offset) => {
              inputs[startIndex + offset].value = digit;
            });

            const nextIndex = Math.min(startIndex + digits.length, inputs.length - 1);

            inputs[nextIndex].focus();
          }

          inputs.forEach((input, index) => {
            input.addEventListener("focus", function () {
              input.select();
            });

            input.addEventListener("input", function () {
              const digits = input.value.replace(/\D/g, "");

              input.value = "";

              if (digits) {
                distributeDigits(digits, digits.length === 6 ? 0 : index);
              }
            });

            input.addEventListener("keydown", function (event) {
              if (event.key === "Backspace" && !input.value && index > 0) {
                event.preventDefault();

                inputs[index - 1].value = "";
                inputs[index - 1].focus();
              }

              if (event.key === "ArrowLeft" && index > 0) {
                event.preventDefault();
                inputs[index - 1].focus();
              }

              if (event.key === "ArrowRight" && index < inputs.length - 1) {
                event.preventDefault();
                inputs[index + 1].focus();
              }
            });

            input.addEventListener("paste", function (event) {
              event.preventDefault();

              const value = event.clipboardData.getData("text").replace(/\D/g, "");

              if (value.length === 6) {
                distributeDigits(value, 0);
              } else {
                distributeDigits(value, index);
              }
            });
          });

          inputs[0]?.focus();

          // Preserve the existing resend countdown.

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

        willClose: function () {
          clearInterval(timer);

          inputs.forEach((input) => {
            input.value = "";
          });

          inputs = [];
        },

        preConfirm: async function () {
          const value = inputs.map((input) => input.value).join("");

          if (!/^\d{6}$/.test(value)) {
            Swal.showValidationMessage("Enter a six-digit code.");

            inputs.find((input) => !input.value)?.focus();

            return false;
          }

          try {
            return {
              result: await post(url, { otp: value }),
            };
          } catch (error) {
            if (error.response?.data?.code === "SENSITIVE_OTP_INVALID") {
              Swal.showValidationMessage(message(error));

              inputs.forEach((input) => {
                input.value = "";
              });

              inputs[0]?.focus();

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
