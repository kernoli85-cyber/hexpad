/* ============================================================================
 * HexPad v2.1.0 — Native Shell & Core Powerhouse
 * - Custom Themeable Titlebar (frameless window controls + drag region)
 * - CSS-Variable CodeMirror Syntax Highlighting & Full Visual Theme Editor
 * - Interactive Git-Gutter (Added / Modified / Deleted + Hunk Popup & Revert)
 * - Line Bookmarks (Ctrl+F2, F2, Shift+F2, Copy / Extract / Delete)
 * - Quick-Open Fuzzy Palette (Ctrl+P: Open Tabs + Recent + Workspace Files)
 * ============================================================================ */

import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { RangeSetBuilder, StateEffect, StateField } from "@codemirror/state";
import type { Extension } from "@codemirror/state";
import { Decoration, EditorView, GutterMarker, gutter } from "@codemirror/view";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { tags } from "@lezer/highlight";
import {
  BUILTIN_THEMES,
  isSafeColorValue,
  parseAndValidateThemeJson,
  type AllowedThemeVar,
  type HexPadTheme,
} from "./v15";
import { t, tf, onLanguageChanged } from "./i18n";
import { choiceDialog, encodeThemeDefault, modeLabel, resolveThemeDefault, themeKey, type ThemeDefaults } from "./v270";

function esc(s: string): string {
  return s.replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
}

/* ---------- 1. Custom Frameless Titlebar ---------- */

export interface TitlebarOpts {
  onRequestClose: () => void | Promise<void>;
}

export interface TitlebarCtl {
  updateDocTitle(name: string, dirty: boolean): void;
}

const MAX_ICON_SVG = '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.2"><rect x="2" y="2" width="8" height="8" rx="1"/></svg>';
const RESTORE_ICON_SVG = '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.2"><rect x="1.8" y="3.5" width="6.7" height="6.7" rx="0.8"/><path d="M3.8 3.5V2.2a.7.7 0 0 1 .7-.7h5.3a.7.7 0 0 1 .7.7v5.3a.7.7 0 0 1-.7.7H8.5"/></svg>';

export function initCustomTitlebar(opts: TitlebarOpts): TitlebarCtl {
  const minBtn = document.getElementById("win-min") as HTMLButtonElement | null;
  const maxBtn = document.getElementById("win-max") as HTMLButtonElement | null;
  const closeBtn = document.getElementById("win-close") as HTMLButtonElement | null;
  const dragEl = document.getElementById("titlebar-drag") as HTMLElement | null;
  const docEl = document.getElementById("titlebar-doc") as HTMLElement | null;

  let maximized = false;
  const syncMaxIcon = (isMax: boolean) => {
    maximized = isMax;
    if (maxBtn) {
      maxBtn.innerHTML = isMax ? RESTORE_ICON_SVG : MAX_ICON_SVG;
      maxBtn.title = isMax ? t("Restore") : t("Maximize");
      maxBtn.setAttribute("aria-label", maxBtn.title);
    }
  };

  const getWinSafe = () => {
    try {
      return getCurrentWindow();
    } catch {
      return null;
    }
  };

  const refreshMaxState = async () => {
    const w = getWinSafe();
    if (!w || typeof w.isMaximized !== "function") return;
    try {
      const m = await w.isMaximized();
      syncMaxIcon(!!m);
    } catch { /* browser/mock mode */ }
  };

  minBtn?.addEventListener("click", async () => {
    const w = getWinSafe();
    try { await w?.minimize(); } catch { /* noop in mock */ }
  });

  const toggleMax = async () => {
    const w = getWinSafe();
    if (!w || typeof w.toggleMaximize !== "function") {
      syncMaxIcon(!maximized);
      return;
    }
    try {
      await w.toggleMaximize();
      await refreshMaxState();
    } catch {
      syncMaxIcon(!maximized);
    }
  };

  maxBtn?.addEventListener("click", () => { void toggleMax(); });
  dragEl?.addEventListener("dblclick", e => {
    if ((e.target as HTMLElement).closest("button")) return;
    void toggleMax();
  });

  closeBtn?.addEventListener("click", () => {
    void opts.onRequestClose();
  });

  syncMaxIcon(false);
  void refreshMaxState();
  try {
    const w = getWinSafe();
    if (w && typeof w.onResized === "function") {
      void w.onResized(() => { void refreshMaxState(); });
    }
  } catch { /* browser/mock */ }

  return {
    updateDocTitle(name: string, dirty: boolean) {
      if (docEl) {
        docEl.textContent = name ? `${dirty ? "● " : ""}${name}` : "";
        docEl.classList.toggle("is-dirty", dirty);
      }
    },
  };
}

/* ---------- 2. CSS-Variable Syntax Highlighting & Full Visual Theme Editor ---------- */

export const cssVarHighlightStyle = HighlightStyle.define([
  { tag: [tags.comment, tags.lineComment, tags.blockComment, tags.docComment], color: "var(--syn-comment)", fontStyle: "italic" },
  { tag: [tags.keyword, tags.controlKeyword, tags.moduleKeyword, tags.definitionKeyword, tags.modifier], color: "var(--syn-keyword)" },
  { tag: [tags.string, tags.special(tags.string), tags.character, tags.regexp], color: "var(--syn-string)" },
  { tag: [tags.number, tags.integer, tags.float, tags.bool, tags.atom, tags.null], color: "var(--syn-number)" },
  { tag: [tags.function(tags.variableName), tags.function(tags.propertyName), tags.definition(tags.variableName)], color: "var(--syn-function)" },
  { tag: [tags.typeName, tags.className, tags.namespace, tags.macroName], color: "var(--syn-type)" },
  { tag: [tags.propertyName, tags.attributeName, tags.labelName], color: "var(--syn-property)" },
  { tag: [tags.tagName, tags.angleBracket], color: "var(--syn-tag)" },
  { tag: [tags.heading, tags.heading1, tags.heading2, tags.heading3, tags.heading4], color: "var(--syn-heading)", fontWeight: "700" },
  { tag: [tags.operator, tags.compareOperator, tags.logicOperator, tags.arithmeticOperator, tags.punctuation], color: "var(--syn-operator)" },
]);

export const cssVarEditorTheme: Extension = EditorView.theme({
  "&": { backgroundColor: "var(--editor-bg)", color: "var(--text)" },
  ".cm-content": { caretColor: "var(--cursor, var(--accent))" },
  ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--cursor, var(--accent))" },
  "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-content ::selection": {
    backgroundColor: "var(--selection, color-mix(in srgb, var(--accent) 48%, transparent))",
  },
  ".cm-selectionBackground": {
    backgroundColor: "color-mix(in srgb, var(--selection, var(--accent)) 62%, transparent)",
  },
  ".cm-activeLine": {
    backgroundColor: "color-mix(in srgb, var(--active-line, var(--accent)) 28%, transparent)",
  },
  ".cm-gutters": {
    backgroundColor: "var(--gutter-bg, var(--chrome))",
    color: "var(--gutter-fg, var(--muted))",
    borderRight: "1px solid var(--border)",
  },
  ".cm-activeLineGutter": {
    backgroundColor: "var(--active-line, color-mix(in srgb, var(--accent) 10%, transparent))",
    color: "var(--text)",
  },
});

