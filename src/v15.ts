/* HexPad v1.5.0 — Identity: JSON Theme Engine + Accent Colors, Markdown Task Lists & Footnotes, PDF Export */

import DOMPurify from "dompurify";
import { marked } from "marked";

/* ---------- 1. JSON Theme Engine & Accent Colors ---------- */

export const ALLOWED_THEME_VARS = [
  "--bg",
  "--panel",
  "--titlebar-bg",
  "--chrome",
  "--text",
  "--muted",
  "--border",
  "--accent",
  "--editor-bg",
  "--selection",
  "--cursor",
  "--active-line",
  "--gutter-bg",
  "--gutter-fg",
  "--num",
  "--num-dark",
  "--syn-comment",
  "--syn-keyword",
  "--syn-string",
  "--syn-number",
  "--syn-function",
  "--syn-type",
  "--syn-property",
  "--syn-tag",
  "--syn-heading",
  "--syn-operator",
] as const;

export type AllowedThemeVar = (typeof ALLOWED_THEME_VARS)[number];

const ALLOWED_VAR_SET = new Set<string>(ALLOWED_THEME_VARS);

export interface HexPadTheme {
  id: string;
  name: string;
  base: "dark" | "light";
  vars: Partial<Record<AllowedThemeVar, string>>;
  accent?: string;
}

export interface AccentSwatch {
  id: string;
  label: string;
  color: string; // "" means theme default
}

export const ACCENT_SWATCHES: readonly AccentSwatch[] = [
  { id: "default", label: "Theme default", color: "" },
  { id: "blue", label: "Blue", color: "#3b82f6" },
  { id: "emerald", label: "Emerald", color: "#10b981" },
  { id: "amber", label: "Amber", color: "#f59e0b" },
  { id: "violet", label: "Violet", color: "#8b5cf6" },
  { id: "rose", label: "Rose", color: "#f43f5e" },
  { id: "cyan", label: "Cyan", color: "#06b6d4" },
];

export const BUILTIN_THEMES: readonly HexPadTheme[] = [
  {
    id: "nord",
    name: "Nord",
    base: "dark",
    accent: "#88c0d0",
    vars: {
      "--bg": "#2e3440",
      "--panel": "#3b4252",
      "--titlebar-bg": "#242933",
      "--chrome": "#343b49",
      "--text": "#eceff4",
      "--muted": "#9aa5b8",
      "--border": "#4c566a",
      "--accent": "#88c0d0",
      "--editor-bg": "#2e3440",
      "--num": "#ebcb8b",
      "--num-dark": "#ebcb8b",
    },
  },
  {
    id: "solarized-dark",
    name: "Solarized Dark",
    base: "dark",
    accent: "#2aa198",
    vars: {
      "--bg": "#002b36",
      "--panel": "#073642",
      "--titlebar-bg": "#001f27",
      "--chrome": "#04303b",
      "--text": "#eee8d5",
      "--muted": "#93a1a1",
      "--border": "#194a57",
      "--accent": "#2aa198",
      "--editor-bg": "#002b36",
      "--num": "#b58900",
      "--num-dark": "#b58900",
    },
  },
  {
    id: "catppuccin-mocha",
    name: "Catppuccin Mocha",
    base: "dark",
    accent: "#cba6f7",
    vars: {
      "--bg": "#1e1e2e",
      "--panel": "#181825",
      "--titlebar-bg": "#151521",
      "--chrome": "#26263a",
      "--text": "#cdd6f4",
      "--muted": "#a6adc8",
      "--border": "#45475a",
      "--accent": "#cba6f7",
      "--editor-bg": "#1e1e2e",
      "--num": "#fab387",
      "--num-dark": "#fab387",
    },
  },
  {
    id: "paper-light",
    name: "Paper Light",
    base: "light",
    accent: "#b45309",
    vars: {
      "--bg": "#f7f4ec",
      "--panel": "#fffdf7",
      "--chrome": "#efeae0",
      "--text": "#2c2620",
      "--muted": "#786f63",
      "--border": "#ddd5c7",
      "--accent": "#b45309",
      "--editor-bg": "#fffdf7",
      "--num": "#9a5300",
      "--num-dark": "#b45309",
    },
  },
  {
    id: "high-contrast",
    name: "High Contrast",
    base: "dark",
    accent: "#ffd60a",
    vars: {
      "--bg": "#000000",
      "--panel": "#0c0c0c",
      "--chrome": "#141414",
      "--text": "#ffffff",
      "--muted": "#d4d4d4",
      "--border": "#6e6e6e",
      "--accent": "#ffd60a",
      "--editor-bg": "#000000",
      "--num": "#ffd60a",
      "--num-dark": "#ffd60a",
    },
  },
];

