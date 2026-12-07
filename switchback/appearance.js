(() => {
  "use strict";

  const storageKey = "switchback.color-mode";
  const root = document.documentElement;
  const device = window.matchMedia("(prefers-color-scheme: dark)");
  const normalize = value => value === "light" || value === "dark" ? value : "auto";
  let preference = "auto";

  function apply(value) {
    preference = normalize(value);
    const mode = preference === "auto" ? (device.matches ? "dark" : "light") : preference;
    root.dataset.colorMode = mode;
    document.querySelector('meta[name="theme-color"]').content = mode === "dark" ? "#0b1620" : "#f8f9fa";
  }

  try {
    apply(localStorage.getItem(storageKey));
  } catch {
    apply("auto");
  }

  window.RideAppearance = {
    get preference() { return preference; },
    save(value) {
      apply(value);
      try {
        localStorage.setItem(storageKey, preference);
        return true;
      } catch {
        return false;
      }
    }
  };
  device.addEventListener("change", () => {
    if (preference === "auto") apply(preference);
  });
  window.addEventListener("storage", event => {
    if (event.key === storageKey || event.key === null) apply(event.newValue);
  });
})();