export function cssVarSyntaxExt(): Extension[] {
  return [cssVarEditorTheme, syntaxHighlighting(cssVarHighlightStyle)];
}

const CUSTOM_THEMES_KEY = "hexpad.customThemes.v210";

export const DEFAULT_DARK_VARS: Record<AllowedThemeVar, string> = {
  "--bg": "#1d1d1d",
  "--panel": "#1f1f1f",
  "--titlebar-bg": "#141619",
  "--chrome": "#272727",
  "--text": "#f2f2f2",
  "--muted": "#9e9e9e",
  "--border": "#3a3a3a",
  "--accent": "#4cc2ff",
  "--editor-bg": "#1e1e1e",
  "--selection": "#264f78",
  "--cursor": "#4cc2ff",
  "--active-line": "#2a2d2e",
  "--gutter-bg": "#232323",
  "--gutter-fg": "#858585",
  "--num": "#e0a050",
  "--num-dark": "#e0a050",
  "--syn-comment": "#6a9955",
  "--syn-keyword": "#c586c0",
  "--syn-string": "#ce9178",
  "--syn-number": "#b5cea8",
  "--syn-function": "#dcdcaa",
  "--syn-type": "#4ec9b0",
  "--syn-property": "#9cdcfe",
  "--syn-tag": "#569cd6",
  "--syn-heading": "#4cc2ff",
  "--syn-operator": "#d4d4d4",
};

export const DEFAULT_LIGHT_VARS: Record<AllowedThemeVar, string> = {
  "--bg": "#f3f3f3",
  "--panel": "#ffffff",
  "--titlebar-bg": "#dfe5ee",
  "--chrome": "#f9f9f9",
  "--text": "#1b1b1b",
  "--muted": "#616161",
  "--border": "#e2e2e2",
  "--accent": "#0067c0",
  "--editor-bg": "#ffffff",
  "--selection": "#add6ff",
  "--cursor": "#0067c0",
  "--active-line": "#f0f5fa",
  "--gutter-bg": "#f5f5f5",
  "--gutter-fg": "#6e7781",
  "--num": "#9a5300",
  "--num-dark": "#9a5300",
  "--syn-comment": "#008000",
  "--syn-keyword": "#af00db",
  "--syn-string": "#a31515",
  "--syn-number": "#098658",
  "--syn-function": "#795e26",
  "--syn-type": "#267f99",
  "--syn-property": "#001080",
  "--syn-tag": "#800000",
  "--syn-heading": "#0067c0",
  "--syn-operator": "#383a42",
};

