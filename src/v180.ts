import { invoke } from "@tauri-apps/api/core";
import { EditorView } from "@codemirror/view";
import { t, tf } from "./i18n";
import { togglePortableMode } from "./v270";
import { getPluginStates, openPlugins, PLUGIN_API_VERSION, reloadPlugins } from "./v12";

export interface V180Doc {
  id: number;
  name: string;
  path: string | null;
  format: string;
  encoding: string;
  eol: string;
  dirty: boolean;
  size: number;
  editor: EditorView;
}

export interface V180Ctx {
  activeDoc: () => V180Doc | null;
  allDocs: () => V180Doc[];
  getText: (d: V180Doc) => string;
  onSettingsReset: () => Promise<void>;
  notify?: (msg: string) => void;
}

let ctx: V180Ctx | null = null;

export function initV180(c: V180Ctx) {
  ctx = c;
  loadMacrosFromStorage();
}

function escHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function humanBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function formatTs(ms: number): string {
  if (!ms) return "—";
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function docKeyFor(d: V180Doc): string {
  return d.path ? d.path : `scratch:${d.id}:${d.name}`;
}

/* ============================================================================
 * 1. Pure Text Toolbox Transforms, Stats & Checksums
 * ============================================================================ */

export type TextOpId =
  | "sortAsc" | "sortDesc" | "sortNum" | "sortLen"
  | "dedupeUnique" | "dedupeOnlyDups" | "removeEmpty" | "trimLines"
  | "reverseLines" | "numberLines"
  | "upper" | "lower" | "titleCase" | "camelCase" | "snakeCase" | "kebabCase"
  | "jsonPretty" | "jsonMinify"
  | "urlEncode" | "urlDecode" | "base64Encode" | "base64Decode"
  | "htmlEncode" | "htmlDecode";

function splitWords(s: string): string[] {
  return s
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[\-_./\\]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

function transformPerLine(text: string, fn: (line: string) => string): string {
  const sep = text.includes("\r\n") ? "\r\n" : "\n";
  return text.split(/\r?\n/).map(fn).join(sep);
}

function utf8ToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function base64ToUtf8(b64: string): string {
  const bin = atob(b64.trim());
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
}

export function runTextTransform(text: string, op: TextOpId): { out: string; error?: string } {
  const sep = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(/\r?\n/);
  try {
    switch (op) {
      case "sortAsc":
        return { out: [...lines].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" })).join(sep) };
      case "sortDesc":
        return { out: [...lines].sort((a, b) => b.localeCompare(a, undefined, { sensitivity: "base" })).join(sep) };
      case "sortNum":
        return {
          out: [...lines].sort((a, b) => {
            const na = parseFloat(a.replace(/[^0-9.+\-eE]/g, ""));
            const nb = parseFloat(b.replace(/[^0-9.+\-eE]/g, ""));
            if (Number.isNaN(na) && Number.isNaN(nb)) return a.localeCompare(b);
            if (Number.isNaN(na)) return 1;
            if (Number.isNaN(nb)) return -1;
            return na - nb;
          }).join(sep),
        };
      case "sortLen":
        return { out: [...lines].sort((a, b) => a.length - b.length || a.localeCompare(b)).join(sep) };
      case "dedupeUnique": {
        const seen = new Set<string>();
        const res: string[] = [];
        for (const l of lines) {
          if (!seen.has(l)) { seen.add(l); res.push(l); }
        }
        return { out: res.join(sep) };
      }
      case "dedupeOnlyDups": {
        const counts = new Map<string, number>();
        for (const l of lines) counts.set(l, (counts.get(l) ?? 0) + 1);
        const seen = new Set<string>();
        const res: string[] = [];
        for (const l of lines) {
          if ((counts.get(l) ?? 0) > 1 && !seen.has(l)) { seen.add(l); res.push(l); }
        }
        return { out: res.join(sep) };
      }
      case "removeEmpty":
        return { out: lines.filter(l => l.trim().length > 0).join(sep) };
      case "trimLines":
        return { out: lines.map(l => l.trim()).join(sep) };
      case "reverseLines":
        return { out: [...lines].reverse().join(sep) };
      case "numberLines": {
        const w = String(lines.length).length;
        return { out: lines.map((l, i) => `${String(i + 1).padStart(w, " ")}. ${l}`).join(sep) };
      }
      case "upper":
        return { out: text.toUpperCase() };
      case "lower":
        return { out: text.toLowerCase() };
      case "titleCase":
        return { out: text.replace(/\b(\p{L})(\p{L}*)/gu, (_, a, b) => a.toUpperCase() + b.toLowerCase()) };
      case "camelCase":
        return {
          out: transformPerLine(text, line => {
            const ws = splitWords(line);
            if (!ws.length) return line;
            return ws.map((w, i) => i === 0 ? w.toLowerCase() : w[0].toUpperCase() + w.slice(1).toLowerCase()).join("");
          }),
        };
      case "snakeCase":
        return { out: transformPerLine(text, line => splitWords(line).map(w => w.toLowerCase()).join("_") || line) };
      case "kebabCase":
        return { out: transformPerLine(text, line => splitWords(line).map(w => w.toLowerCase()).join("-") || line) };
      case "jsonPretty":
        return { out: JSON.stringify(JSON.parse(text), null, 2) };
      case "jsonMinify":
        return { out: JSON.stringify(JSON.parse(text)) };
      case "urlEncode":
        return { out: encodeURIComponent(text) };
      case "urlDecode":
        return { out: decodeURIComponent(text) };
      case "base64Encode":
        return { out: utf8ToBase64(text) };
      case "base64Decode":
        return { out: base64ToUtf8(text) };
      case "htmlEncode":
        return {
          out: text
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;")
            .replace(/'/g, "&#39;"),
        };
      case "htmlDecode": {
        const el = document.createElement("textarea");
        el.innerHTML = text;
        return { out: el.value };
      }
    }
  } catch (e) {
    return { out: text, error: String(e instanceof Error ? e.message : e) };
  }
}

export function filterLinesText(
  text: string,
  pattern: string,
  mode: "keep" | "remove",
  useRegex: boolean,
  caseSensitive: boolean,
): { out: string; matched: number; total: number; error?: string } {
  const sep = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(/\r?\n/);
  if (!pattern) return { out: text, matched: 0, total: lines.length };
  let testFn: (line: string) => boolean;
  if (useRegex) {
    try {
      const re = new RegExp(pattern, caseSensitive ? "" : "i");
      testFn = l => re.test(l);
    } catch (e) {
      return { out: text, matched: 0, total: lines.length, error: String(e instanceof Error ? e.message : e) };
    }
  } else {
    const needle = caseSensitive ? pattern : pattern.toLowerCase();
    testFn = l => (caseSensitive ? l : l.toLowerCase()).includes(needle);
  }
  let matched = 0;
  const kept: string[] = [];
  for (const l of lines) {
    const hit = testFn(l);
    if (hit) matched++;
    if ((mode === "keep" && hit) || (mode === "remove" && !hit)) kept.push(l);
  }
  return { out: kept.join(sep), matched, total: lines.length };
}

export interface TextStats {
  chars: number;
  words: number;
  lines: number;
  bytes: number;
}

export function computeTextStats(text: string): TextStats {
  const chars = text.length;
  const trimmed = text.trim();
  const words = trimmed ? trimmed.split(/\s+/).length : 0;
  const lines = text.length === 0 ? 0 : text.split(/\r?\n/).length;
  const bytes = new TextEncoder().encode(text).length;
  return { chars, words, lines, bytes };
}

// Instant CRC32 table
const CRC32_TABLE = (() => {
  const tbl = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    tbl[i] = c >>> 0;
  }
  return tbl;
})();

export function crc32Hex(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return ((crc ^ 0xffffffff) >>> 0).toString(16).padStart(8, "0");
}

export async function shaHex(algo: "SHA-1" | "SHA-256", text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  if (typeof crypto !== "undefined" && crypto.subtle) {
    try {
      const buf = await crypto.subtle.digest(algo, bytes);
      return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, "0")).join("");
    } catch { /* fall through */ }
  }
  return "(unavailable in insecure context)";
}

function getTargetRange(doc: V180Doc, preferSelection: boolean): { from: number; to: number; isSelection: boolean; text: string } {
  const sel = doc.editor.state.selection.main;
  if (preferSelection && sel.from !== sel.to) {
    return {
      from: sel.from,
      to: sel.to,
      isSelection: true,
      text: doc.editor.state.sliceDoc(sel.from, sel.to),
    };
  }
  const full = doc.editor.state.doc.toString();
  return { from: 0, to: full.length, isSelection: false, text: full };
}

function dispatchUndoableChange(doc: V180Doc, from: number, to: number, insert: string) {
  doc.editor.dispatch({
    changes: { from, to, insert },
    selection: { anchor: from, head: from + insert.length },
  });
}

export function applyQuickTextTransform(op: TextOpId, label?: string): boolean {
  const doc = ctx?.activeDoc();
  if (!doc) return false;
  const target = getTargetRange(doc, true);
  const res = runTextTransform(target.text, op);
  if (res.error) {
    ctx?.notify?.(`${label ?? op}: ${res.error}`);
    return false;
  }
  dispatchUndoableChange(doc, target.from, target.to, res.out);
  recordMacroStep({ type: "transform", op });
  return true;
}

/* ============================================================================
 * 2. Schweizer-Taschenmesser Text-Toolbox Modal
 * ============================================================================ */

let toolboxModal: HTMLElement | null = null;
let toolboxScope: "auto" | "doc" = "auto";

export function openTextToolbox() {
  const doc = ctx?.activeDoc();
  if (!doc) return;
  if (!toolboxModal) {
    toolboxModal = document.createElement("div");
    toolboxModal.className = "modal-backdrop hidden";
    toolboxModal.id = "toolbox-modal";
    toolboxModal.innerHTML = `
      <div class="modal v18-modal v18-toolbox-modal">
        <div class="v18-head">
          <div>
            <h2>${t("Text Toolbox")}</h2>
            <span class="v18-sub">${t("Swiss Army Knife for line operations, case/encoding & checksums — full Ctrl+Z undo support")}</span>
          </div>
          <div class="v18-scope-pills" role="tablist">
            <button type="button" class="v18-pill active" data-tb-scope="auto">${t("Selection / Auto")}</button>
            <button type="button" class="v18-pill" data-tb-scope="doc">${t("Entire Document")}</button>
          </div>
        </div>

        <div class="v18-stats-bar" id="tb-stats-bar">
          <div class="v18-stat"><span class="v18-stat-k">${t("Scope")}</span><strong id="tb-scope-val">—</strong></div>
          <div class="v18-stat"><span class="v18-stat-k">${t("Chars")}</span><strong id="tb-chars">0</strong></div>
          <div class="v18-stat"><span class="v18-stat-k">${t("Words")}</span><strong id="tb-words">0</strong></div>
          <div class="v18-stat"><span class="v18-stat-k">${t("Lines")}</span><strong id="tb-lines">0</strong></div>
          <div class="v18-stat"><span class="v18-stat-k">${t("UTF-8 Bytes")}</span><strong id="tb-bytes">0</strong></div>
        </div>

        <div class="v18-tabs" role="tablist">
          <button type="button" class="v18-tab active" data-tb-tab="lines">${t("Line Operations")}</button>
          <button type="button" class="v18-tab" data-tb-tab="format">${t("Case & Format")}</button>
          <button type="button" class="v18-tab" data-tb-tab="hashes">${t("Checksums & Hashes")}</button>
        </div>

        <div class="v18-tab-pane active" data-tb-pane="lines">
          <div class="v18-op-grid">
            <button type="button" class="v18-op-btn" data-op="sortAsc">Sort A → Z</button>
            <button type="button" class="v18-op-btn" data-op="sortDesc">Sort Z → A</button>
            <button type="button" class="v18-op-btn" data-op="sortNum">Sort Numeric (0→9)</button>
            <button type="button" class="v18-op-btn" data-op="sortLen">Sort by Length</button>
            <button type="button" class="v18-op-btn" data-op="dedupeUnique">Deduplicate (Keep Unique)</button>
            <button type="button" class="v18-op-btn" data-op="dedupeOnlyDups">Show Duplicates Only</button>
            <button type="button" class="v18-op-btn" data-op="removeEmpty">Remove Empty Lines</button>
            <button type="button" class="v18-op-btn" data-op="trimLines">Trim Whitespace</button>
            <button type="button" class="v18-op-btn" data-op="reverseLines">Reverse Lines</button>
            <button type="button" class="v18-op-btn" data-op="numberLines">Number Lines (1. …)</button>
          </div>

          <div class="v18-filter-box">
            <div class="v18-filter-head">
              <strong>${t("Filter Lines")}</strong>
              <span id="tb-filter-count" class="v18-muted"></span>
            </div>
            <div class="v18-filter-row">
              <input id="tb-filter-input" type="text" placeholder="${t("Text or regex pattern…")}" spellcheck="false" />
              <label class="v18-chk"><input type="checkbox" id="tb-filter-regex" /> Regex</label>
              <label class="v18-chk"><input type="checkbox" id="tb-filter-case" /> Aa</label>
              <button type="button" id="tb-filter-keep" class="primary">${t("Keep Matching")}</button>
              <button type="button" id="tb-filter-remove">${t("Remove Matching")}</button>
            </div>
          </div>
        </div>

        <div class="v18-tab-pane" data-tb-pane="format">
          <div class="v18-section-label">${t("Case Conversion")}</div>
          <div class="v18-op-grid">
            <button type="button" class="v18-op-btn" data-op="upper">UPPERCASE</button>
            <button type="button" class="v18-op-btn" data-op="lower">lowercase</button>
            <button type="button" class="v18-op-btn" data-op="titleCase">Title Case</button>
            <button type="button" class="v18-op-btn" data-op="camelCase">camelCase</button>
            <button type="button" class="v18-op-btn" data-op="snakeCase">snake_case</button>
            <button type="button" class="v18-op-btn" data-op="kebabCase">kebab-case</button>
          </div>
          <div class="v18-section-label" style="margin-top:10px">${t("Encode / Decode & JSON")}</div>
          <div class="v18-op-grid">
            <button type="button" class="v18-op-btn" data-op="jsonPretty">JSON Pretty</button>
            <button type="button" class="v18-op-btn" data-op="jsonMinify">JSON Minify</button>
            <button type="button" class="v18-op-btn" data-op="urlEncode">URL Encode</button>
            <button type="button" class="v18-op-btn" data-op="urlDecode">URL Decode</button>
            <button type="button" class="v18-op-btn" data-op="base64Encode">Base64 Encode</button>
            <button type="button" class="v18-op-btn" data-op="base64Decode">Base64 Decode</button>
            <button type="button" class="v18-op-btn" data-op="htmlEncode">HTML Entities Encode</button>
            <button type="button" class="v18-op-btn" data-op="htmlDecode">HTML Entities Decode</button>
          </div>
        </div>

        <div class="v18-tab-pane" data-tb-pane="hashes">
          <div class="v18-hash-list">
            <div class="v18-hash-row">
              <span class="v18-hash-name">CRC32</span>
              <code id="tb-hash-crc32" class="v18-hash-val">—</code>
              <button type="button" class="v18-copy-btn" data-copy-hash="crc32">${t("Copy")}</button>
            </div>
            <div class="v18-hash-row">
              <span class="v18-hash-name">SHA-1</span>
              <code id="tb-hash-sha1" class="v18-hash-val">—</code>
              <button type="button" class="v18-copy-btn" data-copy-hash="sha1">${t("Copy")}</button>
            </div>
            <div class="v18-hash-row">
              <span class="v18-hash-name">SHA-256</span>
              <code id="tb-hash-sha256" class="v18-hash-val">—</code>
              <button type="button" class="v18-copy-btn" data-copy-hash="sha256">${t("Copy")}</button>
            </div>
          </div>
        </div>

        <div class="v18-foot">
          <span id="tb-status" class="v18-status" role="status"></span>
          <div class="modal-actions" style="margin:0">
            <button type="button" class="primary" id="tb-close">${t("Close")}</button>
          </div>
        </div>
      </div>`;
    document.body.appendChild(toolboxModal);

    toolboxModal.addEventListener("click", e => { if (e.target === toolboxModal) toolboxModal!.classList.add("hidden"); });
    toolboxModal.querySelector("#tb-close")!.addEventListener("click", () => toolboxModal!.classList.add("hidden"));

    // Scope pills
    toolboxModal.querySelectorAll<HTMLButtonElement>("[data-tb-scope]").forEach(btn => {
      btn.addEventListener("click", () => {
        toolboxScope = btn.dataset.tbScope === "doc" ? "doc" : "auto";
        toolboxModal!.querySelectorAll("[data-tb-scope]").forEach(b => b.classList.toggle("active", b === btn));
        void refreshToolboxStats();
      });
    });

    // Tabs
    toolboxModal.querySelectorAll<HTMLButtonElement>("[data-tb-tab]").forEach(btn => {
      btn.addEventListener("click", () => {
        const tab = btn.dataset.tbTab!;
        toolboxModal!.querySelectorAll("[data-tb-tab]").forEach(b => b.classList.toggle("active", b === btn));
        toolboxModal!.querySelectorAll("[data-tb-pane]").forEach(p => p.classList.toggle("active", (p as HTMLElement).dataset.tbPane === tab));
      });
    });

    // Operation buttons
    toolboxModal.querySelectorAll<HTMLButtonElement>("[data-op]").forEach(btn => {
      btn.addEventListener("click", () => {
        const d = ctx?.activeDoc();
        if (!d) return;
        const op = btn.dataset.op as TextOpId;
        const target = getTargetRange(d, toolboxScope === "auto");
        const res = runTextTransform(target.text, op);
        const st = toolboxModal!.querySelector<HTMLElement>("#tb-status")!;
        if (res.error) {
          st.className = "v18-status err";
          st.textContent = `Error: ${res.error}`;
          return;
        }
        dispatchUndoableChange(d, target.from, target.to, res.out);
        recordMacroStep({ type: "transform", op });
        const stats = computeTextStats(res.out);
        st.className = "v18-status ok";
        st.textContent = `Applied "${btn.textContent}" (${stats.lines} lines, ${stats.chars} chars)`;
        void refreshToolboxStats();
      });
    });

    // Filter lines live count & buttons
    const fInput = toolboxModal.querySelector<HTMLInputElement>("#tb-filter-input")!;
    const fRegex = toolboxModal.querySelector<HTMLInputElement>("#tb-filter-regex")!;
    const fCase = toolboxModal.querySelector<HTMLInputElement>("#tb-filter-case")!;
    const updateFilterPreview = () => {
      const d = ctx?.activeDoc();
      const cntEl = toolboxModal!.querySelector<HTMLElement>("#tb-filter-count")!;
      if (!d || !fInput.value) { cntEl.textContent = ""; return; }
      const target = getTargetRange(d, toolboxScope === "auto");
      const r = filterLinesText(target.text, fInput.value, "keep", fRegex.checked, fCase.checked);
      cntEl.textContent = r.error ? `Regex error: ${r.error}` : `${r.matched} / ${r.total} lines match`;
    };
    fInput.addEventListener("input", updateFilterPreview);
    fRegex.addEventListener("change", updateFilterPreview);
    fCase.addEventListener("change", updateFilterPreview);

    const applyFilter = (mode: "keep" | "remove") => {
      const d = ctx?.activeDoc();
      if (!d || !fInput.value) return;
      const target = getTargetRange(d, toolboxScope === "auto");
      const r = filterLinesText(target.text, fInput.value, mode, fRegex.checked, fCase.checked);
      const st = toolboxModal!.querySelector<HTMLElement>("#tb-status")!;
      if (r.error) {
        st.className = "v18-status err";
        st.textContent = `Regex error: ${r.error}`;
        return;
      }
      dispatchUndoableChange(d, target.from, target.to, r.out);
      recordMacroStep({ type: "filter", pattern: fInput.value, mode, useRegex: fRegex.checked, caseSensitive: fCase.checked });
      st.className = "v18-status ok";
      st.textContent = `Filter (${mode}): ${r.matched}/${r.total} lines matched`;
      void refreshToolboxStats();
      updateFilterPreview();
    };
    toolboxModal.querySelector("#tb-filter-keep")!.addEventListener("click", () => applyFilter("keep"));
    toolboxModal.querySelector("#tb-filter-remove")!.addEventListener("click", () => applyFilter("remove"));

    // Copy hash buttons
    toolboxModal.querySelectorAll<HTMLButtonElement>("[data-copy-hash]").forEach(btn => {
      btn.addEventListener("click", async () => {
        const k = btn.dataset.copyHash!;
        const val = toolboxModal!.querySelector(`#tb-hash-${k}`)?.textContent ?? "";
        if (!val || val === "—") return;
        try { await navigator.clipboard.writeText(val); } catch { /* ignore */ }
        const st = toolboxModal!.querySelector<HTMLElement>("#tb-status")!;
        st.className = "v18-status ok";
        st.textContent = `Copied ${k.toUpperCase()} to clipboard`;
      });
    });
  }

  toolboxModal.querySelector<HTMLElement>("#tb-status")!.textContent = "";
  toolboxModal.classList.remove("hidden");
  void refreshToolboxStats();
}

async function refreshToolboxStats() {
  if (!toolboxModal) return;
  const d = ctx?.activeDoc();
  if (!d) return;
  const target = getTargetRange(d, toolboxScope === "auto");
  const s = computeTextStats(target.text);
  toolboxModal.querySelector("#tb-scope-val")!.textContent = target.isSelection ? t("Selection") : t("Document");
  toolboxModal.querySelector("#tb-chars")!.textContent = String(s.chars);
  toolboxModal.querySelector("#tb-words")!.textContent = String(s.words);
  toolboxModal.querySelector("#tb-lines")!.textContent = String(s.lines);
  toolboxModal.querySelector("#tb-bytes")!.textContent = String(s.bytes);
  toolboxModal.querySelector("#tb-hash-crc32")!.textContent = crc32Hex(target.text);
  const [h1, h256] = await Promise.all([shaHex("SHA-1", target.text), shaHex("SHA-256", target.text)]);
  if (toolboxModal) {
    toolboxModal.querySelector("#tb-hash-sha1")!.textContent = h1;
    toolboxModal.querySelector("#tb-hash-sha256")!.textContent = h256;
  }
}

/* ============================================================================
 * 3. Local Document Snapshots / Auto-Backup History
 * ============================================================================ */

export interface SnapshotMeta {
  id: string;
  docKey: string;
  name: string;
  path: string | null;
  reason: string;
  createdAt: number;
  size: number;
  lines: number;
  encoding: string;
  eol: string;
}

export interface SnapshotFull extends SnapshotMeta {
  text: string;
}

export async function captureDocSnapshot(doc: V180Doc, reason: "auto-save" | "manual" = "auto-save"): Promise<SnapshotMeta | null> {
  if (!ctx) return null;
  try {
    const text = ctx.getText(doc);
    // Avoid huge snapshot files for >5 MB buffers
    if (text.length > 5 * 1024 * 1024) return null;
    return await invoke<SnapshotMeta>("snapshot_create", {
      docKey: docKeyFor(doc),
      name: doc.name,
      path: doc.path,
      text,
      encoding: doc.encoding,
      eol: doc.eol,
      reason,
    });
  } catch {
    return null;
  }
}

let snapModal: HTMLElement | null = null;
let snapShowAll = false;
let snapSelected: SnapshotFull | null = null;
let snapItems: SnapshotMeta[] = [];

function buildSimpleLineDiffHtml(snapText: string, curText: string): string {
  const a = snapText.split(/\r?\n/);
  const b = curText.split(/\r?\n/);
  const max = Math.min(Math.max(a.length, b.length), 250);
  const rows: string[] = [];
  for (let i = 0; i < max; i++) {
    const la = a[i];
    const lb = b[i];
    if (la === lb) {
      rows.push(`<div class="v18-diff-line eq"><span class="ln">${i + 1}</span><span>${escHtml(la ?? "")}</span></div>`);
    } else {
      if (la !== undefined) {
        rows.push(`<div class="v18-diff-line snap"><span class="ln">${i + 1}</span><span>- ${escHtml(la)}</span></div>`);
      }
      if (lb !== undefined) {
        rows.push(`<div class="v18-diff-line cur"><span class="ln">${i + 1}</span><span>+ ${escHtml(lb)}</span></div>`);
      }
    }
  }
  if (Math.max(a.length, b.length) > 250) {
    rows.push(`<div class="v18-diff-line eq"><span class="ln">…</span><span>(${Math.max(a.length, b.length) - 250} more lines truncated in preview)</span></div>`);
  }
  return rows.join("");
}

export async function openSnapshotsModal() {
  if (!snapModal) {
    snapModal = document.createElement("div");
    snapModal.className = "modal-backdrop hidden";
    snapModal.id = "snapshots-modal";
    snapModal.innerHTML = `
      <div class="modal v18-modal v18-snap-modal">
        <div class="v18-head">
          <div>
            <h2>${t("Version Snapshots")}</h2>
            <span class="v18-sub">${t("Local auto-save & manual document snapshots with preview and 1-click restore")}</span>
          </div>
          <div style="display:flex;gap:8px;align-items:center">
            <label class="v18-chk"><input type="checkbox" id="snap-all-docs" /> ${t("All documents")}</label>
            <button type="button" id="snap-take-now" class="primary">${t("+ Take Snapshot")}</button>
          </div>
        </div>
        <div class="v18-snap-body">
          <div class="v18-snap-list" id="snap-list"></div>
          <div class="v18-snap-preview-wrap">
            <div class="v18-snap-preview-head">
              <span id="snap-preview-meta" class="v18-muted">${t("Select a snapshot to inspect")}</span>
              <div class="v18-scope-pills">
                <button type="button" class="v18-pill active" data-snap-view="preview">${t("Preview")}</button>
                <button type="button" class="v18-pill" data-snap-view="diff">${t("Diff vs Current")}</button>
              </div>
            </div>
            <div id="snap-preview-content" class="v18-snap-preview"></div>
          </div>
        </div>
        <div class="v18-foot">
          <span id="snap-status" class="v18-status"></span>
          <div class="modal-actions" style="margin:0">
            <button type="button" id="snap-delete" class="danger-soft" disabled>${t("Delete")}</button>
            <button type="button" id="snap-restore" class="primary" disabled>${t("Restore to Editor")}</button>
            <button type="button" id="snap-close">${t("Close")}</button>
          </div>
        </div>
      </div>`;
    document.body.appendChild(snapModal);
    snapModal.addEventListener("click", e => { if (e.target === snapModal) snapModal!.classList.add("hidden"); });
    snapModal.querySelector("#snap-close")!.addEventListener("click", () => snapModal!.classList.add("hidden"));
    snapModal.querySelector<HTMLInputElement>("#snap-all-docs")!.addEventListener("change", e => {
      snapShowAll = (e.target as HTMLInputElement).checked;
      void reloadSnapshotsList();
    });
    snapModal.querySelector("#snap-take-now")!.addEventListener("click", async () => {
      const d = ctx?.activeDoc();
      if (!d) return;
      const meta = await captureDocSnapshot(d, "manual");
      const st = snapModal!.querySelector<HTMLElement>("#snap-status")!;
      if (meta) {
        st.className = "v18-status ok";
        st.textContent = `Snapshot saved (${meta.lines} lines, ${humanBytes(meta.size)})`;
        await reloadSnapshotsList(meta.id);
      } else {
        st.className = "v18-status err";
        st.textContent = t("Could not create snapshot");
      }
    });
    snapModal.querySelectorAll<HTMLButtonElement>("[data-snap-view]").forEach(btn => {
      btn.addEventListener("click", () => {
        snapModal!.querySelectorAll("[data-snap-view]").forEach(b => b.classList.toggle("active", b === btn));
        renderSnapshotPreview();
      });
    });
    snapModal.querySelector("#snap-restore")!.addEventListener("click", () => {
      const d = ctx?.activeDoc();
      if (!d || !snapSelected) return;
      const full = d.editor.state.doc.toString();
      dispatchUndoableChange(d, 0, full.length, snapSelected.text);
      const st = snapModal!.querySelector<HTMLElement>("#snap-status")!;
      st.className = "v18-status ok";
      st.textContent = `Restored snapshot from ${formatTs(snapSelected.createdAt)} (Ctrl+Z to undo)`;
    });
    snapModal.querySelector("#snap-delete")!.addEventListener("click", async () => {
      if (!snapSelected) return;
      try {
        await invoke("snapshot_delete", { docKey: snapSelected.docKey, id: snapSelected.id });
        snapSelected = null;
        await reloadSnapshotsList();
      } catch (e) {
        const st = snapModal!.querySelector<HTMLElement>("#snap-status")!;
        st.className = "v18-status err";
        st.textContent = String(e);
      }
    });
  }
  snapModal.querySelector<HTMLElement>("#snap-status")!.textContent = "";
  snapModal.classList.remove("hidden");
  await reloadSnapshotsList();
}

async function reloadSnapshotsList(selectId?: string) {
  if (!snapModal) return;
  const d = ctx?.activeDoc();
  const docKey = !snapShowAll && d ? docKeyFor(d) : null;
  try {
    snapItems = await invoke<SnapshotMeta[]>("snapshot_list", { docKey });
  } catch {
    snapItems = [];
  }
  const listEl = snapModal.querySelector<HTMLElement>("#snap-list")!;
  listEl.innerHTML = "";
  if (!snapItems.length) {
    listEl.innerHTML = `<div class="v18-empty">${t("No snapshots yet. Click “+ Take Snapshot” or save the document.")}</div>`;
    snapSelected = null;
    renderSnapshotPreview();
    return;
  }
  const targetId = selectId ?? snapSelected?.id ?? snapItems[0].id;
  for (const item of snapItems) {
    const row = document.createElement("button");
    row.type = "button";
    row.className = "v18-snap-item" + (item.id === targetId ? " active" : "");
    row.innerHTML = `
      <div class="v18-snap-item-top">
        <span class="v18-snap-time">${escHtml(formatTs(item.createdAt))}</span>
        <span class="v18-badge ${item.reason === "manual" ? "v18-badge-accent" : ""}">${escHtml(item.reason)}</span>
      </div>
      <div class="v18-snap-item-sub">${escHtml(item.name)} · ${item.lines} lines · ${humanBytes(item.size)}</div>`;
    row.addEventListener("click", () => {
      listEl.querySelectorAll(".v18-snap-item").forEach(el => el.classList.remove("active"));
      row.classList.add("active");
      void selectSnapshot(item);
    });
    listEl.appendChild(row);
  }
  const initial = snapItems.find(x => x.id === targetId) ?? snapItems[0];
  await selectSnapshot(initial);
}

async function selectSnapshot(meta: SnapshotMeta) {
  try {
    snapSelected = await invoke<SnapshotFull>("snapshot_read", { docKey: meta.docKey, id: meta.id });
  } catch {
    snapSelected = null;
  }
  renderSnapshotPreview();
}

function renderSnapshotPreview() {
  if (!snapModal) return;
  const metaEl = snapModal.querySelector<HTMLElement>("#snap-preview-meta")!;
  const contentEl = snapModal.querySelector<HTMLElement>("#snap-preview-content")!;
  const restoreBtn = snapModal.querySelector<HTMLButtonElement>("#snap-restore")!;
  const delBtn = snapModal.querySelector<HTMLButtonElement>("#snap-delete")!;
  if (!snapSelected) {
    metaEl.textContent = t("No snapshot selected");
    contentEl.innerHTML = "";
    restoreBtn.disabled = true;
    delBtn.disabled = true;
    return;
  }
  restoreBtn.disabled = !ctx?.activeDoc();
  delBtn.disabled = false;
  metaEl.textContent = `${snapSelected.name} · ${formatTs(snapSelected.createdAt)} · ${snapSelected.lines} lines · ${snapSelected.encoding.toUpperCase()} / ${snapSelected.eol}`;
  const viewMode = snapModal.querySelector<HTMLElement>("[data-snap-view].active")?.dataset.snapView ?? "preview";
  if (viewMode === "diff" && ctx?.activeDoc()) {
    contentEl.innerHTML = `<div class="v18-diff-wrap">${buildSimpleLineDiffHtml(snapSelected.text, ctx.getText(ctx.activeDoc()!))}</div>`;
  } else {
    contentEl.innerHTML = `<pre class="v18-snap-pre">${escHtml(snapSelected.text.slice(0, 60000))}</pre>`;
  }
}

/* ============================================================================
 * 4. Diagnostics & Health Panel
 * ============================================================================ */

export interface DiagnosticsInfo {
  version: string;
  apiVersion: string;
  platform: string;
  arch: string;
  portable: boolean;
  portableReason: string | null;
  exeDir: string;
  appDir: string;
  settingsPath: string;
  crashDir: string;
  pluginsDir: string;
  snapshotsDir: string;
  backupsDir: string;
  crashCount: number;
  pluginCount: number;
  snapshotCount: number;
  backupCount: number;
  settingsBytes: number;
}

let diagModal: HTMLElement | null = null;
let lastDiag: DiagnosticsInfo | null = null;

export async function openDiagnosticsModal() {
  if (!diagModal) {
    diagModal = document.createElement("div");
    diagModal.className = "modal-backdrop hidden";
    diagModal.id = "diagnostics-modal";
    diagModal.innerHTML = `
      <div class="modal v18-modal v18-diag-modal">
        <div class="v18-head">
          <div>
            <h2>${t("Diagnostics & Health")}</h2>
            <span class="v18-sub">${t("Runtime mode, storage paths, plugin isolation & recovery controls")}</span>
          </div>
          <span id="diag-mode-badge" class="v18-badge">Installed</span>
        </div>
        <div class="v18-kpi-grid" id="diag-kpis"></div>
        <div class="v18-path-table" id="diag-paths"></div>
        <div class="v18-diag-actions">
          <button type="button" id="diag-open-data">${t("Open Data Folder")}</button>
          <button type="button" id="diag-open-crash">${t("Open Crash Folder")}</button>
          <button type="button" id="diag-toggle-portable">${t("Toggle Portable Mode")}</button>
          <button type="button" id="diag-copy-report">${t("Copy Report")}</button>
          <button type="button" id="diag-reset-settings" class="danger-soft">${t("Reset Settings")}</button>
        </div>
        <div class="v18-foot">
          <span id="diag-status" class="v18-status"></span>
          <div class="modal-actions" style="margin:0">
            <button type="button" id="diag-refresh">${t("Refresh")}</button>
            <button type="button" class="primary" id="diag-close">${t("Close")}</button>
          </div>
        </div>
      </div>`;
    document.body.appendChild(diagModal);
    diagModal.addEventListener("click", e => { if (e.target === diagModal) diagModal!.classList.add("hidden"); });
    diagModal.querySelector("#diag-close")!.addEventListener("click", () => diagModal!.classList.add("hidden"));
    diagModal.querySelector("#diag-refresh")!.addEventListener("click", () => void refreshDiagnostics());
    diagModal.querySelector("#diag-open-data")!.addEventListener("click", () => { invoke("open_app_dir").catch(console.error); });
    diagModal.querySelector("#diag-open-crash")!.addEventListener("click", () => { invoke("open_crash_dir").catch(console.error); });
    diagModal.querySelector("#diag-toggle-portable")!.addEventListener("click", async () => {
      if (!lastDiag) return;
      const st = diagModal!.querySelector<HTMLElement>("#diag-status")!;
      try {
        const next = await togglePortableMode(beforePortableSwitch ?? undefined);
        if (!next) return;
        st.className = "v18-status ok";
        st.textContent = next.portable
          ? tf("Portable mode enabled (data in {dir})", { dir: next.appDir })
          : tf("Installed mode enabled (data in {dir})", { dir: next.appDir });
        await refreshDiagnostics();
      } catch (e) {
        st.className = "v18-status err";
        st.textContent = String(e);
      }
    });
    diagModal.querySelector("#diag-copy-report")!.addEventListener("click", async () => {
      if (!lastDiag) return;
      const report = JSON.stringify({
        ...lastDiag,
        openTabs: ctx?.allDocs().length ?? 0,
        dirtyTabs: ctx?.allDocs().filter(d => d.dirty).length ?? 0,
        plugins: getPluginStates(),
      }, null, 2);
      try { await navigator.clipboard.writeText(report); } catch { /* ignore */ }
      const st = diagModal!.querySelector<HTMLElement>("#diag-status")!;
      st.className = "v18-status ok";
      st.textContent = t("Diagnostics report copied to clipboard");
    });
    diagModal.querySelector("#diag-reset-settings")!.addEventListener("click", async () => {
      const st = diagModal!.querySelector<HTMLElement>("#diag-status")!;
      try {
        await invoke("reset_settings_file");
        await ctx?.onSettingsReset();
        st.className = "v18-status ok";
        st.textContent = t("Settings reset to defaults");
        await refreshDiagnostics();
      } catch (e) {
        st.className = "v18-status err";
        st.textContent = String(e);
      }
    });
  }
  diagModal.querySelector<HTMLElement>("#diag-status")!.textContent = "";
  diagModal.classList.remove("hidden");
  await refreshDiagnostics();
}

async function refreshDiagnostics() {
  if (!diagModal) return;
  try {
    lastDiag = await invoke<DiagnosticsInfo>("diagnostics_info");
  } catch {
    lastDiag = {
      version: "1.8.0",
      apiVersion: PLUGIN_API_VERSION,
      platform: "windows",
      arch: "x86_64",
      portable: false,
      portableReason: null,
      exeDir: "—",
      appDir: "—",
      settingsPath: "—",
      crashDir: "—",
      pluginsDir: "—",
      snapshotsDir: "—",
      backupsDir: "—",
      crashCount: 0,
      pluginCount: 0,
      snapshotCount: 0,
      backupCount: 0,
      settingsBytes: 0,
    };
  }
  const docs = ctx?.allDocs() ?? [];
  const dirtyCount = docs.filter(d => d.dirty).length;
  const totalBufBytes = docs.reduce((acc, d) => acc + d.size, 0);
  const plugins = getPluginStates();
  const okPlugins = plugins.filter(p => p.status === "ok").length;
  const errPlugins = plugins.filter(p => p.status === "error").length;

  const badge = diagModal.querySelector<HTMLElement>("#diag-mode-badge")!;
  badge.className = "v18-badge " + (lastDiag.portable ? "v18-badge-accent" : "v18-badge-ok");
  badge.textContent = lastDiag.portable
    ? `Portable (${lastDiag.portableReason ?? "flag"})`
    : "Installed Mode";

  const kpis = diagModal.querySelector<HTMLElement>("#diag-kpis")!;
  kpis.innerHTML = [
    { k: "HexPad Version", v: `v${lastDiag.version}`, sub: `${lastDiag.platform} / ${lastDiag.arch}` },
    { k: "Plugin API", v: `v${lastDiag.apiVersion} STABLE`, sub: `${okPlugins} loaded · ${errPlugins} errors` },
    { k: "Open Tabs", v: `${docs.length}`, sub: `${dirtyCount} unsaved · ${humanBytes(totalBufBytes)}` },
    { k: "Snapshots & Backups", v: `${lastDiag.snapshotCount} / ${lastDiag.backupCount}`, sub: `${lastDiag.crashCount} crash logs` },
  ].map(c => `<div class="v18-kpi"><span class="v18-kpi-k">${escHtml(c.k)}</span><strong class="v18-kpi-v">${escHtml(c.v)}</strong><span class="v18-kpi-sub">${escHtml(c.sub)}</span></div>`).join("");

  const paths = diagModal.querySelector<HTMLElement>("#diag-paths")!;
  const rows: [string, string][] = [
    ["App Data Dir", lastDiag.appDir],
    ["Settings File", `${lastDiag.settingsPath} (${humanBytes(lastDiag.settingsBytes)})`],
    ["Snapshots Dir", lastDiag.snapshotsDir],
    ["Plugins Dir", lastDiag.pluginsDir],
    ["Crash Dir", lastDiag.crashDir],
    ["Executable Dir", lastDiag.exeDir],
  ];
  paths.innerHTML = rows.map(([k, v]) => `<div class="v18-path-row"><span>${escHtml(k)}</span><code title="${escHtml(v)}">${escHtml(v)}</code></div>`).join("");
}

/* ============================================================================
 * 5. Macro Recorder (Editable as Scripts)
 * ============================================================================ */

export type MacroStep =
  | { type: "transform"; op: TextOpId }
  | { type: "filter"; pattern: string; mode: "keep" | "remove"; useRegex: boolean; caseSensitive: boolean }
  | { type: "replace"; find: string; replace: string; useRegex?: boolean; caseSensitive?: boolean };

export interface SavedMacro {
  name: string;
  steps: MacroStep[];
}

const MACRO_STORAGE_KEY = "hexpad.v180.macros";
let savedMacros: SavedMacro[] = [];
let macroRecording = false;
let recordedSteps: MacroStep[] = [];
let macroModal: HTMLElement | null = null;

function loadMacrosFromStorage() {
  try {
    const raw = localStorage.getItem(MACRO_STORAGE_KEY);
    if (raw) {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) savedMacros = arr;
    }
  } catch { /* ignore */ }
}