const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const FUNC_COLOR_RE = /^(?:rgb|rgba|hsl|hsla)\(\s*[0-9.%\s,/deg-]+\s*\)$/i;

/** Strict CSS-injection-safe color validator. Rejects url(), var(), expression(), semicolons, braces, quotes, etc. */
export function isSafeColorValue(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const s = value.trim();
  if (!s || s.length > 48) return false;
  if (/[;{}<>'"\\()]/.test(s.replace(/^(?:rgb|rgba|hsl|hsla)\(|\)$/gi, ""))) return false;
  return HEX_COLOR_RE.test(s) || FUNC_COLOR_RE.test(s);
}

export type ThemeValidationResult =
  | { ok: true; theme: HexPadTheme }
  | { ok: false; error: string };

/** Strictly validates a JSON theme against the HexPad Theme schema and CSS variable/color whitelist. */
export function parseAndValidateThemeJson(raw: string): ThemeValidationResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    return { ok: false, error: "Invalid JSON syntax: " + (e instanceof Error ? e.message : String(e)) };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, error: "Theme JSON must be an object." };
  }
  const obj = parsed as Record<string, unknown>;
  if (typeof obj.name !== "string" || !obj.name.trim()) {
    return { ok: false, error: 'Theme must include a non-empty string "name".' };
  }
  const name = obj.name.trim().slice(0, 60);

  const rawId = typeof obj.id === "string" && obj.id.trim() ? obj.id.trim() : "custom";
  const id = rawId.toLowerCase().replace(/[^a-z0-9_-]/g, "").slice(0, 40) || "custom";

  if (obj.base !== "dark" && obj.base !== "light") {
    return { ok: false, error: 'Theme "base" must be "dark" or "light".' };
  }

  if (!obj.vars || typeof obj.vars !== "object" || Array.isArray(obj.vars)) {
    return { ok: false, error: 'Theme must include a "vars" object of CSS variables.' };
  }

  const vars: Partial<Record<AllowedThemeVar, string>> = {};
  const entries = Object.entries(obj.vars as Record<string, unknown>);
  if (entries.length === 0) {
    return { ok: false, error: 'Theme "vars" must define at least one allowed CSS variable.' };
  }
  for (const [k, v] of entries) {
    if (!ALLOWED_VAR_SET.has(k)) {
      return { ok: false, error: `Disallowed CSS variable "${k}".` };
    }
    if (!isSafeColorValue(v)) {
      return { ok: false, error: `Unsafe or invalid color value for "${k}".` };
    }
    vars[k as AllowedThemeVar] = v.trim();
  }

  let accent: string | undefined;
  if (obj.accent !== undefined && obj.accent !== "") {
    if (!isSafeColorValue(obj.accent)) {
      return { ok: false, error: 'Unsafe or invalid color value for "accent".' };
    }
    accent = obj.accent.trim();
  }

  return {
    ok: true,
    theme: { id, name, base: obj.base, vars, ...(accent ? { accent } : {}) },
  };
}

export function getBuiltinTheme(id: string): HexPadTheme | null {
  return BUILTIN_THEMES.find(t => t.id === id) ?? null;
}

export function getCustomTheme(customThemeJson: string): HexPadTheme | null {
  if (!customThemeJson || !customThemeJson.trim()) return null;
  const res = parseAndValidateThemeJson(customThemeJson);
  return res.ok ? res.theme : null;
}

export function resolveThemeSpec(themeId: string, customThemeJson: string): HexPadTheme | null {
  if (themeId === "custom") return getCustomTheme(customThemeJson);
  return getBuiltinTheme(themeId);
}