export function loadSavedCustomThemes(): HexPadTheme[] {
  try {
    const raw = localStorage.getItem(CUSTOM_THEMES_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    const out: HexPadTheme[] = [];
    for (const item of arr) {
      const res = parseAndValidateThemeJson(JSON.stringify(item));
      if (res.ok) out.push(res.theme);
    }
    return out;
  } catch {
    return [];
  }
}

export function saveCustomThemes(themes: HexPadTheme[]): void {
  try {
    localStorage.setItem(CUSTOM_THEMES_KEY, JSON.stringify(themes));
  } catch { /* ignore quota */ }
}

function normalizeHexForPicker(val: string, fallback: string): string {
  const s = (val || "").trim();
  if (/^#[0-9a-fA-F]{6}$/.test(s)) return s;
  if (/^#[0-9a-fA-F]{3}$/.test(s)) {
    return "#" + s[1] + s[1] + s[2] + s[2] + s[3] + s[3];
  }
  return fallback;
}

const THEME_VAR_GROUPS: { title: string; vars: { key: AllowedThemeVar; label: string }[] }[] = [
  {
    title: "UI & Chrome",
    vars: [
      { key: "--bg", label: "Window Background" },
      { key: "--panel", label: "Panel / Modal" },
      { key: "--titlebar-bg", label: "Titlebar Background" },
      { key: "--chrome", label: "Menubar & Chrome" },
      { key: "--text", label: "Primary Text" },
      { key: "--muted", label: "Muted Text" },
      { key: "--border", label: "Borders" },
      { key: "--accent", label: "Accent Color" },
    ],
  },
  {
    title: "Editor & Gutter",
    vars: [
      { key: "--editor-bg", label: "Editor Canvas" },
      { key: "--selection", label: "Selection" },
      { key: "--cursor", label: "Cursor / Caret" },
      { key: "--active-line", label: "Active Line" },
      { key: "--gutter-bg", label: "Gutter Background" },
      { key: "--gutter-fg", label: "Line Numbers" },
    ],
  },
  {
    title: "Syntax Highlighting",
    vars: [
      { key: "--syn-comment", label: "Comments" },
      { key: "--syn-keyword", label: "Keywords" },
      { key: "--syn-string", label: "Strings" },
      { key: "--syn-number", label: "Numbers & Booleans" },
      { key: "--syn-function", label: "Functions" },
      { key: "--syn-type", label: "Types & Classes" },
      { key: "--syn-property", label: "Properties & Keys" },
      { key: "--syn-tag", label: "HTML / XML Tags" },
      { key: "--syn-heading", label: "Headings" },
      { key: "--syn-operator", label: "Operators" },
    ],
  },
];

export interface ThemeEditorCallbacks {
  currentThemeId: string;
  currentCustomJson: string;
  onApplyLive: (themeId: string, customJson: string) => void;
  onCommit: (themeId: string, customJson: string) => void;
  onExportJson?: (json: string, suggestedName: string) => Promise<void> | void;
  onImportJson?: () => Promise<string | null>;
  defaults?: ThemeDefaults;
  onSetDefault?: (mode: "dark" | "light", value: string) => void;
}

export function openThemeEditor(cb: ThemeEditorCallbacks): void {
  let host = document.getElementById("v210-theme-editor-modal") as HTMLDivElement | null;
  if (!host) {
    host = document.createElement("div");
    host.id = "v210-theme-editor-modal";
    host.className = "modal-backdrop";
    document.body.appendChild(host);
  }
  host.classList.remove("hidden");

  let customThemes = loadSavedCustomThemes();
  // Ensure active custom theme (if any) is represented
  if (cb.currentCustomJson) {
    const parsed = parseAndValidateThemeJson(cb.currentCustomJson);
    if (parsed.ok && !customThemes.some(x => x.id === parsed.theme.id)) {
      customThemes.unshift(parsed.theme);
      saveCustomThemes(customThemes);
    }
  }

  const allBuiltins: HexPadTheme[] = [
    { id: "dark", name: "Classic Dark", base: "dark", vars: { ...DEFAULT_DARK_VARS }, accent: DEFAULT_DARK_VARS["--accent"] },
    { id: "light", name: "Classic Light", base: "light", vars: { ...DEFAULT_LIGHT_VARS }, accent: DEFAULT_LIGHT_VARS["--accent"] },
    ...BUILTIN_THEMES.map(bt => ({
      ...bt,
      vars: { ...(bt.base === "dark" ? DEFAULT_DARK_VARS : DEFAULT_LIGHT_VARS), ...bt.vars },
    })),
  ];

  let selectedIsCustom = cb.currentThemeId === "custom" && customThemes.length > 0;
  const curCustom = cb.currentCustomJson ? parseAndValidateThemeJson(cb.currentCustomJson) : null;
  let selectedId = selectedIsCustom ? (curCustom?.ok ? curCustom.theme.id : customThemes[0].id) : (allBuiltins.some(b => b.id === cb.currentThemeId) ? cb.currentThemeId : "dark");

  const getSelectedTheme = (): HexPadTheme => {
    if (selectedIsCustom) {
      return customThemes.find(x => x.id === selectedId) ?? customThemes[0] ?? allBuiltins[0];
    }
    return allBuiltins.find(x => x.id === selectedId) ?? allBuiltins[0];
  };

  let working: HexPadTheme = structuredClone(getSelectedTheme());
  let statusMsg = "";
  const defs: ThemeDefaults = { dark: cb.defaults?.dark ?? "", light: cb.defaults?.light ?? "" };
  const isDefault = (th: HexPadTheme, custom: boolean) => resolveThemeDefault(defs[th.base], th.base).key === themeKey(th, custom);
  const displayName = (th: HexPadTheme, custom: boolean) => custom ? th.name : t(th.name);
  const storeWorking = () => {
    if (!selectedIsCustom) return;
    const idx = customThemes.findIndex(x => x.id === working.id);
    if (idx >= 0) customThemes[idx] = structuredClone(working);
    saveCustomThemes(customThemes);
  };
  const setAsDefault = () => {
    storeWorking();
    const val = encodeThemeDefault(working, selectedIsCustom);
    defs[working.base] = val;
    cb.onSetDefault?.(working.base, val);
  };
  const commitWorking = () => {
    if (selectedIsCustom) {
      storeWorking();
      cb.onCommit("custom", JSON.stringify(working));
    } else {
      cb.onCommit(working.id, cb.currentCustomJson);
    }
  };
  const itemMeta = (th: HexPadTheme, custom: boolean) =>
    `<span class="te-ibase">${isDefault(th, custom) ? `<span class="te-def" title="${esc(tf("{mode} default", { mode: modeLabel(th.base) }))}">★</span> ` : ""}${esc(modeLabel(th.base))}</span>`;

  const pushLivePreview = () => {
    if (selectedIsCustom) {
      const idx = customThemes.findIndex(x => x.id === working.id);
      if (idx >= 0) customThemes[idx] = structuredClone(working);
      saveCustomThemes(customThemes);
      cb.onApplyLive("custom", JSON.stringify(working));
    } else {
      cb.onApplyLive(working.id, cb.currentCustomJson);
    }
  };

  const render = () => {
    const defaults = working.base === "dark" ? DEFAULT_DARK_VARS : DEFAULT_LIGHT_VARS;
    const isEditable = selectedIsCustom;

    host!.innerHTML = `
      <div class="modal te-modal" role="dialog" aria-modal="true" aria-label="${esc(t("Theme Editor"))}">
        <div class="te-head">
          <div>
            <h2>${esc(t("Theme Editor"))}</h2>
            <span class="v200-sub">${esc(t("Customize UI, Editor & Syntax colors with live preview"))}</span>
          </div>
          <button type="button" id="te-close-x" class="qbtn icon" title="${esc(t("Close"))}">✕</button>
        </div>
        <div class="te-body">
          <aside class="te-sidebar">
            <div class="te-sb-actions">
              <button type="button" id="te-new" class="primary">+ ${esc(t("New"))}</button>
              <button type="button" id="te-clone">${esc(t("Clone"))}</button>
            </div>
            <div class="te-sec-lbl">${esc(t("Custom Themes"))}</div>
            <div class="te-list" id="te-custom-list">
              ${customThemes.length ? customThemes.map(th => `
                <button type="button" class="te-item ${selectedIsCustom && selectedId === th.id ? "active" : ""}" data-kind="custom" data-id="${esc(th.id)}">
                  <span class="te-dot" style="background:${esc(th.vars["--accent"] || th.accent || "#4cc2ff")}"></span>
                  <span class="te-iname">${esc(th.name)}</span>
                  ${itemMeta(th, true)}
                </button>
              `).join("") : `<div class="te-empty">${esc(t("No custom themes yet. Click + New or Clone."))}</div>`}
            </div>
            <div class="te-sec-lbl">${esc(t("Built-in Presets"))}</div>
            <div class="te-list" id="te-builtin-list">
              ${allBuiltins.map(th => `
                <button type="button" class="te-item ${!selectedIsCustom && selectedId === th.id ? "active" : ""}" data-kind="builtin" data-id="${esc(th.id)}">
                  <span class="te-dot" style="background:${esc(th.vars["--accent"] || th.accent || "#4cc2ff")}"></span>
                  <span class="te-iname">${esc(t(th.name))}</span>
                  ${itemMeta(th, false)}
                </button>
              `).join("")}
            </div>
          </aside>
          <section class="te-main">
            <div class="te-meta-row">
              <label class="te-name-wrap">
                <span>${esc(t("Name"))}</span>
                <input id="te-name" type="text" value="${esc(displayName(working, isEditable))}" ${isEditable ? "" : "disabled"} />
              </label>
              <label class="te-base-wrap">
                <span>${esc(t("Base"))}</span>
                <select id="te-base" ${isEditable ? "" : "disabled"}>
                  <option value="dark" ${working.base === "dark" ? "selected" : ""}>${esc(t("Dark"))}</option>
                  <option value="light" ${working.base === "light" ? "selected" : ""}>${esc(t("Light"))}</option>
                </select>
              </label>
              ${!isEditable ? `<button type="button" id="te-clone-inline" class="primary">${esc(t("Clone to Edit"))}</button>` : `
                <button type="button" id="te-reset">${esc(t("Reset"))}</button>
                <button type="button" id="te-delete" class="danger-soft">${esc(t("Delete"))}</button>
              `}
            </div>

            <div class="te-preview" style="background:${esc(working.vars["--editor-bg"] || defaults["--editor-bg"])}; color:${esc(working.vars["--text"] || defaults["--text"])}; border-color:${esc(working.vars["--border"] || defaults["--border"])};">
              <div class="te-prev-gutter" style="background:${esc(working.vars["--gutter-bg"] || defaults["--gutter-bg"])}; color:${esc(working.vars["--gutter-fg"] || defaults["--gutter-fg"])}; border-color:${esc(working.vars["--border"] || defaults["--border"])};">1<br>2<br>3<br>4<br>5</div>
              <pre class="te-prev-code"><span style="color:${esc(working.vars["--syn-comment"] || defaults["--syn-comment"])}">// HexPad</span>
<span style="color:${esc(working.vars["--syn-keyword"] || defaults["--syn-keyword"])}">export function</span> <span style="color:${esc(working.vars["--syn-function"] || defaults["--syn-function"])}">greet</span>(user: <span style="color:${esc(working.vars["--syn-type"] || defaults["--syn-type"])}">User</span>) {
  <span style="color:${esc(working.vars["--syn-keyword"] || defaults["--syn-keyword"])}">const</span> count <span style="color:${esc(working.vars["--syn-operator"] || defaults["--syn-operator"])}">=</span> <span style="color:${esc(working.vars["--syn-number"] || defaults["--syn-number"])}">42</span>;
  <span style="color:${esc(working.vars["--syn-keyword"] || defaults["--syn-keyword"])}">return</span> { <span style="color:${esc(working.vars["--syn-property"] || defaults["--syn-property"])}">msg</span>: <span style="color:${esc(working.vars["--syn-string"] || defaults["--syn-string"])}">"Hello HexPad"</span>, count };
}</pre>
            </div>

            <div class="te-groups">
              ${THEME_VAR_GROUPS.map(grp => `
                <div class="te-group">
                  <div class="te-group-title">${esc(t(grp.title))}</div>
                  <div class="te-grid">
                    ${grp.vars.map(v => {
                      const val = working.vars[v.key] || defaults[v.key];
                      const hexVal = normalizeHexForPicker(val, defaults[v.key]);
                      return `
                        <div class="te-var-row">
                          <span class="te-var-lbl" title="${esc(v.key)}">${esc(t(v.label))}</span>
                          <input type="color" class="te-color" data-var="${esc(v.key)}" value="${esc(hexVal)}" ${isEditable ? "" : "disabled"} />
                          <input type="text" class="te-hex" data-var="${esc(v.key)}" value="${esc(val)}" ${isEditable ? "" : "disabled"} spellcheck="false" />
                        </div>
                      `;
                    }).join("")}
                  </div>
                </div>
              `).join("")}
            </div>
            ${statusMsg ? `<div class="te-status">${esc(statusMsg)}</div>` : ""}
          </section>
        </div>
        <div class="modal-actions te-footer">
          <div class="te-foot-left">
            <button type="button" id="te-default" class="primary" title="${esc(tf("Use as {mode} default", { mode: modeLabel(working.base) }))}">${esc(t("Set as Default"))}</button>
            <button type="button" id="te-export">${esc(t("Export JSON…"))}</button>
            <button type="button" id="te-import">${esc(t("Import JSON…"))}</button>
          </div>
          <div class="te-foot-right">
            <button type="button" id="te-cancel">${esc(t("Cancel"))}</button>
            <button type="button" id="te-activate" class="primary">${esc(t("Activate Theme"))}</button>
          </div>
        </div>
      </div>
    `;

    const cloneTheme = (src: HexPadTheme, newName?: string) => {
      const id = "custom-" + Date.now().toString(36);
      const baseDefaults = src.base === "dark" ? DEFAULT_DARK_VARS : DEFAULT_LIGHT_VARS;
      const cloned: HexPadTheme = {
        id,
        name: newName || `${displayName(src, selectedIsCustom)} (${t("Custom")})`,
        base: src.base,
        accent: src.vars["--accent"] || src.accent || baseDefaults["--accent"],
        vars: { ...baseDefaults, ...src.vars },
      };
      customThemes.unshift(cloned);
      saveCustomThemes(customThemes);
      selectedIsCustom = true;
      selectedId = cloned.id;
      working = structuredClone(cloned);
      statusMsg = tf("Created \"{name}\" — edits apply live.", { name: cloned.name });
      pushLivePreview();
      render();
    };

    host!.querySelectorAll<HTMLButtonElement>(".te-item").forEach(btn => {
      btn.addEventListener("click", () => {
        selectedIsCustom = btn.dataset.kind === "custom";
        selectedId = btn.dataset.id || "dark";
        working = structuredClone(getSelectedTheme());
        statusMsg = "";
        pushLivePreview();
        render();
      });
    });

    host!.querySelector("#te-new")?.addEventListener("click", () => {
      cloneTheme({
        id: "new",
        name: "My Theme",
        base: working.base,
        vars: { ...(working.base === "dark" ? DEFAULT_DARK_VARS : DEFAULT_LIGHT_VARS) },
      }, `${t("My Theme")} ${customThemes.length + 1}`);
    });

    host!.querySelector("#te-clone")?.addEventListener("click", () => cloneTheme(working));
    host!.querySelector("#te-clone-inline")?.addEventListener("click", () => cloneTheme(working));

    host!.querySelector("#te-name")?.addEventListener("input", e => {
      if (!selectedIsCustom) return;
      working.name = (e.target as HTMLInputElement).value.slice(0, 60) || t("Custom theme");
      const idx = customThemes.findIndex(x => x.id === working.id);
      if (idx >= 0) customThemes[idx].name = working.name;
      saveCustomThemes(customThemes);
      const itemEl = host!.querySelector(`.te-item[data-id="${working.id}"] .te-iname`);
      if (itemEl) itemEl.textContent = working.name;
    });

    host!.querySelector("#te-base")?.addEventListener("change", e => {
      if (!selectedIsCustom) return;
      working.base = (e.target as HTMLSelectElement).value === "light" ? "light" : "dark";
      pushLivePreview();
      render();
    });

    host!.querySelector("#te-reset")?.addEventListener("click", () => {
      if (!selectedIsCustom) return;
      const d = working.base === "dark" ? DEFAULT_DARK_VARS : DEFAULT_LIGHT_VARS;
      working.vars = { ...d };
      working.accent = d["--accent"];
      statusMsg = t("Reset colors to base defaults.");
      pushLivePreview();
      render();
    });

    host!.querySelector("#te-delete")?.addEventListener("click", () => {
      if (!selectedIsCustom) return;
      for (const m of ["dark", "light"] as const) {
        if (resolveThemeDefault(defs[m], m).key === themeKey(working, true)) { defs[m] = ""; cb.onSetDefault?.(m, ""); }
      }
      customThemes = customThemes.filter(x => x.id !== working.id);
      saveCustomThemes(customThemes);
      if (customThemes.length) {
        selectedIsCustom = true;
        selectedId = customThemes[0].id;
      } else {
        selectedIsCustom = false;
        selectedId = "dark";
      }
      working = structuredClone(getSelectedTheme());
      statusMsg = t("Deleted custom theme.");
      pushLivePreview();
      render();
    });

    const updateVar = (key: AllowedThemeVar, val: string) => {
      if (!selectedIsCustom || !isSafeColorValue(val)) return;
      working.vars[key] = val.trim();
      if (key === "--accent") working.accent = val.trim();
      pushLivePreview();
      // Update preview inline without destroying focus
      const prev = host!.querySelector(".te-preview") as HTMLElement | null;
      if (prev) {
        const d = working.base === "dark" ? DEFAULT_DARK_VARS : DEFAULT_LIGHT_VARS;
        prev.style.background = working.vars["--editor-bg"] || d["--editor-bg"];
        prev.style.color = working.vars["--text"] || d["--text"];
        prev.style.borderColor = working.vars["--border"] || d["--border"];
      }
    };

    host!.querySelectorAll<HTMLInputElement>(".te-color").forEach(inp => {
      inp.addEventListener("input", () => {
        const key = inp.dataset.var as AllowedThemeVar;
        const val = inp.value;
        const hexInp = host!.querySelector<HTMLInputElement>(`.te-hex[data-var="${key}"]`);
        if (hexInp) hexInp.value = val;
        updateVar(key, val);
      });
    });

    host!.querySelectorAll<HTMLInputElement>(".te-hex").forEach(inp => {
      inp.addEventListener("change", () => {
        const key = inp.dataset.var as AllowedThemeVar;
        const val = inp.value.trim();
        if (!isSafeColorValue(val)) {
          statusMsg = tf("Invalid color for {key}: \"{val}\"", { key, val });
          return;
        }
        const colInp = host!.querySelector<HTMLInputElement>(`.te-color[data-var="${key}"]`);
        if (colInp && /^#[0-9a-fA-F]{6}$/.test(val)) colInp.value = val;
        updateVar(key, val);
      });
    });

    host!.querySelector("#te-export")?.addEventListener("click", async () => {
      const json = JSON.stringify(working, null, 2);
      if (cb.onExportJson) {
        await cb.onExportJson(json, `${working.id}.hexpad-theme.json`);
        statusMsg = t("Theme JSON exported.");
      } else {
        try { await navigator.clipboard.writeText(json); statusMsg = t("Theme JSON copied to clipboard."); } catch { statusMsg = t("Export ready."); }
      }
      render();
    });

    host!.querySelector("#te-import")?.addEventListener("click", async () => {
      let raw: string | null = null;
      if (cb.onImportJson) raw = await cb.onImportJson();
      if (!raw) return;
      const res = parseAndValidateThemeJson(raw);
      if (!res.ok) {
        statusMsg = res.error;
        render();
        return;
      }
      cloneTheme(res.theme, res.theme.name);
      statusMsg = tf("Imported \"{name}\".", { name: res.theme.name });
      render();
    });

    const finish = () => { offLang(); host!.classList.add("hidden"); };
    const closeModal = (revert: boolean) => {
      finish();
      if (revert) {
        cb.onApplyLive(cb.currentThemeId, cb.currentCustomJson);
      }
    };

    host!.querySelector("#te-close-x")?.addEventListener("click", () => closeModal(true));
    host!.querySelector("#te-cancel")?.addEventListener("click", () => closeModal(true));
    host!.querySelector("#te-default")?.addEventListener("click", () => {
      setAsDefault();
      commitWorking();
      cb.currentThemeId = selectedIsCustom ? "custom" : working.id;
      if (selectedIsCustom) cb.currentCustomJson = JSON.stringify(working);
      statusMsg = tf("\"{name}\" is now the {mode} default.", { name: displayName(working, selectedIsCustom), mode: modeLabel(working.base) });
      render();
    });
    host!.querySelector("#te-activate")?.addEventListener("click", async () => {
      if (!isDefault(working, selectedIsCustom)) {
        const mode = modeLabel(working.base);
        const pick = await choiceDialog(
          t("Activate Theme"),
          tf("\"{name}\" is not your {mode} default. It will only stay active until you switch between light and dark mode.", { name: displayName(working, selectedIsCustom), mode }),
          [{ id: "ok", label: t("OK") }, { id: "default", label: tf("Set as {mode} default", { mode }), primary: true }],
          "te-temp-dialog",
        );
        if (!pick) return;
        if (pick === "default") setAsDefault();
      } else if (selectedIsCustom) {
        setAsDefault();
      }
      commitWorking();
      finish();
    });
  };

  const offLang = onLanguageChanged(() => render());
  render();
}

/* ---------- 3. Interactive Git-Gutter (Added / Modified / Deleted + Hunk Popup & Revert) ---------- */

export interface GitHunk {
  kind: "added" | "modified" | "deleted";
  old_start: number;
  old_count: number;
  new_start: number;
  new_count: number;
  old_lines: string[];
  new_lines: string[];
}

export interface GitLineBlame {
  hash: string;
  author: string;
  date: string;
  summary: string;
}

export const setGitHunks = StateEffect.define<GitHunk[]>();

class GitHunkMarker extends GutterMarker {
  constructor(readonly kind: GitHunk["kind"], readonly hunkIndex: number) { super(); }
  toDOM() {
    const s = document.createElement("span");
    s.className = `cm-git-mk cm-git-${this.kind}`;
    s.dataset.hunkIndex = String(this.hunkIndex);
    s.title = this.kind === "added"
      ? t("Git: Added (click for diff & revert)")
      : this.kind === "modified"
        ? t("Git: Modified (click for diff & revert)")
        : t("Git: Deleted lines here (click to inspect & restore)");
    return s;
  }
}

export const gitHunksField = StateField.define<GitHunk[]>({
  create: () => [],
  update(val, tr) {
    for (const e of tr.effects) {
      if (e.is(setGitHunks)) return e.value;
    }
    return val;
  },
});

let activeHunkPopup: HTMLDivElement | null = null;
export function closeGitHunkPopup() {
  activeHunkPopup?.remove();
  activeHunkPopup = null;
}

function revertGitHunkInView(view: EditorView, hunk: GitHunk) {
  const doc = view.state.doc;
  const oldBlock = hunk.old_lines.join("\n");
  if (hunk.kind === "added") {
    const startLine = Math.min(Math.max(1, hunk.new_start), doc.lines);
    const endLine = Math.min(Math.max(startLine, hunk.new_start + hunk.new_count - 1), doc.lines);
    const lStart = doc.line(startLine);
    const lEnd = doc.line(endLine);
    let from = lStart.from;
    let to = lEnd.to;
    if (to < doc.length && doc.sliceString(to, to + 1) === "\n") to += 1;
    else if (from > 0 && doc.sliceString(from - 1, from) === "\n") from -= 1;
    view.dispatch({ changes: { from, to, insert: "" }, userEvent: "git.revert" });
  } else if (hunk.kind === "modified") {
    const startLine = Math.min(Math.max(1, hunk.new_start), doc.lines);
    const endLine = Math.min(Math.max(startLine, hunk.new_start + Math.max(1, hunk.new_count) - 1), doc.lines);
    const lStart = doc.line(startLine);
    const lEnd = doc.line(endLine);
    view.dispatch({ changes: { from: lStart.from, to: lEnd.to, insert: oldBlock }, userEvent: "git.revert" });
  } else {
    // Pure deletion: re-insert old_lines before new_start
    const anchorLineNum = Math.min(Math.max(1, hunk.new_start), doc.lines);
    const anchorLine = doc.line(anchorLineNum);
    const insert = doc.length === 0 ? oldBlock : oldBlock + "\n";
    view.dispatch({ changes: { from: anchorLine.from, to: anchorLine.from, insert }, userEvent: "git.revert" });
  }
  view.focus();
}

export function jumpToGitHunk(view: EditorView, dir: 1 | -1): boolean {
  const hunks = view.state.field(gitHunksField, false) ?? [];
  if (!hunks.length) return false;
  const curLine = view.state.doc.lineAt(view.state.selection.main.head).number;
  let target: GitHunk | undefined;
  if (dir === 1) {
    target = hunks.find(h => h.new_start > curLine) ?? hunks[0];
  } else {
    const before = hunks.filter(h => h.new_start < curLine);
    target = before.length ? before[before.length - 1] : hunks[hunks.length - 1];
  }
  if (!target) return false;
  const ln = Math.min(Math.max(1, target.new_start), view.state.doc.lines);
  const pos = view.state.doc.line(ln).from;
  view.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: "center" }) });
  view.focus();
  return true;
}