function saveMacrosToStorage() {
  try { localStorage.setItem(MACRO_STORAGE_KEY, JSON.stringify(savedMacros)); } catch { /* ignore */ }
}

export function getSavedMacros(): SavedMacro[] { return savedMacros; }
export function setSavedMacros(list: SavedMacro[]) {
  savedMacros = Array.isArray(list) ? list : [];
  saveMacrosToStorage();
}

export function recordMacroStep(step: MacroStep) {
  if (!macroRecording) return;
  recordedSteps.push(step);
  if (macroModal && !macroModal.classList.contains("hidden")) {
    const ta = macroModal.querySelector<HTMLTextAreaElement>("#macro-script");
    if (ta) ta.value = JSON.stringify(recordedSteps, null, 2);
  }
}

export function executeMacroSteps(doc: V180Doc, steps: MacroStep[]): { applied: number; error?: string } {
  const target = getTargetRange(doc, true);
  let cur = target.text;
  let applied = 0;
  for (const s of steps) {
    if (s.type === "transform") {
      const r = runTextTransform(cur, s.op);
      if (r.error) return { applied, error: r.error };
      cur = r.out;
      applied++;
    } else if (s.type === "filter") {
      const r = filterLinesText(cur, s.pattern, s.mode, s.useRegex, s.caseSensitive);
      if (r.error) return { applied, error: r.error };
      cur = r.out;
      applied++;
    } else if (s.type === "replace") {
      try {
        if (s.useRegex) {
          const re = new RegExp(s.find, s.caseSensitive ? "g" : "gi");
          cur = cur.replace(re, s.replace);
        } else {
          cur = cur.split(s.find).join(s.replace);
        }
        applied++;
      } catch (e) {
        return { applied, error: String(e) };
      }
    }
  }
  dispatchUndoableChange(doc, target.from, target.to, cur);
  return { applied };
}

