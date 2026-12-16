// public/js/shared/shared-frontend.js

"use strict";

const SharedFrontend = (function () {
  const labels = new Set([
    "accepted",
    "active",
    "application received",
    "applied",
    "approved",
    "approved for release",
    "approved for shifts",
    "assigned",
    "available",
    "awaiting approval",
    "awaiting employer update",
    "awaiting payment",
    "awaiting response",
    "awaiting review",
    "banned",
    "booked",
    "busy",
    "canceled",
    "cancelled",
    "checked in",
    "checked out",
    "closed",
    "complete",
    "completed",
    "confirmed",
    "current",
    "deactivated",
    "declined",
    "deleted",
    "disputed",
    "draft",
    "ended",
    "error",
    "expired",
    "failed",
    "filled",
    "frozen",
    "funded",
    "hidden",
    "in progress",
    "incomplete",
    "interview scheduled",
    "invited",
    "licence expired",
    "licence rejected",
    "licence review pending",
    "live",
    "marketplace not visible",
    "marketplace ready",
    "missing",
    "needs review",
    "no show",
    "not available",
    "not checked",
    "not eligible",
    "not funded",
    "not onboarded",
    "not started",
    "not verified",
    "open",
    "outstanding",
    "paid",
    "paused",
    "payment pending",
    "pending",
    "pending approval",
    "pending funding",
    "pending payment",
    "pending review",
    "pending settlement",
    "processing",
    "published",
    "ready",
    "ready for approval",
    "reconciled",
    "recorded",
    "refund pending",
    "refunded",
    "rejected",
    "release pending",
    "released",
    "removed",
    "rescheduled",
    "resolved",
    "restricted",
    "retired",
    "reversed",
    "review required",
    "revoked",
    "scheduled",
    "settled",
    "setup pending",
    "shortlisted",
    "status unavailable",
    "submitted",
    "success",
    "suspended",
    "unavailable",
    "under review",
    "unknown",
    "unpaid",
    "unpublished",
    "unresolved",
    "verification needs review",
    "verified",
    "visible",
    "withdrawn",
  ]);

  const tones = {
    success: "success",
    warning: "warning",
    danger: "danger",
    info: "info",
    primary: "info",
    secondary: "neutral",
    dark: "neutral",
    light: "neutral",
  };

  // ───────── Status badges ─────────

  const normalizeLabel = (value) => {
    return String(value || "")
      .trim()
      .toLowerCase()
      .replace(/[_-]+/g, " ")
      .replace(/\s+/g, " ");
  };

  const getBadgeTone = (element) => {
    for (const name of element.classList) {
      const match = name.match(
        /^(?:badge-light-|badge-|bg-light-|bg-)(success|warning|danger|info|primary|secondary|dark|light)$/
      );

      if (match) {
        return tones[match[1]];
      }
    }

    return "neutral";
  };

  const isDetailPage = () => {
    const pathname = window.location.pathname;

    return (
      /\/(?:jobs|job-applications|job-appointments|users|financial-obligations|shifts|cases)\/[a-f0-9]{24}(?:\/|$)/i.test(
        pathname
      ) || Boolean(document.querySelector("#adminUserDetails"))
    );
  };

  const decorateStatus = (element) => {
    if (!(element instanceof HTMLElement)) {
      return;
    }

    if (
      !element.classList.contains("badge") ||
      element.classList.contains("badge-circle") ||
      element.classList.contains("badge-dot") ||
      element.matches("button, a, input, select") ||
      element.closest("button, a, label") ||
      element.children.length > 0
    ) {
      element.removeAttribute("data-loqum-status");
      element.removeAttribute("data-loqum-status-context");

      return;
    }

    const label = normalizeLabel(element.textContent);

    if (!labels.has(label)) {
      element.removeAttribute("data-loqum-status");
      element.removeAttribute("data-loqum-status-context");

      return;
    }

    element.dataset.loqumStatus = getBadgeTone(element);

    element.dataset.loqumStatusContext =
      isDetailPage() && !element.closest("table") ? "detail" : "listing";
  };

  const decorateStatuses = (root) => {
    if (!root) {
      return;
    }

    if (root instanceof HTMLElement && root.matches(".badge, [data-loqum-status]")) {
      decorateStatus(root);
    }

    if (typeof root.querySelectorAll === "function") {
      root.querySelectorAll(".badge, [data-loqum-status]").forEach(decorateStatus);
    }
  };

  const observeStatusUpdates = (root) => {
    if (!root || typeof MutationObserver !== "function") {
      return;
    }

    const observer = new MutationObserver((records) => {
      const targets = new Set();

      for (const record of records) {
        const target =
          record.target instanceof HTMLElement ? record.target : record.target.parentElement;

        if (record.type === "attributes") {
          if (target?.matches(".badge, [data-loqum-status]")) {
            targets.add(target);
          }

          continue;
        }

        const badge = target?.closest(".badge, [data-loqum-status]");

        if (badge) {
          targets.add(badge);
        }

        for (const node of record.addedNodes || []) {
          if (node instanceof HTMLElement) {
            targets.add(node);
          }
        }
      }

      for (const target of targets) {
        if (target.isConnected) {
          decorateStatuses(target);
        }
      }
    });

    observer.observe(root, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["class"],
    });
  };

  // ───────── URL helpers ─────────

  const normalizePath = (value) => {
    return value.replace(/\/+$/, "") || "/";
  };

  const localUrl = (value) => {
    try {
      const url = new URL(value, window.location.origin);

      if (url.origin !== window.location.origin || !["http:", "https:"].includes(url.protocol)) {
        return null;
      }

      return url;
    } catch {
      return null;
    }
  };

  const queryMatches = (candidate, current) => {
    for (const [name, value] of candidate.searchParams) {
      if (!current.searchParams.getAll(name).includes(value)) {
        return false;
      }
    }

    return true;
  };

  const canonicalQuery = (url, ignored = []) => {
    const params = new URLSearchParams(url.search);

    for (const name of ignored) {
      params.delete(name);
    }

    params.sort();

    return params.toString();
  };

  // ───────── Sidebar navigation ─────────

  const initializeSidebar = () => {
    const rail = document.querySelector(".loqum-sidebar-rail");

    if (!rail) {
      return;
    }

    const current = new URL(window.location.href);
    const currentPath = normalizePath(current.pathname);

    const links = [...rail.querySelectorAll("a.loqum-sidebar-link, a.menu-link")];

    const candidates = [];

    for (const link of links) {
      const url = localUrl(link.getAttribute("href"));

      if (!url) {
        continue;
      }

      const candidatePath = normalizePath(url.pathname);

      const exact = currentPath === candidatePath;

      const prefix = candidatePath !== "/" && currentPath.startsWith(candidatePath + "/");

      const isHome = link.getAttribute("title") === "Home";

      if (!exact && (!prefix || isHome)) {
        continue;
      }

      if (url.searchParams.has("open") && !queryMatches(url, current)) {
        continue;
      }

      const matchingQuery = queryMatches(url, current);

      const queryCount = [...url.searchParams.keys()].length;

      const score =
        candidatePath.length * 100 +
        (exact ? 20 : 0) +
        (matchingQuery ? 10 : 0) +
        (matchingQuery ? queryCount : 0) -
        (!matchingQuery ? 5 : 0);

      candidates.push({
        link,
        exact,
        matchingQuery,
        score,
      });
    }

    candidates.sort((a, b) => b.score - a.score);

    const active = candidates[0];

    if (active) {
      rail.querySelectorAll(".loqum-sidebar-link, a.menu-link").forEach((element) => {
        element.classList.remove("active", "bg-light-primary", "text-primary");

        element.removeAttribute("aria-current");
      });

      active.link.classList.add("active");

      if (active.exact && active.matchingQuery) {
        active.link.setAttribute("aria-current", "page");
      } else {
        active.link.setAttribute("aria-current", "location");
      }

      const menu = active.link.closest(".loqum-sidebar-menu-item");

      const indicator = menu ? menu.querySelector(".loqum-sidebar-link") : active.link;

      indicator?.classList.add("active", "bg-light-primary", "text-primary");
    }

    rail.querySelectorAll("a.loqum-sidebar-link").forEach((link) => {
      if (!link.hasAttribute("aria-label") && link.getAttribute("title")) {
        link.setAttribute("aria-label", link.getAttribute("title"));
      }
    });

    rail.querySelectorAll("span.menu-link.loqum-sidebar-link").forEach((trigger) => {
      trigger.setAttribute("role", "button");

      trigger.tabIndex = 0;

      trigger.addEventListener("keydown", (event) => {
        if (event.key !== "Enter" && event.key !== " ") {
          return;
        }

        event.preventDefault();

        trigger.click();
      });
    });
  };

  // ───────── Filter helpers ─────────

  const getFilterLabel = (name) => {
    const names = {
      status: "Status",
      accountStatus: "Account status",
      verificationStatus: "Verification status",
      recruitmentStatus: "Recruitment status",
      publicationStatus: "Publication status",
      responseStatus: "Response status",
      applicationStatus: "Application status",
      approvalStatus: "Approval status",
      branch: "Branch",
      branchId: "Branch",
      employmentType: "Employment type",
      workplaceType: "Workplace type",
      professionalType: "Profession",
      state: "State",
      lga: "Local government area",
      sortBy: "Sort by",
      type: "Type",
    };

    return names[name] || null;
  };

  const convertFilterGroup = (parent) => {
    if (!parent || parent.dataset.loqumFilterConverted === "true") {
      return;
    }

    const children = [...parent.children];

    if (
      children.length < 2 ||
      !children.every((element) => element.matches("a[data-loqum-filter-link]"))
    ) {
      return;
    }

    const current = new URL(window.location.href);

    const items = children.map((link) => ({
      link,
      url: localUrl(link.getAttribute("href")),
      label: link.textContent.trim(),
    }));

    if (
      items.some(
        (item) =>
          !item.url ||
          !item.label ||
          item.url.hash ||
          item.link.hasAttribute("target") ||
          item.link.hasAttribute("download") ||
          item.link.hasAttribute("onclick") ||
          item.link.getAttribute("role") === "tab" ||
          item.link.hasAttribute("data-bs-toggle") ||
          item.url.pathname !== items[0].url.pathname ||
          normalizePath(item.url.pathname) !== normalizePath(current.pathname)
      )
    ) {
      return;
    }

    const queryKeys = new Set(items.flatMap((item) => [...item.url.searchParams.keys()]));

    queryKeys.delete("page");

    const varyingKeys = [...queryKeys].filter(
      (key) =>
        new Set(items.map((item) => JSON.stringify(item.url.searchParams.getAll(key)))).size > 1
    );

    if (varyingKeys.length !== 1) {
      return;
    }

    const key = varyingKeys[0];

    const label = getFilterLabel(key);

    if (!label) {
      return;
    }

    const ignored = ["page", key];

    const baseQuery = canonicalQuery(items[0].url, ignored);

    if (items.some((item) => canonicalQuery(item.url, ignored) !== baseQuery)) {
      return;
    }

    let selectedIndex = items.findIndex(
      (item) => canonicalQuery(item.url, ["page"]) === canonicalQuery(current, ["page"])
    );

    if (selectedIndex < 0) {
      const activeItems = items
        .map((item, index) => ({
          item,
          index,
        }))
        .filter(
          ({ item }) =>
            item.link.classList.contains("active") ||
            item.link.getAttribute("aria-current") === "page" ||
            item.link.getAttribute("aria-current") === "true"
        );

      if (activeItems.length !== 1) {
        return;
      }

      selectedIndex = activeItems[0].index;
    }

    const select = document.createElement("select");

    select.className = "form-select form-select-solid loqum-filter-select";

    select.setAttribute("aria-label", parent.getAttribute("aria-label") || label);

    if (parent.dataset.loqumCompactFilter === "true") {
      select.style.width = "100%";
    }

    select.dataset.loqumGeneratedFilter = "true";

    items.forEach((item, index) => {
      const option = document.createElement("option");

      option.value = String(index);
      option.textContent = item.label;
      option.selected = index === selectedIndex;

      select.appendChild(option);
    });

    const navigateToFilter = () => {
      const index = Number(select.value);

      if (!Number.isInteger(index) || !items[index]) {
        return;
      }

      const destination = items[index].url;

      window.location.assign(destination.pathname + destination.search);
    };

    parent.appendChild(select);

    for (const item of items) {
      item.link.dataset.loqumFilterHidden = "true";
    }

    parent.dataset.loqumFilterConverted = "true";

    const $ = window.jQuery;

    if ($ && $.fn && typeof $.fn.select2 === "function") {
      const $select = $(select);

      if (!$select.data("select2")) {
        $select.select2({
          width: "resolve",
          minimumResultsForSearch: Infinity,
        });
      }

      $select
        .off("change.loqumGeneratedFilter")
        .on("change.loqumGeneratedFilter", navigateToFilter);
    } else {
      select.addEventListener("change", navigateToFilter);
    }
  };

  const initializeFilters = () => {
    const groups = new Set();

    document.querySelectorAll("[data-loqum-filter-link]").forEach((link) => {
      if (link.parentElement) {
        groups.add(link.parentElement);
      }
    });

    groups.forEach(convertFilterGroup);
  };

  // ───────── Administrator list filters ─────────

  const initializeAdminListFilters = () => {
    const $ = window.jQuery;

    document.querySelectorAll("[data-admin-list-filters]").forEach((form) => {
      if (form.dataset.adminFiltersReady === "true") {
        return;
      }

      form.dataset.adminFiltersReady = "true";

      if (!$ || typeof $.fn.select2 !== "function") {
        return;
      }

      form.querySelectorAll('select[data-control="select2"]').forEach((select) => {
        if (!$(select).data("select2")) {
          $(select).select2({
            width: "100%",
            minimumResultsForSearch: Infinity,
          });
        }
      });

      const controls = {};

      form.querySelectorAll("[data-admin-filter-lookup]").forEach((input) => {
        const kind = input.dataset.adminFilterLookup;

        const initialValue = input.value;

        const select = document.createElement("select");

        select.name = input.name;
        select.id = input.id;
        select.className = "form-select form-select-solid";

        select.add(new Option("", ""));

        if (initialValue) {
          select.add(new Option(initialValue, initialValue, true, true));
        }

        input.replaceWith(select);

        const $select = $(select);

        try {
          $select.select2({
            width: "100%",
            placeholder: kind === "employer" ? "All employers" : "All branches",
            allowClear: true,
            minimumInputLength: kind === "employer" ? 2 : 0,

            ajax: {
              url: "/admin/filter-options",
              dataType: "json",
              delay: 300,

              data: function (params) {
                return {
                  kind,
                  q: params.term || "",
                  page: params.page || 1,
                  employer: kind === "branch" ? controls.employer?.val() || "" : "",
                };
              },

              processResults: function (response) {
                return response;
              },
            },
          });
        } catch (error) {
          select.replaceWith(input);

          return;
        }

        controls[kind] = $select;

        if (initialValue) {
          $.getJSON("/admin/filter-options", {
            kind,
            id: initialValue,
            employer: kind === "branch" ? controls.employer?.val() || "" : "",
          }).done(function (response) {
            if ($select.val() !== initialValue || !response.results?.[0]) {
              return;
            }

            const record = response.results[0];

            if (record.id !== initialValue) {
              return;
            }

            for (const option of select.options) {
              if (option.value === initialValue) {
                option.textContent = record.text;
              }
            }

            $select.trigger("change.select2");
          });
        }
      });

      if (controls.employer && controls.branch) {
        controls.employer.on("change.loqumAdminFilters", function () {
          controls.branch.empty().append(new Option("", "")).val(null).trigger("change.select2");
        });
      }
    });

    document.querySelectorAll("[data-admin-page-size-form]").forEach((form) => {
      const select = form.querySelector('select[name="pageSize"]');

      if (!select || form.dataset.pageSizeReady) {
        return;
      }

      form.dataset.pageSizeReady = "true";

      const submit = () => form.requestSubmit();

      if ($ && typeof $.fn.select2 === "function") {
        if (!$(select).data("select2")) {
          $(select).select2({
            width: "125px",
            minimumResultsForSearch: Infinity,
          });
        }

        $(select).on("change.loqumPageSize", submit);
      } else {
        select.addEventListener("change", submit);
      }
    });
  };

  // ───────── Initialization ─────────

  const initialize = () => {
    const root = document.getElementById("kt_app_content") || document.getElementById("main");

    decorateStatuses(root);
    observeStatusUpdates(root);
    initializeSidebar();
    initializeFilters();
    initializeAdminListFilters();
  };

  return {
    init: function () {
      initialize();
    },
  };
})();

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", SharedFrontend.init, { once: true });
} else {
  SharedFrontend.init();
}