function openGitHunkPopup(
  view: EditorView,
  hunkIndex: number,
  anchorRect: DOMRect,
  getFilePath: () => string | null,
) {
  closeGitHunkPopup();
  const hunks = view.state.field(gitHunksField, false) ?? [];
  const hunk = hunks[hunkIndex];
  if (!hunk) return;

  const pop = document.createElement("div");
  pop.className = "git-hunk-popup";
  const kindLabel = hunk.kind === "added" ? t("Added") : hunk.kind === "modified" ? t("Modified") : t("Deleted");
  const rangeLabel = hunk.kind === "deleted"
    ? `HEAD L${hunk.old_start}–${hunk.old_start + Math.max(0, hunk.old_count - 1)} (${hunk.old_count} deleted)`
    : `L${hunk.new_start}${hunk.new_count > 1 ? `–${hunk.new_start + hunk.new_count - 1}` : ""}`;

  const oldHtml = hunk.old_lines.slice(0, 14).map(l => `<div class="gh-line gh-old">- ${esc(l)}</div>`).join("")
    + (hunk.old_lines.length > 14 ? `<div class="gh-more">… +${hunk.old_lines.length - 14} more removed lines</div>` : "");
  const newHtml = hunk.new_lines.slice(0, 14).map(l => `<div class="gh-line gh-new">+ ${esc(l)}</div>`).join("")
    + (hunk.new_lines.length > 14 ? `<div class="gh-more">… +${hunk.new_lines.length - 14} more added lines</div>` : "");

  pop.innerHTML = `
    <div class="gh-head">
      <span class="gh-badge gh-badge-${hunk.kind}">${esc(kindLabel)}</span>
      <span class="gh-range">${esc(rangeLabel)}</span>
      <span class="gh-idx">${hunkIndex + 1}/${hunks.length}</span>
      <button type="button" class="gh-close" title="${esc(t("Close"))}">✕</button>
    </div>
    <div class="gh-blame" id="gh-blame-line"></div>
    <div class="gh-diff">${oldHtml}${newHtml}</div>
    <div class="gh-actions">
      <button type="button" class="gh-btn gh-revert primary-soft">${esc(t("Revert Hunk"))}</button>
      ${hunk.old_lines.length ? `<button type="button" class="gh-btn gh-copy">${esc(t("Copy Old"))}</button>` : ""}
      <span class="gh-spacer"></span>
      <button type="button" class="gh-btn gh-prev" title="Shift+Alt+F5">↑</button>
      <button type="button" class="gh-btn gh-next" title="Alt+F5">↓</button>
    </div>
  `;

  document.body.appendChild(pop);
  activeHunkPopup = pop;

  const pr = pop.getBoundingClientRect();
  const left = Math.max(8, Math.min(anchorRect.right + 8, window.innerWidth - pr.width - 12));
  const top = Math.max(40, Math.min(anchorRect.top, window.innerHeight - pr.height - 12));
  pop.style.left = `${left}px`;
  pop.style.top = `${top}px`;

  pop.querySelector(".gh-close")?.addEventListener("click", closeGitHunkPopup);
  pop.querySelector(".gh-revert")?.addEventListener("click", () => {
    revertGitHunkInView(view, hunk);
    closeGitHunkPopup();
  });
  pop.querySelector(".gh-copy")?.addEventListener("click", () => {
    void navigator.clipboard.writeText(hunk.old_lines.join("\n")).catch(() => {});
    closeGitHunkPopup();
  });
  pop.querySelector(".gh-prev")?.addEventListener("click", () => {
    closeGitHunkPopup();
    jumpToGitHunk(view, -1);
  });
  pop.querySelector(".gh-next")?.addEventListener("click", () => {
    closeGitHunkPopup();
    jumpToGitHunk(view, 1);
  });

  // Load blame info asynchronously if file has a path
  const fp = getFilePath();
  if (fp) {
    invoke<GitLineBlame | null>("git_line_blame", { path: fp, line: Math.max(1, hunk.new_start) })
      .then(blame => {
        if (!blame || !pop.isConnected) return;
        const el = pop.querySelector("#gh-blame-line");
        if (el) {
          el.textContent = `${blame.hash} · ${blame.author}${blame.date ? " · " + blame.date : ""}${blame.summary ? " — " + blame.summary : ""}`;
          el.classList.add("has-blame");
        }
      })
      .catch(() => {});
  }
}