export function isThemeDark(themeId: string, customThemeJson: string): boolean {
  if (themeId === "dark") return true;
  if (themeId === "light") return false;
  const spec = resolveThemeSpec(themeId, customThemeJson);
  if (spec) return spec.base === "dark";
  return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

export function applyThemeEngine(
  themeId: string,
  accentColor: string,
  customThemeJson: string
): { isDark: boolean; activeTheme: HexPadTheme | null } {
  const root = document.documentElement;
  for (const v of ALLOWED_THEME_VARS) {
    root.style.removeProperty(v);
  }

  const spec = resolveThemeSpec(themeId, customThemeJson);
  if (spec) {
    root.setAttribute("data-theme", spec.base);
    root.setAttribute("data-theme-preset", themeId === "custom" ? "custom" : spec.id);
    for (const [k, val] of Object.entries(spec.vars)) {
      if (ALLOWED_VAR_SET.has(k) && isSafeColorValue(val)) {
        root.style.setProperty(k, val);
      }
    }
    if (spec.accent && !spec.vars["--accent"] && isSafeColorValue(spec.accent)) {
      root.style.setProperty("--accent", spec.accent);
    }
  } else {
    const mode = themeId === "dark" || themeId === "light" ? themeId : "system";
    root.setAttribute("data-theme", mode);
    root.removeAttribute("data-theme-preset");
  }

  if (accentColor && isSafeColorValue(accentColor)) {
    root.style.setProperty("--accent", accentColor.trim());
  }

  return {
    isDark: isThemeDark(themeId, customThemeJson),
    activeTheme: spec,
  };
}

export function exportActiveThemeJson(
  themeId: string,
  accentColor: string,
  customThemeJson: string
): string {
  const spec = resolveThemeSpec(themeId, customThemeJson);
  const dark = isThemeDark(themeId, customThemeJson);
  const cs = getComputedStyle(document.documentElement);
  const vars: Partial<Record<AllowedThemeVar, string>> = {};
  for (const key of ALLOWED_THEME_VARS) {
    const fromSpec = spec?.vars[key];
    const fromCss = cs.getPropertyValue(key).trim();
    const val = (key === "--accent" && isSafeColorValue(accentColor))
      ? accentColor.trim()
      : (fromSpec && isSafeColorValue(fromSpec) ? fromSpec : (isSafeColorValue(fromCss) ? fromCss : undefined));
    if (val) vars[key] = val;
  }
  const out: HexPadTheme = {
    id: spec ? spec.id : (dark ? "hexpad-dark" : "hexpad-light"),
    name: spec ? spec.name : (dark ? "HexPad Dark" : "HexPad Light"),
    base: dark ? "dark" : "light",
    vars,
    ...(vars["--accent"] ? { accent: vars["--accent"] } : {}),
  };
  return JSON.stringify(out, null, 2);
}

/* ---------- 2. Markdown Upgrades: Task Lists & Footnotes ---------- */

function escHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function safeFnId(raw: string): string {
  return raw.toLowerCase().replace(/[^a-z0-9_-]/g, "-") || "1";
}

interface ParsedFootnotes {
  body: string;
  defs: { id: string; safeId: string; num: number; text: string }[];
}

function extractFootnotes(md: string): ParsedFootnotes {
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  const rawDefs = new Map<string, string>();
  const keptLines: string[] = [];

  let inFence = false;
  let fenceMarker = "";

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fenceMatch = line.match(/^\s*(`{3,}|~{3,})/);
    if (fenceMatch) {
      if (!inFence) {
        inFence = true;
        fenceMarker = fenceMatch[1][0];
      } else if (line.trim().startsWith(fenceMarker.repeat(3))) {
        inFence = false;
        fenceMarker = "";
      }
      keptLines.push(line);
      continue;
    }

    if (!inFence) {
      const defMatch = line.match(/^\[\^([^\]\s]+)\]:\s*(.*)$/);
      if (defMatch) {
        const id = defMatch[1];
        const parts = [defMatch[2]];
        while (i + 1 < lines.length && /^(?: {2,4}|\t)\S/.test(lines[i + 1])) {
          i++;
          parts.push(lines[i].trim());
        }
        rawDefs.set(id, parts.join(" ").trim());
        continue;
      }
    }
    keptLines.push(line);
  }

  if (rawDefs.size === 0) {
    return { body: md, defs: [] };
  }

  const ordered: { id: string; safeId: string; num: number; text: string }[] = [];
  const idToNum = new Map<string, number>();

  const registerRef = (id: string): { num: number; safeId: string } | null => {
    if (!rawDefs.has(id)) return null;
    let num = idToNum.get(id);
    if (num == null) {
      num = ordered.length + 1;
      idToNum.set(id, num);
      ordered.push({ id, safeId: safeFnId(id), num, text: rawDefs.get(id)! });
    }
    return { num, safeId: safeFnId(id) };
  };

  // Replace inline [^id] outside fenced code blocks and inline backticks
  let outFence = false;
  let outFenceChar = "";
  const replacedLines = keptLines.map(line => {
    const fm = line.match(/^\s*(`{3,}|~{3,})/);
    if (fm) {
      if (!outFence) { outFence = true; outFenceChar = fm[1][0]; }
      else if (line.trim().startsWith(outFenceChar.repeat(3))) { outFence = false; outFenceChar = ""; }
      return line;
    }
    if (outFence) return line;
    // Split by inline code spans so we don't touch `[^1]`
    const segs = line.split(/(`[^`]+`)/g);
    return segs.map((seg, idx) => {
      if (idx % 2 === 1) return seg;
      return seg.replace(/\[\^([^\]\s]+)\]/g, (full, id: string) => {
        const ref = registerRef(id);
        if (!ref) return full;
        return `<sup class="md-fn-ref"><a href="#fn-${ref.safeId}" id="fnref-${ref.safeId}" data-fn="${ref.safeId}">${ref.num}</a></sup>`;
      });
    }).join("");
  });

  // Include any defined but unreferenced footnotes at the end so definitions are never silently lost
  for (const [id, text] of rawDefs.entries()) {
    if (!idToNum.has(id)) {
      const num = ordered.length + 1;
      idToNum.set(id, num);
      ordered.push({ id, safeId: safeFnId(id), num, text });
    }
  }

  return { body: replacedLines.join("\n"), defs: ordered };
}

/** Renders Markdown with GFM task lists and full footnote support, strictly sanitized via DOMPurify. */
export function renderMarkdownV15(md: string): string {
  const { body, defs } = extractFootnotes(md);
  let html = marked.parse(body, { gfm: true }) as string;

  if (defs.length > 0) {
    const items = defs.map(d => {
      const rendered = (marked.parseInline(d.text, { gfm: true }) as string) || escHtml(d.text);
      return `<li id="fn-${d.safeId}" class="md-fn-item" data-fn="${d.safeId}">${rendered} <a href="#fnref-${d.safeId}" class="md-fn-back" data-fn-back="${d.safeId}" title="Back to reference">↩</a></li>`;
    }).join("");
    html += `<section class="md-footnotes" data-footnotes="true"><hr class="md-fn-sep" /><ol class="md-fn-list">${items}</ol></section>`;
  }

  return DOMPurify.sanitize(html, {
    ADD_ATTR: ["data-task-index", "data-fn", "data-fn-back", "data-footnotes"],
  });
}

/** Makes rendered task-list checkboxes interactive and wires smooth footnote jumps inside Rich View. */
export function enhanceRichMarkdownDom(
  container: HTMLElement,
  onToggleTask: (taskIndex: number, checked: boolean) => void
): void {
  const checkboxes = Array.from(container.querySelectorAll<HTMLInputElement>('li input[type="checkbox"]'));
  checkboxes.forEach((cb, idx) => {
    cb.removeAttribute("disabled");
    cb.disabled = false;
    cb.classList.add("md-task-cb");
    cb.dataset.taskIndex = String(idx);
    const li = cb.closest("li");
    if (li) {
      li.classList.add("md-task-item");
      li.classList.toggle("md-task-done", cb.checked);
      const ul = li.parentElement;
      if (ul && ul.tagName === "UL") ul.classList.add("md-task-list");
    }
    cb.addEventListener("change", () => {
      const liEl = cb.closest("li");
      if (liEl) liEl.classList.toggle("md-task-done", cb.checked);
      onToggleTask(idx, cb.checked);
    });
  });

  // Wire internal footnote links so clicking scrolls inside container without navigating the webview
  container.querySelectorAll<HTMLAnchorElement>('a[href^="#fn-"], a[href^="#fnref-"]').forEach(a => {
    a.addEventListener("click", e => {
      e.preventDefault();
      const targetId = a.getAttribute("href")?.slice(1);
      if (!targetId) return;
      const target = container.querySelector<HTMLElement>(`#${CSS.escape(targetId)}`);
      target?.scrollIntoView({ behavior: "smooth", block: "center" });
    });
  });
}

