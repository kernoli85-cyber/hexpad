import { invoke } from "@tauri-apps/api/core";
import { StreamLanguage } from "@codemirror/language";
import type { Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { setSearchMatches } from "./extras";
import { t, tf } from "./i18n";

/* v1.2 feature module. Injected with a context object — main.ts stays the
   sole owner of app state; this file depends on nothing of main's. */

export interface V12Doc {
  id: number; name: string; path: string | null; format: string; eol: string; viewMode: string;
  richTouched?: boolean;
  hex: { total: number; sel: number | null; vscroll: number; rowH: number };
  editor: EditorView; richEl: HTMLElement; root: HTMLElement; hexBody: HTMLElement;
  jsonMap: { dups: { key: string; ptr: string; pos: number }[] } | null;
  compLang: { reconfigure: (e: Extension[]) => unknown };
}

export interface V12Ctx {
  activeDoc(): V12Doc | undefined;
  allDocs(): V12Doc[];
  getText(d: V12Doc): string;
  setText(d: V12Doc, s: string): void;
  markDirty(d: V12Doc): void;
  syncRich(d: V12Doc): void;
  rerenderTree(d: V12Doc): void;
  setViewMode(d: V12Doc, mode: string): void;
  scrollIntoView(d: V12Doc, pos: number): void;
  showInfo(title: string, msg: string): void;
  hexJump(d: V12Doc, absOffset: number): void;
  pluginState: { get(): Record<string, boolean>; set(v: Record<string, boolean>): void };
  getActiveDocInfo?: () => { id: number; name: string; path: string | null; lang: string; text: string; selection: { from: number; to: number; text: string } } | null;
  insertActiveText?: (text: string) => void;
  registerPluginPanel?: (plugin: string, id: string, title: string, html: string) => void;
  updatePluginPanel?: (plugin: string, id: string, html: string) => void;
  removePluginPanel?: (plugin: string, id: string) => void;
  clearPluginPanels?: () => void;
  pluginApiHost?: {
    getCursor: () => { pos: number; line: number; col: number } | null;
    setCursor: (target: number | { line: number; col?: number }) => boolean;
    getSelection: () => { from: number; to: number; text: string } | null;
    setSelection: (from: number, to: number) => boolean;
    replaceSelection: (text: string) => boolean;
    replaceRange: (from: number, to: number, text: string) => boolean;
    getLine: (lineNumber: number) => string | null;
    getLineCount: () => number;
    getDocMeta: () => { id: number; name: string; path: string | null; format: string; encoding: string; eol: string; dirty: boolean; size: number } | null;
    openNewTab: (name: string, content: string, format?: string) => number;
    listTabs: () => { id: number; name: string; path: string | null; format: string; dirty: boolean; active: boolean }[];
    switchTab: (id: number) => boolean;
    setStatusBadge: (id: string, text: string, title?: string) => void;
    clearStatusBadge: (id: string) => void;
    showToast: (message: string, level?: "info" | "ok" | "warn" | "error") => void;
  };
}

const $ = <T extends HTMLElement>(s: string) => document.querySelector(s) as T;
let ctxRef: V12Ctx | null = null;

/* ================= find-bar dry-run highlighting ================= */

let pushDry: (() => void) | null = null;

function wireDryRun() {
  const findInput = $("#find-input") as HTMLInputElement;
  const findBar = $("#findbar");
  let tmr = 0;
  const push = () => {
    clearTimeout(tmr);
    tmr = window.setTimeout(() => {
      if (!ctxRef) return;
      const d = ctxRef.activeDoc();
      const visible = !findBar.classList.contains("hidden");
      for (const doc of ctxRef.allDocs()) {
        const q = doc === d && visible && findInput.value
          ? {
              source: findInput.value,
              caseSensitive: $("#find-case").getAttribute("aria-pressed") === "true",
              regexp: $("#find-regex").getAttribute("aria-pressed") === "true",
            }
          : null;
        doc.editor.dispatch({ effects: setSearchMatches.of(q) });
      }
    }, 180);
  };
  pushDry = push;
  findInput.addEventListener("input", push);
  for (const sel of ["#find-case", "#find-regex"]) {
    $(sel).addEventListener("click", () => setTimeout(push, 0));
  }
  new MutationObserver(push).observe(findBar, { attributes: true, attributeFilter: ["class"] });
}

export function onDocActivated() { pushDry?.(); }

/* ================= snippet choice popups ================= */

interface ChoiceUI { doc: number; el: HTMLElement; items: string[]; sel: number; from: number; to: number }
let choiceUI: ChoiceUI | null = null;
let pickedHandler: (() => void) | null = null;

export function setChoicePickedHandler(fn: () => void) { pickedHandler = fn; }

export function showSnippetChoices(view: EditorView, docId: number, choices: string[], from: number, to: number) {
  choiceCancel();
  const el = document.createElement("div");
  el.className = "snip-choices";
  choices.forEach((c, i) => {
    const b = document.createElement("button");
    b.textContent = c;
    if (i === 0) b.classList.add("sel");
    b.addEventListener("mousedown", e => e.preventDefault());
    b.addEventListener("click", () => pickChoice(i));
    el.appendChild(b);
  });
  document.body.appendChild(el);
  const pos = view.coordsAtPos(from);
  const rect = view.dom.getBoundingClientRect();
  el.style.left = `${pos ? pos.left : rect.left + 40}px`;
  el.style.top = `${pos ? pos.bottom + 4 : rect.top + 60}px`;
  choiceUI = { doc: docId, el, items: choices, sel: 0, from, to };
}

export function choiceCancel() { choiceUI?.el.remove(); choiceUI = null; }

export function choiceMove(d: number) {
  if (!choiceUI) return;
  choiceUI.sel = (choiceUI.sel + d + choiceUI.items.length) % choiceUI.items.length;
  choiceUI.el.querySelectorAll("button").forEach((b, i) => b.classList.toggle("sel", i === choiceUI!.sel));
}

function pickChoice(i: number) {
  const ui = choiceUI;
  if (!ui) return;
  choiceCancel();
  const d = ctxRef?.activeDoc();
  if (d && d.id === ui.doc) {
    const val = ui.items[i];
    d.editor.dispatch({
      changes: { from: ui.from, to: ui.to, insert: val },
      selection: { anchor: ui.from + val.length },
    });
    ctxRef!.markDirty(d);
  }
  pickedHandler?.();
}

/* popup owns ↑↓/Enter/Tab/Esc while open — window-capture beats CodeMirror */
window.addEventListener("keydown", e => {
  if (!choiceUI) return;
  if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); e.stopImmediatePropagation(); choiceMove(e.key === "ArrowDown" ? 1 : -1); }
  else if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); e.stopImmediatePropagation(); pickChoice(choiceUI.sel); }
  else if (e.key === "Escape") { e.preventDefault(); e.stopImmediatePropagation(); choiceCancel(); }
}, true);