export function openMacroModal() {
  if (!macroModal) {
    macroModal = document.createElement("div");
    macroModal.className = "modal-backdrop hidden";
    macroModal.id = "macro-modal";
    macroModal.innerHTML = `
      <div class="modal v18-modal v18-macro-modal">
        <div class="v18-head">
          <div>
            <h2>${t("Macro Recorder")}</h2>
            <span class="v18-sub">${t("Record Text Toolbox steps or edit macro scripts directly as JSON")}</span>
          </div>
          <button type="button" id="macro-rec-btn">${t("● Start Recording")}</button>
        </div>
        <div class="v18-macro-grid">
          <div class="v18-macro-left">
            <div class="v18-section-label">${t("Saved Macros")}</div>
            <div id="macro-list" class="v18-snap-list" style="max-height:220px"></div>
          </div>
          <div class="v18-macro-right">
            <label class="v18-field">
              <span>${t("Macro Name")}</span>
              <input id="macro-name" type="text" placeholder="e.g. Clean & Sort Lines" />
            </label>
            <label class="v18-field" style="margin-top:8px">
              <span>${t("Editable Macro Script (JSON)")}</span>
              <textarea id="macro-script" rows="8" spellcheck="false"></textarea>
            </label>
          </div>
        </div>
        <div class="v18-foot">
          <span id="macro-status" class="v18-status"></span>
          <div class="modal-actions" style="margin:0">
            <button type="button" id="macro-save">${t("Save Macro")}</button>
            <label style="display:inline-flex;align-items:center;gap:4px;font-size:12px"><span>${t("Repeat")}</span><input id="macro-repeat" type="number" min="1" max="500" value="1" style="width:54px;padding:3px 6px" /></label>
            <button type="button" id="macro-run" class="primary">${t("Run on Editor")}</button>
            <button type="button" id="macro-close">${t("Close")}</button>
          </div>
        </div>
      </div>`;
    document.body.appendChild(macroModal);
    macroModal.addEventListener("click", e => { if (e.target === macroModal) macroModal!.classList.add("hidden"); });
    macroModal.querySelector("#macro-close")!.addEventListener("click", () => macroModal!.classList.add("hidden"));

    const recBtn = macroModal.querySelector<HTMLButtonElement>("#macro-rec-btn")!;
    recBtn.addEventListener("click", () => {
      macroRecording = !macroRecording;
      if (macroRecording) recordedSteps = [];
      recBtn.textContent = macroRecording ? t("■ Stop Recording") : t("● Start Recording");
      recBtn.classList.toggle("danger-soft", macroRecording);
    });

    macroModal.querySelector("#macro-save")!.addEventListener("click", () => {
      const name = macroModal!.querySelector<HTMLInputElement>("#macro-name")!.value.trim() || "Untitled Macro";
      const raw = macroModal!.querySelector<HTMLTextAreaElement>("#macro-script")!.value;
      const st = macroModal!.querySelector<HTMLElement>("#macro-status")!;
      try {
        const steps = JSON.parse(raw);
        if (!Array.isArray(steps)) throw new Error("Script must be a JSON array of steps");
        const idx = savedMacros.findIndex(m => m.name === name);
        if (idx >= 0) savedMacros[idx] = { name, steps };
        else savedMacros.push({ name, steps });
        saveMacrosToStorage();
        renderMacroList();
        st.className = "v18-status ok";
        st.textContent = `Saved macro "${name}" (${steps.length} steps)`;
      } catch (e) {
        st.className = "v18-status err";
        st.textContent = String(e instanceof Error ? e.message : e);
      }
    });

    macroModal.querySelector("#macro-run")!.addEventListener("click", () => {
      const d = ctx?.activeDoc();
      const st = macroModal!.querySelector<HTMLElement>("#macro-status")!;
      if (!d) return;
      try {
        const steps = JSON.parse(macroModal!.querySelector<HTMLTextAreaElement>("#macro-script")!.value);
        if (!Array.isArray(steps)) throw new Error("Script must be a JSON array");
        const times = Math.max(1, Math.min(500, parseInt(macroModal!.querySelector<HTMLInputElement>("#macro-repeat")?.value || "1", 10) || 1));
        let totalApplied = 0;
        let lastErr: string | undefined;
        for (let k = 0; k < times; k++) {
          const r = executeMacroSteps(d, steps);
          if (r.error) { lastErr = r.error; break; }
          totalApplied += r.applied;
        }
        if (lastErr) { st.className = "v18-status err"; st.textContent = lastErr; }
        else { st.className = "v18-status ok"; st.textContent = times > 1 ? `${t("Executed")} ${totalApplied} (${times}×) (Ctrl+Z)` : `${t("Executed")} ${totalApplied} (Ctrl+Z)`; }
      } catch (e) {
        st.className = "v18-status err";
        st.textContent = String(e instanceof Error ? e.message : e);
      }
    });
  }
  const ta = macroModal.querySelector<HTMLTextAreaElement>("#macro-script")!;
  if (!ta.value.trim()) {
    ta.value = JSON.stringify(recordedSteps.length ? recordedSteps : [
      { type: "transform", op: "trimLines" },
      { type: "transform", op: "removeEmpty" },
      { type: "transform", op: "sortAsc" },
      { type: "transform", op: "dedupeUnique" },
    ], null, 2);
  }
  renderMacroList();
  macroModal.classList.remove("hidden");
}

