(function initializeTheme() {
  const element = document.documentElement;

  let theme = element.getAttribute("data-bs-theme-mode");

  if (!theme) {
    try {
      theme = window.localStorage.getItem("data-bs-theme");
    } catch {
      theme = null;
    }
  }

  if (theme === "system") {
    theme =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-color-scheme: dark)").matches
        ? "dark"
        : "light";
  }

  if (theme !== "light" && theme !== "dark") {
    theme = "light";
  }

  element.setAttribute("data-bs-theme", theme);
})();