/* ================= Markdown table grid toolbar ================= */

function wireTableTools() {
  let bar: HTMLElement | null = null;
  let hideT = 0;
  document.addEventListener("mouseover", e => {
    const tbl = (e.target as HTMLElement).closest(".rich-view table") as HTMLTableElement | null;
    if (!tbl) return;
    const doc = ctxRef?.activeDoc();
    if (!doc || doc.viewMode !== "rich") return;
    const cell = (e.target as HTMLElement).closest("td,th") as HTMLTableCellElement | null;
    const row = cell ? cell.parentElement as HTMLTableRowElement : null;
    const rIdx = row ? row.rowIndex : 0;
    const cIdx = cell ? cell.cellIndex : 0;
    clearTimeout(hideT);
    bar?.remove();
    bar = document.createElement("div");
    bar.className = "md-table-tools";
    const mk = (label: string, title: string, fn: () => void) => {
      const b = document.createElement("button");
      b.textContent = label; b.title = title;
      b.addEventListener("mousedown", ev => ev.preventDefault());
      b.addEventListener("click", () => { fn(); afterTableEdit(doc); });
      bar!.appendChild(b);
    };
    mk("↑＋", t("Insert row above"), () => {
      const r = tbl.insertRow(Math.max(1, rIdx));
      for (let i = 0; i < tbl.rows[0].cells.length; i++) r.insertCell();
    });
    mk("↓＋", t("Insert row below"), () => {
      const r = tbl.insertRow(rIdx + 1);
      for (let i = 0; i < tbl.rows[0].cells.length; i++) r.insertCell();
    });
    mk("−", t("Delete row"), () => { if (tbl.rows.length > 1) tbl.deleteRow(rIdx); });
    mk("←＋", t("Insert column left"), () => {
      for (const r of Array.from(tbl.rows)) r.insertCell(Math.min(cIdx, r.cells.length));
    });
    mk("＋→", t("Insert column right"), () => {
      for (const r of Array.from(tbl.rows)) r.insertCell(Math.min(cIdx + 1, r.cells.length));
    });
    mk("✕", t("Delete column"), () => {
      if (tbl.rows[0].cells.length > 1) for (const r of Array.from(tbl.rows)) r.deleteCell(Math.min(cIdx, r.cells.length - 1));
    });
    document.body.appendChild(bar);
    const rct = tbl.getBoundingClientRect();
    bar.style.left = `${Math.max(8, rct.left)}px`;
    bar.style.top = `${Math.max(8, rct.top - 34)}px`;
  });
  document.addEventListener("mouseout", e => {
    const rt = e.relatedTarget as HTMLElement | null;
    if (bar && !rt?.closest?.(".md-table-tools") && !rt?.closest?.(".rich-view table")) {
      hideT = window.setTimeout(() => { bar?.remove(); bar = null; }, 400);
    }
  });
}