function renderMacroList() {
  if (!macroModal) return;
  const list = macroModal.querySelector<HTMLElement>("#macro-list")!;
  list.innerHTML = "";
  if (!savedMacros.length) {
    list.innerHTML = `<div class="v18-empty">${t("No saved macros yet")}</div>`;
    return;
  }
  for (const m of savedMacros) {
    const row = document.createElement("button");
    row.type = "button";
    row.className = "v18-snap-item";
    row.innerHTML = `<div class="v18-snap-item-top"><strong>${escHtml(m.name)}</strong><span class="v18-badge">${m.steps.length} steps</span></div>`;
    row.addEventListener("click", () => {
      macroModal!.querySelector<HTMLInputElement>("#macro-name")!.value = m.name;
      macroModal!.querySelector<HTMLTextAreaElement>("#macro-script")!.value = JSON.stringify(m.steps, null, 2);
    });
    list.appendChild(row);
  }
}

/* ============================================================================
 * 6. JSON-Schema Validation (Offline Subset)
 * ============================================================================ */

export interface SchemaError {
  path: string;
  message: string;
}

export function validateJsonAgainstSchema(data: unknown, schema: Record<string, any>, path = "$", out: SchemaError[] = []): SchemaError[] {
  if (!schema || typeof schema !== "object") return out;
  if (schema.type) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    const actual = data === null ? "null" : Array.isArray(data) ? "array" : typeof data;
    const matches = types.some((tp: string) =>
      tp === actual || (tp === "integer" && typeof data === "number" && Number.isInteger(data))
    );
    if (!matches) {
      out.push({ path, message: `Expected type ${types.join("|")}, got ${actual}` });
      return out;
    }
  }
  if ("const" in schema && JSON.stringify(data) !== JSON.stringify(schema.const)) {
    out.push({ path, message: `Expected constant value ${JSON.stringify(schema.const)}` });
  }
  if (Array.isArray(schema.enum) && !schema.enum.some((e: unknown) => JSON.stringify(e) === JSON.stringify(data))) {
    out.push({ path, message: `Value not in enum [${schema.enum.map((e: unknown) => JSON.stringify(e)).join(", ")}]` });
  }
  if (typeof data === "string") {
    if (typeof schema.minLength === "number" && data.length < schema.minLength) {
      out.push({ path, message: `String length ${data.length} < minLength ${schema.minLength}` });
    }
    if (typeof schema.maxLength === "number" && data.length > schema.maxLength) {
      out.push({ path, message: `String length ${data.length} > maxLength ${schema.maxLength}` });
    }
    if (typeof schema.pattern === "string") {
      try {
        if (!new RegExp(schema.pattern).test(data)) out.push({ path, message: `Does not match pattern /${schema.pattern}/` });
      } catch { /* invalid regex in schema */ }
    }
  }
  if (typeof data === "number") {
    if (typeof schema.minimum === "number" && data < schema.minimum) out.push({ path, message: `${data} < minimum ${schema.minimum}` });
    if (typeof schema.maximum === "number" && data > schema.maximum) out.push({ path, message: `${data} > maximum ${schema.maximum}` });
  }
  if (Array.isArray(data)) {
    if (typeof schema.minItems === "number" && data.length < schema.minItems) out.push({ path, message: `Array length ${data.length} < minItems ${schema.minItems}` });
    if (typeof schema.maxItems === "number" && data.length > schema.maxItems) out.push({ path, message: `Array length ${data.length} > maxItems ${schema.maxItems}` });
    if (schema.items && typeof schema.items === "object") {
      data.forEach((item, idx) => validateJsonAgainstSchema(item, schema.items, `${path}[${idx}]`, out));
    }
  }
  if (data && typeof data === "object" && !Array.isArray(data)) {
    const obj = data as Record<string, unknown>;
    if (Array.isArray(schema.required)) {
      for (const req of schema.required) {
        if (!(req in obj)) out.push({ path: `${path}.${req}`, message: `Missing required property "${req}"` });
      }
    }
    const props = (schema.properties && typeof schema.properties === "object") ? schema.properties : {};
    for (const [k, v] of Object.entries(obj)) {
      if (k in props) {
        validateJsonAgainstSchema(v, props[k], `${path}.${k}`, out);
      } else if (schema.additionalProperties === false) {
        out.push({ path: `${path}.${k}`, message: `Additional property "${k}" is not allowed` });
      }
    }
  }
  return out;
}

