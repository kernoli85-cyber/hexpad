/* HexPad v2.3.0 — Lean Core Language Highlighters, UTF-8 Hex Mapping & Core Dialogs */
import { StreamLanguage } from "@codemirror/language";
import type { Extension } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { t } from "./i18n";
import { openPluginManager, closePluginManager, v230PaletteItems } from "./v230";

/* ---------- 1. New Languages: YAML, TOML, INI ---------- */

export const yamlLang: Extension = StreamLanguage.define({
  token(stream) {
    if (stream.sol() && stream.eatSpace()) return null;
    if (stream.match(/^#.*/)) return "comment";
    if (stream.sol() && stream.match(/^---s*$/) || stream.sol() && stream.match(/^...s*$/)) return "meta";
    if (stream.match(/^"(?:[^"\]|\.)*"/) || stream.match(/^'(?:[^']|'')*'/)) return "string";
    if (stream.match(/^[&*][A-Za-z0-9_-]+/)) return "atom";
    if (stream.sol() && stream.match(/^s*-s+/)) return "operator";
    if (stream.match(/^[A-Za-z0-9_.-]+(?=s*:)/)) return "propertyName";
    if (stream.match(/^:s*/)) return "punctuation";
    if (stream.match(/^(?:true|false|yes|no|null|~)/i)) return "bool";
    if (stream.match(/^-?d+(?:.d+)?(?:[eE][+-]?d+)?/)) return "number";
    stream.next();
    return null;
  },
});

export const tomlLang: Extension = StreamLanguage.define({
  token(stream) {
    if (stream.eatSpace()) return null;
    if (stream.match(/^#.*/)) return "comment";
    if (stream.sol() && stream.match(/^[[?[^]]+]]?/)) return "heading";
    if (stream.match(/^"""[\s\S]*?"""/) || stream.match(/^"(?:[^"\\]|\\.)*"/) || stream.match(/^'[^']*'/)) return "string";
    if (stream.match(/^[A-Za-z0-9_.-]+(?=s*=)/)) return "propertyName";
    if (stream.match(/^=/)) return "operator";
    if (stream.match(/^d{4}-d{2}-d{2}(?:[T ]d{2}:d{2}:d{2}(?:.d+)?(?:Z|[+-]d{2}:d{2})?)?/)) return "atom";
    if (stream.match(/^(?:true|false)/)) return "bool";
    if (stream.match(/^[+-]?(?:0x[0-9a-fA-F_]+|0o[0-7_]+|0b[01_]+|d[d_]*(?:.d[d_]*)?(?:[eE][+-]?d+)?)/)) return "number";
    stream.next();
    return null;
  },
});

export const iniLang: Extension = StreamLanguage.define({
  token(stream) {
    if (stream.eatSpace()) return null;
    if (stream.sol() && stream.match(/^[#;].*/)) return "comment";
    if (stream.sol() && stream.match(/^[[^]]+]/)) return "heading";
    if (stream.sol() && stream.match(/^[A-Za-z0-9_.-]+(?=s*[=:])/)) return "propertyName";
    if (stream.match(/^[=:]/)) return "operator";
    if (stream.match(/^"(?:[^"\\]|\\.)*"/) || stream.match(/^'[^']*'/)) return "string";
    if (stream.match(/^(?:true|false|on|off|yes|no)/i)) return "bool";
    if (stream.match(/^-?d+(?:.d+)?/)) return "number";
    stream.next();
    return null;
  },
});

export function formatLabelForName(name: string, fallbackFormat: string): string {
  const parts = name.split(".");
  const e = parts.length > 1 ? (parts.pop()?.toLowerCase() ?? "") : "";
  if (e === "js" || e === "mjs" || e === "cjs") return "JS";
  if (e === "jsx") return "JSX";
  if (e === "ts" || e === "mts" || e === "cts") return "TS";
  if (e === "tsx") return "TSX";
  if (e === "yml" || e === "yaml") return "YAML";
  if (e === "toml") return "TOML";
  if (["xml", "svg", "csproj", "plist", "xhtml", "xsl"].includes(e)) return "XML";
  if (["ini", "cfg", "conf", "env", "properties"].includes(e)) return "INI";
  if (e === "sql") return "SQL";
  if (e === "http") return "HTTP";
  if (["sqlite", "sqlite3", "db", "db3"].includes(e)) return "SQLITE";
  if (e === "zip") return "ZIP";
  if (["tar", "tgz"].includes(e)) return "TAR";
  if (e === "py" || e === "pyw") return "PY";
  if (e === "rs") return "RS";
  if (e === "css") return "CSS";
  if (e === "scss" || e === "less") return "SCSS";
  if (e === "html" || e === "htm") return "HTML";
  if (e === "json" || e === "jsonc" || e === "jsonl") return "JSON";
  if (e === "md" || e === "markdown" || e === "mdx") return "MD";
  if (e === "csv" || e === "tsv") return "CSV";
  if (e === "sh" || e === "bash" || e === "zsh" || e === "ps1" || e === "bat" || e === "cmd") return "SH";
  if (e === "c" || e === "h") return "C";
  if (e === "cpp" || e === "cc" || e === "cxx" || e === "hpp") return "C++";
  if (e === "java") return "JAVA";
  if (e === "go") return "GO";
  if (e === "php") return "PHP";
  if (e === "docx") return "DOCX";
  if (e === "xlsx") return "XLSX";
  if (e === "pdf") return "PDF";
  if (e === "hex" || e === "bin") return "HEX";
  if (e === "log") return "LOG";
  if (fallbackFormat === "markdown") return "MD";
  if (fallbackFormat === "text") return "TXT";
  return fallbackFormat.toUpperCase();
}

/* ---------- 2. Dual Split-View UTF-8 Byte <-> Char Mapping & Hex Copy ---------- */

const utf8Enc = new TextEncoder();

export function charRangeToByteRange(text: string, from: number, to: number): [number, number] {
  const f = Math.max(0, Math.min(from, text.length));
  const t2 = Math.max(f, Math.min(to, text.length));
  const bFrom = utf8Enc.encode(text.slice(0, f)).length;
  const bTo = bFrom + utf8Enc.encode(text.slice(f, t2)).length;
  return [bFrom, bTo];
}

export function byteRangeToCharRange(text: string, bFrom: number, bTo: number): [number, number] {
  const lo = Math.max(0, Math.min(bFrom, bTo));
  const hi = Math.max(lo, bTo);
  let bytePos = 0;
  let charFrom = text.length;
  let charTo = text.length;
  let foundFrom = false;
  let i = 0;
  while (i < text.length) {
    if (!foundFrom && bytePos >= lo) {
      charFrom = i;
      foundFrom = true;
    }
    if (bytePos >= hi) {
      charTo = i;
      break;
    }
    const cp = text.codePointAt(i)!;
    const step = cp > 0xffff ? 2 : 1;
    const blen = cp <= 0x7f ? 1 : cp <= 0x7ff ? 2 : cp <= 0xffff ? 3 : 4;
    bytePos += blen;
    i += step;
    if (bytePos >= hi) {
      charTo = i;
      break;
    }
  }
  if (!foundFrom) charFrom = text.length;
  return [charFrom, Math.max(charFrom, charTo)];
}

export function formatBytesCopy(bytes: number[], kind: "hex" | "ascii" | "c"): string {
  if (kind === "hex") {
    return bytes.map(b => b.toString(16).padStart(2, "0").toUpperCase()).join(" ");
  }
  if (kind === "ascii") {
    return bytes.map(b => (b >= 32 && b < 127 ? String.fromCharCode(b) : ".")).join("");
  }
  const items = bytes.map(b => "0x" + b.toString(16).padStart(2, "0").toUpperCase());
  const rows: string[] = [];
  for (let i = 0; i < items.length; i += 12) {
    rows.push("  " + items.slice(i, i + 12).join(", "));
  }
  return `const unsigned char hexpad_data[${bytes.length}] = {\n${rows.join(",\n")}\n};`;
}

/* ---------- 3. Context Bridge ---------- */

export interface V200Doc {
  id: number;
  name: string;
  path: string | null;
  format: string;
  editor: EditorView;
}

export interface V200Ctx {
  activeDoc: () => V200Doc | null;
  getText: (d: V200Doc) => string;
  setText: (d: V200Doc, text: string) => void;
  createDocFromText: (name: string, text: string, opts?: { viewMode?: "source" | "grid"; path?: string | null }) => void;
  toast: (msg: string) => void;
  openFindWithPattern: (pattern: string, isRegex: boolean) => void;
  pluginEnabled: (id: string) => boolean;
  setPluginEnabled: (id: string, enabled: boolean) => void;
}

export function initV200(_c: V200Ctx) { /* lean core */ }

function esc(s: string): string {
  return String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
}

function ensureModalHost(id: string, cls: string): HTMLDivElement {
  let el = document.getElementById(id) as HTMLDivElement | null;
  if (!el) {
    el = document.createElement("div");
    el.id = id;
    el.className = `modal-backdrop ${cls} hidden`;
    document.body.appendChild(el);
  }
  return el;
}

export function openPluginGallery(_selectId?: string) {
  void openPluginManager();
}

export function closeV200Modals() {
  closePluginManager();
  document.getElementById("v200-unsaved-modal")?.classList.add("hidden");
}

export function v200PaletteItems(): { label: string; run: () => void }[] {
  return v230PaletteItems();
}


export function promptUnsavedClose(docName: string, isScratch: boolean): Promise<"save" | "discard" | "cancel"> {
  return new Promise(resolve => {
    const host = ensureModalHost("v200-unsaved-modal", "v200-modal-host");
    const msg = isScratch
      ? `"${docName}" has not been saved to disk yet. Do you want to save it before closing?`
      : `"${docName}" has unsaved changes. Do you want to save your changes before closing?`;
    host.innerHTML = `
      <div class="modal v200-unsaved-dialog" role="dialog" aria-modal="true">
        <h2>${t("Unsaved Changes")}</h2>
        <p class="v200-unsaved-msg">${esc(msg)}</p>
        <div class="modal-actions v200-unsaved-actions">
          <button type="button" id="unsaved-discard" class="v200-btn-danger">${t("Don't Save")}</button>
          <span style="flex:1"></span>
          <button type="button" id="unsaved-cancel">${t("Cancel")}</button>
          <button type="button" id="unsaved-save" class="primary">${t("Save")}</button>
        </div>
      </div>
    `;
    host.classList.remove("hidden");
    let settled = false;
    const finish = (choice: "save" | "discard" | "cancel") => {
      if (settled) return;
      settled = true;
      document.removeEventListener("keydown", onKey, true);
      host.classList.add("hidden");
      resolve(choice);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); finish("cancel"); }
    };
    document.addEventListener("keydown", onKey, true);
    host.onclick = e => { if (e.target === host) finish("cancel"); };
    host.querySelector("#unsaved-save")!.addEventListener("click", () => finish("save"));
    host.querySelector("#unsaved-discard")!.addEventListener("click", () => finish("discard"));
    host.querySelector("#unsaved-cancel")!.addEventListener("click", () => finish("cancel"));
    (host.querySelector("#unsaved-save") as HTMLButtonElement).focus();
  });
}

export function showV200Toast(message: string, level: "info" | "ok" | "warn" | "error" = "info") {
  let el = document.getElementById("v200-toast") as HTMLDivElement | null;
  if (!el) {
    el = document.createElement("div");
    el.id = "v200-toast";
    document.body.appendChild(el);
  }
  el.className = `v200-toast ${level} show`;
  el.textContent = message;
  clearTimeout((el as any).__t);
  (el as any).__t = setTimeout(() => el!.classList.remove("show"), 3200);
}