export function createGitGutterExt(getFilePath: () => string | null): Extension {
  return [
    gitHunksField,
    gutter({
      class: "cm-git-gutter",
      markers(view) {
        const hunks = view.state.field(gitHunksField, false) ?? [];
        const b = new RangeSetBuilder<GutterMarker>();
        if (!hunks.length) return b.finish();
        const byLine = new Map<number, { kind: GitHunk["kind"]; idx: number }>();
        hunks.forEach((h, idx) => {
          if (h.kind === "deleted") {
            const ln = Math.min(Math.max(1, h.new_start), view.state.doc.lines);
            if (!byLine.has(ln)) byLine.set(ln, { kind: "deleted", idx });
          } else {
            const end = Math.min(h.new_start + Math.max(1, h.new_count) - 1, view.state.doc.lines);
            for (let ln = Math.max(1, h.new_start); ln <= end; ln++) {
              byLine.set(ln, { kind: h.kind, idx });
            }
          }
        });
        const sorted = [...byLine.entries()].sort((a, c) => a[0] - c[0]);
        for (const [ln, info] of sorted) {
          if (ln >= 1 && ln <= view.state.doc.lines) {
            b.add(view.state.doc.line(ln).from, view.state.doc.line(ln).from, new GitHunkMarker(info.kind, info.idx));
          }
        }
        return b.finish();
      },
      domEventHandlers: {
        click(view, line, event) {
          const hunks = view.state.field(gitHunksField, false) ?? [];
          if (!hunks.length) return false;
          const ln = view.state.doc.lineAt(line.from).number;
          const idx = hunks.findIndex(h => {
            if (h.kind === "deleted") return Math.min(Math.max(1, h.new_start), view.state.doc.lines) === ln;
            return ln >= h.new_start && ln <= h.new_start + Math.max(1, h.new_count) - 1;
          });
          if (idx < 0) return false;
          event.stopPropagation();
          const target = (event.target as HTMLElement).getBoundingClientRect();
          openGitHunkPopup(view, idx, target, getFilePath);
          return true;
        },
      },
    }),
  ];
}

