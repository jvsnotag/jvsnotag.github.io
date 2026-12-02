(() => {
  "use strict";

  const themes = {
    system: "Michigan (system)",
    "michigan-light": "Michigan Light",
    "michigan-dark": "Michigan Dark",
    "michigan-state-light": "Michigan State Light",
    "michigan-state-dark": "Michigan State Dark",
    "windows-xp-light": "Windows XP Light",
    "windows-xp-dark": "Windows XP Dark",
  };
  const storageKey = "switchback.theme";
  const media = window.matchMedia("(prefers-color-scheme: dark)");
  const root = document.documentElement;
  const pickers = [];
  function normalize(value) {
    if (value === "light") return "michigan-state-light";
    if (value === "dark") return "michigan-state-dark";
    if (value === "windows-xp") return "windows-xp-light";
    if (value === "michigan") return "michigan-dark";
    return Object.hasOwn(themes, value) ? value : "system";
  }
  let selected = "system";

  try {
    selected = normalize(localStorage.getItem(storageKey));
  } catch {
    // The picker still works when the browser blocks storage.
  }

  function applyTheme() {
    const palette = selected === "system" ? (media.matches ? "michigan-dark" : "michigan-light") : selected;
    root.dataset.theme = palette;
    root.dataset.colorMode = palette.endsWith("-dark") ? "dark" : "light";
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content",
      palette.startsWith("michigan-state") ? "#18453b" : palette.startsWith("windows-xp") ? "#174596" : "#00274c");
    for (const picker of pickers) {
      picker.summary?.setAttribute("aria-label", "Theme: " + themes[selected] + ". Choose a theme");
      if (picker.summary) picker.preview.dataset.swatch = palette;
      for (const radio of picker.radios) radio.checked = radio.value === selected;
    }
  }

  // Resolve the theme before first paint, including on the sign-in page.
  applyTheme();
  media.addEventListener("change", () => {
    if (selected === "system") applyTheme();
  });
  window.addEventListener("storage", (event) => {
    if (event.key !== storageKey && event.key !== null) return;
    selected = normalize(event.newValue);
    applyTheme();
  });

  function mountPicker(host, index) {
    const inline = host.hasAttribute("data-theme-options");
    const details = document.createElement("details");
    details.className = "appearance";
    const summary = document.createElement("summary");
    const preview = document.createElement("span");
    preview.className = "theme-swatch";
    preview.setAttribute("aria-hidden", "true");
    summary.append(preview, "Theme");
    const panel = document.createElement("fieldset");
    panel.className = inline ? "theme-options theme-options-inline" : "theme-options";
    const legend = document.createElement("legend");
    legend.textContent = "Choose a theme";
    panel.append(legend);

    const radios = [];
    for (const [value, name] of Object.entries(themes)) {
      const label = document.createElement("label");
      const swatch = preview.cloneNode(false);
      swatch.dataset.swatch = value;
      const radio = document.createElement("input");
      radio.type = "radio";
      radio.name = "switchback-theme-" + index;
      radio.value = value;
      radio.addEventListener("change", () => {
        if (!radio.checked) return;
        selected = value;
        applyTheme();
        try {
          localStorage.setItem(storageKey, selected);
        } catch {
          // The in-page preference remains active until the next navigation.
        }
      });
      radios.push(radio);
      label.append(swatch, name, radio);
      panel.append(label);
    }
    if (inline) {
      host.append(panel);
      pickers.push({radios});
      return;
    }
    details.append(summary, panel);
    host.append(details);
    pickers.push({ details, summary, preview, radios });
    details.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && details.open) {
        details.open = false;
        summary.focus();
        event.preventDefault();
      }
    });
    details.addEventListener("focusout", (event) => {
      if (event.relatedTarget && !details.contains(event.relatedTarget)) details.open = false;
    });
  }

  function initialize() {
    document.querySelectorAll("[data-theme-picker]").forEach(mountPicker);
    applyTheme();
    document.addEventListener("pointerdown", (event) => {
      for (const { details } of pickers) {
        if (details?.open && !details.contains(event.target)) details.open = false;
      }
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initialize, { once: true });
  } else {
    initialize();
  }
})();
