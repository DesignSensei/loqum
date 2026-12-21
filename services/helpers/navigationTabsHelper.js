// services/helpers/navigationTabsHelper.js

"use strict";

/* ─────────────────────────────── NAVIGATION PREPARATION ─────────────────────────────── */

function prepare({ mode, label, tabs }) {
  return {
    mode,
    label,
    isPanel: mode === "panel",

    tabs: tabs.map((tab) => {
      const count = tab.iconPaths;

      const validIcon =
        typeof tab.icon === "string" &&
        /^ki-[a-z0-9-]+$/.test(tab.icon) &&
        Number.isInteger(count) &&
        count >= 1 &&
        count <= 12;

      return {
        ...tab,

        active: Boolean(tab.active),

        showCount:
          tab.count !== undefined &&
          tab.count !== null,

        icon: validIcon ? tab.icon : null,

        paths: validIcon
          ? Array.from(
              { length: count },
              (_, index) => index + 1
            )
          : [],
      };
    }),
  };
}

/* ─────────────────────────────── USER DIRECTORY ─────────────────────────────── */

function directory(tabs, byRole = false) {
  const icons = {
    employer: {
      icon: "ki-briefcase",
      iconPaths: 3,
    },

    professional: {
      icon: "ki-people",
      iconPaths: 5,
    },

    admin: {
      icon: "ki-shield-tick",
      iconPaths: 4,
    },
  };

  const roles = {
    employers: "employer",
    professionals: "professional",
    administrators: "admin",
  };

  return prepare({
    mode: "page",

    label: "User directory sections",

    tabs: tabs.map((tab) => {
      const role = byRole
        ? tab.role
        : roles[String(tab.label).trim().toLowerCase()];

      return {
        label: tab.label,
        url: tab.url,
        active: tab.active,
        ...icons[role],
      };
    }),
  });
}

/* ─────────────────────────────── USER DETAILS ─────────────────────────────── */

function userDetails(tabs) {
  const icons = {
    overview: {
      icon: "ki-chart-simple",
      iconPaths: 4,
    },

    verification: {
      icon: "ki-verify",
      iconPaths: 2,
    },
  };

  return prepare({
    mode: "panel",

    label: "User details sections",

    tabs: tabs.map((tab) => ({
      id: "adminUserTab-" + tab.key,
      target: "adminUserPanel-" + tab.key,

      label: tab.label,

      ...icons[tab.key],

      active: tab.active,

      requiresAttention: Boolean(tab.requiresAttention),
    })),
  });
}

/* ─────────────────────────────── PROFESSIONAL SHIFTS ─────────────────────────────── */

function myShifts(tabs) {
  const icons = {
    pending: "ki-time",
    confirmed: "ki-calendar-8",
    completed: "ki-check-circle",
  };

  return prepare({
    mode: "page",

    label: "My Shifts categories",

    tabs: tabs.map((tab) => ({
      label: tab.label,
      url: tab.url,

      count: tab.count,
      active: tab.isActive,

      icon: icons[tab.value],
      iconPaths: 2,
    })),
  });
}

/* ─────────────────────────────── FINANCIAL OBLIGATIONS ─────────────────────────────── */

function obligations() {
  return prepare({
    mode: "panel",

    label: "Financial obligation sections",

    tabs: [
      {
        target: "overview",
        label: "Overview",
        icon: "ki-chart-simple",
        iconPaths: 4,
        active: true,
      },

      {
        target: "executions",
        label: "Execution History",
        icon: "ki-arrows-circle",
        iconPaths: 2,
        active: false,
      },

      {
        target: "evidence",
        label: "Provider Evidence",
        icon: "ki-file-down",
        iconPaths: 2,
        active: false,
      },

      {
        target: "timeline",
        label: "Recorded Timeline",
        icon: "ki-time",
        iconPaths: 2,
        active: false,
      },

      {
        target: "actions",
        label: "Administrative Actions",
        icon: "ki-user-tick",
        iconPaths: 3,
        active: false,
      },
    ],
  });
}

/* ─────────────────────────────── EXPORTS ─────────────────────────────── */

module.exports = {
  prepare,
  directory,
  userDetails,
  myShifts,
  obligations,
};