document.addEventListener("pointerdown", e => {
  if (activeHunkPopup && !activeHunkPopup.contains(e.target as Node) && !(e.target as HTMLElement).closest(".cm-git-gutter")) {
    closeGitHunkPopup();
  }
}, true);
document.addEventListener("keydown", e => {
  if (e.key === "Escape" && activeHunkPopup) closeGitHunkPopup();
});

/* ---------- 4. Line Bookmarks (Ctrl+F2, F2, Shift+F2, Extract/Copy/Delete) ---------- */

const toggleBookmarkEff = StateEffect.define<number>();
const clearBookmarksEff = StateEffect.define<null>();

class BookmarkGutterMarker extends GutterMarker {
  toDOM() {
    const el = document.createElement("span");
    el.className = "cm-bm-mk";
    el.title = t("Bookmark (Ctrl+F2 to toggle)");
    el.textContent = "⚑";
    return el;
  }
}
const bmMarker = new BookmarkGutterMarker();
const bmLineDeco = Decoration.line({ class: "cm-bm-line" });

export const bookmarksField = StateField.define<number[]>({
  create: () => [],
  update(lines, tr) {
    let cur = lines;
    if (tr.docChanged && cur.length) {
      const nextSet = new Set<number>();
      for (const ln of cur) {
        if (ln >= 1 && ln <= tr.startState.doc.lines) {
          const oldFrom = tr.startState.doc.line(ln).from;
          const mapped = tr.changes.mapPos(oldFrom, 1);
          if (mapped <= tr.state.doc.length) {
            nextSet.add(tr.state.doc.lineAt(mapped).number);
          }
        }
      }
      cur = [...nextSet].sort((a, b) => a - b);
    }
    for (const e of tr.effects) {
      if (e.is(clearBookmarksEff)) {
        cur = [];
      } else if (e.is(toggleBookmarkEff)) {
        const ln = Math.min(Math.max(1, e.value), tr.state.doc.lines);
        if (cur.includes(ln)) cur = cur.filter(x => x !== ln);
        else cur = [...cur, ln].sort((a, b) => a - b);
      }
    }
    return cur;
  },
});