const TASK_LINE_RE = /^(\s*(?:[-*+]|\d+\.)\s+\[)([ xX])(\])(.*)$/;

/** Toggles the N-th Markdown task list item directly in source text, skipping fenced code blocks. */
export function toggleMarkdownTaskAt(md: string, taskIndex: number, checked: boolean): string {
  const eol = md.includes("\r\n") ? "\r\n" : "\n";
  const lines = md.split(/\r?\n/);
  let inFence = false;
  let fenceChar = "";
  let seen = 0;

  for (let i = 0; i < lines.length; i++) {
    const fm = lines[i].match(/^\s*(`{3,}|~{3,})/);
    if (fm) {
      if (!inFence) { inFence = true; fenceChar = fm[1][0]; }
      else if (lines[i].trim().startsWith(fenceChar.repeat(3))) { inFence = false; fenceChar = ""; }
      continue;
    }
    if (inFence) continue;
    const m = lines[i].match(TASK_LINE_RE);
    if (m) {
      if (seen === taskIndex) {
        lines[i] = `${m[1]}${checked ? "x" : " "}${m[3]}${m[4]}`;
        return lines.join(eol);
      }
      seen++;
    }
  }
  return md;
}

/** Appends a new Markdown task list item cleanly. */
export function appendMarkdownTask(md: string, placeholder = "Task item"): string {
  const eol = md.includes("\r\n") ? "\r\n" : "\n";
  const trimmedEnd = md.replace(/[ \t]+$/, "");
  if (!trimmedEnd) return `- [ ] ${placeholder}`;
  const sep = trimmedEnd.endsWith("\n") ? "" : eol;
  return `${trimmedEnd}${sep}- [ ] ${placeholder}`;
}

/** Inserts the next unused numeric footnote reference + definition cleanly into Markdown source. */
export function appendMarkdownFootnote(
  md: string,
  placeholder = "Footnote text"
): { text: string; id: number } {
  const eol = md.includes("\r\n") ? "\r\n" : "\n";
  const used = new Set<number>();
  for (const m of md.matchAll(/\[\^(\d+)\]/g)) {
    used.add(Number(m[1]));
  }
  let nextId = 1;
  while (used.has(nextId)) nextId++;

  const base = md.replace(/\s+$/, "");
  if (!base) {
    return {
      id: nextId,
      text: `Note[^${nextId}]${eol}${eol}[^${nextId}]: ${placeholder}`,
    };
  }
  return {
    id: nextId,
    text: `${base}[^${nextId}]${eol}${eol}[^${nextId}]: ${placeholder}`,
  };
}

/* ---------- 3. PDF Export / Clean Print Container ---------- */

export function preparePdfPrintContainer(
  printEl: HTMLElement,
  docName: string,
  format: "text" | "markdown" | "json" | "html" | "csv",
  sourceText: string
): void {
  printEl.innerHTML = "";
  printEl.dataset.printMode = "pdf";

  const wrapper = document.createElement("div");
  wrapper.className = "print-doc";

  const header = document.createElement("header");
  header.className = "print-doc-header";
  const titleEl = document.createElement("h1");
  titleEl.className = "print-doc-title";
  titleEl.textContent = docName;
  header.appendChild(titleEl);
  wrapper.appendChild(header);

  if (format === "markdown" || format === "html") {
    printEl.className = "rich pdf-export";
    const article = document.createElement("article");
    article.className = "print-doc-body md-content";
    article.innerHTML = format === "markdown"
      ? renderMarkdownV15(sourceText)
      : DOMPurify.sanitize(sourceText);
    // Mark task list styling cleanly for print
    article.querySelectorAll<HTMLInputElement>('li input[type="checkbox"]').forEach(cb => {
      cb.classList.add("md-task-cb");
      const li = cb.closest("li");
      if (li) {
        li.classList.add("md-task-item");
        if (cb.checked) li.classList.add("md-task-done");
        if (li.parentElement?.tagName === "UL") li.parentElement.classList.add("md-task-list");
      }
    });
    wrapper.appendChild(article);
  } else {
    printEl.className = "source pdf-export";
    const pre = document.createElement("pre");
    pre.className = "print-doc-code";
    pre.textContent = sourceText;
    wrapper.appendChild(pre);
  }

  printEl.appendChild(wrapper);
}
