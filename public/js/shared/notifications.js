"use strict";

const HeaderNotifications = (function () {
  let initialized = false;
  let busy = false;

  const formSelector =
    "[data-notification-read-form], [data-notifications-read-all-form]";

  const buttonSelector =
    "[data-notification-read-button], [data-notifications-read-all-button]";

  function createReadLabel() {
    const label = document.createElement("span");

    label.className = "text-muted fs-8";
    label.textContent = "Read";

    return label;
  }

  function clearFeedback() {
    document
      .querySelectorAll("[data-notification-feedback]")
      .forEach((element) => element.remove());
  }

  function showFeedback(form, message) {
    clearFeedback();

    if (!form.isConnected) return;

    const feedback = document.createElement("div");

    feedback.dataset.notificationFeedback = "true";
    feedback.className = "text-danger fs-8 mt-2";
    feedback.setAttribute("role", "alert");
    feedback.textContent = message;

    form.insertAdjacentElement("afterend", feedback);
  }

  async function postFormAsJson(form) {
    const url = new URL(form.action, window.location.origin);

    if (
      url.origin !== window.location.origin ||
      form.method.toLowerCase() !== "post"
    ) {
      throw new Error("Invalid notification request.");
    }

    const body = new URLSearchParams(new FormData(form));

    const response = await fetch(url.href, {
      method: "POST",
      credentials: "same-origin",
      redirect: "error",
      cache: "no-store",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
      },
      body,
    });

    const contentType =
      response.headers.get("Content-Type") || "";

    if (!contentType.includes("application/json")) {
      throw new Error(
        "Unable to confirm the update. Refresh the page."
      );
    }

    const data = await response.json();

    if (!response.ok || data?.success !== true) {
      throw new Error(
        response.status >= 400 &&
        response.status < 500 &&
        typeof data?.message === "string"
          ? data.message
          : "Unable to confirm the update. Refresh the page and try again."
      );
    }

    if (
      !Number.isSafeInteger(data.unreadCount) ||
      data.unreadCount < 0 ||
      typeof data.hasUnread !== "boolean" ||
      data.hasUnread !== (data.unreadCount > 0)
    ) {
      throw new Error(
        "Notification status could not be confirmed. Refresh the page."
      );
    }

    return data;
  }

  function updateUnreadView(data) {
    const count = data.unreadCount;
    const hasUnread = count > 0;

    const countText =
      count > 9 ? "9+" : String(count);

    document
      .querySelectorAll("[data-notification-unread-count-text]")
      .forEach((element) => {
        element.textContent = countText;
      });

    document
      .querySelectorAll("[data-notification-unread-badge-text]")
      .forEach((element) => {
        element.textContent = count + " new";
      });

    document
      .querySelectorAll("[data-notification-icon-badge]")
      .forEach((element) => {
        element.classList.toggle("d-none", !hasUnread);
      });

    document
      .querySelectorAll("[data-notifications-read-all-button]")
      .forEach((button) => {
        button.disabled = !hasUnread;

        button.textContent = hasUnread
          ? "Mark all as read"
          : "All caught up";

        button.classList.toggle("btn-light", !hasUnread);
        button.classList.toggle("btn-light-primary", hasUnread);
      });
  }

  function markRowAsRead(form) {
    if (!form.isConnected) return;

    const row = form.closest("[data-notification-item]");

    row
      ?.querySelectorAll("[data-notification-unread-dot]")
      .forEach((dot) => dot.remove());

    form.replaceWith(createReadLabel());
  }

  async function handleForm(form) {
    if (busy) return;

    busy = true;

    clearFeedback();

    const markAll = form.matches(
      "[data-notifications-read-all-form]"
    );

    const visibleUnreadForms = markAll
      ? [...document.querySelectorAll("[data-notification-read-form]")]
      : [form];

    const controls = [
      ...document.querySelectorAll(buttonSelector),
    ].map((button) => ({
      button,
      disabled: button.disabled,
      text: button.textContent,
    }));

    const activeButton = form.querySelector(buttonSelector);

    let result = null;

    try {
      for (const control of controls) {
        control.button.disabled = true;
      }

      if (activeButton) {
        activeButton.textContent = "Marking...";
      }

      form.setAttribute("aria-busy", "true");

      result = await postFormAsJson(form);

      if (
        !markAll &&
        typeof result.notificationId !== "string"
      ) {
        throw new Error(
          "Notification update could not be confirmed. Refresh the page."
        );
      }

      for (const unreadForm of visibleUnreadForms) {
        markRowAsRead(unreadForm);
      }
    } catch (error) {
      result = null;

      showFeedback(
        form,
        error instanceof Error &&
        error.message !== "Failed to fetch"
          ? error.message
          : "Unable to confirm the update. Refresh the page and try again."
      );
    } finally {
      for (const control of controls) {
        if (!control.button.isConnected) continue;

        control.button.disabled = control.disabled;
        control.button.textContent = control.text;
      }

      form.removeAttribute("aria-busy");

      busy = false;

      if (result) {
        updateUnreadView(result);
      }
    }
  }

  function handleNotificationForms() {
    document.addEventListener("submit", (event) => {
      if (!(event.target instanceof Element)) return;

      const form = event.target.closest(formSelector);

      if (!form) return;

      event.preventDefault();

      void handleForm(form);
    });
  }

  return {
    init() {
      if (initialized) return;

      initialized = true;

      handleNotificationForms();
    },
  };
})();