const bookmarkLineHighlight = EditorView.decorations.compute([bookmarksField], state => {
  const b = new RangeSetBuilder<Decoration>();
  const lines = state.field(bookmarksField, false) ?? [];
  for (const ln of lines) {
    if (ln >= 1 && ln <= state.doc.lines) {
      b.add(state.doc.line(ln).from, state.doc.line(ln).from, bmLineDeco);
    }
  }
  return b.finish();
});

export const bookmarksExt: Extension = [
  bookmarksField,
  bookmarkLineHighlight,
  gutter({
    class: "cm-bm-gutter",
    markers(view) {
      const b = new RangeSetBuilder<GutterMarker>();
      const lines = view.state.field(bookmarksField, false) ?? [];
      for (const ln of lines) {
        if (ln >= 1 && ln <= view.state.doc.lines) {
          b.add(view.state.doc.line(ln).from, view.state.doc.line(ln).from, bmMarker);
        }
      }
      return b.finish();
    },
    domEventHandlers: {
      click(view, line) {
        const ln = view.state.doc.lineAt(line.from).number;
        view.dispatch({ effects: toggleBookmarkEff.of(ln) });
        return true;
      },
    },
  }),
];

export function toggleBookmark(view: EditorView): void {
  const ln = view.state.doc.lineAt(view.state.selection.main.head).number;
  view.dispatch({ effects: toggleBookmarkEff.of(ln) });
}

export function getBookmarkedLines(view: EditorView): number[] {
  return view.state.field(bookmarksField, false) ?? [];
}

export function nextBookmark(view: EditorView): boolean {
  const lines = getBookmarkedLines(view);
  if (!lines.length) return false;
  const cur = view.state.doc.lineAt(view.state.selection.main.head).number;
  const next = lines.find(l => l > cur) ?? lines[0];
  const pos = view.state.doc.line(Math.min(next, view.state.doc.lines)).from;
  view.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: "center" }) });
  view.focus();
  return true;
}

export function prevBookmark(view: EditorView): boolean {
  const lines = getBookmarkedLines(view);
  if (!lines.length) return false;
  const cur = view.state.doc.lineAt(view.state.selection.main.head).number;
  const prev = [...lines].reverse().find(l => l < cur) ?? lines[lines.length - 1];
  const pos = view.state.doc.line(Math.min(prev, view.state.doc.lines)).from;
  view.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: "center" }) });
  view.focus();
  return true;
}

export function clearBookmarks(view: EditorView): void {
  view.dispatch({ effects: clearBookmarksEff.of(null) });
}

export function getBookmarkedText(view: EditorView): string {
  const lines = getBookmarkedLines(view);
  return lines
    .filter(ln => ln >= 1 && ln <= view.state.doc.lines)
    .map(ln => view.state.doc.line(ln).text)
    .join("\n");
}