let schemaModal: HTMLElement | null = null;

export function openJsonSchemaModal() {
  if (!schemaModal) {
    schemaModal = document.createElement("div");
    schemaModal.className = "modal-backdrop hidden";
    schemaModal.id = "json-schema-modal";
    schemaModal.innerHTML = `
      <div class="modal v18-modal v18-schema-modal">
        <div class="v18-head">
          <div>
            <h2>${t("JSON Schema Validator (Offline)")}</h2>
            <span class="v18-sub">${t("Validate the active document against a JSON Schema (Draft-07 / 2020-12 subset)")}</span>
          </div>
        </div>
        <label class="v18-field">
          <span>${t("JSON Schema")}</span>
          <textarea id="jsch-input" rows="8" spellcheck="false"></textarea>
        </label>
        <div id="jsch-results" class="v18-schema-results"></div>
        <div class="v18-foot">
          <span id="jsch-status" class="v18-status"></span>
          <div class="modal-actions" style="margin:0">
            <button type="button" id="jsch-validate" class="primary">${t("Validate Active Tab")}</button>
            <button type="button" id="jsch-close">${t("Close")}</button>
          </div>
        </div>
      </div>`;
    document.body.appendChild(schemaModal);
    schemaModal.addEventListener("click", e => { if (e.target === schemaModal) schemaModal!.classList.add("hidden"); });
    schemaModal.querySelector("#jsch-close")!.addEventListener("click", () => schemaModal!.classList.add("hidden"));
    schemaModal.querySelector("#jsch-validate")!.addEventListener("click", () => runSchemaValidation());
  }
  const ta = schemaModal.querySelector<HTMLTextAreaElement>("#jsch-input")!;
  if (!ta.value.trim()) {
    ta.value = JSON.stringify({
      type: "object",
      required: ["name", "version"],
      properties: {
        name: { type: "string", minLength: 1 },
        version: { type: "string", pattern: "^\\d+\\.\\d+\\.\\d+$" },
      },
    }, null, 2);
  }
  schemaModal.classList.remove("hidden");
  runSchemaValidation();
}