function afterTableEdit(doc: V12Doc) {
  doc.richTouched = true;
  ctxRef!.syncRich(doc);
}

/* ================= JSON tools: sort keys + duplicate navigation ================= */

export function jsonSortKeys(d: V12Doc) {
  const $c = ctxRef!;
  let data: unknown;
  try { data = JSON.parse($c.getText(d)); }
  catch (err) { $c.showInfo(t("HexPad — invalid JSON"), String(err)); return; }
  const sortDeep = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(sortDeep);
    if (v !== null && typeof v === "object") {
      const out: Record<string, unknown> = {};
      for (const k of Object.keys(v as Record<string, unknown>)
        .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base", numeric: true }))) {
        out[k] = sortDeep((v as Record<string, unknown>)[k]);
      }
      return out;
    }
    return v;
  };
  const im = /^[ \t]+(?=\S)/m.exec($c.getText(d));
  const indent = im ? im[0] : "  ";
  const text = JSON.stringify(sortDeep(data), null, indent).replace(/\n/g, d.eol === "CRLF" ? "\r\n" : "\n");
  $c.setText(d, text);
  $c.markDirty(d);
  $c.rerenderTree(d);
}

let dupIdx = 0;
function dupNavigate(dir: number) {
  const d = ctxRef?.activeDoc();
  if (!d || !d.jsonMap?.dups?.length) return;
  const dups = d.jsonMap.dups;
  dupIdx = (dupIdx + dir + dups.length) % dups.length;
  if (d.viewMode !== "tree") ctxRef!.setViewMode(d, "source");
  ctxRef!.scrollIntoView(d, dups[dupIdx].pos);
}

/* ================= hex pattern search ================= */


export function attachHexFind(doc: V12Doc, input: HTMLInputElement) {
  const st = { lastEnd: 0 };
  const run = () => void searchHexPattern(doc, input.value.trim(), st);
  input.addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); run(); } });
}

async function searchHexPattern(doc: V12Doc, pattern: string, st: { lastEnd: number }) {
  const $c = ctxRef!;
  if (!pattern || !doc.path) return;
  const tokens = pattern.split(/\s+/);
  const hexMode = tokens.length > 0 && tokens.every(tk => tk === "??" || tk === "**" || /^[0-9a-fA-F]{2}$/.test(tk));
  const needle: (number | null)[] = hexMode
    ? tokens.map(tk => (tk === "??" || tk === "**") ? null : parseInt(tk, 16))
    : Array.from(new TextEncoder().encode(pattern));
  if (!needle.length) return;
  const total = doc.hex.total;
  if (!total) return;

  const CHUNK = 64 * 1024;
  const MAX_SCAN = 256 * 1024 * 1024;
  let scanned = 0;
  let off = st.lastEnd >= total ? 0 : st.lastEnd;
  const start = off;
  let wrapped = false;
  let tail: number[] = [];

  for (;;) {
    if (wrapped && off >= start) break;
    if (off >= total) {
      if (wrapped) break;
      wrapped = true; off = 0; tail = [];
      continue;
    }
    if (scanned >= MAX_SCAN) {
      $c.showInfo("HexPad", tf("Searched {n} MB — pattern continues beyond", { n: Math.round(scanned / 1048576) }));
      return;
    }
    const len = Math.min(CHUNK, total - off);
    let buf: Uint8Array;
    try {
      const c = await invoke<{ base64: string }>("read_hex", { path: doc.path, offset: off, length: len });
      buf = Uint8Array.from(atob(c.base64), ch => ch.charCodeAt(0));
    } catch (e) { $c.showInfo("HexPad", String(e)); return; }
    scanned += len;
    const hay: number[] = tail.length ? [...tail, ...Array.from(buf)] : Array.from(buf);
    const hayOff = off - tail.length;
    for (let i = 0; i + needle.length <= hay.length; i++) {
      if (!wrapped && hayOff + i < start) continue;
      let ok = true;
      for (let j = 0; j < needle.length; j++) {
        const nb = needle[j];
        if (nb !== null && hay[i + j] !== nb) { ok = false; break; }
      }
      if (ok) {
        st.lastEnd = hayOff + i + 1;
        $c.hexJump(doc, hayOff + i);
        return;
      }
    }
    tail = hay.slice(Math.max(0, hay.length - (needle.length - 1)));
    off += len;
  }
  st.lastEnd = 0;
  $c.showInfo("HexPad", t("Not found"));
}

/* ================= plugin API v0 (iframe-sandboxed) ================= */

export const PLUGIN_API_VERSION = "1.2.0";

export interface PluginStateInfo {
  name: string;
  size: number;
  status: "loading" | "ok" | "error" | "disabled";
  apiVersion: string;
  version?: string;
  description?: string;
  capabilities: string[];
  error?: string;
}