export function deleteBookmarkedLines(view: EditorView): number {
  const lines = getBookmarkedLines(view).filter(ln => ln >= 1 && ln <= view.state.doc.lines);
  if (!lines.length) return 0;
  const doc = view.state.doc;
  const changes: { from: number; to: number; insert: string }[] = [];
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = doc.line(lines[i]);
    let from = l.from;
    let to = l.to;
    if (to < doc.length && doc.sliceString(to, to + 1) === "\n") to += 1;
    else if (from > 0 && doc.sliceString(from - 1, from) === "\n") from -= 1;
    changes.push({ from, to, insert: "" });
  }
  view.dispatch({
    changes,
    effects: clearBookmarksEff.of(null),
    userEvent: "delete.bookmarks",
  });
  return lines.length;
}

/* ---------- 5. Quick-Open Fuzzy Palette (Ctrl+P) ---------- */

export interface QuickOpenItem {
  kind: "tab" | "recent" | "workspace";
  title: string;
  subtitle: string;
  badge: string;
  dirty?: boolean;
  tabId?: number;
  path?: string;
}

function fuzzyScore(query: string, text: string): number {
  if (!query) return 1;
  const q = query.toLowerCase();
  const s = text.toLowerCase();
  const exactIdx = s.indexOf(q);
  if (exactIdx >= 0) return 100 - exactIdx * 0.5 + (exactIdx === 0 ? 40 : 0);
  let qi = 0;
  let score = 0;
  let streak = 0;
  for (let i = 0; i < s.length && qi < q.length; i++) {
    if (s[i] === q[qi]) {
      qi++;
      streak++;
      score += 5 + streak * 3;
    } else {
      streak = 0;
    }
  }
  return qi === q.length ? score : -1;
}

export function openQuickOpen(opts: {
  getTabs: () => QuickOpenItem[];
  getRecent: () => QuickOpenItem[];
  getWorkspaceRoot: () => string | null;
  onSelectTab: (tabId: number) => void;
  onOpenPath: (path: string) => void | Promise<void>;
}): void {
  let host = document.getElementById("v210-quickopen-modal") as HTMLDivElement | null;
  if (!host) {
    host = document.createElement("div");
    host.id = "v210-quickopen-modal";
    host.className = "modal-backdrop";
    document.body.appendChild(host);
  }
  host.classList.remove("hidden");

  const baseItems: QuickOpenItem[] = [...opts.getTabs()];
  const seenPaths = new Set<string>(baseItems.map(i => (i.path || "").toLowerCase()).filter(Boolean));
  for (const r of opts.getRecent()) {
    if (r.path && seenPaths.has(r.path.toLowerCase())) continue;
    if (r.path) seenPaths.add(r.path.toLowerCase());
    baseItems.push(r);
  }

  let allItems: QuickOpenItem[] = [...baseItems];
  let filtered: QuickOpenItem[] = [...allItems];
  let selIdx = 0;

  host.innerHTML = `
    <div class="palette qo-palette" role="dialog" aria-modal="true" aria-label="Quick Open">
      <input id="qo-input" type="text" placeholder="${esc(t("Quick Open: type file or tab name…"))}" autocomplete="off" spellcheck="false" />
      <div id="qo-list" class="qo-list"></div>
      <div class="qo-foot">
        <span>↑↓ ${esc(t("Navigate"))}</span>
        <span>↵ ${esc(t("Open"))}</span>
        <span>Esc ${esc(t("Close"))}</span>
      </div>
    </div>
  `;

  const inp = host.querySelector("#qo-input") as HTMLInputElement;
  const listEl = host.querySelector("#qo-list") as HTMLDivElement;

  const close = () => { host!.classList.add("hidden"); };

  const activateItem = (it: QuickOpenItem | undefined) => {
    if (!it) return;
    close();
    if (it.kind === "tab" && it.tabId != null) opts.onSelectTab(it.tabId);
    else if (it.path) void opts.onOpenPath(it.path);
  };

  const renderList = () => {
    const q = inp.value.trim();
    const scored = allItems
      .map(it => {
        const sc = fuzzyScore(q, it.title + " " + it.subtitle);
        const kindBoost = it.kind === "tab" ? 15 : it.kind === "recent" ? 6 : 0;
        return { it, sc: sc < 0 ? -1 : sc + kindBoost };
      })
      .filter(x => x.sc >= 0)
      .sort((a, b) => b.sc - a.sc)
      .slice(0, 60);
    filtered = scored.map(x => x.it);
    if (selIdx >= filtered.length) selIdx = Math.max(0, filtered.length - 1);

    if (!filtered.length) {
      listEl.innerHTML = `<div class="qo-empty">${esc(t("No matching files or tabs"))}</div>`;
      return;
    }

    listEl.innerHTML = filtered.map((it, i) => `
      <button type="button" class="pal-item qo-item ${i === selIdx ? "sel" : ""}" data-idx="${i}">
        <span class="qo-kind qo-kind-${it.kind}">${it.kind === "tab" ? "TAB" : it.kind === "recent" ? "REC" : "WS"}</span>
        <span class="qo-main">
          <span class="qo-title">${it.dirty ? "● " : ""}${esc(it.title)}</span>
          ${it.subtitle ? `<span class="qo-sub">${esc(it.subtitle)}</span>` : ""}
        </span>
        <span class="tab-badge">${esc(it.badge)}</span>
      </button>
    `).join("");

    listEl.querySelectorAll<HTMLButtonElement>(".qo-item").forEach(btn => {
      btn.addEventListener("click", () => activateItem(filtered[Number(btn.dataset.idx)]));
    });
  };

  inp.addEventListener("input", () => { selIdx = 0; renderList(); });
  inp.addEventListener("keydown", e => {
    if (e.key === "Escape") { e.preventDefault(); close(); }
    else if (e.key === "ArrowDown") { e.preventDefault(); if (filtered.length) { selIdx = (selIdx + 1) % filtered.length; renderList(); } }
    else if (e.key === "ArrowUp") { e.preventDefault(); if (filtered.length) { selIdx = (selIdx - 1 + filtered.length) % filtered.length; renderList(); } }
    else if (e.key === "Enter") { e.preventDefault(); activateItem(filtered[selIdx]); }
  });

  host.addEventListener("click", e => { if (e.target === host) close(); });

  renderList();
  inp.focus();

  // Async load workspace files if a folder is open
  const wsRoot = opts.getWorkspaceRoot();
  if (wsRoot) {
    invoke<string[]>("fs_walk_files", { root: wsRoot, limit: 500 })
      .then(paths => {
        if (!Array.isArray(paths) || host!.classList.contains("hidden")) return;
        for (const p of paths) {
          if (seenPaths.has(p.toLowerCase())) continue;
          seenPaths.add(p.toLowerCase());
          const name = p.split(/[\\/]/).pop() || p;
          const ext = name.includes(".") ? (name.split(".").pop() || "TXT").toUpperCase().slice(0, 5) : "TXT";
          allItems.push({ kind: "workspace", title: name, subtitle: p, badge: ext, path: p });
        }
        renderList();
      })
      .catch(() => {});
  }
}