function runSchemaValidation() {
  if (!schemaModal) return;
  const d = ctx?.activeDoc();
  const resEl = schemaModal.querySelector<HTMLElement>("#jsch-results")!;
  const st = schemaModal.querySelector<HTMLElement>("#jsch-status")!;
  if (!d) { st.className = "v18-status err"; st.textContent = t("No active document"); return; }
  let docVal: unknown;
  let schemaVal: Record<string, any>;
  try { docVal = JSON.parse(ctx!.getText(d)); }
  catch (e) {
    st.className = "v18-status err";
    st.textContent = `Active document is not valid JSON: ${e instanceof Error ? e.message : e}`;
    resEl.innerHTML = "";
    return;
  }
  try { schemaVal = JSON.parse(schemaModal.querySelector<HTMLTextAreaElement>("#jsch-input")!.value); }
  catch (e) {
    st.className = "v18-status err";
    st.textContent = `Schema is not valid JSON: ${e instanceof Error ? e.message : e}`;
    resEl.innerHTML = "";
    return;
  }
  const errs = validateJsonAgainstSchema(docVal, schemaVal);
  if (!errs.length) {
    st.className = "v18-status ok";
    st.textContent = t("Valid — 0 schema errors");
    resEl.innerHTML = `<div class="v18-empty" style="color:var(--ok,#2e9b5f)">✓ Document matches JSON Schema.</div>`;
  } else {
    st.className = "v18-status err";
    st.textContent = `${errs.length} validation error(s) found`;
    resEl.innerHTML = errs.map(e => `<div class="v18-path-row"><code>${escHtml(e.path)}</code><span>${escHtml(e.message)}</span></div>`).join("");
  }
}