interface PluginFrame {
  name: string; frame: HTMLIFrameElement | null;
  status: "loading" | "ok" | "error" | "disabled"; error?: string; source?: string;
  version?: string; description?: string; capabilities: Set<string>;
}

function parsePluginHeader(src: string): { version?: string; description?: string; capabilities: string[] } {
  const head = src.slice(0, 2048);
  const ver = head.match(/@version\s+([^\r\n]+)/i)?.[1]?.trim();
  const desc = head.match(/@description\s+([^\r\n]+)/i)?.[1]?.trim();
  const capsRaw = head.match(/@capabilities\s+([^\r\n]+)/i)?.[1]?.trim();
  const caps = capsRaw
    ? capsRaw.split(/[,\s]+/).map(s => s.trim()).filter(Boolean)
    : [];
  return { version: ver, description: desc, capabilities: caps };
}
const frames = new Map<string, PluginFrame>();
const commands: { id: string; plugin: string; title: string; run: () => void }[] = [];
const grammars = new Map<string, Extension>();
let pluginEntries: { name: string; size: number }[] = [];

export function hasPluginGrammar(ext: string): boolean { return grammars.has(ext.toLowerCase()); }

export function applyPluginLang(d: V12Doc) {
  const ext = (d.name.split(".").pop() ?? "").toLowerCase();
  const g = grammars.get(ext);
  if (g) d.compLang.reconfigure([g]);
}

export function pluginPaletteItems(): { label: string; run: () => void }[] {
  return commands.map(c => ({ label: `${t("plugin")} ${c.plugin}: ${c.title}`, run: c.run }));
}

export function emitPluginEvent(event: "selectionChange" | "docChange" | "fileSave", payload: unknown) {
  for (const pf of frames.values()) {
    if (pf.status === "ok" && pf.frame?.contentWindow) {
      pf.frame.contentWindow.postMessage({ __hexpadHost: true, type: "event", event, data: payload }, "*");
    }
  }
}

export function docEvent(kind: "open" | "save" | "close", d: V12Doc) {
  for (const pf of frames.values()) {
    pf.frame?.contentWindow?.postMessage(
      { __hexpadHost: true, type: "event", event: `doc-${kind}`, data: { id: d.id, name: d.name, path: d.path } },
      "*",
    );
  }
}

