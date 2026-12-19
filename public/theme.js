// Runs before first paint. Storage key = THEME_STORAGE_KEY (src/components/theme).
(function () {
  try {
    var stored = localStorage.getItem("netport-theme");
    var dark = stored === "dark" || ((stored === "system" || !stored) && window.matchMedia("(prefers-color-scheme: dark)").matches);
    if (dark) document.documentElement.classList.add("dark");
    document.documentElement.style.colorScheme = dark ? "dark" : "light";
  } catch (_) {
    /* storage blocked: light theme */
  }
})();