/* ============================================================================
 * 7. Settings → Backup & Data (Longevity) Live Refresh
 * ============================================================================ */

let beforePortableSwitch: (() => Promise<void>) | null = null;
export function setBeforePortableSwitch(fn: () => Promise<void>) { beforePortableSwitch = fn; }
let pluginHost: { list: () => Promise<{ enabled: boolean }[]>; manage: () => void; reload: () => Promise<unknown> } | null = null;
export function setSettingsPluginHost(h: NonNullable<typeof pluginHost>) { pluginHost = h; }

export async function refreshSettingsLongevity() {
  const badge = document.querySelector<HTMLElement>("#set-portable-badge");
  const pathEl = document.querySelector<HTMLElement>("#set-portable-path");
  const plgSummary = document.querySelector<HTMLElement>("#set-plugin-api-summary");
  if (!badge || !pathEl || !plgSummary) return;

  try {
    const ps = await invoke<{ portable: boolean; reason: string | null; appDir: string }>("portable_status");
    badge.className = "v18-badge " + (ps.portable ? "v18-badge-accent" : "v18-badge-ok");
    badge.textContent = ps.portable ? `${t("Portable")} (${ps.reason ?? "flag"})` : t("Installed");
    const btn = document.querySelector<HTMLElement>("#set-portable-toggle");
    if (btn) btn.textContent = ps.portable ? t("Switch to Installed") : t("Switch to Portable");
    pathEl.textContent = ps.appDir;
    pathEl.title = ps.appDir;
  } catch {
    badge.textContent = t("Installed");
    pathEl.textContent = "—";
  }

  const legacy = getPluginStates();
  let list: { enabled: boolean }[] = [];
  try { list = pluginHost ? await pluginHost.list() : []; } catch { list = []; }
  const total = list.length + legacy.length;
  const ok = list.filter(p => p.enabled).length + legacy.filter(p => p.status === "ok").length;
  plgSummary.textContent = tf("API v{ver} · {n} installed ({a} active)", { ver: "2.7.1", n: total, a: ok });
}

