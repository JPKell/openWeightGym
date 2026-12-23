// Site palettes and account-scoped browser preferences. Run in the head, before paint.
(() => {
  "use strict";
  // The suite's 16 themes (@jpkell/tokens, galaxy-standards packages/tokens/dist/tokens.json), each theme's own
  // highlight (owner's decision 2026-12-22). Per mode: bg, surface, subtle, text, muted, border, accent,
  // button, accent-bg. Buttons carry white text, so both modes use the light highlight for them (5.3:1 or more).
  const palettes = [
    {id: "hearth", name: "Hearth", note: "Warm neutrals and amber", light: ["#fef5ea", "#fffbf6", "#f7efe3", "#241e16", "#746c62", "#e7ded3", "#9a5b00", "#864e00", "#ffe6d0"], dark: ["#18130c", "#1e1811", "#120d07", "#f2eae0", "#8e867d", "#332d25", "#d17d00", "#9a5b00", "#3f2404"]},
    {id: "ember", name: "Ember", note: "Terracotta on warm neutrals", light: ["#fff4f0", "#fffbf9", "#fdece5", "#281c17", "#786a64", "#ecdcd5", "#b2471c", "#a13704", "#ffe5dc"], dark: ["#1b110d", "#211713", "#150c08", "#f6e8e1", "#92857f", "#362b26", "#e07148", "#b2471c", "#442013"]},
    {id: "sandstone", name: "Sandstone", note: "Sand and soft clay", light: ["#fff6e6", "#fffbf5", "#f9efde", "#261e11", "#756c5d", "#e9dece", "#a75217", "#964400", "#ffe5d8"], dark: ["#191308", "#1f180d", "#130d04", "#f3eadb", "#8f8679", "#342d21", "#d47b46", "#a75217", "#402312"]},
    {id: "moss", name: "Moss", note: "Olive neutrals and green", light: ["#f6f9ea", "#fbfeef", "#eff2e3", "#1f2016", "#6d6f62", "#dfe1d3", "#477629", "#396718", "#dff2d6"], dark: ["#13150b", "#191a11", "#0e0f07", "#eaeddf", "#87897d", "#2d2f25", "#70a153", "#477629", "#213118"]},
    {id: "sage", name: "Sage", note: "Evergreen and sage", light: ["#f1f9f3", "#f6fef8", "#ebf3ec", "#1b211c", "#696f6a", "#dae2db", "#377750", "#286843", "#dcf2e2"], dark: ["#101511", "#161b17", "#0b100c", "#e6ede7", "#838a84", "#2a2f2b", "#61a178", "#377750", "#1c3123"]},
    {id: "tide", name: "Tide", note: "Teal on cool green", light: ["#ecfafa", "#f2ffff", "#e5f3f3", "#172221", "#647070", "#d5e3e3", "#007773", "#006763", "#cff4f1"], dark: ["#0d1616", "#121b1b", "#071010", "#e1eeee", "#7f8a8a", "#263030", "#10a49e", "#007773", "#093230"]},
    {id: "harbour", name: "Harbour", note: "Clear blue on cool neutrals", light: ["#eff8ff", "#f9fcff", "#e8f2f9", "#192026", "#666f75", "#d7e1e9", "#2f6bb3", "#205ca3", "#dfedff"], dark: ["#0e1519", "#141a1f", "#090f14", "#e3edf3", "#81898f", "#282f34", "#5894e0", "#2f6bb3", "#192c45"]},
    {id: "dusk", name: "Dusk", note: "Periwinkle on violet neutrals", light: ["#f5f6ff", "#fbfbff", "#edeffc", "#1d1e28", "#6b6c78", "#dddfec", "#675eba", "#594faa", "#e8e9ff"], dark: ["#12131b", "#181921", "#0d0e15", "#e9eaf6", "#858792", "#2c2d36", "#8c85e5", "#675eba", "#292746"]},
    {id: "heather", name: "Heather", note: "Plum and heather", light: ["#fcf3ff", "#fefaff", "#f6ecf8", "#231d25", "#726a74", "#e5dce7", "#964e91", "#863f81", "#fee1fa"], dark: ["#171118", "#1d171e", "#110c13", "#f0e8f2", "#8c858e", "#322b33", "#c176bb", "#964e91", "#3a2138"]},
    {id: "rosewood", name: "Rosewood", note: "Berry and rosewood", light: ["#fff4f5", "#fffafb", "#fdebed", "#281b1d", "#78696a", "#eddbdc", "#ae4564", "#9e3656", "#ffe3e8"], dark: ["#1b1012", "#211617", "#150b0d", "#f7e7e8", "#928385", "#362a2c", "#db6d8a", "#ae4564", "#421e28"]},
    {id: "galaxy", name: "Galaxy", note: "Deep blue and violet", light: ["#f4f6ff", "#fbfcff", "#ecefff", "#1b1e2e", "#686c7f", "#d9dff4", "#00729f", "#00628a", "#d6efff"], dark: ["#060814", "#0b0d1a", "#03040f", "#e5eafe", "#818597", "#1e212f", "#2591c4", "#00729f", "#022233"]},
    {id: "paper", name: "Paper", note: "Quiet warm paper", light: ["#faf6ef", "#fffbf4", "#f3f0e9", "#0f0d08", "#706d67", "#e3dfd8", "#8e603a", "#7e522c", "#fae7d9"], dark: ["#16140f", "#1b1915", "#100e0a", "#f8f5ee", "#8a8782", "#302e29", "#b88861", "#8e603a", "#37281b"]},
    {id: "graphite", name: "Graphite", note: "Grey with amber", light: ["#f7f7f7", "#fcfcfc", "#f0f0f0", "#1f1f1f", "#6d6d6d", "#dfdfdf", "#955e00", "#825100", "#ffe7cc"], dark: ["#141414", "#191919", "#0e0e0e", "#ebebeb", "#878787", "#2e2e2e", "#cb8100", "#955e00", "#3e2503"]},
    {id: "slate", name: "Slate", note: "Grey with teal", light: ["#f1f8ff", "#f9fcff", "#eaf1f8", "#1b2025", "#686e74", "#dae0e7", "#007773", "#006763", "#cff4f1"], dark: ["#101419", "#161a1e", "#0b0f13", "#e6ecf2", "#83888e", "#2a2e33", "#10a49e", "#007773", "#093230"]},
    {id: "ash", name: "Ash", note: "Pale grey and blue", light: ["#faf6f3", "#fffbf8", "#f3efec", "#211f1c", "#706c6a", "#e3dfdc", "#b54436", "#a43427", "#ffe4df"], dark: ["#161311", "#1b1917", "#100e0c", "#eeeae8", "#8a8784", "#302d2b", "#e26d5c", "#b54436", "#451f19"]},
    {id: "steel", name: "Steel", note: "Cool grey with violet", light: ["#f3f8fa", "#f8fdff", "#ecf1f3", "#1c2022", "#6a6e70", "#dce0e3", "#7459b5", "#664aa4", "#ece7ff"], dark: ["#111416", "#171a1b", "#0c0f10", "#e8ecee", "#84888a", "#2b2e30", "#9c82e2", "#7459b5", "#2d2544"]},
  ];
  const order = palettes.map(theme => theme.id);
  // The console's 17 palettes before phase 11, mapped to the nearest suite theme (docs/migration/phase11-palette-mapping.md).
  // Some old ids (sage, slate, graphite) name a different suite theme, so they are mapped only from the old storage keys.
  const legacy = {sunflower: "hearth", clay: "ember", coffee: "paper", sage: "moss", forest: "sage", lagoon: "tide",
    ocean: "galaxy", snow: "harbour", slate: "harbour", indigo: "dusk", orchid: "heather", rose: "rosewood",
    graphite: "steel", "carbon-cyan": "slate", "carbon-green": "moss", "carbon-amber": "graphite", "carbon-violet": "steel"};
  const root = document.documentElement;
  const device = matchMedia("(prefers-color-scheme: dark)");
  const identity = root.dataset.themeUser || "";
  const key = identity ? `weightroom-theme-v2:${encodeURIComponent(identity)}` : null;
  // Choices saved before the suite themes, under the console's palette ids.
  const oldKeys = identity ? [`weightroom-theme-v1:${encodeURIComponent(identity)}`, `frontdesk-theme-v1:${encodeURIComponent(identity)}`] : [];
  let provided = {};
  try { provided = JSON.parse(root.dataset.themeDefaults || '{}'); } catch {}
  const defaults = {
    palette: palettes.some(theme => theme.id === provided.palette) ? provided.palette : 'harbour',
    mode: ['system', 'light', 'dark'].includes(provided.mode) ? provided.mode : 'system',
  };
  const properties = ["bg", "surface", "subtle", "text", "muted", "border", "accent", "button", "accent-bg"];
  /** Normalize stored palette and appearance choices against supported values. */
  function valid(value) {
    const theme = palettes.find(theme => theme.id === value?.palette) || palettes.find(theme => theme.id === defaults.palette);
    return {palette: theme.id,
      mode: ["system", "light", "dark"].includes(value?.mode) ? value.mode : defaults.mode};
  }
  /** Read this account's saved theme choices from browser storage, moving an old palette choice to its suite theme once. */
  function read() {
    try {
      if (!key) return {...defaults};
      const now = localStorage.getItem(key);
      if (now !== null) return valid(JSON.parse(now));
      const before = oldKeys.map(name => localStorage.getItem(name)).find(value => value !== null);
      if (before === undefined) return {...defaults};
      const old = JSON.parse(before) || {};
      const moved = valid({...old, palette: legacy[old.palette]});
      localStorage.setItem(key, JSON.stringify(moved));
      oldKeys.forEach(name => localStorage.removeItem(name));
      return moved;
    }
    catch { return {...defaults}; }
  }
  let saved = read(), current = {...saved};
  /** Resolve system appearance to the currently effective light or dark mode. */
  function mode() { return current.mode === "system" ? (device.matches ? "dark" : "light") : current.mode; }
  /** Read the selected palette's colors for the effective appearance. */
  function colors(theme) { return theme[mode()]; }
  /** Apply the selected palette and appearance to the document. */
  function apply() {
    current = valid(current);
    const theme = palettes.find(theme => theme.id === current.palette);
    root.dataset.bsTheme = mode();
    root.dataset.siteTheme = theme.id;
    root.style.colorScheme = mode();
    colors(theme).forEach((color, index) => {
      root.style.setProperty(`--theme-${properties[index]}`, color);
      root.style.setProperty(`--theme-${properties[index]}-rgb`, color.slice(1).match(/../g).map(hex => parseInt(hex, 16)).join(", "));
    });
    const button = mode() === "dark" ? theme.light[7] : theme.light[6];
    root.style.setProperty("--theme-button-hover", button);
    render();
    document.dispatchEvent(new CustomEvent("weightroom:theme", {detail: {palette: theme.id, mode: mode()}}));
  }
  /** Display a plain-text theme preference status message. */
  function notice(text) {
    const status = document.getElementById("theme-status");
    if (status) status.textContent = text;
  }
  /** Render supported palette choices and their previews. */
  function render() {
    const form = document.querySelector("[data-theme-form]");
    if (!form) return;
    form.hidden = false;
    const options = form.querySelector("[data-theme-options]");
    if (!options.children.length) {
      for (const id of order) {
        const theme = palettes.find(theme => theme.id === id);
        const label = document.createElement("label");
        label.className = "theme-option";
        label.dataset.palette = theme.id;
        label.innerHTML = `<input type="radio" name="palette" value="${theme.id}" aria-label="${theme.name}"><span class="theme-name">${theme.name}</span><span class="theme-preview" aria-hidden="true"><span class="theme-preview-top"><span></span><span></span><span></span></span><span class="theme-preview-body"><span class="theme-preview-rail"></span><span class="theme-preview-card"><span class="theme-preview-title">Aa</span><span class="theme-preview-lines"></span><span class="theme-preview-button"></span></span></span></span><span class="theme-note">${theme.note}</span>`;
        options.append(label);
      }
    }
    for (const theme of palettes) {
      const label = options.querySelector(`[data-palette="${theme.id}"]`);
      colors(theme).forEach((color, index) => label.style.setProperty(`--preview-${properties[index]}`, color));
      label.querySelector("input").checked = theme.id === current.palette;
    }
    const modeChoice = form.querySelector("[name=mode]");
    modeChoice.value = current.mode;
  }
  /** Persist the selected account-specific browser theme preferences. */
  function save() {
    try {
      if (!key) throw new Error("Sign in to save a theme.");
      localStorage.setItem(key, JSON.stringify(current));
      saved = {...current};
      notice("Theme saved for your account in this browser.");
    } catch { notice("Theme applied for this page. Your browser could not save the preference."); }
  }
  document.addEventListener("change", event => {
    if (!event.target.closest("[data-theme-form]")) return;
    if (event.target.name === "palette") current.palette = valid({palette: event.target.value}).palette;
    if (event.target.name === "mode") current.mode = valid({mode: event.target.value}).mode;
    apply();
    notice("Previewing your selection. Save theme to keep it.");
  });
  document.addEventListener("submit", event => {
    if (!event.target.matches("[data-theme-form]")) return;
    event.preventDefault();
    save();
  });
  document.addEventListener("click", event => {
    if (event.target.closest("[data-theme-cancel]")) {
      current = {...saved}; apply(); notice("Preview reset to your saved theme.");
    }
    if (event.target.closest("[data-theme-default]")) {
      let kept = true;
      try { if (key) localStorage.removeItem(key); oldKeys.forEach(name => localStorage.removeItem(name)); } catch { kept = false; }
      saved = {...defaults}; current = {...defaults}; apply();
      notice(kept ? "Using the site default theme." : "Default theme applied for this page. Your browser could not save the preference.");
    }
  });
  device.addEventListener("change", () => { if (current.mode === "system") apply(); });
  window.addEventListener("storage", event => { if (key && event.key === key) { saved = read(); current = {...saved}; apply(); } });
  document.addEventListener("DOMContentLoaded", render);
  document.addEventListener("htmx:load", render);
  window.SuiteTheme = {preference: () => ({...saved})};
  apply();
})();