function grammarToStreamLanguage(g: any): Extension | null {
  try {
    const kw = new Set<string>((Array.isArray(g.keywords) ? g.keywords : [])
      .filter((k: unknown) => typeof k === "string" && (k as string).length <= 64).slice(0, 800) as string[]);
    const bool = new Set<string>((Array.isArray(g.booleans) ? g.booleans : ["true", "false", "null"])
      .filter((b: unknown) => typeof b === "string" && (b as string).length <= 24).slice(0, 40) as string[]);
    const lineComment = typeof g.lineComment === "string" && g.lineComment.length <= 8 ? g.lineComment : null;
    const blockComment = Array.isArray(g.blockComment)
      && typeof g.blockComment[0] === "string" && typeof g.blockComment[1] === "string"
      && g.blockComment[0].length <= 8 && g.blockComment[1].length <= 8
      ? [g.blockComment[0], g.blockComment[1]] as [string, string] : null;
    const strings: [string, string][] = (Array.isArray(g.strings) ? g.strings : [["\"", "\""]])
      .filter((p: unknown) => Array.isArray(p) && typeof (p as any[])[0] === "string" && typeof (p as any[])[1] === "string"
        && (p as any[])[0].length <= 4 && (p as any[])[1].length <= 4)
      .slice(0, 4)
      .map((p: any) => [p[0], p[1]] as [string, string]);
    const wantNumbers = g.numbers !== false;
    return StreamLanguage.define({
      token(stream) {
        if (stream.eatSpace()) return null;
        if (lineComment && stream.match(lineComment, false)) { stream.skipToEnd(); return "comment"; }
        if (blockComment && stream.match(blockComment[0], false)) {
          stream.match(blockComment[0], true);
          while (!stream.eol()) {
            if (stream.match(blockComment[1], false)) { stream.match(blockComment[1], true); break; }
            stream.next();
          }
          return "comment";
        }
        for (const [open, close] of strings) {
          if (stream.match(open, false)) {
            stream.match(open, true);
            while (!stream.eol()) {
              if (stream.match(close, false)) { stream.match(close, true); return "string"; }
              if (stream.next() === "\\") stream.next();
            }
            return "string";
          }
        }
        if (stream.match(/[\w$]+/, true)) {
          const w = stream.current();
          if (kw.has(w)) return "keyword";
          if (bool.has(w)) return "atom";
          return null;
        }
        if (wantNumbers && stream.match(/(?:0[xXbBoO][\da-fA-F]+|\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/, true)) return "number";
        stream.next();
        return null;
      },
    });
  } catch { return null; }
}

window.addEventListener("message", ev => {
  const d = ev.data as any;
  if (!d || !d.__hexpadPlugin) return;
  const pf = frames.get(d.__hexpadPlugin);
  if (!pf || !pf.frame || ev.source !== pf.frame.contentWindow) return;
  switch (d.type) {
    case "boot":
      pf.frame.contentWindow!.postMessage({ __hexpadHost: true, type: "source", source: pf.source }, "*");
      break;
    case "ready": pf.status = "ok"; refreshPluginsModal(); break;
    case "error": pf.status = "error"; pf.error = String(d.message ?? ""); refreshPluginsModal(); break;
    case "log": console.log(`[HexPad plugin ${pf.name}]`, ...(d.args ?? [])); break;
    case "registerCommand": {
      pf.capabilities.add("commands");
      const c = d.cmd ?? {};
      if (typeof c.id === "string" && typeof c.title === "string" && c.id.length <= 64 && c.title.length <= 120) {
        commands.push({
          id: c.id, plugin: pf.name, title: c.title,
          run: () => pf.frame!.contentWindow!.postMessage({ __hexpadHost: true, type: "event", event: "command", data: { id: c.id } }, "*"),
        });
      }
      break;
    }
    case "registerGrammar": {
      pf.capabilities.add("grammars");
      const g = d.g ?? {};
      const exts = (Array.isArray(g.extensions) ? g.extensions : [])
        .filter((x: unknown) => typeof x === "string" && /^[a-z0-9]{1,12}$/i.test(x as string)).slice(0, 20) as string[];
      if (!exts.length) break;
      const lang = grammarToStreamLanguage(g);
      if (lang) for (const e of exts) grammars.set(e.toLowerCase(), lang);
      for (const doc of ctxRef?.allDocs() ?? []) applyPluginLang(doc);
      break;
    }
    case "getActiveDoc": {
      pf.capabilities.add("editor-read");
      const reqId = typeof d.reqId === "number" ? d.reqId : 0;
      const info = ctxRef?.getActiveDocInfo?.() ?? null;
      pf.frame.contentWindow!.postMessage({ __hexpadHost: true, type: "reply", reqId, value: info }, "*");
      break;
    }
    case "insertText": {
      pf.capabilities.add("editor-write");
      if (typeof d.text === "string" && d.text.length <= 1_000_000) {
        ctxRef?.insertActiveText?.(d.text);
      }
      break;
    }
    case "registerPanel": {
      pf.capabilities.add("panels");
      const p = d.panel ?? {};
      if (typeof p.id === "string" && p.id.length > 0 && p.id.length <= 64) {
        ctxRef?.registerPluginPanel?.(pf.name, p.id, typeof p.title === "string" ? p.title : p.id, typeof p.html === "string" ? p.html : "");
      }
      break;
    }
    case "updatePanel": {
      if (typeof d.id === "string" && typeof d.html === "string") {
        ctxRef?.updatePluginPanel?.(pf.name, d.id, d.html);
      }
      break;
    }
    case "removePanel": {
      if (typeof d.id === "string") {
        ctxRef?.removePluginPanel?.(pf.name, d.id);
      }
      break;
    }
    case "apiCall": {
      const reqId = typeof d.reqId === "number" ? d.reqId : 0;
      const host = ctxRef?.pluginApiHost;
      const method = String(d.method || "");
      const a = Array.isArray(d.args) ? d.args : [];
      let value: unknown = null;
      if (host) {
        switch (method) {
          case "getCursor": pf.capabilities.add("editor-read"); value = host.getCursor(); break;
          case "setCursor": pf.capabilities.add("editor-write"); value = host.setCursor(a[0]); break;
          case "getSelection": pf.capabilities.add("editor-read"); value = host.getSelection(); break;
          case "setSelection": pf.capabilities.add("editor-write"); value = host.setSelection(Number(a[0] ?? 0), Number(a[1] ?? 0)); break;
          case "replaceSelection": pf.capabilities.add("editor-write"); value = host.replaceSelection(String(a[0] ?? "")); break;
          case "replaceRange": pf.capabilities.add("editor-write"); value = host.replaceRange(Number(a[0] ?? 0), Number(a[1] ?? 0), String(a[2] ?? "")); break;
          case "getLine": pf.capabilities.add("editor-read"); value = host.getLine(Number(a[0] ?? 1)); break;
          case "getLineCount": pf.capabilities.add("editor-read"); value = host.getLineCount(); break;
          case "getDocMeta": pf.capabilities.add("editor-read"); value = host.getDocMeta(); break;
          case "openNewTab": pf.capabilities.add("tabs"); value = host.openNewTab(String(a[0] ?? "untitled.txt"), String(a[1] ?? ""), a[2] ? String(a[2]) : undefined); break;
          case "listTabs": pf.capabilities.add("tabs"); value = host.listTabs(); break;
          case "switchTab": pf.capabilities.add("tabs"); value = host.switchTab(Number(a[0] ?? 0)); break;
          case "setStatusBadge": pf.capabilities.add("ui"); host.setStatusBadge(pf.name + ":" + String(a[0] ?? "badge"), String(a[1] ?? ""), a[2] ? String(a[2]) : undefined); value = true; break;
          case "clearStatusBadge": pf.capabilities.add("ui"); host.clearStatusBadge(pf.name + ":" + String(a[0] ?? "badge")); value = true; break;
          case "showToast": pf.capabilities.add("ui"); host.showToast(String(a[0] ?? ""), a[1] as any); value = true; break;
        }
      }
      if (reqId) pf.frame.contentWindow!.postMessage({ __hexpadHost: true, type: "reply", reqId, value }, "*");
      break;
    }
  }
});

async function loadPlugins() {
  for (const f of frames.values()) f.frame?.remove();
  frames.clear();
  commands.length = 0;
  grammars.clear();
  ctxRef?.clearPluginPanels?.();
  try { pluginEntries = await invoke<{ name: string; size: number }[]>("plugins_list"); }
  catch { return; }
  const enabledMap = ctxRef?.pluginState.get() ?? {};
  for (const p of pluginEntries) {
    if (enabledMap[p.name] === false) {
      frames.set(p.name, { name: p.name, frame: null, status: "disabled", capabilities: new Set() });
      continue;
    }
    try {
      const source = await invoke<string>("plugins_read", { name: p.name });
      const frame = document.createElement("iframe");
      frame.className = "hexpad-plugin-frame";
      frame.setAttribute("sandbox", "allow-scripts");
      frame.srcdoc = `<!doctype html><meta charset="utf-8"><body><script>
(function(){
  var NAME = ${JSON.stringify(p.name)};
  function post(m){ m.__hexpadPlugin = NAME; parent.postMessage(m, '*'); }
  var listeners = {};
  var pending = {};
  var nextReq = 1;
  function callApi(method, args){
    return new Promise(function(resolve){
      var id = nextReq++;
      pending[id] = resolve;
      post({type:'apiCall', reqId: id, method: method, args: args || []});
    });
  }
  window.hexpad = {
    apiVersion: '1.1.0',
    getVersion: function(){ return '1.1.0'; },
    getAppVersion: function(){ return '2.0.0'; },
    registerCommand: function(c){ post({type:'registerCommand', cmd:c}); },
    registerGrammar: function(g){ post({type:'registerGrammar', g:g}); },
    getActiveDoc: function(){
      return new Promise(function(resolve){
        var id = nextReq++;
        pending[id] = resolve;
        post({type:'getActiveDoc', reqId: id});
      });
    },
    insertText: function(text){ post({type:'insertText', text: String(text == null ? '' : text)}); },
    getCursor: function(){ return callApi('getCursor'); },
    setCursor: function(posOrLineCol){ return callApi('setCursor', [posOrLineCol]); },
    getSelection: function(){ return callApi('getSelection'); },
    setSelection: function(from, to){ return callApi('setSelection', [from, to]); },
    replaceSelection: function(text){ return callApi('replaceSelection', [String(text == null ? '' : text)]); },
    replaceRange: function(from, to, text){ return callApi('replaceRange', [from, to, String(text == null ? '' : text)]); },
    getLine: function(lineNumber){ return callApi('getLine', [lineNumber]); },
    getLineCount: function(){ return callApi('getLineCount'); },
    getDocMeta: function(){ return callApi('getDocMeta'); },
    openNewTab: function(name, content, format){ return callApi('openNewTab', [name, content, format]); },
    listTabs: function(){ return callApi('listTabs'); },
    switchTab: function(id){ return callApi('switchTab', [id]); },
    setStatusBadge: function(id, text, title){ return callApi('setStatusBadge', [id, text, title]); },
    clearStatusBadge: function(id){ return callApi('clearStatusBadge', [id]); },
    showToast: function(message, level){ return callApi('showToast', [message, level || 'info']); },
    registerPanel: function(panel){ post({type:'registerPanel', panel: panel || {}}); },
    updatePanel: function(id, html){ post({type:'updatePanel', id: String(id || ''), html: String(html == null ? '' : html)}); },
    removePanel: function(id){ post({type:'removePanel', id: String(id || '')}); },
    onEvent: function(name, cb){ listeners[name] = cb; },
    onSelectionChange: function(cb){ listeners['selectionChange'] = cb; },
    onFileSave: function(cb){ listeners['fileSave'] = cb; },
    onDocChange: function(cb){ listeners['docChange'] = cb; },
    log: function(){ post({type:'log', args:[].map.call(arguments, function(a){ try{ return String(a); } catch(e){ return '?'; } })}); }
  };
  window.addEventListener('message', function(ev){
    var d = ev.data; if(!d || !d.__hexpadHost) return;
    if (d.type === 'source') {
      try { (new Function('hexpad', d.source))(window.hexpad); post({type:'ready'}); }
      catch (e) { post({type:'error', message: String(e && e.stack || e)}); }
    } else if (d.type === 'reply' && pending[d.reqId]) {
      var fn = pending[d.reqId]; delete pending[d.reqId];
      try { fn(d.value); } catch (e) { post({type:'error', message: String(e && e.stack || e)}); }
    } else if (d.type === 'event' && listeners[d.event]) {
      try { listeners[d.event](d.data); } catch (e){ post({type:'error', message: String(e && e.stack || e)}); }
    }
  });
  post({type:'boot'});
})();
</` + `script></body>`;
      document.body.appendChild(frame);
      const meta = parsePluginHeader(source);
      frames.set(p.name, { name: p.name, frame, status: "loading", source, version: meta.version, description: meta.description, capabilities: new Set(meta.capabilities) });
    } catch (e) {
      frames.set(p.name, { name: p.name, frame: null, status: "error", error: String(e), capabilities: new Set() });
    }
  }
  refreshPluginsModal();
}

/* ---------- modals (built by this module, styled by the shared classes) ---------- */

let pluginsModal: HTMLElement | null = null;
let assocModal: HTMLElement | null = null;

export function getPluginStates(): PluginStateInfo[] {
  return pluginEntries.map(p => {
    const pf = frames.get(p.name);
    return {
      name: p.name,
      size: p.size,
      status: pf?.status ?? "loading",
      apiVersion: PLUGIN_API_VERSION,
      version: pf?.version,
      description: pf?.description,
      capabilities: pf ? [...pf.capabilities] : [],
      error: pf?.error,
    };
  });
}

export async function reloadPlugins(): Promise<void> {
  await loadPlugins();
}

export function openPlugins() {
  if (!ctxRef) return;
  if (!pluginsModal) {
    pluginsModal = document.createElement("div");
    pluginsModal.className = "modal-backdrop hidden";
    pluginsModal.innerHTML = `
      <div class="modal" style="width:620px;max-width:94vw">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:4px">
          <h2 style="margin:0">${t("Plugin Manager")}</h2>
          <span class="v18-badge v18-badge-ok">API v1.0.0 STABLE</span>
        </div>
        <p class="about">${t("Sandboxed iframe plugins with capability tracking & error isolation. Drop .js files into the plugins folder.")}</p>
        <div class="plg-list" style="max-height:36vh;overflow-y:auto;margin:8px 0"></div>
        <details class="v18-api-docs">
          <summary>${t("Plugin API v1.0.0 Reference & Deprecation Policy")}</summary>
          <pre class="v18-code-doc">// Optional header comments: @version 1.0.0 | @description ... | @capabilities commands,editor-read
hexpad.apiVersion              // "1.0.0" (SemVer STABLE, 2-minor deprecation window)
hexpad.getVersion()            // "1.0.0"
hexpad.getAppVersion()         // "1.8.0"
hexpad.registerCommand({ id, title })
hexpad.registerGrammar({ extensions, keywords, lineComment, blockComment, strings, numbers })
hexpad.getActiveDoc()          // Promise&lt;{ name, path, format, text, selection }&gt;
hexpad.insertText(text)        // Inserts into active editor (undo-safe)
hexpad.registerPanel({ id, title, html }) / updatePanel(id, html) / removePanel(id)
hexpad.onEvent("command" | "open" | "save" | "close", fn)
hexpad.log(...args)</pre>
        </details>
        <div class="modal-actions">
          <button class="plg-folder">${t("Open plugins folder")}</button>
          <button class="plg-reload">${t("Reload plugins")}</button>
          <button class="primary plg-close">${t("Close")}</button>
        </div>
      </div>`;
    document.body.appendChild(pluginsModal);
    pluginsModal.addEventListener("click", e => { if (e.target === pluginsModal) pluginsModal!.classList.add("hidden"); });
    pluginsModal.querySelector(".plg-close")!.addEventListener("click", () => pluginsModal!.classList.add("hidden"));
    pluginsModal.querySelector(".plg-folder")!.addEventListener("click", () => { invoke("plugins_dir_open").catch(console.error); });
    pluginsModal.querySelector(".plg-reload")!.addEventListener("click", () => void loadPlugins());
  }
  refreshPluginsModal();
  pluginsModal.classList.remove("hidden");
}

function refreshPluginsModal() {
  if (!pluginsModal || !ctxRef) return;
  const list = pluginsModal.querySelector(".plg-list") as HTMLElement;
  const empty = pluginsModal.querySelector(".about") as HTMLElement;
  empty.style.display = pluginEntries.length ? "none" : "";
  list.innerHTML = "";
  const enabledMap = ctxRef.pluginState.get();
  for (const p of pluginEntries) {
    const pf = frames.get(p.name);
    const row = document.createElement("div");
    row.className = "plg-row";
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = enabledMap[p.name] !== false;
    cb.addEventListener("change", () => {
      const m = { ...ctxRef!.pluginState.get(), [p.name]: cb.checked };
      ctxRef!.pluginState.set(m);
      void loadPlugins();
    });
    const name = document.createElement("span");
    name.className = "plg-name";
    name.textContent = p.name;
    const st = document.createElement("span");
    st.className = "plg-status" + (pf?.status === "error" ? " err" : "");
    st.textContent =
      pf?.status === "error" ? `${t("error")}: ${(pf.error ?? "").slice(0, 120)}` :
      pf?.status === "ok" ? t("loaded") :
      pf?.status === "disabled" ? t("disabled") : "…";
    st.title = pf?.error ?? "";
    const capsWrap = document.createElement("span");
    capsWrap.className = "plg-caps";
    const caps = pf ? [...pf.capabilities] : [];
    for (const cap of caps) {
      const pill = document.createElement("span");
      pill.className = "plg-cap-pill";
      pill.textContent = cap;
      capsWrap.appendChild(pill);
    }
    row.append(cb, name, capsWrap, st);
    list.appendChild(row);
  }
}

async function openAssoc() {
  if (!assocModal) {
    assocModal = document.createElement("div");
    assocModal.className = "modal-backdrop hidden";
    assocModal.innerHTML = `
      <div class="modal" style="width:480px">
        <h2>${t("File associations…")}</h2>
        <p class="about">${t("Manage which file types offer HexPad in Windows' “Open with” menu (per-user, no admin).")}</p>
        <div class="assoc-list" style="max-height:40vh;overflow-y:auto;margin:8px 0"></div>
        <div class="assoc-add" style="display:flex;gap:8px;margin-top:8px">
          <input class="assoc-custom" placeholder="${t("Custom extension")}" style="flex:1;height:28px;padding:0 8px;border:1px solid var(--border);border-radius:5px;background:var(--panel);color:var(--text)" />
          <button class="assoc-addbtn">${t("Add")}</button>
        </div>
        <div class="modal-actions"><button class="primary assoc-close">${t("Close")}</button></div>
      </div>`;
    document.body.appendChild(assocModal);
    assocModal.addEventListener("click", e => { if (e.target === assocModal) assocModal!.classList.add("hidden"); });
    assocModal.querySelector(".assoc-close")!.addEventListener("click", () => assocModal!.classList.add("hidden"));
    assocModal.querySelector(".assoc-addbtn")!.addEventListener("click", async () => {
      const inp = assocModal!.querySelector(".assoc-custom") as HTMLInputElement;
      const ext = inp.value.replace(/[^a-z0-9]/gi, "").toLowerCase().slice(0, 10);
      if (!ext) return;
      try {
        await invoke("assoc_set", { ext, enabled: true });
        inp.value = "";
        void refreshAssocList();
      } catch (e) { ctxRef?.showInfo("HexPad", String(e)); }
    });
  }
  void refreshAssocList();
  assocModal.classList.remove("hidden");
}

async function refreshAssocList() {
  if (!assocModal) return;
  const list = assocModal.querySelector(".assoc-list") as HTMLElement;
  list.innerHTML = "";
  let entries: { ext: string; claimed: boolean }[] = [];
  try { entries = await invoke<{ ext: string; claimed: boolean }[]>("assoc_list"); }
  catch { return; }
  for (const a of entries) {
    const row = document.createElement("div");
    row.className = "assoc-row";
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = a.claimed;
    cb.addEventListener("change", () => {
      invoke("assoc_set", { ext: a.ext, enabled: cb.checked }).catch(e => ctxRef?.showInfo("HexPad", String(e)));
    });
    const lab = document.createElement("span");
    lab.className = "assoc-ext";
    lab.textContent = "." + a.ext;
    row.append(cb, lab);
    list.appendChild(row);
  }
}

/* ================= delegation wiring (sort, dup-nav, settings buttons) ================= */

function wireDelegation() {
  document.addEventListener("click", e => {
    const target = e.target as HTMLElement;
    if (target.closest(".jt-sort")) {
      const d = ctxRef?.activeDoc();
      if (d) jsonSortKeys(d);
      return;
    }
    const nav = target.closest(".dup-nav");
    if (nav) { dupNavigate(nav.getAttribute("data-dir") === "-1" ? -1 : 1); return; }
    if (target.closest("#set-assoc")) { void openAssoc(); return; }
    if (target.closest("#set-plugins")) { openPlugins(); return; }
  });
}

/* ================= init ================= */

export function initV12(ctx: V12Ctx) {
  ctxRef = ctx;
  wireDryRun();
  wireTableTools();
  wireDelegation();
  void loadPlugins();
}