export function wireSettingsLongevityButtons() {
  document.querySelector("#set-portable-toggle")?.addEventListener("click", async () => {
    try {
      const msg = document.querySelector<HTMLElement>("#set-portable-msg");
      if (msg) msg.textContent = "";
      const next = await togglePortableMode(beforePortableSwitch ?? undefined);
      await refreshSettingsLongevity();
      if (msg && next) msg.textContent = next.portable ? t("Portable mode is now active.") : t("Installed mode is now active.");
    } catch (e) {
      console.error(e);
      const msg = document.querySelector<HTMLElement>("#set-portable-msg");
      if (msg) msg.textContent = tf("Could not switch mode: {err}", { err: String(e) });
    }
  });
  document.querySelector("#set-plugin-manage")?.addEventListener("click", () => {
    document.querySelector("#settings-modal")?.classList.add("hidden");
    if (pluginHost) pluginHost.manage(); else openPlugins();
  });
  document.querySelector("#set-plugin-reload")?.addEventListener("click", async () => {
    await reloadPlugins();
    await pluginHost?.reload();
    await refreshSettingsLongevity();
  });
  document.querySelector("#set-open-snapshots")?.addEventListener("click", () => {
    document.querySelector("#settings-modal")?.classList.add("hidden");
    void openSnapshotsModal();
  });
  document.querySelector("#set-open-diag")?.addEventListener("click", () => {
    document.querySelector("#settings-modal")?.classList.add("hidden");
    void openDiagnosticsModal();
  });
}

export function closeV180Modals() {
  for (const m of [toolboxModal, snapModal, diagModal, macroModal, schemaModal]) {
    m?.classList.add("hidden");
  }
}


export function toggleMacroRecordingQuick(): boolean {
  macroRecording = !macroRecording;
  if (macroRecording) recordedSteps = [];
  if (macroModal) {
    const recBtn = macroModal.querySelector<HTMLButtonElement>("#macro-rec-btn");
    if (recBtn) {
      recBtn.textContent = macroRecording ? t("■ Stop Recording") : t("● Start Recording");
      recBtn.classList.toggle("danger-soft", macroRecording);
    }
  }
  return macroRecording;
}

export function playLastMacroQuick(): { ok: boolean; message: string } {
  const d = ctx?.activeDoc();
  if (!d) return { ok: false, message: t("No active document") };
  const steps = recordedSteps.length ? recordedSteps : (savedMacros[savedMacros.length - 1]?.steps ?? []);
  if (!steps.length) return { ok: false, message: t("No saved macros yet") };
  const r = executeMacroSteps(d, steps);
  if (r.error) return { ok: false, message: r.error };
  return { ok: true, message: `${t("Executed")} ${r.applied}` };
}
