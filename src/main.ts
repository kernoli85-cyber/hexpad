import { resolveThemeDefault } from "./v270";
import { switchLanguageLive } from "./i18n-live";
import { ENCODING_OPTIONS, EOL_OPTIONS, openEncodingPopup, openEolPopup, closeStatusPopup, openDiffStudio, initSnippetsManager, type V151Snippet } from "./v151";
import { LargeFileController, LiveLogTailController, renderHexValueInspector, humanSize, type LargeOpenResult } from "./v160";
import { invoke } from "@tauri-apps/api/core";
import { getVersion } from "@tauri-apps/api/app";
import { getCurrentWindow, Effect } from "@tauri-apps/api/window";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { listen } from "@tauri-apps/api/event";
import DOMPurify from "dompurify";
import { marked } from "marked";
import TurndownService from "turndown";
import { gfm } from "turndown-plugin-gfm";
import "./styles.css";
import { t, tf, setLang, currentLang, resolveLang, applyStaticI18n } from "./i18n";
import {
  indentGuides, rainbowBrackets, altClickAddsCursor, addCursorDown, addCursorUp,
  attachMinimap, attachSticky, columnSelectDown, columnSelectUp, searchMatchField,
} from "./extras";
import {
  initCustomTitlebar, cssVarSyntaxExt, openThemeEditor,
  createGitGutterExt, setGitHunks, jumpToGitHunk,
  bookmarksExt, toggleBookmark, nextBookmark, prevBookmark, clearBookmarks,
  getBookmarkedText, deleteBookmarkedLines, openQuickOpen,
  type GitHunk, type TitlebarCtl,
} from "./v210";
import {
  initV12, onDocActivated, showSnippetChoices, applyPluginLang,
  hasPluginGrammar, docEvent as v12DocEvent, emitPluginEvent, pluginPaletteItems,
  setChoicePickedHandler,
} from "./v12";
import {
  initV13, buildSidebar, sidebarRoot, setSidebarRoot, setSidebarState,
  toggleSidebar, sidebarVisible, workspaceMenuEntries,
  renderHexStructure, wireStripScroll, clearStripObservers, setSwitcherRecents,
  sidebarExpandedSnapshot, closeV13Modals, openWorkspaceSaveModal,
} from "./v13";
import {
  initV14, diskDiffGutterExt, setDiskDiffMarks, computeDiskDiffLines,
  openMerge3, openStructuredDiff, closeV14Modals,
  registerPluginPanel, updatePluginPanel, removePluginPanel, clearPluginPanels, refreshPluginDockI18n,
} from "./v14";
import {
  ACCENT_SWATCHES, applyThemeEngine, appendMarkdownFootnote, appendMarkdownTask,
  enhanceRichMarkdownDom, getCustomTheme, isThemeDark,
  parseAndValidateThemeJson, preparePdfPrintContainer, renderMarkdownV15, toggleMarkdownTaskAt,
} from "./v15";
import {
  yamlLang, tomlLang, iniLang, formatLabelForName,
  charRangeToByteRange, byteRangeToCharRange, formatBytesCopy,
  initV200,
  v200PaletteItems, closeV200Modals, promptUnsavedClose, showV200Toast,
} from "./v200";
import {
  initV220, getRegisteredView,
  tryHandlePluginFile, notifyDockActiveDocChanged, getPluginContextMenuItems,
  isDockPanelActiveVisible, isDockPanelOpen, openDockPanel, closeDockPanel,
} from "./v220";
import {
  initV230, openPluginManager, listInstalledPlugins, reloadAllInstalledPlugins, getActivePluginMenuEntries, getPluginMenuItems, getPluginToolbarButtons, setOnPluginsChanged, v230PaletteItems,
} from "./v230";
import {
  initV180,
  openSnapshotsModal, captureDocSnapshot,
  openDiagnosticsModal, openMacroModal, openJsonSchemaModal,
  getSavedMacros, setSavedMacros,
  refreshSettingsLongevity, wireSettingsLongevityButtons, closeV180Modals, setBeforePortableSwitch, setSettingsPluginHost,
  toggleMacroRecordingQuick, playLastMacroQuick,
} from "./v180";
import {
  runLineTool, splitDiffField,
  isSplitSyncScroll, setSplitSyncScroll,
  isSplitLiveDiff, setSplitLiveDiff,
  syncSplitEditors, type LineToolOp,
} from "./v240";

/* CodeMirror — common langs eager, rest lazy */
import { EditorState, Compartment, Prec } from "@codemirror/state";
import type { Extension } from "@codemirror/state";
import { highlightInView, type PluginHighlight } from "./v271";
import {
  EditorView, keymap, lineNumbers, highlightActiveLineGutter, drawSelection,
  dropCursor, rectangularSelection, crosshairCursor, highlightActiveLine,
} from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import {
  indentOnInput, bracketMatching, syntaxHighlighting, defaultHighlightStyle,
  foldGutter, foldKeymap, indentUnit,
} from "@codemirror/language";
import { highlightSelectionMatches, selectNextOccurrence } from "@codemirror/search";
import { markdown } from "@codemirror/lang-markdown";
import { json } from "@codemirror/lang-json";
import { html } from "@codemirror/lang-html";
import { css } from "@codemirror/lang-css";
import { javascript } from "@codemirror/lang-javascript";
import { undo as undoCmd, redo as redoCmd } from "@codemirror/commands";

marked.setOptions({ gfm: true, breaks: false });
const td = new TurndownService({ headingStyle: "atx", codeBlockStyle: "fenced", bulletListMarker: "-" });
td.use(gfm);
document.execCommand("defaultParagraphSeparator", false, "p");

/* ---------- types ---------- */

type Format = "text" | "markdown" | "json" | "html" | "csv";
type ViewMode = "source" | "rich" | "tree" | "grid";
type ColType = "number" | "boolean" | "date" | "string";

interface FilePayload {
  path: string; name: string; text: string;
  encoding: string; eol: string; size: number;
  hex: string; hexLen: number; hexTotal: number;
}
interface HexChunk { base64: string; len: number; offset: number; totalSize: number }
interface AppSettings {
  theme: string; defaultZoom: number; tabSize: number; wordWrap: boolean; showStatusbar: boolean;
  recentFiles: string[]; language: string; mica: boolean; tray: boolean;
  regexFind: boolean; minimap: boolean; stickyScroll: boolean; stickyMaxLines: number; shortcuts: Record<string, string>;
  plugins: Record<string, boolean>; gitGutter: boolean; diskDiffGutter: boolean;
  accentColor: string; customThemeJson: string;
  defaultDarkTheme: string; defaultLightTheme: string;
}
interface BootState { crashed: boolean; crashReport: string | null }

interface HexUndoEntry { offset: number; oldBytes: number[]; newBytes: number[]; }
interface HexState {
  total: number; pages: Map<number, Uint8Array>; rowH: number; sel: number | null;
  selStart: number | null; selEnd: number | null;
  undoStack: HexUndoEntry[]; redoStack: HexUndoEntry[];
  searchHits: number[]; searchHitIdx: number; searchLen: number;
  syncGuard: boolean; lastEditInHex: boolean;
  edits: number; editMode: "hex" | "ascii" | null; pendingNibble: string | null; modifiedOffsets: Set<number>;
  vscroll: number; renderPending: boolean;
}

interface CsvState {
  delim: string; rows: string[][]; rowIds: number[]; nextRowId: number;
  types: ColType[]; sort: { col: number; dir: 1 | -1 } | null; filters: string[];
}

interface JsonPos { pos: number }
interface JsonPtrInfo { value: JsonPos; valueEnd: JsonPos; key?: JsonPos; keyEnd?: JsonPos }
interface JsonDup { key: string; ptr: string; pos: number }
interface JsonMap { data: unknown; pointers: Record<string, JsonPtrInfo>; text: string; dups: JsonDup[] }

type Snippet = V151Snippet;
interface AllSearchResult { docId: number; name: string; ln: number; text: string; from: number; to: number }
interface DiskMatch { path: string; line: number; col: number; text: string }
interface SearchInFilesResult { matches: DiskMatch[]; truncated: boolean; scanned: number; totalFiles: number; nextSkip: number | null; walkCapped: boolean }
interface DiskReplaceResult { path: string; count: number }
interface ReplaceInFilesResult { results: DiskReplaceResult[]; skipped: string[]; incomplete: boolean; scanned: number; totalFiles: number }
interface StopGroup { n: number; ranges: { from: number; to: number }[]; choices?: string[] }
interface PendingStops { docId: number; groups: StopGroup[]; gi: number }
interface Fold { text: string; folded: string; map: number[] }
interface OverlayCtl { destroy(): void }

interface Doc {
  id: number; name: string; path: string | null; encoding: string; eol: string;
  size: number; byteLen: number; format: Format; dirty: boolean; savedContent: string; gitTimer?: ReturnType<typeof setTimeout>; viewMode: ViewMode;
  showHex: boolean; hexSide: "left" | "right"; hex: HexState; zoom: number; wordWrap: boolean;
  csv?: CsvState; jsonMap: JsonMap | null; jsonOpen?: Map<string, boolean>;
  ciFold?: Fold; richTouched?: boolean; lazyLang?: boolean;
  minimapCtl?: OverlayCtl; stickyCtl?: OverlayCtl;
  lastWrite?: number; fsDismissed?: boolean;
  fsTimer?: ReturnType<typeof setTimeout>; gridTimer?: ReturnType<typeof setTimeout>;
  backupTimer?: ReturnType<typeof setTimeout>; bytesTimer?: ReturnType<typeof setTimeout>;
  compWrap: Compartment; compTab: Compartment; compFont: Compartment;
  compLang: Compartment; compTheme: Compartment; compDir: Compartment; textDir: "ltr" | "rtl";
  root: HTMLDivElement; editor: EditorView; richEl: HTMLDivElement; formatBar: HTMLDivElement;
  treeEl: HTMLDivElement; gridEl: HTMLDivElement; fsNotice: HTMLDivElement;
  hexPane: HTMLDivElement; hexBody: HTMLDivElement; hexNotice: HTMLDivElement; hexCursorBar?: HTMLDivElement; hexInspector?: HTMLDivElement; hexUndoBtn?: HTMLButtonElement; hexRedoBtn?: HTMLButtonElement; hexHitStat?: HTMLSpanElement;
  mainPaneEl?: HTMLDivElement; sourceViewEl?: HTMLDivElement;
  largeCtl?: LargeFileController; tailCtl?: LiveLogTailController;
  hexGoto: HTMLInputElement; hexStat: HTMLSpanElement | null;
  hexSb: HTMLDivElement; hexThumb: HTMLDivElement;
  pinned: boolean; compGit: Compartment;
  diskBaseline: string | null; diskDiffTimer?: ReturnType<typeof setTimeout>; compDiskDiff: Compartment;
  pluginView?: { viewId: string; badge: string; hostEl: HTMLDivElement };
}

interface SessionDocEntry { id: number; kind: "file" | "scratch"; path?: string; name?: string; mode?: ViewMode; hex?: boolean; hexSide?: "left" | "right"; zoom?: number; pinned?: boolean;}
interface SessionGroup { activeId: number | null; docs: SessionDocEntry[]; w?: number }
interface Session { v: number; focusedGroup: number; groups: SessionGroup[]; sidebarRoot?: string; sidebarExpanded?: string[];}

interface MenuEntry {
  id?: string;
  label?: string | (() => string); accel?: string; action?: () => void;
  enabled?: () => boolean; checked?: () => boolean; sep?: boolean; title?: string;
  children?: MenuEntry[];
}
interface CtxItem { label?: string; accel?: string; action?: () => void; disabled?: boolean; sep?: boolean }
interface PaletteItem { label: string; hint?: string; accel?: string; run: () => void }

interface DragDropPayload { type: "enter" | "over" | "drop" | "leave"; paths?: string[]; position?: { x: number; y: number } }

/* ---------- state ---------- */

const $ = <T extends HTMLElement>(s: string) => document.querySelector(s) as T;
const workspace = $("#workspace");
const findBar = $("#findbar");
const findInput = $("#find-input") as HTMLInputElement;
const replaceInput = $("#replace-input") as HTMLInputElement;
const paletteInput = $("#palette-input") as HTMLInputElement;
let findCase = false;
let findWord = false;
let findScope: "doc" | "tabs" | "folder" = "doc";
let findRegex = false;
let searchFolder: string | null = null;
let diskSkip = 0;
let diskMatches: DiskMatch[] = [];
let csvActive: { doc: Doc; r: number; c: number } | null = null;
let dragTabId: number | null = null;
let dragGhost: HTMLElement | null = null;
let snippets: Snippet[] = [];
let allSearchTimer: ReturnType<typeof setTimeout> | undefined;
let findCountTimer: ReturnType<typeof setTimeout> | undefined;
let pendingStops: PendingStops | null = null;
let applyingSnippet = false;
let mirrorScheduled = false;
let safeMode = false;
let recording: { actionId: string; btn: HTMLElement } | null = null;

const LARGE_FILE_LIMIT = 24 * 1024 * 1024;
const HEX_PAGE = 16 * 1024;
const JSON_MAX_DEPTH = 150;

const DEFAULTS: AppSettings = {
  theme: "system", defaultZoom: 1, tabSize: 4, wordWrap: true, showStatusbar: true,
  recentFiles: [], language: "system", mica: false, tray: false,
  regexFind: false, minimap: false, stickyScroll: false, stickyMaxLines: 3, shortcuts: {},
  plugins: {}, gitGutter: false, diskDiffGutter: true,
  accentColor: "", customThemeJson: "",
  defaultDarkTheme: "", defaultLightTheme: "",
};
let settings: AppSettings = { ...DEFAULTS };
const docs: Doc[] = [];
let nextId = 1;

let groups: number[] = [];
let nextGroupId = 0;
const docsByGroup = new Map<number, number[]>();
const activeInGroup = new Map<number, number>();
const groupEls = new Map<number, HTMLDivElement>();
const groupWidths = new Map<number, number>();
let focusedGroup = -1;

const activeDoc = () => {
  const aid = activeInGroup.get(focusedGroup);
  return aid == null ? undefined : docs.find(d => d.id === aid);
};
const byId = (id: number) => docs.find(d => d.id === id);

/* ---------- helpers ---------- */

const ENC_LABEL: Record<string, string> = {
  "utf-8": "UTF-8", "utf-8-bom": "UTF-8 BOM",
  "utf-16le": "UTF-16 LE", "utf-16be": "UTF-16 BE",
  "windows-1252": "ANSI (Windows-1252)",
  "iso-8859-1": "ISO-8859-1",
};

const b64ToBytes = (b64: string) => Uint8Array.from(atob(b64), c => c.charCodeAt(0));
const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c] as string));
const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);

function humanBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const u = ["KB", "MB", "GB", "TB"];
  let i = -1;
  do { n /= 1024; i++; } while (n >= 1024 && i < u.length - 1);
  return `${n.toFixed(n < 10 ? 1 : 0)} ${u[i]}`;
}

function byExt(name: string): Format {
  const e = name.split(".").pop()?.toLowerCase() ?? "";
  if (["md", "markdown", "mdown"].includes(e)) return "markdown";
  if (e === "json") return "json";
  if (e === "csv") return "csv";
  if (["html", "htm"].includes(e)) return "html";
  return "text";
}

const extOf = (doc: Doc) => (doc.format === "markdown" ? "md" : "txt");

/* ---------- Unicode case folding with position map ---------- */

/* flat case-fold extras — must mirror fold_extra() in lib.rs exactly */
const FOLD_EXTRA: Record<string, string> = {
  "\u00DF": "ss", "\u03C2": "\u03C3", "\u0149": "\u02BCn", "\u0587": "\u0565\u0582",
  "\uFB00": "ff", "\uFB01": "fi", "\uFB02": "fl", "\uFB03": "ffi", "\uFB04": "ffl",
  "\uFB05": "st", "\uFB06": "st",
  "\uFB13": "\u0574\u0576", "\uFB14": "\u0574\u0565", "\uFB15": "\u0574\u056B",
  "\uFB16": "\u057E\u0576", "\uFB17": "\u0574\u056D",
};

function foldStr(s: string): string {
  let out = "";
  for (const ch of s) {
    for (const c2 of ch.toLowerCase()) out += FOLD_EXTRA[c2] ?? c2;
  }
  return out;
}

function foldWithMap(s: string): Fold {
  let folded = "";
  const map: number[] = [];
  let i = 0;
  for (const ch of s) {
    for (const c2 of ch.toLowerCase()) {
      const rep = FOLD_EXTRA[c2] ?? c2;
      for (let k = 0; k < rep.length; k++) map.push(i);
      folded += rep;
    }
    i += ch.length;
  }
  return { text: s, folded, map };
}

function foldSpanEnd(map: number[], p: number, len: number, textLen: number): number {
  const orig = map[p];
  let j = p + len;
  while (j < map.length && map[j] === orig) j++;
  return j < map.length ? map[j] : textLen;
}

function ciPositions(fold: Fold, nf: string): [number, number][] {
  const out: [number, number][] = [];
  if (!nf) return out;
  let i = 0;
  for (;;) {
    const p = fold.folded.indexOf(nf, i);
    if (p === -1) break;
    const from = fold.map[p];
    const to = foldSpanEnd(fold.map, p, nf.length, fold.text.length);
    if (to > from) out.push([from, to]);
    i = p + nf.length;
  }
  return out;
}

function docFold(doc: Doc): Fold {
  const txt = getText(doc);
  if (!doc.ciFold || doc.ciFold.text !== txt) doc.ciFold = foldWithMap(txt);
  return doc.ciFold;
}

/* ---------- CodeMirror helpers ---------- */

const getText = (d: Doc) => d.editor.state.doc.toString();
const setText = (d: Doc, txt: string) => {
  if (getText(d) !== txt) d.editor.dispatch({ changes: { from: 0, to: d.editor.state.doc.length, insert: txt } });
};

/* lazy language loading — Vite code-splits these imports */
const LAZY_LANG_LOADERS: Record<string, () => Promise<Extension[]>> = {
  py: () => import("@codemirror/lang-python").then(m => [m.python()]),
  rs: () => import("@codemirror/lang-rust").then(m => [m.rust()]),
  java: () => import("@codemirror/lang-java").then(m => [m.java()]),
  sql: () => import("@codemirror/lang-sql").then(m => [m.sql()]),
  xml: () => import("@codemirror/lang-xml").then(m => [m.xml()]),
  svg: () => import("@codemirror/lang-xml").then(m => [m.xml()]),
  csproj: () => import("@codemirror/lang-xml").then(m => [m.xml()]),
  plist: () => import("@codemirror/lang-xml").then(m => [m.xml()]),
  c: () => import("@codemirror/lang-cpp").then(m => [m.cpp()]),
  h: () => import("@codemirror/lang-cpp").then(m => [m.cpp()]),
  cpp: () => import("@codemirror/lang-cpp").then(m => [m.cpp()]),
  hpp: () => import("@codemirror/lang-cpp").then(m => [m.cpp()]),
  cc: () => import("@codemirror/lang-cpp").then(m => [m.cpp()]),
  hh: () => import("@codemirror/lang-cpp").then(m => [m.cpp()]),
};

function langFor(name: string): Extension[] {
  const e = name.split(".").pop()?.toLowerCase() ?? "";
  if (LAZY_LANG_LOADERS[e]) return []; // loaded asynchronously
  if (["md", "markdown", "mdown"].includes(e)) return [markdown()];
  if (e === "json") return [json()];
  if (["html", "htm"].includes(e)) return [html()];
  if (["css", "scss"].includes(e)) return [css()];
  if (["js", "jsx", "mjs", "cjs"].includes(e)) return [javascript({ jsx: true })];
  if (["ts", "tsx"].includes(e)) return [javascript({ jsx: true, typescript: true })];
  if (["yml", "yaml"].includes(e)) return [yamlLang];
  if (e === "toml") return [tomlLang];
  if (["ini", "cfg", "conf", "env"].includes(e)) return [iniLang];
  return [];
}

function requestLazyLang(doc: Doc) {
  if (doc.lazyLang) return;
  const ext = (doc.name.split(".").pop() ?? "").toLowerCase();
  if (hasPluginGrammar(ext)) return; // plugin grammar takes priority
  const loader = LAZY_LANG_LOADERS[ext];
  if (!loader) return;
  doc.lazyLang = true;
  loader()
    .then(exts => { doc.editor.dispatch({ effects: doc.compLang.reconfigure(exts) }); })
    .catch(() => {});
}

function effectiveDark(): boolean {
  return isThemeDark(settings.theme, settings.customThemeJson);
}
const cmThemeExt = (): Extension[] => cssVarSyntaxExt();
function reconfigureEditorThemes() {
  for (const d of docs) d.editor.dispatch({ effects: d.compTheme.reconfigure(cmThemeExt()) });
}

/* ---------- snippets: parse, expand, mirrors ---------- */

function parseSnippet(content: string): { out: string; stops: { n: number; at: number; len: number; choices?: string[] }[] } {
  const stops: { n: number; at: number; len: number; choices?: string[] }[] = [];
  let out = "";
  let ci = 0;
  while (ci < content.length) {
    const ch = content[ci];
    if (ch === "$") {
      const nxt = content[ci + 1];
      if (nxt === "$") { out += "$"; ci += 2; continue; }
      if (nxt === "{") {
        const close = content.indexOf("}", ci + 2);
        if (close !== -1) {
          const inner = content.slice(ci + 2, close);
          const bar = inner.indexOf("|");
          if (bar > 0) {
            const n = parseInt(inner.slice(0, bar), 10);
            const choices = inner.slice(bar + 1).split(",").map(s => s.trim()).filter(Boolean).slice(0, 12);
            if (!isNaN(n) && choices.length >= 2) {
              stops.push({ n, at: out.length, len: choices[0].length, choices });
              out += choices[0];
              ci = close + 1;
              continue;
            }
          }
          const colon = inner.indexOf(":");
          const n = parseInt(colon === -1 ? inner : inner.slice(0, colon), 10);
          if (!isNaN(n)) {
            const def = colon === -1 ? "" : inner.slice(colon + 1);
            stops.push({ n, at: out.length, len: def.length });
            out += def;
            ci = close + 1;
            continue;
          }
        }
      } else if (nxt >= "0" && nxt <= "9") {
        let j = ci + 1;
        while (j < content.length && content[j] >= "0" && content[j] <= "9") j++;
        stops.push({ n: parseInt(content.slice(ci + 1, j), 10), at: out.length, len: 0 });
        ci = j;
        continue;
      }
    }
    out += ch;
    ci++;
  }
  return { out, stops };
}

function remapStops(doc: Doc, u: { changes: { mapPos(pos: number, assoc: number): number } }) {
  if (!pendingStops || pendingStops.docId !== doc.id) return;
  for (const g of pendingStops.groups) {
    g.ranges = g.ranges.map(r => {
      const from = u.changes.mapPos(r.from, -1);
      const to = Math.max(from, u.changes.mapPos(r.to, 1));
      return { from, to };
    });
  }
}

function selectStopGroup(doc: Doc, ps: PendingStops, gi: number) {
  const g = ps.groups[gi];
  if (!g) return;
  const r = g.ranges[0];
  doc.editor.dispatch({
    selection: { anchor: r.from, head: r.to },
    effects: EditorView.scrollIntoView(r.from),
  });
  if (g.choices && g.choices.length > 1) {
    showSnippetChoices(doc.editor, doc.id, g.choices, r.from, r.to);
  }
}

function makeEditor(doc: Doc, parent: HTMLElement, initial: string) {
  doc.compWrap = new Compartment();
  doc.compTab = new Compartment();
  doc.compFont = new Compartment();
  doc.compLang = new Compartment();
  doc.compTheme = new Compartment();
  doc.compDir = new Compartment();
  doc.compGit = new Compartment();
  doc.compDiskDiff = new Compartment();
  doc.editor = new EditorView({
    doc: initial,
    extensions: [
      Prec.highest(keymap.of([{
        key: "Tab",
        run: (view: EditorView): boolean => {
          const sel = view.state.selection.main;
          if (pendingStops && pendingStops.docId === doc.id && sel.empty) {
            pendingStops.gi++;
            if (pendingStops.gi >= pendingStops.groups.length) {
              pendingStops = null;
              return false;
            }
            selectStopGroup(doc, pendingStops, pendingStops.gi);
            return true;
          }
          if (!sel.empty) return false;
          const before = view.state.sliceDoc(Math.max(0, sel.head - 128), sel.head);
          const m = /([A-Za-z0-9_-]+)$/.exec(before);
          if (!m) return false;
          const snip = snippets.find(s => s.name === m[1]);
          if (!snip) return false;
          const from = sel.head - m[1].length;
          const { out, stops } = parseSnippet(snip.content);

          applyingSnippet = true;
          try {
            view.dispatch({ changes: { from, to: sel.head, insert: out } });
            const byN = new Map<number, { from: number; to: number }[]>();
            const choicesByN = new Map<number, string[]>();
            for (const s of stops) {
              const r = { from: from + s.at, to: from + s.at + s.len };
              const arr = byN.get(s.n);
              if (arr) arr.push(r); else byN.set(s.n, [r]);
              if (s.choices && !choicesByN.has(s.n)) choicesByN.set(s.n, s.choices);
            }
            const zero = byN.get(0) ?? [];
            byN.delete(0);
            const gs: StopGroup[] = [...byN.entries()].sort((a, b) => a[0] - b[0]) .map(([n, ranges]) => ({ n, ranges, choices: choicesByN.get(n) }));
            for (const r of zero) gs.push({ n: 0, ranges: [r] });
            if (gs.length) {
              pendingStops = { docId: doc.id, groups: gs, gi: 0 };
              const r0 = gs[0].ranges[0];
              view.dispatch({ selection: { anchor: r0.from, head: r0.to }, effects: EditorView.scrollIntoView(r0.from) });
            } else {
              view.dispatch({ selection: { anchor: from + out.length } });
            }
            markDirty(doc); scheduleStatus();
          } finally {
            applyingSnippet = false;
          }
          return true;
        },
      }])),
      altClickAddsCursor,
      indentGuides(),
      searchMatchField,
      rainbowBrackets(),
      bookmarksExt,
      lineNumbers(),
      highlightActiveLineGutter(),
      history(),
      foldGutter(),
      drawSelection(),
      dropCursor(),
      EditorState.allowMultipleSelections.of(true),
      indentOnInput(),
      syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
      bracketMatching(),
      rectangularSelection(),
      crosshairCursor(), splitDiffField,
      highlightActiveLine(),
      highlightSelectionMatches(),
      keymap.of([
      { key: "Mod-d", run: selectNextOccurrence },
      { key: "Alt-Shift-ArrowDown", run: columnSelectDown },
        { key: "Alt-Shift-ArrowUp", run: columnSelectUp },
        { key: "Ctrl-Alt-ArrowDown", run: addCursorDown },
        { key: "Ctrl-Alt-ArrowUp", run: addCursorUp },
        ...defaultKeymap, ...historyKeymap, ...foldKeymap, indentWithTab,
      ]),
      doc.compWrap.of(doc.wordWrap ? EditorView.lineWrapping : []),
      doc.compGit.of(settings.gitGutter && !safeMode ? createGitGutterExt(() => doc.path) : []),
      doc.compDiskDiff.of(settings.diskDiffGutter && !safeMode ? diskDiffGutterExt : []),
      doc.compTab.of([EditorState.tabSize.of(settings.tabSize), indentUnit.of("\t")]),
      doc.compFont.of(EditorView.theme({ "&": { fontSize: `${13 * doc.zoom}px` } })),
      doc.compLang.of(langFor(doc.name)),
      doc.compTheme.of(cmThemeExt()),
      doc.compDir.of([
        EditorView.editorAttributes.of({ dir: doc.textDir || "ltr" }),
        EditorView.contentAttributes.of({ dir: doc.textDir || "ltr" }),
      ]),
      EditorView.updateListener.of(u => {
        if (u.docChanged) { if (isSplitLiveDiff() && groups.length > 1) refreshSplitSync();
          remapStops(doc, u);
          if (
            !applyingSnippet && pendingStops && pendingStops.docId === doc.id &&
            !mirrorScheduled && pendingStops.gi < pendingStops.groups.length &&
            pendingStops.groups[pendingStops.gi].ranges.length > 1
          ) {
            mirrorScheduled = true;
            const gi = pendingStops.gi;
            const snapshot = u.state.doc;
            queueMicrotask(() => {
              mirrorScheduled = false;
              if (!pendingStops || pendingStops.docId !== doc.id) return;
              if (doc.editor.state.doc !== snapshot) return;
              if (gi >= pendingStops.groups.length) return;
              const g = pendingStops.groups[gi];
              if (!g || g.ranges.length < 2) return;
              const sel = doc.editor.state.selection.main;
              const primary = g.ranges.find(r => sel.from >= r.from && sel.from <= r.to) ?? g.ranges[0];
              const text = doc.editor.state.sliceDoc(primary.from, primary.to);
              const changes = g.ranges.filter(r => r !== primary).map(r => ({ from: r.from, to: r.to, insert: text }));
              applyingSnippet = true;
              try { doc.editor.dispatch({ changes }); } finally { applyingSnippet = false; }
            });
          }
          markDirty(doc); scheduleBytes(doc); scheduleDiskDiff(doc); scheduleStatus();
          if (!doc.hex.syncGuard && doc.showHex) {
            doc.hex.lastEditInHex = false;
            syncTextToHex(doc);
          }
          emitPluginEvent("docChange", { id: doc.id, name: doc.name, length: u.state.doc.length });
        } else if (u.selectionSet) {
          scheduleStatus();
          if (!doc.hex.syncGuard && doc.showHex) syncTextSelectionToHex(doc);
          const s = u.state.selection.main;
          emitPluginEvent("selectionChange", { id: doc.id, from: s.from, to: s.to, text: u.state.sliceDoc(s.from, s.to) });
        }
      }),
    ],
    parent,
  });
}

/* ---------- dirty / autosave ---------- */

function markDirty(doc: Doc) {
  const curText = getText(doc);
  const isClean = doc.hex.edits === 0 && curText === doc.savedContent;
  if (isClean) {
    if (doc.dirty) {
      doc.dirty = false;
      renderTabs();
      updateStatus();
      clearTimeout(doc.backupTimer);
      if (doc.path) invoke("delete_backup", { id: doc.id, kind: "dirty" }).catch(() => {});
    }
    scheduleBytes(doc);
    if (settings.gitGutter && !safeMode && doc.path) scheduleGitGutterDoc(doc);
    return;
  }
  if (!doc.dirty) { doc.dirty = true; renderTabs(); updateStatus(); }
  if (settings.gitGutter && !safeMode && doc.path) scheduleGitGutterDoc(doc);
  const kind = doc.path ? "dirty" : "scratch";
  clearTimeout(doc.backupTimer);
  doc.backupTimer = setTimeout(() => {
    invoke("write_backup", { id: doc.id, kind, ext: extOf(doc), text: getText(doc) }).catch(console.error);
  }, 1200);
  scheduleBytes(doc);
  closeHexInput(doc);
  updateHexNotice(doc);
}

function scheduleBytes(doc: Doc) {
  clearTimeout(doc.bytesTimer);
  doc.bytesTimer = setTimeout(() => {
    doc.byteLen = new TextEncoder().encode(getText(doc)).length;
    scheduleStatus();
  }, 600);
}

function refreshDiskDiff(doc: Doc) {
  if (!settings.diskDiffGutter || safeMode || doc.diskBaseline === null) {
    doc.editor.dispatch({ effects: setDiskDiffMarks.of(null) });
    return;
  }
  const marks = computeDiskDiffLines(doc.diskBaseline, getText(doc));
  doc.editor.dispatch({ effects: setDiskDiffMarks.of(marks) });
}

function scheduleDiskDiff(doc: Doc) {
  if (!settings.diskDiffGutter || safeMode || doc.diskBaseline === null) return;
  clearTimeout(doc.diskDiffTimer);
  doc.diskDiffTimer = setTimeout(() => refreshDiskDiff(doc), 180);
}

/* ---------- status bar ---------- */

let statusPending = false;
function scheduleStatus() {
  if (statusPending) return;
  statusPending = true;
  requestAnimationFrame(() => { statusPending = false; updateStatus(); });
}

function selectionStatus(doc: Doc) {
  const v = getText(doc);
  const s = doc.editor.state.selection.main;
  const posOf = (i: number) => {
    const line = doc.editor.state.doc.lineAt(clamp(i, 0, v.length));
    return { ln: line.number, col: clamp(i, 0, v.length) - line.from + 1 };
  };
  if (s.empty) {
    const p = posOf(s.from);
    $("#st-pos").textContent = `Ln ${p.ln}, Col ${p.col}`;
    $("#st-chars").textContent = `${v.length.toLocaleString()} ${t("chars")}`;
  } else {
    const a = posOf(s.from), b = posOf(s.to);
    const selLines = (v.slice(s.from, s.to).match(/\n/g) || []).length + 1;
    $("#st-pos").textContent = `Ln ${a.ln}, Col ${a.col} → Ln ${b.ln}, Col ${b.col} · ${selLines} ln`;
    $("#st-chars").textContent = `${(s.to - s.from).toLocaleString()} ${t("selected")}`;
  }
}

function updateStatus() {
  const doc = activeDoc();
  if (!doc) { document.title = "HexPad"; return; }
  const tailPill = document.getElementById("st-tail");
  if (doc.largeCtl) {
    const s = doc.largeCtl.getStatusSummary();
    $("#st-pos").textContent = `LARGE · ${humanSize(s.size)} · ${s.totalLines.toLocaleString()} ${t("lines")}`;
    $("#st-chars").textContent = `Ln ${s.line.toLocaleString()} · 0x${s.byteOffset.toString(16).toUpperCase()}`;
    if (tailPill) { tailPill.textContent = t("Log Tail"); tailPill.classList.remove("on"); }
  } else if (doc.tailCtl) {
    const s = doc.tailCtl.getStatusSummary();
    $("#st-pos").textContent = `TAIL · ${s.paused ? "PAUSED" : "LIVE"} · ${s.lines.toLocaleString()} ${t("lines")}`;
    $("#st-chars").textContent = t("Live Log Tail");
    if (tailPill) { tailPill.textContent = s.paused ? "Tail: PAUSED" : "Tail: LIVE"; tailPill.classList.add("on"); }
  } else if (doc.viewMode === "rich") {
    $("#st-pos").textContent = t("Rich view");
    const sel = window.getSelection();
    const selLen = sel && doc.richEl.contains(sel.anchorNode) ? sel.toString().length : 0;
    $("#st-chars").textContent = selLen ? `${selLen.toLocaleString()} ${t("selected")}` : `${(doc.richEl.textContent ?? "").length.toLocaleString()} ${t("chars")}`;
    if (tailPill) { tailPill.textContent = t("Log Tail"); tailPill.classList.remove("on"); }
  } else if (doc.viewMode === "tree" || doc.viewMode === "grid") {
    $("#st-pos").textContent = doc.viewMode === "tree" ? t("Tree view") : t("Grid view");
    $("#st-chars").textContent = `${getText(doc).length.toLocaleString()} ${t("chars")}`;
    if (tailPill) { tailPill.textContent = t("Log Tail"); tailPill.classList.remove("on"); }
  } else {
    selectionStatus(doc);
    if (tailPill) { tailPill.textContent = t("Log Tail"); tailPill.classList.remove("on"); }
  }
  $("#st-bytes").textContent = humanBytes(doc.tailCtl ? doc.tailCtl.getStatusSummary().fileSize : doc.byteLen);
  const stFmt = document.getElementById("st-fmt");
  if (stFmt) stFmt.textContent = formatLabelForName(doc.name, doc.format);
  $("#st-eol").textContent = doc.eol;
  $("#st-enc").textContent = ENC_LABEL[doc.encoding] ?? doc.encoding;
  $("#st-zoom").textContent = `${Math.round(doc.zoom * 100)}%`;
  document.title = `${doc.name}${doc.dirty ? " ●" : ""} — HexPad`;
  titlebarCtl?.updateDocTitle(doc.name, doc.dirty);
}

function setDocEncoding(doc: Doc, encoding: string) {
  if (doc.encoding === encoding) return;
  doc.encoding = encoding;
  markDirty(doc);
  updateStatus();
}

async function reopenDocWithEncoding(doc: Doc, encoding: string) {
  if (!doc.path) return;
  if (doc.dirty) {
    const ok = await invoke<boolean>("confirm_action", {
      title: t("HexPad — reopen with encoding"),
      message: tf('Discard unsaved changes in "{name}" and reopen as {enc}?', { name: doc.name, enc: ENC_LABEL[encoding] ?? encoding }),
    });
    if (!ok) return;
  }
  try {
    const p = await invoke<FilePayload>("open_path_with_encoding", { path: doc.path, encoding });
    doc.encoding = p.encoding;
    doc.eol = p.eol;
    doc.size = p.size;
    doc.byteLen = p.size;
    doc.editor.dispatch({ changes: { from: 0, to: doc.editor.state.doc.length, insert: p.text } });
    doc.dirty = false;
    doc.savedContent = p.text;
    doc.ciFold = undefined;
    renderTabs();
    updateStatus();
  } catch (e) {
    await invoke("show_info", { title: t("HexPad — reopen failed"), message: String(e) }).catch(() => {});
  }
}

function setDocEol(doc: Doc, eol: "CRLF" | "LF" | "CR") {
  if (doc.eol === eol) return;
  doc.eol = eol;
  markDirty(doc);
  updateStatus();
}
/* ---------- view modes ---------- */

function viewModesFor(format: Format): ViewMode[] {
  if (format === "markdown" || format === "html") return ["source", "rich"];
  if (format === "json") return ["source", "tree"];
  if (format === "csv") return ["source", "grid"];
  return ["source"];
}

function syncExtras(doc: Doc) {
  const wantMap = settings.minimap && !safeMode;
  const wantSticky = settings.stickyScroll && !safeMode;
  const host = doc.editor.dom.parentElement as HTMLElement | null;
  if (!host) return;
  if (wantMap && !doc.minimapCtl) {
    doc.minimapCtl = attachMinimap(doc.editor, host, {
      onHide: () => {
        settings.minimap = false;
        applySettingsLive();
        persistSettings();
      },
    });
  }
  if (!wantMap && doc.minimapCtl) { doc.minimapCtl.destroy(); doc.minimapCtl = undefined; }
  if (wantSticky && !doc.stickyCtl) {
    doc.stickyCtl = attachSticky(doc.editor, host, {
      isMarkdown: () => doc.format === "markdown",
      fontSize: () => 13 * doc.zoom,
      maxLines: () => settings.stickyMaxLines ?? 3,
    });
  }
  if (!wantSticky && doc.stickyCtl) { doc.stickyCtl.destroy(); doc.stickyCtl = undefined; }
}

function updateToolbar() {
  const d = activeDoc();
  const has = !!d;
  for (const id of ["q-save", "q-saveas", "q-undo", "q-redo"]) {
    $("#" + id).toggleAttribute("disabled", !has);
  }
  $("#q-diff").toggleAttribute("disabled", docs.length < 2);
  const modes = d ? viewModesFor(d.format) : [];
  const qv = $("#q-view");
  const target = modes.length >= 2 && d ? (d.viewMode === "source" ? modes[1] : "source") : null;
  qv.toggleAttribute("disabled", !target);
  if (target) {
    const iconName = target === "rich" ? "eye" : target === "tree" ? "tree" : target === "grid" ? "grid" : "code";
    const label = target === "rich" ? t("Rich view") : target === "tree" ? t("Tree view") : target === "grid" ? t("Grid view") : t("Source view");
    qv.innerHTML = svgIcon(iconName);
    qv.title = `${label} (${accelOf("view.toggle") ?? ""})`;
  }
  const qw = $("#q-wrap");
  qw.toggleAttribute("disabled", !has);
  qw.setAttribute("aria-pressed", String(!!d?.wordWrap));
  const qh = $("#q-hex");
  qh.toggleAttribute("disabled", !has);
  qh.setAttribute("aria-pressed", String(!!d?.showHex));
  $("#q-sidebar")?.setAttribute("aria-pressed", String(sidebarVisible()));
  const qt = document.getElementById("q-tail");
  if (qt) {
    const tailOn = Boolean(d?.tailCtl);
    qt.classList.toggle("tail-active", tailOn);
    qt.setAttribute("aria-pressed", String(tailOn));
  }
}

/* ---------- per-group tab strips ---------- */

const BIN_EXT_BADGES: Record<string, string> = {
  png: "PNG", jpg: "JPG", jpeg: "JPG", gif: "GIF", webp: "WEBP", ico: "ICO", bmp: "BMP",
  zip: "ZIP", gz: "GZ", tar: "TAR", "7z": "7Z", rar: "RAR",
  pdf: "PDF", exe: "PE", dll: "PE", elf: "ELF", so: "ELF", wasm: "WASM", bin: "BIN",
  mp3: "MP3", mp4: "MP4", wav: "WAV", woff: "FONT", woff2: "FONT", ttf: "FONT", otf: "FONT",
};

function binaryBadge(doc: Doc): string | null {
  const ext = (doc.name.split(".").pop() ?? "").toLowerCase();
  if (ext && ext !== doc.name.toLowerCase() && BIN_EXT_BADGES[ext]) return BIN_EXT_BADGES[ext];
  const p0 = doc.hex.pages.get(0);
  if (p0 && p0.length >= 4) {
    if (p0[0] === 0x89 && p0[1] === 0x50 && p0[2] === 0x4E && p0[3] === 0x47) return "PNG";
    if (p0[0] === 0x50 && p0[1] === 0x4B && (p0[2] === 3 || p0[2] === 5 || p0[2] === 7)) return "ZIP";
    if (p0[0] === 0x7F && p0[1] === 0x45 && p0[2] === 0x4C && p0[3] === 0x46) return "ELF";
    if (p0[0] === 0x4D && p0[1] === 0x5A) return "PE";
    const sampleLen = Math.min(p0.length, 512);
    for (let i = 0; i < sampleLen; i++) {
      if (p0[i] === 0) return "BIN";
    }
  }
  return null;
}

function isBinaryDoc(doc: Doc): boolean {
  return doc.format === "text" && binaryBadge(doc) !== null;
}

function syncHexOnlyClass(doc: Doc) {
  doc.root.classList.toggle("hex-only", doc.showHex && isBinaryDoc(doc));
}

function renderTabs() {
  const multi = groups.length > 1;
  for (const g of groups) {
    const strip = groupEls.get(g)?.querySelector(".gtabs") as HTMLDivElement | null;
    if (!strip) continue;
    strip.innerHTML = "";
    for (const id of docsByGroup.get(g) ?? []) {
      const doc = byId(id);
      if (!doc) continue;
      const b = document.createElement("button");
      const isActive = activeInGroup.get(g) === id;
      b.className = "tab" + (isActive ? " active" : "") + (isActive && g === focusedGroup ? " focused" : "");
      b.title = doc.path ?? t("Unsaved document");
      b.dataset.g = String(g);
      b.draggable = true;
      if (doc.pinned) b.classList.add("pinned");
      const badge = doc.pluginView?.badge ?? binaryBadge(doc) ?? formatLabelForName(doc.name, doc.format);
      const grp = multi ? `<span class="tab-grp" title="${t("Group")} ${groups.indexOf(g) + 1}">${groups.indexOf(g) + 1}</span>` : "";
      const gitSt = doc.path ? gitStatusFor(doc.path) : null;
      const gitHtml = gitSt
        ? `<span class="tab-git sb-git ${gitBadgeClass(gitSt)}" title="git: ${esc(gitSt)}">${esc(gitBadgeLetter(gitSt))}</span>`
        : "";
      b.innerHTML =
        `<span class="tab-name">${doc.pinned ? "📌 " : ""}${doc.dirty ? "● " : ""}${esc(doc.name)}</span>` +
        `<span class="tab-badge">${badge}</span>${grp}${gitHtml}` +
        (doc.pinned ? "" : `<span class="tab-close" title="${t("Close")}">✕</span>`);
      b.addEventListener("click", () => activate(id));
      b.addEventListener("auxclick", e => { if (e.button === 1 && !doc.pinned) closeDoc(id); });
      b.addEventListener("contextmenu", e => {
        e.preventDefault();
        e.stopPropagation();
        showTabCtx(e.clientX, e.clientY, id);
      });
      b.querySelector(".tab-close")?.addEventListener("click", e => { e.stopPropagation(); closeDoc(id); });

      b.addEventListener("dragstart", e => {
        dragTabId = id;
        if (e.dataTransfer) {
          e.dataTransfer.setData("text/plain", String(id));
          e.dataTransfer.effectAllowed = "move";
          dragGhost = document.createElement("div");
          dragGhost.className = "drag-ghost";
          dragGhost.innerHTML = `<span class="tab-badge">${badge}</span><span>${esc(doc.name)}</span>`;
          document.body.appendChild(dragGhost);
          e.dataTransfer.setDragImage(dragGhost, 14, 14);
        }
        b.classList.add("dragging");
      });
      b.addEventListener("dragend", () => {
        dragTabId = null;
        dragGhost?.remove();
        dragGhost = null;
        clearDropMarks();
      });
      b.addEventListener("dragover", e => {
        if (dragTabId == null) {
          e.preventDefault();
          if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
          return;
        }
        if (dragTabId === id) return;
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
        const r = b.getBoundingClientRect();
        const before = e.clientX < r.left + r.width / 2;
        b.classList.toggle("drop-before", before);
        b.classList.toggle("drop-after", !before);
      });
      b.addEventListener("dragleave", () => b.classList.remove("drop-before", "drop-after"));
      b.addEventListener("drop", e => {
        if (dragTabId === id) return;
        if (dragTabId == null) {
          const txt = e.dataTransfer?.getData("text/plain") ?? "";
          if (txt.startsWith("file:")) { e.preventDefault(); e.stopPropagation(); void openPathsInto([txt.slice(5)], g); }
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        const r = b.getBoundingClientRect();
        const before = e.clientX < r.left + r.width / 2;
        const ids = docsByGroup.get(g) ?? [];
        let index = ids.indexOf(id);
        if (!before) index += 1;
        moveTab(dragTabId, g, index);
        clearDropMarks();
      });

      strip.appendChild(b);
    }
  }
}

function clearDropMarks() {
  document.querySelectorAll(".tab.dragging, .tab.drop-before, .tab.drop-after")
    .forEach(el => el.classList.remove("dragging", "drop-before", "drop-after"));
  document.querySelectorAll(".gtabs.drop-append").forEach(el => el.classList.remove("drop-append"));
  document.querySelectorAll(".group-body.drop-target").forEach(el => el.classList.remove("drop-target"));
}

function togglePin(id: number) {
  const doc = byId(id);
  if (!doc) return;
  doc.pinned = !doc.pinned;
  const g = groupOfDoc(id);
  const list = docsByGroup.get(g)!;
  const i = list.indexOf(id);
  list.splice(i, 1);
  if (doc.pinned) list.unshift(id); else list.push(id);
  renderTabs(); renderLayout(); saveSessionSoon();
}

function showTabCtx(x: number, y: number, id: number) {
  const doc = byId(id);
  const cur = groupOfDoc(id);
  const items: CtxItem[] = [
    { label: doc?.pinned ? t("Unpin tab") : t("Pin tab"), action: () => togglePin(id) },
    { sep: true },
  ];
  const otherTabs = docs.filter(d => d.id !== id);
  if (otherTabs.length > 0) {
    for (const other of otherTabs.slice(0, 6)) {
      items.push({
        label: `${t("Compare with")} "${other.name}"`,
        action: () => openDiffWith(id, other.id),
      });
    }
    items.push({ sep: true });
  }
  for (let i = 0; i < groups.length; i++) {
    if (groups[i] === cur) continue;
    const n = docsByGroup.get(groups[i])?.length ?? 0;
    items.push({
      label: tf("Move to Group {n}", { n: i + 1 }) + (n ? ` (${n})` : ""),
      action: () => moveTabToGroup(id, i),
    });
  }
  if (groups.length < 3) items.push({ label: t("Move to New Group"), action: () => moveTabToGroup(id, "new") });
  const plgCtx = doc ? getPluginContextMenuItems("tab", { docId: id, name: doc.name, format: doc.format }) : [];
  if (plgCtx.length) {
    items.push({ sep: true });
    for (const pi of plgCtx) items.push({ label: pi.label, action: pi.action });
  }
  if (items.length) items.push({ sep: true });
  items.push(
    { label: t("Close"), accel: accelOf("tab.close") ?? undefined, disabled: !!doc?.pinned, action: () => closeDoc(id) },
    { label: t("Close Others"), action: () => closeOthers(id) },
    { label: t("Close All"), action: closeAllTabs },
  );
  showCtx(x, y, items);
}

/* ---------- groups ---------- */

function addGroup(): number {
  const g = nextGroupId++;
  groups.push(g);
  docsByGroup.set(g, []);
  return g;
}

function removeGroup(g: number) {
  groups = groups.filter(x => x !== g);
  docsByGroup.delete(g);
  activeInGroup.delete(g);
  groupEls.delete(g);
  groupWidths.delete(g);
  if (focusedGroup === g) focusedGroup = groups[0] ?? -1;
}

function resetGroups() {
  groups = [];
  docsByGroup.clear();
  activeInGroup.clear();
  groupEls.clear();
  groupWidths.clear();
  nextGroupId = 0;
  focusedGroup = -1;
}

function groupOfDoc(id: number): number {
  for (const [g, ids] of docsByGroup) if (ids.includes(id)) return g;
  return focusedGroup;
}

function getGroupEl(g: number): HTMLDivElement {
  let el = groupEls.get(g);
  if (!el) {
    el = document.createElement("div");
    el.addEventListener("pointerdown", () => {
      if (groups.includes(g)) setFocusedGroup(g);
    });
    groupEls.set(g, el);
  }
  return el;
}

function setFocusedGroup(g: number) {
  if (focusedGroup === g) return;
  focusedGroup = g;
  for (const [gg, el] of groupEls) el.classList.toggle("focused", gg === g);
  const multi = groups.length > 1;
  document.querySelectorAll<HTMLButtonElement>(".tab").forEach(b => {
    b.classList.toggle("focused", multi && b.classList.contains("active") && b.dataset.g === String(g));
  });
  updateStatus();
  updateToolbar();
}

function showGroupCtx(x: number, y: number, g: number) {
  const n = docsByGroup.get(g)?.length ?? 0;
  const idx = groups.indexOf(g) + 1;
  showCtx(x, y, [
    { label: tf("Close Group {n}", { n: idx }) + (n ? ` (${n})` : ""), action: () => closeGroupInteractive(g) },
    { label: t("Close Other Groups"), disabled: groups.length < 2, action: () => closeOtherGroups(g) },
  ]);
}

async function closeGroupInteractive(g: number) {
  for (const id of [...(docsByGroup.get(g) ?? [])]) {
    await closeDoc(id);
  }
  if ((docsByGroup.get(g)?.length ?? 0) === 0) {
    removeGroup(g);
    if (!groups.length) { resetGroups(); createDoc(); return; }
    if (!groups.includes(focusedGroup)) {
      focusedGroup = groups.find(x => (docsByGroup.get(x)?.length ?? 0) > 0) ?? groups[0];
    }
    renderLayout(); renderTabs(); updateStatus(); updateToolbar();
    saveSessionSoon();
  }
}

async function closeOtherGroups(keep: number) {
  for (const g of [...groups]) {
    if (g !== keep) await closeGroupInteractive(g);
  }
}

function renderLayout() {
  clearStripObservers();
  if (!groups.includes(focusedGroup)) {
    focusedGroup = groups.find(x => (docsByGroup.get(x)?.length ?? 0) > 0) ?? groups[0] ?? -1;
  }
  workspace.innerHTML = "";
  const sb = buildSidebar();
  if (sb) workspace.appendChild(sb);
  const els = groups.map(g => {
    const el = getGroupEl(g);
    el.className = "group" + (g === focusedGroup ? " focused" : "");
    el.innerHTML = "";

    const strip = document.createElement("div");
    strip.className = "group-tabs";
    const tabs = document.createElement("div");
    tabs.className = "gtabs";
    wireStripScroll(tabs);
    const plus = document.createElement("button");
    plus.className = "g-newtab";
    plus.title = `${t("New tab")} (${accelOf("file.new") ?? ""})`;
    plus.textContent = "+";
    plus.addEventListener("click", () => createDoc(undefined, { group: g }));
    const qbar = document.createElement("div");
    qbar.className = "g-quick-actions";
    const mkQBtn = (cls: string, title: string, svg: string, onClick: () => void, disabled = false, active = false) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "g-qbtn " + cls + (active ? " active" : "");
      btn.title = title;
      btn.setAttribute("aria-label", title);
      btn.disabled = disabled;
      btn.innerHTML = svg;
      btn.addEventListener("click", (e) => { e.stopPropagation(); onClick(); });
      return btn;
    };
    const svgNewGrp = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><rect x="1.5" y="2.5" width="13" height="11" rx="1.5"/><line x1="8" y1="2.5" x2="8" y2="13.5"/><line x1="10.2" y1="8" x2="12.8" y2="8"/><line x1="11.5" y1="6.7" x2="11.5" y2="9.3"/></svg>';
    const svgMoveGrp = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><rect x="1.5" y="2.5" width="13" height="11" rx="1.5"/><line x1="8" y1="2.5" x2="8" y2="13.5"/><path d="M4 8h6m-2-2l2 2-2 2"/></svg>';
    const svgSync = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M5 3v10M3 5l2-2 2 2M3 11l2 2 2-2M11 3v10M9 5l2-2 2 2M9 11l2 2 2-2"/></svg>';
    const svgDiff = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><rect x="1.5" y="2.5" width="5.5" height="11" rx="1"/><rect x="9" y="2.5" width="5.5" height="11" rx="1"/><line x1="3" y1="6" x2="5.5" y2="6"/><line x1="10.5" y1="6" x2="13" y2="6"/><line x1="10.5" y1="10" x2="13" y2="10"/></svg>';
    const svgMerge = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><rect x="1.5" y="2.5" width="13" height="11" rx="1.5"/><path d="M4.5 8h7M7 5.5L4.5 8 7 10.5M9 5.5L11.5 8 9 10.5"/></svg>';
    const svgCloseGrp = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><rect x="1.5" y="2.5" width="13" height="11" rx="1.5"/><path d="M6 6l4 4m0-4l-4 4"/></svg>';

    qbar.appendChild(mkQBtn("g-act-new-group", t("New Tab Group"), svgNewGrp, () => {
      if (groups.length >= 3) return;
      const ids = docsByGroup.get(g) ?? [];
      const curId = activeInGroup.get(g);
      if (ids.length >= 2 && curId != null) {
        moveTabToGroup(curId, "new");
      } else {
        const ng = addGroup();
        const d = createDoc(undefined, { group: ng });
        focusedGroup = ng;
        activate(d.id);
        renderLayout(); renderTabs(); updateStatus(); updateToolbar(); saveSessionSoon();
      }
    }, groups.length >= 3));

    if (groups.length > 1) {
      qbar.appendChild(mkQBtn("g-act-move-next", t("Move Tab to Next Group"), svgMoveGrp, () => {
        const curId = activeInGroup.get(g);
        if (curId == null) return;
        const nextIdx = (groups.indexOf(g) + 1) % groups.length;
        moveTabToGroup(curId, nextIdx);
      }));
      if (g === groups[0]) {
        qbar.appendChild(mkQBtn("g-act-sync-scroll", t("Split Sync-Scroll"), svgSync, () => {
          setSplitSyncScroll(!isSplitSyncScroll());
          renderLayout();
          refreshSplitSync();
          showV200Toast(isSplitSyncScroll() ? t("Sync-Scroll ON") : t("Sync-Scroll OFF"));
        }, false, isSplitSyncScroll()));
        qbar.appendChild(mkQBtn("g-act-live-diff", t("Split Live-Diff Highlight"), svgDiff, () => {
          setSplitLiveDiff(!isSplitLiveDiff());
          renderLayout();
          refreshSplitSync();
          showV200Toast(isSplitLiveDiff() ? t("Live-Diff ON") : t("Live-Diff OFF"));
        }, false, isSplitLiveDiff()));
        qbar.appendChild(mkQBtn("g-act-merge", t("Merge All Groups"), svgMerge, () => mergeAllGroups()));
      }
      qbar.appendChild(mkQBtn("g-act-close", t("Close this group"), svgCloseGrp, () => { void closeGroupInteractive(g); }));
    }
    strip.append(tabs, plus, qbar);
    if (g === groups[groups.length - 1]) {
      const pslot = document.createElement("div");
      pslot.id = "plugin-tabbar-slot";
      pslot.className = "g-plugin-bar hidden";
      pslot.addEventListener("wheel", e => { if (pslot.scrollWidth > pslot.clientWidth && e.deltaY) { pslot.scrollLeft += e.deltaY; e.preventDefault(); } }, { passive: false });
      strip.appendChild(pslot);
    }
    strip.addEventListener("contextmenu", e => {
      if ((e.target as HTMLElement).closest(".tab")) return;
      e.preventDefault();
      showGroupCtx(e.clientX, e.clientY, g);
    });
    tabs.addEventListener("dragover", e => {
      if (dragTabId == null) {
        if (!(e.target as HTMLElement).closest(".tab")) e.preventDefault();
        return;
      }
      if ((e.target as HTMLElement).closest(".tab")) return;
      e.preventDefault();
      tabs.classList.add("drop-append");
    });
    tabs.addEventListener("dragleave", e => {
      if (!tabs.contains(e.relatedTarget as Node)) tabs.classList.remove("drop-append");
    });
    tabs.addEventListener("drop", e => {
      if (dragTabId == null) {
        const txt = e.dataTransfer?.getData("text/plain") ?? "";
        if (txt.startsWith("file:")) { e.preventDefault(); void openPathsInto([txt.slice(5)], g); }
        return;
      }
      if ((e.target as HTMLElement).closest(".tab")) return;
      e.preventDefault();
      moveTab(dragTabId, g, undefined);
      clearDropMarks();
    });

    const body = document.createElement("div");
    body.className = "group-body";
    const ids = docsByGroup.get(g) ?? [];
    if (!ids.length) {
      const empty = document.createElement("div");
      empty.className = "group-empty";
      const span = document.createElement("span");
      span.textContent = t("Empty group — drag a tab or a file here");
      const closeBtn = document.createElement("button");
      closeBtn.className = "ge-close";
      closeBtn.title = t("Close this group");
      closeBtn.textContent = "✕";
      closeBtn.addEventListener("click", () => closeGroupInteractive(g));
      empty.append(span, closeBtn);
      empty.addEventListener("contextmenu", e => {
        e.preventDefault();
        showGroupCtx(e.clientX, e.clientY, g);
      });
      body.appendChild(empty);
    } else {
      for (const id of ids) {
        const d = byId(id);
        if (!d) continue;
        d.root.classList.toggle("hidden", activeInGroup.get(g) !== id);
        body.appendChild(d.root);
      }
    }
    body.addEventListener("dragover", e => {
      if (dragTabId == null) { e.preventDefault(); return; }
      if ((e.target as HTMLElement).closest(".tab")) return;
      e.preventDefault();
      body.classList.add("drop-target");
    });
    body.addEventListener("dragleave", e => {
      if (!body.contains(e.relatedTarget as Node)) body.classList.remove("drop-target");
    });
    body.addEventListener("drop", e => {
      if (dragTabId == null) {
        const txt = e.dataTransfer?.getData("text/plain") ?? "";
        if (txt.startsWith("file:")) { e.preventDefault(); void openPathsInto([txt.slice(5)], g); }
        return;
      }
      e.preventDefault();
      moveTab(dragTabId, g, undefined);
      clearDropMarks();
    });

    el.append(strip, body);
    return el;
  });

  els.forEach((el, i) => {
    workspace.appendChild(el);
    if (i < els.length - 1) {
      const w = groupWidths.get(groups[i + 1]);
      if (w) el.style.flex = `0 0 ${clamp(w, 160, Math.max(workspace.clientWidth - 160, 160))}px`;
      const div = document.createElement("div");
      div.className = "divider gdiv";
      const gNext = groups[i + 1];
      attachDivider(div, el, (width) => groupWidths.set(gNext, width));
      workspace.appendChild(div);
    }
  });
  renderTabs();
  renderPluginToolbarSlot();
}

function moveTab(id: number, targetG: number, index?: number) {
  const doc = byId(id);
  if (!doc || !groups.includes(targetG)) return;
  const cur = groupOfDoc(id);
  const list = docsByGroup.get(cur)!;
  const oldIdx = list.indexOf(id);
  if (cur === targetG && index != null) {
    let idx = index;
    if (oldIdx < idx) idx--;
    list.splice(oldIdx, 1);
    list.splice(clamp(idx, 0, list.length), 0, id);
  } else {
    list.splice(oldIdx, 1);
    if (activeInGroup.get(cur) === id) {
      if (list.length) activeInGroup.set(cur, list[Math.min(oldIdx, list.length - 1)]);
      else activeInGroup.delete(cur);
    }
    const tlist = docsByGroup.get(targetG)!;
    tlist.splice(index == null ? tlist.length : clamp(index, 0, tlist.length), 0, id);
  }
  activeInGroup.set(targetG, id);
  setFocusedGroup(targetG);
  renderLayout(); renderTabs(); updateStatus(); updateToolbar();
  (doc.viewMode === "rich" ? doc.richEl : doc.editor).focus();
  saveSessionSoon();
}

function moveTabToGroup(id: number, targetIdx: number | "new") {
  let target: number | undefined;
  if (targetIdx === "new") {
    if (groups.length >= 3) return;
    target = addGroup();
  } else {
    target = groups[targetIdx];
    if (target == null) {
      if (groups.length >= 3) return;
      target = addGroup();
    }
  }
  moveTab(id, target, undefined);
}

function moveTabToOtherGroup() {
  const doc = activeDoc();
  if (!doc) return;
  const idx = groups.indexOf(groupOfDoc(doc.id));
  const next = groups.length >= 3 ? (idx + 1) % 3 : idx + 1;
  moveTabToGroup(doc.id, next);
}

function moveTabToPreviousGroup() {
  const doc = activeDoc();
  if (!doc) return;
  const idx = groups.indexOf(groupOfDoc(doc.id));
  if (idx > 0) moveTabToGroup(doc.id, idx - 1);
  else if (groups.length >= 3) moveTabToGroup(doc.id, groups.length - 1);
}

function focusGroupByIndex(i: number) {
  const g = groups[i];
  if (g == null) return;
  setFocusedGroup(g);
  const aid = activeInGroup.get(g);
  if (aid != null && byId(aid)) activate(aid);
}

function activate(id: number) {
  queueMicrotask(() => notifyDockActiveDocChanged());
  const prev = activeDoc();
  if (prev && prev.id !== id) syncIfRich(prev);
  const g = groupOfDoc(id);
  activeInGroup.set(g, id);
  focusedGroup = g;
  renderLayout(); renderTabs(); updateStatus(); updateToolbar(); onDocActivated();
  const doc = byId(id);
  if (doc) {
    if (doc.viewMode === "rich") doc.richEl.focus();
    else if (doc.viewMode === "source") doc.editor.focus();
  }
  if (!$("#find-results").classList.contains("hidden") && !searchFolder) scheduleAllSearch();
  saveSessionSoon();
}

function cycleTab() {
  const list = docsByGroup.get(focusedGroup) ?? [];
  if (list.length < 2) return;
  const i = list.indexOf(activeDoc()?.id ?? -1);
  activate(list[(i + 1) % list.length]);
}

/* ---------- Explorer file drop ---------- */

function groupForEl(el: Element): number | undefined {
  for (const [g, e] of groupEls) if (e === el) return g;
  return undefined;
}

function hitGroup(pos: { x: number; y: number }): HTMLElement | null {
  const x = pos.x / window.devicePixelRatio;
  const y = pos.y / window.devicePixelRatio;
  const el = document.elementFromPoint(x, y) as HTMLElement | null;
  return el?.closest(".group") ?? null;
}

function clearFileDropHints() {
  document.querySelectorAll(".group.file-drop").forEach(el => el.classList.remove("file-drop"));
}

function pushRecent(path: string) {
  if (!path) return;
  settings.recentFiles = [path, ...settings.recentFiles.filter(p => p !== path)].slice(0, 10);
  persistSettings();
}

async function guardLarge(p: FilePayload): Promise<boolean> {
  if (p.size <= LARGE_FILE_LIMIT) return true;
  return invoke<boolean>("confirm_action", {
    title: t("HexPad — large file"),
    message: tf("\"{name}\" is {mb} MB.\nLoading it as text may be slow. Open anyway?", { name: p.name, mb: (p.size / 1048576).toFixed(1) }),
  });
}

function isEmptyUntouchedScratch(d: Doc): boolean {
  return !d.path && !d.dirty && !d.pinned && d.editor.state.doc.length === 0;
}

function discardScratchDocSilently(id: number) {
  const i = docs.findIndex(d => d.id === id);
  if (i < 0) return;
  const doc = docs[i];
  if (!isEmptyUntouchedScratch(doc)) return;
  invoke("delete_backup", { id: doc.id, kind: "scratch" }).catch(() => {});
  const g = groupOfDoc(id);
  const list = docsByGroup.get(g);
  if (list) {
    const pos = list.indexOf(id);
    if (pos >= 0) list.splice(pos, 1);
  }
  doc.largeCtl?.destroy();
  doc.tailCtl?.destroy();
  doc.largeCtl?.destroy();
  doc.tailCtl?.destroy();
  doc.root.remove();
  doc.minimapCtl?.destroy();
  doc.stickyCtl?.destroy();
  doc.editor.destroy();
  docs.splice(i, 1);
}

async function openPathsInto(paths: string[], group: number | undefined) {
  const emptyScratchId = docs.length === 1 && isEmptyUntouchedScratch(docs[0]) ? docs[0].id : null;
  let opened = 0;
  for (const p of paths) {
    try {
      if (await tryHandlePluginFile(p, group)) { pushRecent(p); opened++; continue; }
      const fp = await invoke<FilePayload>("open_path", { path: p });
      if (fp.size > LARGE_FILE_LIMIT) {
        await openLargeFileTab(fp.path, group != null && groups.includes(group) ? group : undefined);
        opened++;
        continue;
      }
      if (!(await guardLarge(fp))) continue;
      createDoc(fp, group != null && groups.includes(group) ? { group } : undefined);
      pushRecent(p);
      opened++;
    } catch (e) { console.error("HexPad: failed to open", p, e); }
  }
  if (opened > 0 && emptyScratchId !== null) {
    discardScratchDocSilently(emptyScratchId);
    renderLayout();
    renderTabs();
    updateStatus();
    updateToolbar();
  }
}

async function openPaths(paths: string[]) {
  await openPathsInto(paths, undefined);
}

async function setupDragDrop() {
  await getCurrentWebview().onDragDropEvent(event => {
    const p = event.payload as DragDropPayload;
    if (p.type === "enter" || p.type === "over") {
      clearFileDropHints();
      if (p.position) {
        const el = hitGroup(p.position);
        el?.classList.add("file-drop");
      }
    } else if (p.type === "leave") {
      clearFileDropHints();
    } else if (p.type === "drop") {
      clearFileDropHints();
      let g: number | undefined;
      if (p.position) {
        const el = hitGroup(p.position);
        if (el) g = groupForEl(el);
      }
      if (p.paths?.length) openPathsInto(p.paths, g ?? focusedGroup);
    }
  });
  for (const ev of ["dragover", "drop"]) {
    window.addEventListener(ev, e => e.preventDefault());
  }
}

/* ---------- zoom ---------- */

function setZoom(doc: Doc, z: number) {
  doc.zoom = clamp(z, 0.5, 3);
  doc.editor.dispatch({
    effects: doc.compFont.reconfigure(EditorView.theme({ "&": { fontSize: `${13 * doc.zoom}px` } })),
  });
  doc.richEl.style.fontSize = `${14 * doc.zoom}px`;
  applyHexZoom(doc);
  updateStatus();
}

/* v2.6.3: hex view follows the document zoom (font size, row height, spacing) */
function applyHexZoom(doc: Doc) {
  if (!doc.hexPane) return;
  const z = doc.zoom || 1;
  doc.hexPane.style.setProperty("--hex-zoom", String(z));
  doc.hex.rowH = Math.max(10, Math.round(20 * z));
  if (doc.showHex) scheduleHexRender(doc);
}
function zoomBy(f: number) { const d = activeDoc(); if (d) setZoom(d, d.zoom * f); }

/* ---------- dividers ---------- */

function attachDivider(handle: HTMLElement, rightEl: HTMLElement, onWidth?: (w: number) => void) {
  handle.addEventListener("pointerdown", e => {
    e.preventDefault();
    handle.setPointerCapture(e.pointerId);
    const startX = e.clientX;
    const startW = rightEl.getBoundingClientRect().width;
    const container = rightEl.parentElement as HTMLElement;
    const maxW = Math.max(container.clientWidth - 240, 200);
    const move = (ev: PointerEvent) => {
      const w = clamp(startW + (startX - ev.clientX), 160, maxW);
      rightEl.style.flex = `0 0 ${w}px`;
      rightEl.style.width = `${w}px`;
      rightEl.dataset.userSized = "1";
      onWidth?.(w);
    };
    const up = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
  });
}

/* ---------- hex view (row-exact virtual scrolling) ---------- */

const canHexEdit = (doc: Doc) => doc.hex.total > 0;

function hexSelectionRange(h: HexState): [number, number] | null {
  if (h.selStart != null && h.selEnd != null) {
    return h.selStart <= h.selEnd ? [h.selStart, h.selEnd] : [h.selEnd, h.selStart];
  }
  return h.sel != null ? [h.sel, h.sel] : null;
}

function updateHexUndoButtons(doc: Doc) {
  if (doc.hexUndoBtn) doc.hexUndoBtn.disabled = doc.hex.undoStack.length === 0;
  if (doc.hexRedoBtn) doc.hexRedoBtn.disabled = doc.hex.redoStack.length === 0;
}

function hexCollectAllBytes(doc: Doc): Uint8Array | null {
  const h = doc.hex;
  if (h.total > 2 * 1024 * 1024) return null;
  const out = new Uint8Array(h.total);
  for (let i = 0; i < h.total; i++) {
    const b = hexGetByte(doc, i);
    if (b == null) return null;
    out[i] = b;
  }
  return out;
}

function syncHexToText(doc: Doc) {
  const all = hexCollectAllBytes(doc);
  if (!all) return;
  const decoded = new TextDecoder("utf-8", { fatal: false }).decode(all);
  if (getText(doc) === decoded) return;
  doc.hex.syncGuard = true;
  try {
    doc.editor.dispatch({ changes: { from: 0, to: doc.editor.state.doc.length, insert: decoded } });
    doc.byteLen = all.length;
    if (doc.viewMode === "rich") {
      const prevScroll = doc.richEl.scrollTop;
      doc.richEl.innerHTML = renderRich(doc);
      doc.richTouched = false;
      hydrateRichDom(doc);
      doc.richEl.scrollTop = prevScroll;
    }
    markDirty(doc);
    scheduleStatus();
  } finally {
    doc.hex.syncGuard = false;
  }
}

function syncTextToHex(doc: Doc) {
  const txt = getText(doc);
  if (txt.length > 2 * 1024 * 1024) return;
  const bytes = new TextEncoder().encode(txt);
  doc.hex.total = bytes.length;
  doc.hex.pages.clear();
  for (let off = 0; off < bytes.length; off += HEX_PAGE) {
    doc.hex.pages.set(off / HEX_PAGE, bytes.slice(off, off + HEX_PAGE));
  }
  if (doc.hex.sel != null && doc.hex.sel >= bytes.length) {
    doc.hex.sel = bytes.length ? bytes.length - 1 : null;
  }
  scheduleHexRender(doc);
}

function syncTextSelectionToHex(doc: Doc) {
  const h = doc.hex;
  if (!h.total) return;
  const sel = doc.editor.state.selection.main;
  const txt = getText(doc);
  if (txt.length > 2 * 1024 * 1024) return;
  const [bFrom, bTo] = charRangeToByteRange(txt, sel.from, sel.to);
  const clampedFrom = clamp(bFrom, 0, Math.max(0, h.total - 1));
  const clampedEnd = bTo > bFrom ? clamp(bTo - 1, clampedFrom, Math.max(0, h.total - 1)) : clampedFrom;
  h.sel = clampedFrom;
  h.selStart = clampedFrom;
  h.selEnd = clampedEnd;
  hexEnsureVisible(doc, Math.floor(clampedFrom / 16));
  scheduleHexRender(doc);
}

function mapRichSelectionToSourceRange(
  sourceTxt: string,
  richFullText: string,
  richStart: number,
  richEnd: number,
  selectedText: string,
): [number, number] {
  if (!sourceTxt.length) return [0, 0];
  const ratio = richStart / Math.max(1, richFullText.length);
  const approxPos = Math.round(ratio * sourceTxt.length);

  const findClosest = (needle: string): number => {
    if (!needle) return -1;
    let best = -1;
    let bestDist = Infinity;
    let idx = sourceTxt.indexOf(needle, 0);
    while (idx !== -1) {
      const dist = Math.abs(idx - approxPos);
      if (dist < bestDist) {
        bestDist = dist;
        best = idx;
      }
      idx = sourceTxt.indexOf(needle, idx + 1);
    }
    return best;
  };

  if (selectedText.length > 0) {
    const exact = findClosest(selectedText);
    if (exact !== -1) return [exact, exact + selectedText.length];
    const trimmed = selectedText.trim();
    if (trimmed.length > 0) {
      const trIdx = findClosest(trimmed);
      if (trIdx !== -1) return [trIdx, trIdx + trimmed.length];
      // Multi-line or inline-formatted selection: match first & last non-empty tokens
      const tokens = trimmed.split(/\s+/).filter(Boolean);
      if (tokens.length >= 2) {
        const firstIdx = findClosest(tokens[0]);
        if (firstIdx !== -1) {
          const lastTok = tokens[tokens.length - 1];
          const lastIdx = sourceTxt.indexOf(lastTok, firstIdx);
          if (lastIdx !== -1) return [firstIdx, lastIdx + lastTok.length];
          return [firstIdx, firstIdx + tokens[0].length];
        }
      }
    }
    const lenRatio = Math.max(1, Math.round(((richEnd - richStart) / Math.max(1, richFullText.length)) * sourceTxt.length));
    const clamped = clamp(approxPos, 0, Math.max(0, sourceTxt.length - 1));
    return [clamped, clamp(clamped + lenRatio, clamped, sourceTxt.length)];
  }

  // Caret-only: anchor on surrounding words in richFullText
  const before = richFullText.slice(Math.max(0, richStart - 16), richStart);
  const after = richFullText.slice(richStart, Math.min(richFullText.length, richStart + 16));
  const ctx = (before + after).trim();
  if (ctx.length >= 3) {
    const idx = findClosest(ctx);
    if (idx !== -1) {
      const leadTrim = (before + after).length - (before + after).trimStart().length;
      const pos = clamp(idx + Math.max(0, before.length - leadTrim), 0, sourceTxt.length);
      return [pos, pos];
    }
  }
  const pos = clamp(approxPos, 0, sourceTxt.length);
  return [pos, pos];
}

function selectTextInRichDom(richEl: HTMLElement, sourceTxt: string, cFrom: number, cTo: number) {
  const richFull = richEl.textContent ?? "";
  if (!richFull.length) return;
  const rawSlice = sourceTxt.slice(cFrom, Math.max(cFrom + 1, cTo));
  // Strip basic markdown syntax tokens to match rendered text
  const cleanNeedle = rawSlice.replace(/[*_`#~\[\]]+/g, "");
  const ratio = cFrom / Math.max(1, sourceTxt.length);
  const approxPos = Math.round(ratio * richFull.length);

  let targetStart = clamp(approxPos, 0, Math.max(0, richFull.length - 1));
  let targetEnd = clamp(targetStart + Math.max(1, cleanNeedle.length), targetStart, richFull.length);

  const probe = cleanNeedle.length > 0 ? cleanNeedle : rawSlice;
  if (probe.length > 0) {
    let best = -1;
    let bestDist = Infinity;
    let idx = richFull.indexOf(probe, 0);
    while (idx !== -1) {
      const dist = Math.abs(idx - approxPos);
      if (dist < bestDist) {
        bestDist = dist;
        best = idx;
      }
      idx = richFull.indexOf(probe, idx + 1);
    }
    if (best !== -1) {
      targetStart = best;
      targetEnd = clamp(best + probe.length, best, richFull.length);
    }
  }

  const walker = document.createTreeWalker(richEl, NodeFilter.SHOW_TEXT);
  let pos = 0;
  let startNode: Node | null = null, startOff = 0;
  let endNode: Node | null = null, endOff = 0;
  let node: Node | null;
  while ((node = walker.nextNode())) {
    const len = node.textContent?.length ?? 0;
    if (!startNode && pos + len >= targetStart) {
      startNode = node;
      startOff = clamp(targetStart - pos, 0, len);
    }
    if (pos + len >= targetEnd) {
      endNode = node;
      endOff = clamp(targetEnd - pos, 0, len);
      break;
    }
    pos += len;
  }
  if (!startNode) return;
  if (!endNode) {
    endNode = startNode;
    endOff = startOff;
  }
  const range = document.createRange();
  range.setStart(startNode, startOff);
  range.setEnd(endNode, endOff);
  const sel = window.getSelection();
  if (sel) {
    sel.removeAllRanges();
    sel.addRange(range);
  }
  const parentEl = startNode.parentElement;
  if (parentEl && typeof parentEl.scrollIntoView === "function") {
    parentEl.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
}

function syncRichSelectionToHex(doc: Doc) {
  if (doc.viewMode !== "rich" || !doc.showHex || doc.hex.syncGuard) return;
  const h = doc.hex;
  if (!h.total) return;
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return;
  if (!doc.richEl.contains(sel.anchorNode)) return;

  const range = sel.getRangeAt(0);
  const preRange = document.createRange();
  preRange.selectNodeContents(doc.richEl);
  preRange.setEnd(range.startContainer, range.startOffset);
  const richStart = preRange.toString().length;
  const selectedText = sel.toString();
  const richEnd = richStart + selectedText.length;
  const richFullText = doc.richEl.textContent ?? "";

  const txt = getText(doc);
  if (txt.length > 2 * 1024 * 1024) return;
  const [cFrom, cTo] = mapRichSelectionToSourceRange(txt, richFullText, richStart, richEnd, selectedText);
  const [bFrom, bTo] = charRangeToByteRange(txt, cFrom, cTo);
  const clampedFrom = clamp(bFrom, 0, Math.max(0, h.total - 1));
  const clampedEnd = bTo > bFrom ? clamp(bTo - 1, clampedFrom, Math.max(0, h.total - 1)) : clampedFrom;
  h.sel = clampedFrom;
  h.selStart = clampedFrom;
  h.selEnd = clampedEnd;
  hexEnsureVisible(doc, Math.floor(clampedFrom / 16));
  scheduleHexRender(doc);
}

function syncHexSelectionToText(doc: Doc) {
  const h = doc.hex;
  const rng = hexSelectionRange(h);
  if (!rng) return;
  const txt = getText(doc);
  if (txt.length > 2 * 1024 * 1024) return;
  const [cFrom, cTo] = byteRangeToCharRange(txt, rng[0], rng[1] + 1);
  h.syncGuard = true;
  try {
    doc.editor.dispatch({
      selection: { anchor: cFrom, head: cTo },
      effects: EditorView.scrollIntoView(cFrom),
    });
    if (doc.viewMode === "rich") {
      selectTextInRichDom(doc.richEl, txt, cFrom, cTo);
    }
  } finally {
    h.syncGuard = false;
  }
}

async function applyHexUndoEntry(doc: Doc, entry: HexUndoEntry, bytesToApply: number[]) {
  const h = doc.hex;
  for (let k = 0; k < bytesToApply.length; k++) {
    const pos = entry.offset + k;
    const val = bytesToApply[k];
    hexSetByte(doc, pos, val);
    if (doc.path) {
      invoke("write_hex", { path: doc.path, offset: pos, data: btoa(String.fromCharCode(val)) }).catch(() => {});
    }
  }
  h.sel = clamp(entry.offset, 0, Math.max(0, h.total - 1));
  h.selStart = h.sel;
  h.selEnd = clamp(entry.offset + bytesToApply.length - 1, h.sel, Math.max(0, h.total - 1));
  h.pendingNibble = null;
  hexEnsureVisible(doc, Math.floor(h.sel / 16));
  syncHexToText(doc);
  updateHexUndoButtons(doc);
  updateHexNotice(doc);
  renderHexVirtual(doc);
}

async function hexUndo(doc: Doc): Promise<boolean> {
  const entry = doc.hex.undoStack.pop();
  if (!entry) return false;
  doc.hex.redoStack.push(entry);
  await applyHexUndoEntry(doc, entry, entry.oldBytes);
  return true;
}

async function hexRedo(doc: Doc): Promise<boolean> {
  const entry = doc.hex.redoStack.pop();
  if (!entry) return false;
  doc.hex.undoStack.push(entry);
  await applyHexUndoEntry(doc, entry, entry.newBytes);
  return true;
}

function hexMaxScroll(doc: Doc): number {
  const totalRows = Math.ceil(doc.hex.total / 16);
  return Math.max(0, totalRows * doc.hex.rowH - doc.hexBody.clientHeight);
}

function updateHexSb(doc: Doc) {
  const h = doc.hex;
  const thumb = doc.hexThumb;
  if (!thumb) return;
  const trackH = doc.hexSb.clientHeight;
  const bodyH = doc.hexBody.clientHeight;
  const totalRows = Math.ceil(h.total / 16);
  const maxScroll = Math.max(0, totalRows * h.rowH - bodyH);
  if (!h.total || maxScroll === 0) { thumb.style.display = "none"; return; }
  const thumbH = Math.max(24, Math.round(trackH * (bodyH / (totalRows * h.rowH))));
  const t2 = clamp(h.vscroll / maxScroll, 0, 1);
  thumb.style.display = "block";
  thumb.style.height = `${thumbH}px`;
  thumb.style.top = `${Math.round(t2 * (trackH - thumbH))}px`;
}

function hexEnsureVisible(doc: Doc, row: number) {
  const h = doc.hex;
  const top = row * h.rowH;
  const bot = top + h.rowH;
  const vh = doc.hexBody.clientHeight;
  if (top < h.vscroll) h.vscroll = top;
  else if (bot > h.vscroll + vh) h.vscroll = bot - vh;
  h.vscroll = clamp(h.vscroll, 0, hexMaxScroll(doc));
  updateHexSb(doc);
  scheduleHexRender(doc);
}

function ensurePages(doc: Doc, from: number, to: number) {
  const h = doc.hex;
  if (!doc.path || !h.total) return;
  const lastPage = Math.max(0, Math.ceil(h.total / HEX_PAGE) - 1);
  const p0 = clamp(Math.floor(from / HEX_PAGE), 0, lastPage);
  const p1 = clamp(Math.floor(Math.max(from, to - 1) / HEX_PAGE), 0, lastPage);
  for (let p = p0; p <= p1; p++) {
    if (!h.pages.has(p)) {
      h.pages.set(p, new Uint8Array(0));
      invoke<HexChunk>("read_hex", { path: doc.path, offset: p * HEX_PAGE, length: HEX_PAGE })
        .then(c => {
          h.pages.set(p, b64ToBytes(c.base64));
          h.total = c.totalSize;
          scheduleHexRender(doc);
        })
        .catch(() => { h.pages.delete(p); });
    }
  }
  while (h.pages.size > 96) {
    const first = h.pages.keys().next().value as number | undefined;
    if (first === undefined) break;
    h.pages.delete(first);
  }
}

function hexGetByte(doc: Doc, i: number): number | null {
  const h = doc.hex;
  if (i >= h.total) return null;
  const buf = h.pages.get(Math.floor(i / HEX_PAGE));
  if (!buf || !buf.length) return null;
  return buf[i % HEX_PAGE];
}

function hexSetByte(doc: Doc, i: number, v: number) {
  const buf = doc.hex.pages.get(Math.floor(i / HEX_PAGE));
  if (buf && buf.length) buf[i % HEX_PAGE] = v;
}

function scheduleHexRender(doc: Doc) {
  if (doc.hex.renderPending) return;
  doc.hex.renderPending = true;
  requestAnimationFrame(() => {
    doc.hex.renderPending = false;
    if (doc.showHex) renderHexVirtual(doc);
  });
}

function updateHexCursorBar(doc: Doc) {
  const bar = doc.hexCursorBar;
  if (!bar) return;
  const h = doc.hex;
  if (h.sel == null || !h.total) {
    bar.textContent = t("Click any byte to inspect or type hex digits to edit");
    if (doc.hexInspector) renderHexValueInspector(doc.hexInspector, off => hexGetByte(doc, off), null, h.total);
    return;
  }
  const v = hexGetByte(doc, h.sel);
  const offHex = "0x" + h.sel.toString(16).padStart(8, "0").toUpperCase();
  if (v == null) {
    bar.textContent = `Offset: ${offHex} (${h.sel}) · Loading…`;
    return;
  }
  const hexStr = v.toString(16).padStart(2, "0").toUpperCase();
  const binStr = v.toString(2).padStart(8, "0");
  const ascStr = v >= 32 && v < 127 ? String.fromCharCode(v) : "·";
  const nibInfo = h.pendingNibble ? ` · Nibble 1/2: ${h.pendingNibble}_` : "";
  bar.textContent = `Offset: ${offHex} (${h.sel}) · Hex: 0x${hexStr} · Dec: ${v} · Bin: ${binStr} · ASCII: ${ascStr}${nibInfo}`;
  if (doc.hexInspector) renderHexValueInspector(doc.hexInspector, off => hexGetByte(doc, off), h.sel, h.total);
}


/* v2.6.3: size the split hex pane to the rendered hex row (rows are absolutely
   positioned, so they cannot size the pane themselves). Manual divider drags win. */
function fitHexPaneToContent(doc: Doc) {
  const pane = doc.hexPane;
  if (!pane || pane.classList.contains("hidden")) return;
  if (pane.dataset.userSized === "1") return;
  if (doc.root.classList.contains("hex-only")) { pane.style.width = ""; pane.style.flex = ""; return; }
  const row = pane.querySelector(".hex-row") as HTMLElement | null;
  if (!row) return;
  const sb = doc.hexSb ? doc.hexSb.getBoundingClientRect().width : 10;
  const w = Math.ceil(row.getBoundingClientRect().width + sb + 2);
  if (w < 120) return;
  const cur = pane.getBoundingClientRect().width;
  if (Math.abs(cur - w) > 1) {
    pane.style.flex = `0 0 ${w}px`;
    pane.style.width = `${w}px`;
  }
}
function renderHexVirtual(doc: Doc) {
  const h = doc.hex;
  const body = doc.hexBody;
  const rowsEl = body.querySelector(".hex-rows") as HTMLDivElement;
  const spacer = body.querySelector(".hex-spacer") as HTMLDivElement;

  if (!h.total) {
    spacer.style.height = "0px";
    rowsEl.innerHTML = `<div class="hex-empty">${t("Unsaved document")}</div>`;
    if (doc.hexStat) doc.hexStat.textContent = "0 B";
    updateHexSb(doc);
    updateHexCursorBar(doc);
    return;
  }

  const totalRows = Math.ceil(h.total / 16);
  const bodyH = body.clientHeight || 400;
  h.vscroll = clamp(h.vscroll, 0, Math.max(0, totalRows * h.rowH - bodyH));
  const firstRow = Math.max(0, Math.floor(h.vscroll / h.rowH));
  const visRows = Math.ceil(bodyH / h.rowH) + 2;
  const lastRow = Math.min(firstRow + visRows, totalRows);

  ensurePages(doc, firstRow * 16, lastRow * 16);

  const parts: string[] = [];
  for (let r = firstRow; r < lastRow; r++) {
    const off = r * 16;
    let hex = "", asc = "";
    for (let c = 0; c < 16; c++) {
      const i = off + c;
      const g8 = c === 8 ? " g8" : "";
      if (i < h.total) {
        const v = hexGetByte(doc, i);
        const selRng = hexSelectionRange(h);
        const inSel = !!selRng && i >= selRng[0] && i <= selRng[1];
        const curHit = h.searchHits.length && h.searchHitIdx >= 0 ? h.searchHits[h.searchHitIdx] : -1;
        const isHit = curHit >= 0 && i >= curHit && i < curHit + Math.max(1, h.searchLen);
        const isSel = h.sel === i;
        const selHex = (isSel ? (h.editMode === "ascii" ? " sel active-sync" : " sel active") : "") + (inSel ? " in-sel" : "") + (isHit ? " hx-hit" : "");
        const selAsc = (isSel ? (h.editMode === "ascii" ? " sel active" : " sel active-sync") : "") + (inSel ? " in-sel" : "") + (isHit ? " hx-hit" : "");
        const modCls = h.modifiedOffsets.has(i) ? " mod" : "";
        if (v == null) {
          hex += `<span class="hx-b hex-cell ld${g8}${selHex}" data-i="${i}">··</span>`;
          asc += `<span class="hx-a hex-ascii-char ld${selAsc}" data-i="${i}">·</span>`;
        } else {
          const hexVal = v.toString(16).padStart(2, "0").toUpperCase();
          const ascChar = v >= 32 && v < 127 ? esc(String.fromCharCode(v)) : "·";
          if (isSel && h.pendingNibble) {
            hex += `<span class="hx-b hex-cell${g8}${selHex}${modCls} nibble-pending" data-i="${i}"><span class="hx-n1">${h.pendingNibble}</span><span class="hx-n2">${hexVal[1]}</span></span>`;
          } else {
            hex += `<span class="hx-b hex-cell${g8}${selHex}${modCls}" data-i="${i}">${hexVal}</span>`;
          }
          asc += `<span class="hx-a hex-ascii-char${selAsc}${modCls}" data-i="${i}">${ascChar}</span>`;
        }
      } else {
        hex += `<span class="hx-b hex-cell pad${g8}">  </span>`;
        asc += `<span class="hx-a hex-ascii-char pad"> </span>`;
      }
    }
    parts.push(
      `<div class="hex-row"><span class="hex-off">${off.toString(16).padStart(8, "0")}</span>` +
      `<span class="hex-bytes">${hex}</span><span class="hex-ascii">${asc}</span></div>`
    );
  }
  rowsEl.innerHTML = parts.join("");
  rowsEl.style.transform = `translateY(${-(h.vscroll - firstRow * h.rowH)}px)`;
  fitHexPaneToContent(doc);
  if (doc.hexStat) doc.hexStat.textContent = humanBytes(h.total);
  updateHexSb(doc);
  updateHexCursorBar(doc);
}

function closeHexInput(doc: Doc) { doc.hex.pendingNibble = null; }

function selectHexByte(doc: Doc, index: number, mode: "hex" | "ascii", extend = false) {
  const h = doc.hex;
  if (!h.total) return;
  const clamped = clamp(index, 0, h.total - 1);
  if (extend && h.selStart != null) {
    h.selEnd = clamped;
    h.sel = clamped;
  } else {
    h.sel = clamped;
    h.selStart = clamped;
    h.selEnd = clamped;
  }
  h.editMode = mode;
  h.pendingNibble = null;
  hexEnsureVisible(doc, Math.floor(h.sel / 16));
  ensurePages(doc, Math.max(0, h.sel - 32), Math.min(h.total, h.sel + 32));
  renderHexVirtual(doc);
  syncHexSelectionToText(doc);
  doc.hexBody.focus({ preventScroll: true });
}

function hexMove(doc: Doc, delta: number) {
  const h = doc.hex;
  if (!h.total) return;
  const cur = h.sel ?? 0;
  selectHexByte(doc, clamp(cur + delta, 0, h.total - 1), h.editMode ?? "hex");
}

async function writeHexByteAt(doc: Doc, i: number, byte: number) {
  const h = doc.hex;
  if (!canHexEdit(doc)) return;
  try {
    const oldVal = hexGetByte(doc, i) ?? 0;
    if (doc.path) {
      invoke("write_hex", { path: doc.path, offset: i, data: btoa(String.fromCharCode(byte)) }).catch(() => {});
      doc.lastWrite = Date.now();
    }
    h.undoStack.push({ offset: i, oldBytes: [oldVal], newBytes: [byte] });
    if (h.undoStack.length > 500) h.undoStack.shift();
    h.redoStack.length = 0;
    h.lastEditInHex = true;
    hexSetByte(doc, i, byte);
    h.modifiedOffsets.add(i);
    h.edits++;
    syncHexToText(doc);
    updateHexUndoButtons(doc);
    updateHexNotice(doc);
    h.pendingNibble = null;
    if (i + 1 < h.total) {
      h.sel = i + 1;
      h.selStart = h.sel;
      h.selEnd = h.sel;
      hexEnsureVisible(doc, Math.floor(h.sel / 16));
    }
    renderHexVirtual(doc);
  } catch (e) {
    console.error(e);
    h.pendingNibble = null;
    renderHexVirtual(doc);
  }
}

function updateHexNotice(doc: Doc) {
  const n = doc.hexNotice;
  if (!n) return;
  n.classList.remove("clickable");
  if (!doc.path && doc.hex.edits > 0) {
    n.textContent = `✏ ${doc.hex.edits} byte(s) edited live (synced with text · Ctrl+Z/Y undo/redo)`;
    n.classList.remove("hidden");
  } else if (!doc.path) {
    n.classList.add("hidden");
  } else if (doc.hex.edits > 0) {
    n.textContent = `✏ ${doc.hex.edits} ${t("byte(s) written to disk — click to reload text")}`;
    n.classList.remove("hidden");
    n.classList.add("clickable");
  } else {
    n.classList.add("hidden");
  }
}

function openHexPane(doc: Doc) {
  doc.showHex = true;
  if (!doc.path) {
    const bytes = new TextEncoder().encode(getText(doc));
    doc.hex.total = bytes.length;
    doc.hex.pages.clear();
    for (let off = 0; off < bytes.length; off += HEX_PAGE) {
      doc.hex.pages.set(off / HEX_PAGE, bytes.slice(off, off + HEX_PAGE));
    }
  } else if (doc.hex.pages.size === 0) {
    ensurePages(doc, 0, HEX_PAGE);
  }
  doc.hex.vscroll = 0;
  syncHexOnlyClass(doc);
  doc.hexPane.classList.remove("hidden");
  renderHexVirtual(doc);
  updateHexNotice(doc);
  void renderHexStructure(doc);
}

function toggleHex() {
  const doc = activeDoc();
  if (!doc) return;
  if (doc.showHex) {
    doc.showHex = false;
    syncHexOnlyClass(doc);
    doc.hexPane.classList.add("hidden");
    closeHexInput(doc);
  } else {
    openHexPane(doc);
  }
  updateToolbar();
}

function toggleHexSide(doc: Doc) {
  doc.hexSide = doc.hexSide === "right" ? "left" : "right";
  doc.root.classList.toggle("hex-left", doc.hexSide === "left");
}

async function reloadDoc(doc: Doc, silent = false) {
  if (!doc.path) return;
  try {
    if (doc.dirty && !silent) {
      const ok = await invoke<boolean>("confirm_action", {
        title: t("HexPad — unsaved changes"),
        message: tf("\"{name}\" has unsaved changes.\nClose it anyway?", { name: doc.name }),
      });
      if (!ok) return;
    }
    const p = await invoke<FilePayload>("open_path", { path: doc.path });
    setText(doc, p.text);
    doc.editor.dispatch({ selection: { anchor: 0 } });
    doc.encoding = p.encoding;
    doc.eol = p.eol;
    doc.size = p.size;
    doc.byteLen = p.size;
    doc.dirty = false;
    doc.savedContent = p.text;
    doc.diskBaseline = p.text;
    refreshDiskDiff(doc);
    if (doc.viewMode === "rich") doc.richEl.innerHTML = renderRich(doc);
    else if (doc.viewMode === "tree") renderJsonTree(doc);
    else if (doc.viewMode === "grid") renderCsvGrid(doc);
    doc.hex.total = p.hexTotal;
    doc.hex.pages.clear();
    doc.hex.pages.set(0, b64ToBytes(p.hex));
    doc.hex.edits = 0;
    doc.hex.sel = null;
    doc.hex.vscroll = 0;
    closeHexInput(doc);
    updateHexNotice(doc);
    if (doc.showHex) renderHexVirtual(doc);
    if (doc.showHex) void renderHexStructure(doc);
    renderTabs();
    updateStatus();
    void gitRefresh();
  } catch (e) { console.error(e); }
}

/* ---------- v1.3: git status + added-lines gutter ---------- */

let gitEntries: { root: string; rel: string; status: string }[] = [];
let gitRefreshSeq = 0;

function gitBadgeLetter(st: string): string {
  return st.replace(/\s/g, "").charAt(0) || "M";
}

function gitBadgeClass(st: string): string {
  const c = gitBadgeLetter(st).toUpperCase();
  if (c === "A") return "g-add";
  if (c === "D") return "g-del";
  if (c === "R") return "g-ren";
  if (c === "?") return "g-unk";
  return "g-mod";
}

function gitStatusFor(path: string): string | null {
  const norm = path.replace(/\\/g, "/").toLowerCase();
  for (const f of gitEntries) {
    if (f.root) {
      if (norm === f.root + "/" + f.rel) return f.status;
    } else if (norm === f.rel || norm.endsWith("/" + f.rel)) {
      return f.status;
    }
  }
  return null;
}

async function gitRefresh() {
  const seq = ++gitRefreshSeq;
  const dirs = new Set<string>();
  for (const d of docs) {
    if (!d.path) continue;
    const dir = d.path.replace(/[\\/][^\\/]+$/, "");
    if (dir && dir !== d.path) dirs.add(dir);
  }
  const sbR = sidebarRoot();
  if (sbR) dirs.add(sbR);

  // Deduplicate by unique Git repo root so subfolders don't query git repeatedly
  // and files with the same relative path in two repos don't collide.
  const repoRoots = new Map<string, string>(); // normalized root -> raw path to query
  for (const dir of dirs) {
    let rawRoot: string | null = null;
    try {
      rawRoot = await invoke<string | null>("git_repo_root", { path: dir });
    } catch {
      // fallback if command unavailable (e.g. mock)
      rawRoot = dir;
    }
    if (!rawRoot) continue;
    const normRoot = rawRoot.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
    if (!repoRoots.has(normRoot)) repoRoots.set(normRoot, rawRoot);
  }

  const entries: { root: string; rel: string; status: string }[] = [];
  const seen = new Set<string>();
  for (const [normRoot, rawRoot] of repoRoots) {
    try {
      const res = await invoke<{ path: string; status: string }[] | null>("git_status", { path: rawRoot });
      if (!res) continue;
      for (const f of res) {
        const rel = f.path.replace(/\\/g, "/").replace(/\/$/, "").toLowerCase();
        const key = normRoot + "|" + rel;
        if (!rel || seen.has(key)) continue;
        seen.add(key);
        entries.push({ root: normRoot, rel, status: f.status });
      }
    } catch { /* git not installed or not a repo */ }
  }
  if (seq !== gitRefreshSeq) return;
  gitEntries = entries;
  if (sidebarVisible()) renderLayout();
  else renderTabs();
  if (settings.gitGutter && !safeMode) void gitGutterRefresh();
}

function scheduleGitGutterDoc(d: Doc) {
  clearTimeout(d.gitTimer);
  d.gitTimer = setTimeout(() => { void gitGutterRefreshDoc(d); }, 350);
}

async function gitGutterRefreshDoc(d: Doc) {
  if (!d.editor) return;
  if (!d.path) { d.editor.dispatch({ effects: setGitHunks.of([]) }); return; }
  try {
    const hunks = await invoke<GitHunk[] | null>("git_diff_hunks", { path: d.path, currentContent: getText(d) });
    d.editor.dispatch({ effects: setGitHunks.of(hunks ?? []) });
  } catch {
    d.editor.dispatch({ effects: setGitHunks.of([]) });
  }
}

async function gitGutterRefresh() {
  for (const d of docs) {
    await gitGutterRefreshDoc(d);
  }
}

/* ---------- file change watching ---------- */

function watchDoc(doc: Doc) {
  if (doc.path) invoke("watch_file", { path: doc.path }).catch(() => {});
}
function unwatchDoc(doc: Doc) {
  if (doc.path) invoke("unwatch_file", { path: doc.path }).catch(() => {});
}

async function onFsEvent(path: string) {
  const doc = docs.find(d => d.path === path);
  if (!doc) return;
  if (Date.now() - (doc.lastWrite ?? 0) < 1500) return;
  clearTimeout(doc.fsTimer);
  doc.fsTimer = setTimeout(async () => {
    if (doc.fsDismissed) return;
    if (!doc.dirty) {
      await reloadDoc(doc, true);
      return;
    }
    doc.fsNotice.classList.remove("hidden");
  }, 400);
}

/* ---------- rich mode ---------- */

function renderRich(doc: Doc): string {
  if (doc.format === "html") return DOMPurify.sanitize(getText(doc));
  return renderMarkdownV15(getText(doc));
}

function hydrateRichDom(doc: Doc) {
  if (doc.format !== "markdown") return;
  enhanceRichMarkdownDom(doc.richEl, (taskIdx, checked) => {
    const next = toggleMarkdownTaskAt(getText(doc), taskIdx, checked);
    if (next !== getText(doc)) {
      setText(doc, next);
      doc.richTouched = false;
      markDirty(doc);
      updateStatus();
    }
  });
}

function insertTaskInDoc(doc: Doc) {
  syncIfRich(doc);
  const next = appendMarkdownTask(getText(doc), t("Task item"));
  setText(doc, next);
  markDirty(doc);
  if (doc.viewMode === "rich") {
    doc.richEl.innerHTML = renderRich(doc);
    doc.richTouched = false;
    hydrateRichDom(doc);
  }
  updateStatus();
}

function insertFootnoteInDoc(doc: Doc) {
  syncIfRich(doc);
  const { text: next } = appendMarkdownFootnote(getText(doc), t("Footnote text"));
  setText(doc, next);
  markDirty(doc);
  if (doc.viewMode === "rich") {
    doc.richEl.innerHTML = renderRich(doc);
    doc.richTouched = false;
    hydrateRichDom(doc);
  }
  updateStatus();
}

function syncRichToSource(doc: Doc) {
  if (doc.format !== "markdown") return;
  if (!doc.richTouched) return;
  let md = "";
  try { md = td.turndown(doc.richEl.innerHTML); } catch { return; }
  if (md !== getText(doc)) {
    setText(doc, md);
    if (doc.showHex) syncTextToHex(doc);
    markDirty(doc);
    updateStatus();
  }
}

function syncIfRich(doc: Doc) {
  if (doc.viewMode === "rich" && doc.format === "markdown") syncRichToSource(doc);
}

function inlineCode() {
  const s = window.getSelection()?.toString() ?? "";
  document.execCommand("insertHTML", false, `<code>${esc(s)}</code>`);
}
function addLink() {
  const url = prompt(t("Link URL") + ":");
  if (url) document.execCommand("createLink", false, url);
}
function addImage() {
  const url = prompt(t("Image URL") + ":");
  if (url) document.execCommand("insertHTML", false, `<img src="${esc(url)}" alt="">`);
}
function addTable() {
  document.execCommand(
    "insertHTML", false,
    `<table><thead><tr><th>Column A</th><th>Column B</th></tr></thead>` +
    `<tbody><tr><td></td><td></td></tr></tbody></table><p></p>`
  );
}

const MD_TOOLS: [string, string, () => void][] = [
  ["B", "Bold", () => document.execCommand("bold")],
  ["I", "Italic", () => document.execCommand("italic")],
  ["S", "Strikethrough", () => document.execCommand("strikeThrough")],
  ["H1", "Heading 1", () => document.execCommand("formatBlock", false, "h1")],
  ["H2", "Heading 2", () => document.execCommand("formatBlock", false, "h2")],
  ["H3", "Heading 3", () => document.execCommand("formatBlock", false, "h3")],
  ["• List", "Bullet list", () => document.execCommand("insertUnorderedList")],
  ["1. List", "Numbered list", () => document.execCommand("insertOrderedList")],
  ["❝", "Quote", () => document.execCommand("formatBlock", false, "blockquote")],
  ["</>", "Inline code", inlineCode],
  ["{ }", "Code block", () => document.execCommand("formatBlock", false, "pre")],
  ["🔗", "Link", addLink],
  ["🖼", "Image", addImage],
  ["▦", "Table", addTable],
  ["—", "Horizontal rule", () => document.execCommand("insertHorizontalRule")],
];

function buildFormatBar(doc: Doc) {
  doc.formatBar.innerHTML = "";
  if (doc.format !== "markdown") {
    const note = document.createElement("span");
    note.className = "fb-note";
    note.textContent = t("Read-only preview — switch to Source view to edit");
    doc.formatBar.appendChild(note);
    return;
  }
  for (const [label, title, fn] of MD_TOOLS) {
    const b = document.createElement("button");
    b.className = "fb-btn";
    b.textContent = label;
    b.title = t(title);
    b.addEventListener("mousedown", e => e.preventDefault());
    b.addEventListener("click", () => { fn(); syncRichToSource(doc); doc.richEl.focus(); });
    doc.formatBar.appendChild(b);
  }
  const extraTools: [string, string, string, () => void][] = [
    ["☑ Task", "Task list", "md-btn-task", () => insertTaskInDoc(doc)],
    ["[^1]", "Footnote", "md-btn-footnote", () => insertFootnoteInDoc(doc)],
  ];
  for (const [label, title, cls, fn] of extraTools) {
    const b = document.createElement("button");
    b.className = "fb-btn " + cls;
    b.textContent = label;
    b.title = t(title);
    b.addEventListener("mousedown", e => e.preventDefault());
    b.addEventListener("click", () => { fn(); doc.richEl.focus(); });
    doc.formatBar.appendChild(b);
  }
}

/* ---------- JSON tree view (surgical, format-preserving, dup-aware) ---------- */

function ptrOf(parent: string, seg: string | number): string {
  const s = String(seg).replace(/~/g, "~0").replace(/\//g, "~1");
  return `${parent}/${s}`;
}

function jsonGetPtr(data: unknown, ptr: string): unknown {
  if (ptr === "") return data;
  let cur: unknown = data;
  for (const raw of ptr.split("/").slice(1)) {
    const seg = raw.replace(/~1/g, "/").replace(/~0/g, "~");
    if (cur === null || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[seg];
  }
  return cur;
}

function parseJsonMap(text: string): { data: unknown; pointers: Record<string, JsonPtrInfo>; dups: JsonDup[] } {
  const pointers: Record<string, JsonPtrInfo> = {};
  const dups: JsonDup[] = [];
  const n = text.length;
  let i = 0;

  const ws = () => { while (i < n && " \t\r\n".includes(text[i])) i++; };
  const lit = (word: string) => {
    if (text.slice(i, i + word.length) !== word) throw new Error(`Unexpected token at position ${i}`);
    i += word.length;
  };

  function parseString(): string {
    i++;
    let out = "";
    for (;;) {
      if (i >= n) throw new Error(`Unterminated string at position ${i}`);
      const ch = text[i];
      if (ch === '"') { i++; return out; }
      if (ch === "\\") {
        const e = text[i + 1];
        if (e === "u") { out += String.fromCharCode(parseInt(text.slice(i + 2, i + 6), 16)); i += 6; }
        else if (e === "n") { out += "\n"; i += 2; }
        else if (e === "t") { out += "\t"; i += 2; }
        else if (e === "r") { out += "\r"; i += 2; }
        else if (e === "b") { out += "\b"; i += 2; }
        else if (e === "f") { out += "\f"; i += 2; }
        else { out += e; i += 2; }
      } else { out += ch; i++; }
    }
  }

  function parseNumber(): number {
    const start = i;
    while (i < n && "-+.eE0123456789".includes(text[i])) i++;
    const v = Number(text.slice(start, i));
    if (isNaN(v)) throw new Error(`Invalid number at position ${start}`);
    return v;
  }

  function parseValue(ptr: string, keySpan: { key: number; keyEnd: number } | undefined, depth: number): unknown {
    ws();
    const start = i;
    const c = text[i];
    let v: unknown;
    if (c === "{") v = parseObject(ptr, depth);
    else if (c === "[") v = parseArray(ptr, depth);
    else if (c === '"') v = parseString();
    else if (c === "t") { lit("true"); v = true; }
    else if (c === "f") { lit("false"); v = false; }
    else if (c === "n") { lit("null"); v = null; }
    else if (c === "-" || (c >= "0" && c <= "9")) v = parseNumber();
    else throw new Error(`Unexpected token at position ${i}`);
    const info: JsonPtrInfo = { value: { pos: start }, valueEnd: { pos: i } };
    if (keySpan) { info.key = { pos: keySpan.key }; info.keyEnd = { pos: keySpan.keyEnd }; }
    pointers[ptr] = info;
    return v;
  }

  function parseObject(parentPtr: string, depth: number): Record<string, unknown> {
    if (depth > JSON_MAX_DEPTH) throw new Error(`Nesting deeper than ${JSON_MAX_DEPTH} levels — edit in Source view`);
    i++;
    const obj: Record<string, unknown> = {};
    ws();
    if (text[i] === "}") { i++; return obj; }
    for (;;) {
      ws();
      if (text[i] !== '"') throw new Error(`Expected key at position ${i}`);
      const kStart = i;
      const key = parseString();
      const kEnd = i;
      if (Object.prototype.hasOwnProperty.call(obj, key)) {
        dups.push({ key, ptr: ptrOf(parentPtr, key), pos: kStart });
      }
      ws();
      if (text[i] !== ":") throw new Error(`Expected ':' at position ${i}`);
      i++;
      obj[key] = parseValue(ptrOf(parentPtr, key), { key: kStart, keyEnd: kEnd }, depth + 1);
      ws();
      if (text[i] === ",") { i++; continue; }
      if (text[i] === "}") { i++; return obj; }
      throw new Error(`Expected ',' or '}' at position ${i}`);
    }
  }

  function parseArray(parentPtr: string, depth: number): unknown[] {
    if (depth > JSON_MAX_DEPTH) throw new Error(`Nesting deeper than ${JSON_MAX_DEPTH} levels — edit in Source view`);
    i++;
    const arr: unknown[] = [];
    ws();
    if (text[i] === "]") { i++; return arr; }
    for (;;) {
      arr.push(parseValue(ptrOf(parentPtr, arr.length), undefined, depth + 1));
      ws();
      if (text[i] === ",") { i++; continue; }
      if (text[i] === "]") { i++; return arr; }
      throw new Error(`Expected ',' or ']' at position ${i}`);
    }
  }

  const data = parseValue("", undefined, 0);
  ws();
  if (i !== n) throw new Error(`Unexpected trailing content at position ${i}`);
  return { data, pointers, dups };
}

function detectIndentUnit(text: string): string {
  const m = /^[ \t]+(?=\S)/m.exec(text);
  return m ? m[0] : "  ";
}

function lineIndentAt(text: string, pos: number): string {
  const ls = text.lastIndexOf("\n", Math.max(0, pos - 1)) + 1;
  const m = /^[ \t]*/.exec(text.slice(ls));
  return m ? m[0] : "";
}

function indentOfFirstMember(text: string, openPos: number): string {
  let j = openPos + 1;
  while (j < text.length && /\s/.test(text[j])) j++;
  return lineIndentAt(text, j);
}

function jsonDeleteSpan(text: string, start: number, end: number): string {
  let s = start;
  let i2 = s - 1;
  while (i2 >= 0 && " \t\r\n".includes(text[i2])) i2--;
  if (i2 >= 0 && text[i2] === ",") { s = i2; }
  else {
    let j = end;
    while (j < text.length && " \t\r\n".includes(text[j])) j++;
    if (j < text.length && text[j] === ",") end = j + 1;
  }
  let out = text.slice(0, s) + text.slice(end);
  const ls = out.lastIndexOf("\n", Math.max(0, s - 1)) + 1;
  let le = out.indexOf("\n", ls);
  if (le === -1) le = out.length;
  if (ls < le && out.slice(ls, le).trim() === "") {
    out = out.slice(0, ls) + (le < out.length ? out.slice(le + 1) : "");
  }
  return out;
}

function jsonInsertMember(text: string, parent: JsonPtrInfo, member: string): string {
  const closePos = parent.valueEnd.pos - 1;
  const openPos = parent.value.pos;
  const inner = text.slice(openPos + 1, closePos);
  if (!inner.trim()) {
    const pretty = inner.includes("\n");
    const closeIndent = lineIndentAt(text, closePos);
    const unit = detectIndentUnit(text);
    const rep = pretty ? `\n${closeIndent}${unit}${member}\n${closeIndent}` : member;
    return text.slice(0, openPos + 1) + rep + text.slice(closePos);
  }
  let last = closePos - 1;
  while (last > openPos && /\s/.test(text[last])) last--;
  const insertAt = last + 1;
  const pretty = inner.includes("\n");
  const childIndent = indentOfFirstMember(text, openPos);
  const ins = pretty ? `,\n${childIndent}${member}` : `,${member}`;
  return text.slice(0, insertAt) + ins + text.slice(insertAt);
}

function jsonSerializeInput(s: string): string | null {
  const txt = s.trim();
  if (!txt) return null;
  if (txt === "true" || txt === "false" || txt === "null") return txt;
  if (/^-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?$/.test(txt)) return txt;
  try {
    const v = JSON.parse(txt);
    if (typeof v === "string") return JSON.stringify(v);
    if (typeof v === "number") return String(v);
    return null;
  } catch { return JSON.stringify(s); }
}

function jsonApplyText(doc: Doc, newText: string, rerender: boolean) {
  setText(doc, newText);
  markDirty(doc);
  try {
    const m = parseJsonMap(newText);
    doc.jsonMap = { data: m.data, pointers: m.pointers, text: newText, dups: m.dups };
  } catch { doc.jsonMap = null; }
  if (rerender) renderJsonTree(doc);
}

function renderJsonTree(doc: Doc) {
  const body = doc.treeEl.querySelector(".tree-body") as HTMLDivElement;
  const err = doc.treeEl.querySelector(".tree-err") as HTMLDivElement;
  const dupBar = doc.treeEl.querySelector(".tree-dup") as HTMLDivElement;
  const scroll = body.scrollTop;
  body.innerHTML = "";
  dupBar.classList.add("hidden");
  const text = getText(doc);
  let map: { data: unknown; pointers: Record<string, JsonPtrInfo>; dups: JsonDup[] };
  try {
    map = parseJsonMap(text);
    doc.jsonMap = { data: map.data, pointers: map.pointers, text, dups: map.dups };
  } catch (e) {
    doc.jsonMap = null;
    err.textContent = `${t("Invalid JSON")} — ${String(e)}`;
    err.classList.remove("hidden");
    return;
  }
  err.classList.add("hidden");
  if (!doc.jsonOpen) doc.jsonOpen = new Map();

  if (map.dups.length) {
    dupBar.classList.remove("hidden");
    dupBar.innerHTML = "";
    dupBar.append(document.createTextNode(t("Duplicate keys — later values win:") + " "));
    for (const d of map.dups) {
      const span = document.createElement("span");
      span.className = "dup-key";
      span.textContent = d.key;
      span.title = d.ptr;
      span.addEventListener("click", () => {
        setViewMode(doc, "source");
        doc.editor.focus();
        doc.editor.dispatch({ selection: { anchor: d.pos }, effects: EditorView.scrollIntoView(d.pos) });
      });
      dupBar.appendChild(span);
    }
  }

  body.appendChild(jsonNode(doc, doc.jsonMap.data, "root", "", 0));
  body.scrollTop = scroll;
}

function jsonNode(doc: Doc, value: unknown, key: string, ptr: string, depth: number): HTMLElement {
  const map = doc.jsonMap!;
  const node = document.createElement("div");
  node.className = "jt-node";
  const row = document.createElement("div");
  row.className = "jt-row";
  const info = map.pointers[ptr];
  const parentIsObject = !!info?.key;

  if (value !== null && typeof value === "object") {
    const isArray = Array.isArray(value);
    const entries: [string, unknown, string][] = isArray
      ? (value as unknown[]).map((v, idx) => [String(idx), v, ptrOf(ptr, idx)] as [string, unknown, string])
      : Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, v, ptrOf(ptr, k)] as [string, unknown, string]);

    if (!doc.jsonOpen!.has(ptr)) doc.jsonOpen!.set(ptr, depth < 2);
    if (doc.jsonOpen!.get(ptr)) node.classList.add("open");

    const caret = document.createElement("span");
    caret.className = "jt-caret";
    const k = document.createElement("span");
    k.className = "jt-key";
    k.textContent = key;
    if (parentIsObject) {
      k.classList.add("editable");
      k.title = t("Double-click to rename");
      k.addEventListener("dblclick", e => { e.stopPropagation(); jsonStartKeyRename(doc, ptr, key, k); });
    }
    const meta = document.createElement("span");
    meta.className = "jt-meta";
    meta.textContent = isArray ? `array[${entries.length}]` : `{${entries.length}}`;
    row.append(caret, k, meta);
    row.addEventListener("click", e => {
      if ((e.target as HTMLElement).closest(".jt-edit")) return;
      const nowOpen = !node.classList.contains("open");
      node.classList.toggle("open");
      doc.jsonOpen!.set(ptr, nowOpen);
    });
    row.addEventListener("contextmenu", e => {
      e.preventDefault();
      e.stopPropagation();
      showJsonCtx(doc, e.clientX, e.clientY, ptr);
    });

    const kids = document.createElement("div");
    kids.className = "jt-kids";
    for (const [k2, v, cptr] of entries) kids.appendChild(jsonNode(doc, v, k2, cptr, depth + 1));
    node.append(row, kids);
  } else {
    const raw = info ? map.text.slice(info.value.pos, info.valueEnd.pos) : String(value);
    const caret = document.createElement("span");
    caret.className = "jt-caret leaf";
    const k = document.createElement("span");
    k.className = "jt-key";
    k.textContent = key;
    if (parentIsObject) {
      k.classList.add("editable");
      k.title = t("Double-click to rename");
      k.addEventListener("dblclick", e => { e.stopPropagation(); jsonStartKeyRename(doc, ptr, key, k); });
    }
    const v = document.createElement("span");
    v.className = "jt-val " + (value === null ? "null" : typeof value);
    v.textContent = raw;
    if (typeof value === "boolean") {
      v.classList.add("toggleable");
      v.title = t("Click to toggle");
      v.addEventListener("click", e => { e.stopPropagation(); jsonToggle(doc, ptr, v); });
    } else {
      v.title = t("Click to edit");
      v.addEventListener("click", e => { e.stopPropagation(); jsonEditValue(doc, ptr, v); });
    }
    row.append(caret, k, v);
    row.addEventListener("contextmenu", e => {
      e.preventDefault();
      e.stopPropagation();
      showJsonCtx(doc, e.clientX, e.clientY, ptr, v);
    });
    node.appendChild(row);
  }
  return node;
}

function jsonToggle(doc: Doc, ptr: string, span: HTMLElement) {
  const map = doc.jsonMap;
  const info = map?.pointers[ptr];
  if (!map || !info) return;
  const raw = map.text.slice(info.value.pos, info.valueEnd.pos);
  const next = raw.trim() === "true" ? "false" : "true";
  const newText = map.text.slice(0, info.value.pos) + next + map.text.slice(info.valueEnd.pos);
  jsonApplyText(doc, newText, false);
  span.textContent = next;
}

function jsonEditValue(doc: Doc, ptr: string, span: HTMLElement) {
  const map = doc.jsonMap;
  const info = map?.pointers[ptr];
  if (!map || !info) return;
  const raw = map.text.slice(info.value.pos, info.valueEnd.pos);
  const inp = document.createElement("input");
  inp.className = "jt-edit";
  inp.value = raw;
  inp.spellcheck = false;
  span.textContent = "";
  span.appendChild(inp);
  inp.focus();
  const selEnd = raw.length > 1 && raw.startsWith('"') ? raw.length - 1 : raw.length;
  inp.setSelectionRange(0, selEnd);
  let done = false;
  const finish = (commit: boolean) => {
    if (done) return;
    done = true;
    if (!commit) { renderJsonTree(doc); return; }
    const serialized = jsonSerializeInput(inp.value);
    if (serialized == null) { renderJsonTree(doc); return; }
    const m = doc.jsonMap;
    const inf = m?.pointers[ptr];
    if (!m || !inf) { renderJsonTree(doc); return; }
    const newText = m.text.slice(0, inf.value.pos) + serialized + m.text.slice(inf.valueEnd.pos);
    jsonApplyText(doc, newText, false);
    span.textContent = serialized;
  };
  inp.addEventListener("keydown", e => {
    e.stopPropagation();
    if (e.key === "Enter") { e.preventDefault(); finish(true); }
    else if (e.key === "Escape") { e.preventDefault(); finish(false); }
  });
  inp.addEventListener("blur", () => finish(true));
}

function jsonStartKeyRename(doc: Doc, ptr: string, oldKey: string, span: HTMLElement) {
  const map = doc.jsonMap;
  const info = map?.pointers[ptr];
  if (!map || !info || info.key == null) return;
  const inp = document.createElement("input");
  inp.className = "jt-edit";
  inp.value = oldKey;
  inp.spellcheck = false;
  span.textContent = "";
  span.appendChild(inp);
  inp.focus();
  inp.select();
  let done = false;
  const finish = (commit: boolean) => {
    if (done) return;
    done = true;
    const nk = inp.value.trim();
    if (commit && nk && nk !== oldKey) {
      const m = doc.jsonMap;
      const inf = m?.pointers[ptr];
      if (m && inf && inf.key != null) {
        const slash = ptr.lastIndexOf("/");
        const parentPtr = ptr.slice(0, slash);
        const newPtr = ptrOf(parentPtr, nk);
        const remapped = new Map<string, boolean>();
        for (const [k, v] of doc.jsonOpen!) {
          if (k === ptr) remapped.set(newPtr, v);
          else if (k.startsWith(ptr + "/")) remapped.set(newPtr + k.slice(ptr.length), v);
          else remapped.set(k, v);
        }
        doc.jsonOpen = remapped;
        const newText = m.text.slice(0, inf.key.pos) + JSON.stringify(nk) + m.text.slice(inf.keyEnd!.pos);
        jsonApplyText(doc, newText, true);
        return;
      }
    }
    renderJsonTree(doc);
  };
  inp.addEventListener("keydown", e => {
    e.stopPropagation();
    if (e.key === "Enter") { e.preventDefault(); finish(true); }
    else if (e.key === "Escape") { e.preventDefault(); finish(false); }
  });
  inp.addEventListener("blur", () => finish(true));
}

function jsonDelete(doc: Doc, ptr: string) {
  const map = doc.jsonMap;
  const info = map?.pointers[ptr];
  if (!map || !info) return;
  const start = info.key?.pos ?? info.value.pos;
  const end = info.valueEnd.pos;
  const newText = jsonDeleteSpan(map.text, start, end);
  jsonApplyText(doc, newText, true);
}

function jsonAddAt(doc: Doc, parentPtr: string, member: string) {
  const map = doc.jsonMap;
  const info = map?.pointers[parentPtr];
  if (!map || !info) return;
  const newText = jsonInsertMember(map.text, info, member);
  doc.jsonOpen!.set(parentPtr, true);
  jsonApplyText(doc, newText, true);
}

function jsonAddMember(doc: Doc, parentPtr: string, defaultValue: string) {
  const map = doc.jsonMap;
  if (!map) return;
  const parent = jsonGetPtr(map.data, parentPtr);
  if (parent === null || typeof parent !== "object") return;
  let member = defaultValue;
  if (!Array.isArray(parent)) {
    const obj = parent as Record<string, unknown>;
    let key = "key";
    let i = 1;
    while (key in obj) key = `key${++i}`;
    member = `${JSON.stringify(key)}: ${defaultValue}`;
  }
  jsonAddAt(doc, parentPtr, member);
}

function showJsonCtx(doc: Doc, x: number, y: number, ptr: string, valSpan?: HTMLElement) {
  const map = doc.jsonMap;
  if (!map) return;
  const value = jsonGetPtr(map.data, ptr);
  const isObj = value !== null && typeof value === "object";
  const items: CtxItem[] = [];
  if (isObj) {
    const verb = Array.isArray(value) ? t("Append") : t("Add");
    const defaults: [string, string][] = [
      [t("string"), `""`], [t("number"), "0"], [t("boolean"), "false"],
      [t("null"), "null"], [t("object"), "{}"], [t("array"), "[]"],
    ];
    for (const [name, dv] of defaults) {
      items.push({ label: `${verb} ${name}`, action: () => jsonAddMember(doc, ptr, dv) });
    }
    items.push({ sep: true });
  } else if (valSpan) {
    items.push({ label: t("Edit value"), action: () => jsonEditValue(doc, ptr, valSpan) });
    if (typeof value === "boolean") items.push({ label: t("Toggle"), action: () => jsonToggle(doc, ptr, valSpan) });
    items.push({ sep: true });
  }
  if (ptr !== "") items.push({ label: t("Delete"), action: () => jsonDelete(doc, ptr) });
  if (!items.length) return;
  showCtx(x, y, items);
}

/* ---------- CSV grid view (typed, sortable, filterable) ---------- */

function csvDetectDelim(text: string): string {
  const nl = text.indexOf("\n");
  const line = nl === -1 ? text : text.slice(0, nl);
  const counts: Record<string, number> = { ",": 0, ";": 0, "\t": 0 };
  for (const ch of line) if (ch in counts) counts[ch]++;
  let best = ",", n = 0;
  for (const [d, c] of Object.entries(counts)) if (c > n) { n = c; best = d; }
  return n > 0 ? best : ",";
}

function parseCsv(text: string, delim: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQ = false;
  let i = 0;
  const n = text.length;
  while (i < n) {
    const c = text[i];
    if (inQ) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i += 2; }
        else { inQ = false; i++; }
      } else { field += c; i++; }
    } else if (c === '"') { inQ = true; i++; }
    else if (c === delim) { row.push(field); field = ""; i++; }
    else if (c === "\n" || c === "\r") {
      row.push(field); field = "";
      rows.push(row); row = [];
      if (c === "\r" && text[i + 1] === "\n") i += 2; else i++;
    } else { field += c; i++; }
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  return rows;
}

function csvEscape(f: string, delim: string): string {
  if (f.includes('"') || f.includes("\n") || f.includes("\r") || f.includes(delim)) {
    return `"${f.replace(/"/g, '""')}"`;
  }
  return f;
}

function serializeCsv(rows: string[][], delim: string, eol: string): string {
  const nl = eol === "CRLF" ? "\r\n" : "\n";
  return rows.map(r => r.map(f => csvEscape(f, delim)).join(delim)).join(nl) + (rows.length ? nl : "");
}

const csvWidth = (rows: string[][]) => rows.reduce((m, r) => Math.max(m, r.length), 1);

function inferColType(values: string[]): ColType {
  let saw = false, num = true, bool = true, date = true;
  for (const raw of values) {
    const v = raw.trim();
    if (!v) continue;
    saw = true;
    if (num && !/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(v)) num = false;
    if (bool && !/^(true|false)$/i.test(v)) bool = false;
    if (date && !/^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?)?(Z|[+-]\d{2}:?\d{2})?$/.test(v)) date = false;
    if (!num && !bool && !date) break;
  }
  if (!saw) return "string";
  if (num) return "number";
  if (bool) return "boolean";
  if (date) return "date";
  return "string";
}

function inferCsvTypes(rows: string[][]): ColType[] {
  const colCount = csvWidth(rows);
  const types: ColType[] = [];
  for (let c = 0; c < colCount; c++) {
    types.push(inferColType(rows.slice(1).map(r => r[c] ?? "")));
  }
  return types;
}

function parseCsvInto(doc: Doc): boolean {
  const text = getText(doc);
  const delim = csvDetectDelim(text);
  const rows = parseCsv(text, delim);
  doc.csv = {
    delim,
    rows,
    rowIds: rows.map((_, idx) => idx),
    nextRowId: rows.length,
    types: inferCsvTypes(rows),
    sort: null,
    filters: new Array(csvWidth(rows)).fill(""),
  };
  return rows.length > 0;
}

function csvRowVisible(st: CsvState, r: number): boolean {
  return st.filters.every((f, c) => !f || (st.rows[r][c] ?? "").toLowerCase().includes(f.toLowerCase()));
}

function applyCsvFilter(doc: Doc) {
  const st = doc.csv!;
  const table = doc.gridEl.querySelector(".csv-table") as HTMLTableElement | null;
  if (!table) return;
  let shown = 0;
  table.querySelectorAll<HTMLTableRowElement>("tr").forEach(tr => {
    if (tr.classList.contains("csv-filter-row")) return;
    const r = tr.dataset.r != null ? parseInt(tr.dataset.r, 10) : -1;
    if (r === -1) return; // header
    const vis = csvRowVisible(st, r);
    tr.style.display = vis ? "" : "none";
    if (vis) shown++;
  });
  const info = doc.gridEl.querySelector(".grid-info") as HTMLSpanElement | null;
  if (info && st.filters.some(f => f)) {
    info.textContent = `${shown} / ${st.rows.length - 1} ${t("rows shown")} · 🔍`;
  }
}

function renderCsvDom(doc: Doc) {
  const st = doc.csv!;
  const body = doc.gridEl.querySelector(".grid-body") as HTMLDivElement;
  const info = doc.gridEl.querySelector(".grid-info") as HTMLSpanElement;
  body.innerHTML = "";
  const table = document.createElement("table");
  table.className = "csv-table";
  st.rows.forEach((r, ri) => {
    const tr = document.createElement("tr");
    tr.dataset.r = String(ri);
    r.forEach((cell, ci) => {
      const type = st.types[ci] ?? "string";
      if (ri === 0) {
        const th = document.createElement("th");
        th.classList.add("hdr", "ct-" + type);
        th.colSpan = 1;
        const label = document.createElement("span");
        label.className = "th-label";
        label.textContent = cell;
        const badge = document.createElement("span");
        badge.className = "th-badge";
        badge.textContent = type === "number" ? "123" : type === "boolean" ? "T/F" : type === "date" ? "date" : "text";
        th.append(label, badge);
        if (st.sort && st.sort.col === ci) {
          const arrow = document.createElement("span");
          arrow.className = "th-sort";
          arrow.textContent = st.sort.dir === 1 ? "▲" : "▼";
          th.appendChild(arrow);
        }
        th.title = t("Click to sort · third click restores original order");
        th.addEventListener("click", () => sortCsv(doc, ci));
        tr.appendChild(th);
      } else {
        const td = document.createElement("td");
        td.classList.add("ct-" + type);
        td.textContent = cell;
        td.contentEditable = "true";
        td.spellcheck = false;
        td.addEventListener("focus", () => { csvActive = { doc, r: ri, c: ci }; });
        td.addEventListener("input", () => gridCellEdited(doc, ri, ci, td.textContent ?? ""));
        td.addEventListener("contextmenu", e => {
          e.preventDefault();
          csvActive = { doc, r: ri, c: ci };
          showCsvCtx(e.clientX, e.clientY, doc);
        });
        tr.appendChild(td);
      }
    });
    table.appendChild(tr);
  });
  /* filter row */
  const fr = document.createElement("tr");
  fr.className = "csv-filter-row";
  const colCount = csvWidth(st.rows);
  for (let ci = 0; ci < colCount; ci++) {
    const td = document.createElement("td");
    td.className = "cf-cell";
    const inp = document.createElement("input");
    inp.className = "cf-input";
    inp.placeholder = t("Filter");
    inp.value = st.filters[ci] ?? "";
    inp.addEventListener("input", () => {
      st.filters[ci] = inp.value;
      applyCsvFilter(doc);
    });
    td.appendChild(inp);
    fr.appendChild(td);
  }
  table.appendChild(fr);
  body.appendChild(table);
  const d = st.delim === "\t" ? t("Tab") : st.delim === ";" ? t("semicolon") : t("comma");
  info.textContent = `${st.rows.length} ${t("rows")} × ${st.rows[0]?.length ?? 0} ${t("cols")} · ${d}`;
  applyCsvFilter(doc);
}

function renderCsvGrid(doc: Doc) {
  const body = doc.gridEl.querySelector(".grid-body") as HTMLDivElement;
  const info = doc.gridEl.querySelector(".grid-info") as HTMLSpanElement;
  const has = parseCsvInto(doc);
  body.innerHTML = "";
  if (!has) {
    body.innerHTML = `<div class="grid-empty">${t("Empty document")}</div>`;
    info.textContent = "";
    return;
  }
  renderCsvDom(doc);
}

function csvApply(doc: Doc, rows: string[][], rowIds?: number[]) {
  const st = doc.csv!;
  st.rows = rows;
  st.rowIds = rowIds ?? rows.map((_, idx) => idx);
  st.types = inferCsvTypes(rows);
  const newText = serializeCsv(rows, st.delim, doc.eol);
  setText(doc, newText);
  markDirty(doc);
  renderCsvDom(doc);
}

function gridCellEdited(doc: Doc, r: number, c: number, val: string) {
  if (!doc.csv) return;
  doc.csv.rows[r][c] = val;
  clearTimeout(doc.gridTimer);
  doc.gridTimer = setTimeout(() => {
    if (!doc.csv) return;
    const newText = serializeCsv(doc.csv.rows, doc.csv.delim, doc.eol);
    if (newText !== getText(doc)) { setText(doc, newText); markDirty(doc); }
  }, 400);
}

function csvInsertRow(doc: Doc, at: number) {
  const st = doc.csv!;
  const rows = st.rows.map(r => [...r]);
  const w = csvWidth(rows);
  rows.splice(at, 0, new Array(w).fill(""));
  const ids = [...st.rowIds];
  ids.splice(at, 0, st.nextRowId++);
  csvApply(doc, rows, ids);
}

function csvDeleteRow(doc: Doc, at: number) {
  const st = doc.csv!;
  if (st.rows.length <= 1) return;
  const rows = st.rows.map(r => [...r]);
  rows.splice(at, 1);
  const ids = [...st.rowIds];
  ids.splice(at, 1);
  csvApply(doc, rows, ids);
}

function csvInsertCol(doc: Doc, at: number) {
  const st = doc.csv!;
  const rows = st.rows.map(r => {
    const nr = [...r];
    while (nr.length < at) nr.push("");
    nr.splice(at, 0, "");
    return nr;
  });
  csvApply(doc, rows, [...st.rowIds]);
}

function csvDeleteCol(doc: Doc, at: number) {
  const st = doc.csv!;
  const rows = st.rows.map(r => {
    const nr = [...r];
    if (nr.length > 1) nr.splice(at, 1);
    return nr;
  });
  csvApply(doc, rows, [...st.rowIds]);
}

function sortCsv(doc: Doc, col: number) {
  const st = doc.csv;
  if (!st || st.rows.length < 2) return;
  if (st.sort && st.sort.col === col && st.sort.dir === -1) {
    const order = st.rows.map((_, idx) => idx).sort((a, b) => st.rowIds[a] - st.rowIds[b]);
    st.sort = null;
    csvApply(doc, order.map(i => st.rows[i]), order.map(i => st.rowIds[i]));
    return;
  }
  const dir = st.sort && st.sort.col === col ? -1 : 1;
  const type = st.types[col] ?? "string";
  const order = st.rows.map((_, idx) => idx);
  order.sort((a, b) => {
    if (a === 0 || b === 0) return a - b;
    const av = (st.rows[a][col] ?? "").trim();
    const bv = (st.rows[b][col] ?? "").trim();
    if (!av && !bv) return a - b;
    if (!av) return 1;
    if (!bv) return -1;
    let cmp: number;
    if (type === "number") cmp = Number(av) - Number(bv);
    else if (type === "boolean") cmp = (av.toLowerCase() === "true" ? 1 : 0) - (bv.toLowerCase() === "true" ? 1 : 0);
    else cmp = av.localeCompare(bv, undefined, { numeric: true, sensitivity: "base" });
    if (cmp === 0) return a - b;
    return cmp * dir;
  });
  st.sort = { col, dir };
  csvApply(doc, order.map(i => st.rows[i]), order.map(i => st.rowIds[i]));
}

function showCsvCtx(x: number, y: number, doc: Doc) {
  if (!csvActive || csvActive.doc !== doc) return;
  const { r, c } = csvActive;
  showCtx(x, y, [
    { label: t("Insert row above"), action: () => csvInsertRow(doc, r) },
    { label: t("Insert row below"), action: () => csvInsertRow(doc, r + 1) },
    { label: t("Delete row"), action: () => csvDeleteRow(doc, r) },
    { sep: true },
    { label: t("Insert column left"), action: () => csvInsertCol(doc, c) },
    { label: t("Insert column right"), action: () => csvInsertCol(doc, c + 1) },
    { label: t("Delete column"), action: () => csvDeleteCol(doc, c) },
  ]);
}

/* ---------- diff (linear-space Myers + token intra-line) ---------- */

function openDiffWith(leftId: number, rightId?: number) {
  if (docs.length < 2) {
    invoke("show_info", { title: t("HexPad — compare"), message: t("Open at least one more tab to compare.") }).catch(console.error);
    return;
  }
  openDiffStudio(
    docs.map(d => ({ id: d.id, name: d.name, path: d.path, dirty: d.dirty, text: getText(d) })),
    leftId,
    (docId, newText) => {
      const target = byId(docId);
      if (!target) return;
      setText(target, newText);
      markDirty(target);
      scheduleStatus();
    },
    rightId,
  );
}

function openDiff() {
  const cur = activeDoc();
  if (!cur) return;
  openDiffWith(cur.id);
}
/* ---------- snippets ---------- */

async function loadSnippets() {
  try {
    const raw = await invoke<string | null>("snippets_load");
    if (raw) snippets = JSON.parse(raw);
  } catch { /* none */ }
}

function saveSnippets() {
  invoke("snippets_save", { json: JSON.stringify(snippets) }).catch(console.error);
}

let snippetsMgr: { open(): void } | null = null;

function openSnippets() {
  if (!snippetsMgr) {
    snippetsMgr = initSnippetsManager({
      getSnippets: () => snippets,
      setSnippets: next => { snippets = next; saveSnippets(); },
      onInsert: content => insertSnippet(content),
      onClose: closeModals,
    });
  }
  snippetsMgr!.open();
}
function insertSnippet(content: string) {
  const d = activeDoc();
  if (!d) return;
  if (d.viewMode !== "source") setViewMode(d, "source");
  d.editor.focus();
  pendingStops = null;
  applyingSnippet = true;
  try {
    d.editor.dispatch(d.editor.state.replaceSelection(content));
    markDirty(d); scheduleStatus();
  } finally {
    applyingSnippet = false;
  }
}

/* ---------- view mode switching (with scroll sync) ---------- */

function setViewMode(doc: Doc, mode: ViewMode) {
  if (!viewModesFor(doc.format).includes(mode) || mode === doc.viewMode) return;
  syncIfRich(doc);
  // capture viewport fraction of the view we are leaving
  let frac = 0;
  if (doc.viewMode === "source") {
    const sc = doc.editor.dom.querySelector(".cm-scroller") as HTMLElement | null;
    if (sc) frac = sc.scrollTop / Math.max(1, sc.scrollHeight - sc.clientHeight);
  } else if (doc.viewMode === "rich") {
    frac = doc.richEl.scrollTop / Math.max(1, doc.richEl.scrollHeight - doc.richEl.clientHeight);
  }
  doc.viewMode = mode;
  doc.formatBar.classList.add("hidden");
  doc.editor.dom.parentElement!.classList.add("hidden");
  doc.richEl.classList.add("hidden");
  doc.treeEl.classList.add("hidden");
  doc.gridEl.classList.add("hidden");
  if (mode === "rich") {
    doc.richEl.innerHTML = renderRich(doc);
    doc.richEl.contentEditable = doc.format === "markdown" ? "true" : "false";
    doc.richTouched = false;
    hydrateRichDom(doc);
    buildFormatBar(doc);
    doc.formatBar.classList.remove("hidden");
    doc.richEl.dir = doc.textDir;
    doc.richEl.style.direction = doc.textDir;
    doc.richEl.style.unicodeBidi = doc.textDir === "rtl" ? "bidi-override" : "normal";
    doc.richEl.style.textAlign = doc.textDir === "rtl" ? "right" : "";
    doc.richEl.classList.toggle("hexpad-rtl", doc.textDir === "rtl");
    doc.richEl.classList.remove("hidden");
    doc.richEl.scrollTop = frac * Math.max(1, doc.richEl.scrollHeight - doc.richEl.clientHeight);
    if (doc.format === "markdown") doc.richEl.focus();
  } else if (mode === "tree") {
    renderJsonTree(doc);
    doc.treeEl.classList.remove("hidden");
  } else if (mode === "grid") {
    renderCsvGrid(doc);
    doc.gridEl.classList.remove("hidden");
  } else {
    doc.editor.dom.parentElement!.classList.remove("hidden");
    const lines = doc.editor.state.doc.lines;
    const lnNo = clamp(Math.round(frac * (lines - 1)) + 1, 1, lines);
    const pos = doc.editor.state.doc.line(lnNo).from;
    doc.editor.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos) });
    doc.editor.focus();
  }
  updateStatus();
  updateToolbar();
}

function toggleView() {
  const d = activeDoc();
  if (!d) return;
  const modes = viewModesFor(d.format);
  if (modes.length < 2) return;
  setViewMode(d, d.viewMode === "source" ? modes[1] : "source");
}

function toggleWrap() {
  const d = activeDoc();
  if (!d) return;
  d.wordWrap = !d.wordWrap;
  d.editor.dispatch({ effects: d.compWrap.reconfigure(d.wordWrap ? EditorView.lineWrapping : []) });
  updateToolbar();
}

function setDocTextDir(doc: Doc, dir: "ltr" | "rtl") {
  doc.textDir = dir;
  doc.editor.dispatch({
    effects: doc.compDir.reconfigure([
      EditorView.editorAttributes.of({ dir }),
      EditorView.contentAttributes.of({ dir }),
      EditorView.contentAttributes.of({ style: dir === "rtl" ? "unicode-bidi: bidi-override" : "unicode-bidi: normal" }),
    ]),
  });
  doc.editor.dom.setAttribute("dir", dir);
  doc.editor.dom.classList.toggle("hexpad-rtl", dir === "rtl");
  if (doc.richEl) {
    doc.richEl.dir = dir;
    doc.richEl.style.direction = dir;
    doc.richEl.style.unicodeBidi = dir === "rtl" ? "bidi-override" : "normal";
    doc.richEl.style.textAlign = dir === "rtl" ? "right" : "";
    doc.richEl.classList.toggle("hexpad-rtl", dir === "rtl");
  }
}

function openEditorContextMenu(doc: Doc, clientX: number, clientY: number) {
  closeMenus();
  const entries: MenuEntry[] = [
    { id: "ctx.undo", label: t("Undo"), accel: "Ctrl+Z", action: doUndo },
    { id: "ctx.redo", label: t("Redo"), accel: "Ctrl+Y", action: doRedo },
    { sep: true },
    { id: "ctx.cut", label: t("Cut"), accel: "Ctrl+X", action: doCut },
    { id: "ctx.copy", label: t("Copy"), accel: "Ctrl+C", action: doCopy },
    { id: "ctx.paste", label: t("Paste"), accel: "Ctrl+V", action: doPaste },
    { id: "ctx.selectAll", label: t("Select All"), accel: "Ctrl+A", action: doSelectAll },
    { sep: true },
    {
      label: t("Writing Direction"),
      children: [
        {
          id: "ctx.dir.ltr",
          label: t("Left-to-Right (LTR)"),
          checked: () => doc.textDir !== "rtl",
          action: () => setDocTextDir(doc, "ltr"),
        },
        {
          id: "ctx.dir.rtl",
          label: t("Right-to-Left (RTL)"),
          checked: () => doc.textDir === "rtl",
          action: () => setDocTextDir(doc, "rtl"),
        },
      ],
    },
    { sep: true },
    {
      id: "ctx.minimap",
      label: t("Minimap"),
      accel: accelOf("view.minimap") ?? undefined,
      checked: () => settings.minimap,
      action: () => { settings.minimap = !settings.minimap; applySettingsLive(); persistSettings(); },
    },
  ];
  const dd = buildDropdownEl(entries);
  dd.style.position = "fixed";
  dd.style.zIndex = "10000";
  document.body.appendChild(dd);
  const rect = dd.getBoundingClientRect();
  const x = Math.min(clientX, Math.max(8, window.innerWidth - rect.width - 8));
  const y = Math.min(clientY, Math.max(8, window.innerHeight - rect.height - 8));
  dd.style.left = `${Math.max(8, x)}px`;
  dd.style.top = `${Math.max(8, y)}px`;
  openDropdown = dd;
  openDropdownWrap = null;
}

/* ---------- document lifecycle ---------- */


function nextUntitledName(): string {
  const used = new Set<number>();
  for (const d of docs) {
    const m = /^Untitled-(\d+)$/.exec(d.name);
    if (m) used.add(Number(m[1]));
  }
  let n = 1;
  while (used.has(n)) n++;
  return `Untitled-${n}`;
}

function refreshSplitSync() {
  const leftDoc = groups.length >= 1 ? byId(activeInGroup.get(groups[0]) ?? -1) ?? null : null;
  const rightDoc = groups.length >= 2 ? byId(activeInGroup.get(groups[1]) ?? -1) ?? null : null;
  const allViews = docs.map(d => d.editor).filter(Boolean);
  syncSplitEditors(leftDoc?.editor ?? null, rightDoc?.editor ?? null, allViews);
}

function mergeAllGroups() {
  if (groups.length < 2) return;
  const target = groups[0];
  const tList = docsByGroup.get(target)!;
  for (const g of groups.slice(1)) {
    const ids = [...(docsByGroup.get(g) ?? [])];
    for (const id of ids) {
      if (!tList.includes(id)) tList.push(id);
    }
    removeGroup(g);
  }
  focusedGroup = target;
  setSplitSyncScroll(false);
  setSplitLiveDiff(false);
  renderLayout(); renderTabs(); updateStatus(); updateToolbar(); saveSessionSoon();
}

function toggleSplitEditor() {
  if (groups.length >= 2) {
    mergeAllGroups();
    return;
  }
  const curGroup = groups[0] ?? addGroup();
  const curIds = docsByGroup.get(curGroup) ?? [];
  const activeId = activeInGroup.get(curGroup);
  if (curIds.length >= 2 && activeId != null) {
    moveTabToGroup(activeId, "new");
  } else {
    const ng = addGroup();
    const d = createDoc(undefined, { group: ng });
    focusedGroup = ng;
    activate(d.id);
    renderLayout(); renderTabs(); updateStatus(); updateToolbar(); saveSessionSoon();
  }
}

function runActiveLineTool(op: LineToolOp) {
  const d = activeDoc();
  if (!d) return;
  const n = runLineTool(d.editor, op);
  d.editor.focus();
  if (n > 0) showV200Toast(t("Applied"));
}

function createDoc(p?: FilePayload, opts?: { id?: number; group?: number; scratchName?: string }): Doc {
  const id = opts?.id ?? nextId;
  nextId = Math.max(nextId, id + 1);
  let group = opts?.group ?? focusedGroup;
  if (!groups.includes(group)) group = groups[0] ?? addGroup();

  const doc: Doc = {
    id,
    name: p?.name ?? opts?.scratchName ?? nextUntitledName(),
    path: p?.path ?? null,
    encoding: p?.encoding ?? "utf-8",
    eol: p?.eol ?? "CRLF",
    size: p?.size ?? 0,
    byteLen: p?.size ?? 0,
    format: p ? byExt(p.name) : "text",
    dirty: false,
    savedContent: p?.text ?? "",
    viewMode: "source",
    showHex: false,
    hexSide: "right",
    hex: {
      total: p?.hexTotal ?? 0, pages: new Map(), rowH: 20,
      sel: null, selStart: null, selEnd: null,
      undoStack: [], redoStack: [],
      searchHits: [], searchHitIdx: -1, searchLen: 0,
      syncGuard: false, lastEditInHex: false,
      edits: 0, editMode: null, pendingNibble: null, modifiedOffsets: new Set<number>(), vscroll: 0, renderPending: false,
    },
    zoom: settings.defaultZoom,
    wordWrap: settings.wordWrap,
    jsonMap: null,
    jsonOpen: new Map<string, boolean>(),
    compWrap: null!, compTab: null!, compFont: null!, compLang: null!, compTheme: null!, compDir: null!, textDir: "ltr",
    root: null!, editor: null!, richEl: null!, formatBar: null!,
    treeEl: null!, gridEl: null!, fsNotice: null!,
    hexPane: null!, hexBody: null!, hexNotice: null!, hexGoto: null!, hexStat: null!,
    hexSb: null!, hexThumb: null!,
    pinned: false,
    compGit: null!,
    diskBaseline: p?.path ? p.text : null,
    compDiskDiff: null!,
  };
  if (p) doc.hex.pages.set(0, b64ToBytes(p.hex));

  doc.root = document.createElement("div");
  doc.root.className = "doc";

  const mainPane = document.createElement("div");
  mainPane.className = "main-pane";

  doc.fsNotice = document.createElement("div");
  doc.fsNotice.className = "fs-notice hidden";
  const fsMsg = document.createElement("span");
  fsMsg.className = "fs-msg";
  fsMsg.textContent = t("File changed on disk");
  const fsReload = document.createElement("button");
  fsReload.className = "fs-btn primary";
  fsReload.textContent = t("Reload");
  fsReload.addEventListener("click", () => {
    doc.fsNotice.classList.add("hidden");
    doc.fsDismissed = false;
    reloadDoc(doc);
  });
  const fsDismiss = document.createElement("button");
  fsDismiss.className = "fs-btn";
  fsDismiss.textContent = t("Dismiss");
  fsDismiss.addEventListener("click", () => {
    doc.fsNotice.classList.add("hidden");
    doc.fsDismissed = true;
  });
  doc.fsNotice.append(fsMsg, fsReload, fsDismiss);

  doc.formatBar = document.createElement("div");
  doc.formatBar.className = "format-bar hidden";

  const sourceView = document.createElement("div");
  sourceView.className = "source-view";
  sourceView.addEventListener("wheel", e => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    zoomBy(e.deltaY < 0 ? 1.1 : 1 / 1.1);
  }, { passive: false });

  makeEditor(doc, sourceView, p?.text ?? "");
  sourceView.addEventListener("contextmenu", e => {
    e.preventDefault();
    openEditorContextMenu(doc, e.clientX, e.clientY);
  });
  requestLazyLang(doc);
  syncExtras(doc);

  doc.richEl = document.createElement("div");
  doc.richEl.className = "rich-view md-content hidden";
  doc.richEl.spellcheck = false;
  doc.richEl.style.fontSize = `${14 * doc.zoom}px`;

  doc.treeEl = document.createElement("div");
  doc.treeEl.className = "tree-view hidden";
  doc.treeEl.innerHTML = `
    <div class="pane-head">
      <span>${t("JSON tree — surgical edits preserve your formatting (click values · dbl-click keys · right-click)")}</span>
      <button class="pane-btn jt-expand">${t("Expand")}</button>
      <button class="pane-btn jt-collapse">${t("Collapse")}</button>
      <button class="pane-btn jt-sort" title="${t("Sort object keys alphabetically (reformats the document)")}">${t("Sort keys")}</button>      
    </div>
    <div class="tree-err hidden"></div>
    <div class="tree-dup hidden"></div>
    <div class="tree-body pane-body"></div>`;
  doc.treeEl.querySelector(".jt-expand")!.addEventListener("click", () => {
    doc.treeEl.querySelectorAll(".jt-node").forEach(n => n.classList.add("open"));
    for (const k of doc.jsonOpen!.keys()) doc.jsonOpen!.set(k, true);
  });
  doc.treeEl.querySelector(".jt-collapse")!.addEventListener("click", () => {
    doc.treeEl.querySelectorAll(".jt-node").forEach(n => n.classList.remove("open"));
    for (const k of doc.jsonOpen!.keys()) doc.jsonOpen!.set(k, false);
  });
  (doc.treeEl.querySelector(".tree-body") as HTMLElement).addEventListener("contextmenu", e => {
    if ((e.target as HTMLElement).closest(".jt-row")) return;
    e.preventDefault();
    showJsonCtx(doc, e.clientX, e.clientY, "");
  });

  doc.gridEl = document.createElement("div");
  doc.gridEl.className = "grid-view hidden";
  const gridHead = document.createElement("div");
  gridHead.className = "pane-head";
  const gridTitle = document.createElement("span");
  gridTitle.innerHTML = `CSV — <span class="grid-info"></span>`;
  const gr = document.createElement("button");
  gr.className = "pane-btn"; gr.title = t("Add row at end"); gr.textContent = "＋Row";
  gr.addEventListener("click", () => { if (doc.csv) csvInsertRow(doc, doc.csv!.rows.length); });
  const dr = document.createElement("button");
  dr.className = "pane-btn"; dr.title = t("Delete last row"); dr.textContent = "－Row";
  dr.addEventListener("click", () => { if (doc.csv) csvDeleteRow(doc, doc.csv!.rows.length - 1); });
  const gc = document.createElement("button");
  gc.className = "pane-btn"; gc.title = t("Add column at end"); gc.textContent = "＋Col";
  gc.addEventListener("click", () => { if (doc.csv) csvInsertCol(doc, csvWidth(doc.csv!.rows)); });
  const dc = document.createElement("button");
  dc.className = "pane-btn"; dc.title = t("Delete last column"); dc.textContent = "－Col";
  dc.addEventListener("click", () => { if (doc.csv) csvDeleteCol(doc, csvWidth(doc.csv!.rows) - 1); });
  const clearF = document.createElement("button");
  clearF.className = "pane-btn"; clearF.title = t("Clear filters"); clearF.textContent = "✕F";
  clearF.addEventListener("click", () => {
    if (doc.csv) {
      doc.csv.filters = new Array(csvWidth(doc.csv.rows)).fill("");
      renderCsvDom(doc);
    }
  });
  gridHead.append(gridTitle, gr, dr, gc, dc, clearF);
  const gridBody = document.createElement("div");
  gridBody.className = "grid-body pane-body";
  doc.gridEl.append(gridHead, gridBody);

  doc.mainPaneEl = mainPane;
  doc.sourceViewEl = sourceView;
  mainPane.append(doc.fsNotice, doc.formatBar, sourceView, doc.richEl, doc.treeEl, doc.gridEl);

  /* hex pane with custom virtual scrollbar */
  doc.hexPane = document.createElement("div");
  doc.hexPane.className = "pane hex-pane hidden";
  const hexHead = document.createElement("div");
  hexHead.className = "pane-head";
  const hexTitle = document.createElement("span");
  hexTitle.innerHTML = `Hex — <span class="hex-stat">0 B</span>`;
  doc.hexStat = hexTitle.querySelector(".hex-stat");
  doc.hexGoto = document.createElement("input");
  doc.hexGoto.className = "hex-goto";
  doc.hexGoto.placeholder = "Offset (hex)";
  doc.hexGoto.spellcheck = false;
  const hexSwap = document.createElement("button");
  hexSwap.className = "pane-btn"; hexSwap.title = t("Hex Panel: Move Right"); hexSwap.textContent = "⇄";
  hexSwap.addEventListener("click", () => toggleHexSide(doc));
  const hexClose = document.createElement("button");
  hexClose.className = "pane-btn"; hexClose.title = t("Close"); hexClose.textContent = "✕";
  hexClose.addEventListener("click", () => { doc.showHex = false; syncHexOnlyClass(doc); doc.hexPane.classList.add("hidden"); updateToolbar(); });
  
  hexHead.append(hexTitle, hexSwap, hexClose);

  doc.hexNotice = document.createElement("div");
  doc.hexNotice.className = "hex-notice hidden";
  doc.hexNotice.addEventListener("click", () => {
    if (doc.hexNotice.classList.contains("clickable")) reloadDoc(doc);
  });

  const structPanel = document.createElement("div");
  structPanel.className = "hex-struct hidden";

  const scrollArea = document.createElement("div");
  scrollArea.className = "hex-scroll-area";
  doc.hexBody = document.createElement("div");
  doc.hexBody.className = "hex-body";
  doc.hexBody.tabIndex = 0;
  const spacer = document.createElement("div");
  spacer.className = "hex-spacer";
  const rowsEl = document.createElement("div");
  rowsEl.className = "hex-rows";
  doc.hexBody.append(spacer, rowsEl);

  doc.hexSb = document.createElement("div");
  doc.hexSb.className = "hex-sb";
  doc.hexThumb = document.createElement("div");
  doc.hexThumb.className = "hex-sb-thumb";
  doc.hexSb.appendChild(doc.hexThumb);
  scrollArea.append(doc.hexBody, doc.hexSb);

  doc.hexInspector = document.createElement("div");
  doc.hexInspector.className = "hex-inspector";
  renderHexValueInspector(doc.hexInspector, () => null, null, 0);
  doc.hexCursorBar = document.createElement("div");
  doc.hexCursorBar.className = "hex-cursor-bar";
  doc.hexCursorBar.textContent = t("Click any byte to inspect or type hex digits to edit");
  /* v2.0.0 compact Hex Toolbar (Search Hex/ASCII + Prev/Next, Offset, Undo/Redo, Copy Hex/ASCII/C-Array) */
  const hexV2Bar = document.createElement("div");
  hexV2Bar.className = "hex-v2-bar";
  hexV2Bar.innerHTML = `
    <button type="button" class="hx-mode active" data-mode="hex" title="Search hex bytes">Hex</button>
    <button type="button" class="hx-mode" data-mode="ascii" title="Search ASCII text">ASCII</button>
    <input type="text" class="hx-q" placeholder="89 50 4E 47 or text" spellcheck="false" />
    <button type="button" class="hx-prev" title="Previous match">▲</button>
    <button type="button" class="hx-next" title="Next match">▼</button>
    <span class="hx-hit-stat">0/0</span>
    <span class="hx-sep"></span>
    <input type="text" class="hx-off-in" placeholder="0x0 / dec" title="Go to Offset (0x… or decimal)" spellcheck="false" />
    <span class="hx-sep"></span>
    <button type="button" class="hx-undo" title="Hex Undo (Ctrl+Z)" disabled>↶ Undo</button>
    <button type="button" class="hx-redo" title="Hex Redo (Ctrl+Y)" disabled>↷ Redo</button>
    <span class="hx-sep"></span>
    <button type="button" class="hx-cp-hex" title="Copy selection as Hex">Copy Hex</button>
    <button type="button" class="hx-cp-asc" title="Copy selection as ASCII">Copy ASCII</button>
    <button type="button" class="hx-cp-c" title="Copy selection as C-Array">C-Array</button>
    <span class="hx-sep"></span>
    <button type="button" class="hx-zoom-out" title="${esc(t("Zoom Out"))}">−</button>
    <button type="button" class="hx-zoom-in" title="${esc(t("Zoom In"))}">+</button>
  `;
  doc.hexUndoBtn = hexV2Bar.querySelector(".hx-undo") as HTMLButtonElement;
  doc.hexRedoBtn = hexV2Bar.querySelector(".hx-redo") as HTMLButtonElement;
  doc.hexHitStat = hexV2Bar.querySelector(".hx-hit-stat") as HTMLSpanElement;
  let hxSearchMode: "hex" | "ascii" = "hex";
  const hxQ = hexV2Bar.querySelector(".hx-q") as HTMLInputElement;
  const hxOffIn = hexV2Bar.querySelector(".hx-off-in") as HTMLInputElement;

  const runHexToolbarSearch = (jumpToFirst = true) => {
    const h = doc.hex;
    const raw = hxQ.value.trim();
    h.searchHits = [];
    h.searchHitIdx = -1;
    h.searchLen = 0;
    if (!raw || !h.total) {
      if (doc.hexHitStat) doc.hexHitStat.textContent = "0/0";
      renderHexVirtual(doc);
      return;
    }
    let needle: number[] = [];
    if (hxSearchMode === "hex") {
      const toks = raw.replace(/^0x/i, "").split(/[^0-9a-fA-F]+/).filter(Boolean);
      for (const tk of toks) {
        if (tk.length <= 2) needle.push(parseInt(tk, 16));
        else { for (let k = 0; k < tk.length; k += 2) needle.push(parseInt(tk.slice(k, k + 2), 16)); }
      }
    } else {
      needle = Array.from(new TextEncoder().encode(raw));
    }
    needle = needle.filter(n => !Number.isNaN(n));
    if (!needle.length) {
      if (doc.hexHitStat) doc.hexHitStat.textContent = "0/0";
      renderHexVirtual(doc);
      return;
    }
    h.searchLen = needle.length;
    const lim = Math.min(h.total, 2 * 1024 * 1024);
    for (let i = 0; i <= lim - needle.length; i++) {
      let ok = true;
      for (let j = 0; j < needle.length; j++) {
        if (hexGetByte(doc, i + j) !== needle[j]) { ok = false; break; }
      }
      if (ok) { h.searchHits.push(i); if (h.searchHits.length >= 500) break; }
    }
    if (h.searchHits.length && jumpToFirst) {
      h.searchHitIdx = 0;
      const hit = h.searchHits[0];
      h.sel = hit; h.selStart = hit; h.selEnd = Math.min(h.total - 1, hit + h.searchLen - 1);
      hexEnsureVisible(doc, Math.floor(hit / 16));
      syncHexSelectionToText(doc);
    }
    if (doc.hexHitStat) doc.hexHitStat.textContent = h.searchHits.length ? `${h.searchHitIdx + 1}/${h.searchHits.length}` : "0/0";
    renderHexVirtual(doc);
  };

  const stepHexHit = (delta: number) => {
    const h = doc.hex;
    if (!h.searchHits.length) { runHexToolbarSearch(true); return; }
    h.searchHitIdx = (h.searchHitIdx + delta + h.searchHits.length) % h.searchHits.length;
    const hit = h.searchHits[h.searchHitIdx];
    h.sel = hit; h.selStart = hit; h.selEnd = Math.min(h.total - 1, hit + h.searchLen - 1);
    hexEnsureVisible(doc, Math.floor(hit / 16));
    syncHexSelectionToText(doc);
    if (doc.hexHitStat) doc.hexHitStat.textContent = `${h.searchHitIdx + 1}/${h.searchHits.length}`;
    renderHexVirtual(doc);
  };

  hexV2Bar.querySelectorAll<HTMLButtonElement>(".hx-mode").forEach(btn => {
    btn.addEventListener("click", () => {
      hxSearchMode = btn.dataset.mode === "ascii" ? "ascii" : "hex";
      hexV2Bar.querySelectorAll(".hx-mode").forEach(b => b.classList.toggle("active", b === btn));
      runHexToolbarSearch(true);
    });
  });
  hxQ.addEventListener("input", () => runHexToolbarSearch(true));
  hxQ.addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); stepHexHit(e.shiftKey ? -1 : 1); } });
  hexV2Bar.querySelector(".hx-prev")!.addEventListener("click", () => stepHexHit(-1));
  hexV2Bar.querySelector(".hx-next")!.addEventListener("click", () => stepHexHit(1));
  hxOffIn.addEventListener("keydown", e => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    const raw = hxOffIn.value.trim();
    const v = /^0x/i.test(raw) ? parseInt(raw.slice(2), 16) : parseInt(raw, 10);
    if (Number.isNaN(v) || !doc.hex.total) return;
    selectHexByte(doc, clamp(v, 0, doc.hex.total - 1), doc.hex.editMode ?? "hex");
  });
  doc.hexUndoBtn.addEventListener("click", () => { void hexUndo(doc); });
  doc.hexRedoBtn.addEventListener("click", () => { void hexRedo(doc); });
  const copyHexSelection = (kind: "hex" | "ascii" | "c") => {
    const rng = hexSelectionRange(doc.hex);
    if (!rng) return;
    const arr: number[] = [];
    for (let i = rng[0]; i <= rng[1] && arr.length < 65536; i++) {
      const b = hexGetByte(doc, i);
      if (b != null) arr.push(b);
    }
    const text = formatBytesCopy(arr, kind);
    navigator.clipboard?.writeText(text).catch(() => {});
  };
  hexV2Bar.querySelector(".hx-cp-hex")!.addEventListener("click", () => copyHexSelection("hex"));
  hexV2Bar.querySelector(".hx-cp-asc")!.addEventListener("click", () => copyHexSelection("ascii"));
  hexV2Bar.querySelector(".hx-cp-c")!.addEventListener("click", () => copyHexSelection("c"));
  hexV2Bar.querySelector(".hx-zoom-out")!.addEventListener("click", () => setZoom(doc, doc.zoom / 1.1));
  hexV2Bar.querySelector(".hx-zoom-in")!.addEventListener("click", () => setZoom(doc, doc.zoom * 1.1));

  doc.hexPane.append(hexHead, hexV2Bar, doc.hexNotice, structPanel, scrollArea, doc.hexInspector, doc.hexCursorBar);
  applyHexZoom(doc);

  /* Synchronized scrolling: CodeMirror scroller -> Hex pane */
  const cmScroller = doc.editor.dom.querySelector(".cm-scroller") as HTMLElement | null;
  if (cmScroller) {
    cmScroller.addEventListener("scroll", () => {
      if (!doc.showHex || doc.hex.syncGuard || !doc.hex.total) return;
      const cmMax = Math.max(1, cmScroller.scrollHeight - cmScroller.clientHeight);
      const frac = clamp(cmScroller.scrollTop / cmMax, 0, 1);
      doc.hex.syncGuard = true;
      try {
        doc.hex.vscroll = frac * hexMaxScroll(doc);
        updateHexSb(doc);
        scheduleHexRender(doc);
      } finally {
        doc.hex.syncGuard = false;
      }
    }, { passive: true });
  }

  const hexDiv = document.createElement("div");
  hexDiv.className = "divider";
  attachDivider(hexDiv, doc.hexPane);

  doc.root.append(mainPane, hexDiv, doc.hexPane);

  /* rich view events (v2.6.2: coupled live Dual-Hex edit + selection sync) */
  let richHexTimer: ReturnType<typeof setTimeout> | null = null;
  doc.richEl.addEventListener("contextmenu", e => {
    e.preventDefault();
    openEditorContextMenu(doc, e.clientX, e.clientY);
  });
  doc.richEl.addEventListener("input", () => {
    doc.richTouched = true;
    markDirty(doc);
    scheduleStatus();
    if (doc.showHex && doc.format === "markdown") {
      if (richHexTimer) clearTimeout(richHexTimer);
      richHexTimer = setTimeout(() => {
        syncRichToSource(doc);
        syncRichSelectionToHex(doc);
      }, 60);
    }
  });
  doc.richEl.addEventListener("mouseup", () => {
    if (doc.showHex) syncRichSelectionToHex(doc);
  });
  doc.richEl.addEventListener("keyup", () => {
    if (doc.showHex) syncRichSelectionToHex(doc);
  });
  doc.richEl.addEventListener("blur", () => syncRichToSource(doc));
  doc.richEl.addEventListener("paste", e => {
    e.preventDefault();
    const text = e.clipboardData?.getData("text/plain") ?? "";
    document.execCommand("insertText", false, text);
  });
  doc.richEl.addEventListener("keydown", e => {
    if (e.key === "Tab") {
      e.preventDefault();
      document.execCommand("insertText", false, " ".repeat(settings.tabSize));
    }
  });

  /* hex events */
  doc.hexBody.addEventListener("wheel", e => {
    if (e.ctrlKey) {
      e.preventDefault();
      setZoom(doc, doc.zoom * (e.deltaY < 0 ? 1.1 : 1 / 1.1));
      return;
    }
    if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
    e.preventDefault();
    const h = doc.hex;
    if (!h.total) return;
    const step = e.deltaMode === 1 ? e.deltaY * h.rowH : e.deltaMode === 2 ? e.deltaY * doc.hexBody.clientHeight : e.deltaY;
    h.vscroll = clamp(h.vscroll + step, 0, hexMaxScroll(doc));
    updateHexSb(doc);
    scheduleHexRender(doc);
    if (!h.syncGuard) {
      const sc = (doc.viewMode === "rich" ? doc.richEl : doc.editor.dom.querySelector(".cm-scroller")) as HTMLElement | null;
      const hm = hexMaxScroll(doc);
      if (sc && hm > 0) {
        h.syncGuard = true;
        try { sc.scrollTop = (h.vscroll / hm) * Math.max(0, sc.scrollHeight - sc.clientHeight); }
        finally { h.syncGuard = false; }
      }
    }
  }, { passive: false });

  let hexDragging = false;
  let hexDragMode: "hex" | "ascii" = "hex";
  doc.hexBody.addEventListener("pointerdown", e => {
    const cell = (e.target as HTMLElement).closest(".hx-b, .hx-a") as HTMLElement | null;
    if (!cell || !cell.dataset.i) {
      doc.hex.sel = null; doc.hex.selStart = null; doc.hex.selEnd = null;
      doc.hex.editMode = null; doc.hex.pendingNibble = null;
      renderHexVirtual(doc); return;
    }
    e.preventDefault();
    const i = parseInt(cell.dataset.i, 10);
    hexDragMode = cell.classList.contains("hx-b") ? "hex" : "ascii";
    hexDragging = true;
    selectHexByte(doc, i, hexDragMode, e.shiftKey);
  });
  doc.hexBody.addEventListener("pointermove", e => {
    if (!hexDragging || !(e.buttons & 1)) return;
    const cell = (e.target as HTMLElement).closest(".hx-b, .hx-a") as HTMLElement | null;
    if (!cell || !cell.dataset.i) return;
    const i = parseInt(cell.dataset.i, 10);
    if (doc.hex.selEnd !== i) selectHexByte(doc, i, hexDragMode, true);
  });
  window.addEventListener("pointerup", () => { hexDragging = false; });

doc.hexBody.addEventListener("keydown", e => {
  const h = doc.hex;
  if (!h.total) return;
  if ((e.ctrlKey || e.metaKey) && !e.altKey) {
    const k = e.key.toLowerCase();
    if (k === "z" && !e.shiftKey) { e.preventDefault(); void hexUndo(doc); return; }
    if (k === "y" || (k === "z" && e.shiftKey)) { e.preventDefault(); void hexRedo(doc); return; }
    return;
  }
  if (e.altKey) return;
  if (e.key === "ArrowRight") { e.preventDefault(); hexMove(doc, 1); return; }
  if (e.key === "ArrowLeft") { e.preventDefault(); hexMove(doc, -1); return; }
  if (e.key === "ArrowDown") { e.preventDefault(); hexMove(doc, 16); return; }
  if (e.key === "ArrowUp") { e.preventDefault(); hexMove(doc, -16); return; }
  if (e.key === "Home") { e.preventDefault(); const r = Math.floor((h.sel ?? 0) / 16); selectHexByte(doc, r * 16, h.editMode ?? "hex"); return; }
  if (e.key === "End") { e.preventDefault(); const r = Math.floor((h.sel ?? 0) / 16); selectHexByte(doc, Math.min(h.total - 1, r * 16 + 15), h.editMode ?? "hex"); return; }
  if (e.key === "PageDown") { e.preventDefault(); hexMove(doc, 256); return; }
  if (e.key === "PageUp") { e.preventDefault(); hexMove(doc, -256); return; }
  if (e.key === "Tab") { e.preventDefault(); selectHexByte(doc, h.sel ?? 0, h.editMode === "ascii" ? "hex" : "ascii"); return; }
  if (e.key === "Escape") {
    e.preventDefault();
    if (h.pendingNibble) { h.pendingNibble = null; renderHexVirtual(doc); }
    else { h.sel = null; h.editMode = null; renderHexVirtual(doc); }
    return;
  }
  if (h.sel == null || !canHexEdit(doc)) return;
  if ((h.editMode ?? "hex") === "hex") {
    if (/^[0-9a-fA-F]$/.test(e.key)) {
      e.preventDefault();
      const ch = e.key.toUpperCase();
      if (!h.pendingNibble) { h.pendingNibble = ch; renderHexVirtual(doc); }
      else { const byte = parseInt(h.pendingNibble + ch, 16); void writeHexByteAt(doc, h.sel, byte); }
    }
  } else if (e.key.length === 1) {
    const code = e.key.charCodeAt(0);
    if (code >= 32 && code < 127) { e.preventDefault(); void writeHexByteAt(doc, h.sel, code); }
  }
});

  doc.hexGoto.addEventListener("keydown", e => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    const v = parseInt(doc.hexGoto.value.replace(/^0x/i, ""), 16);
    if (isNaN(v) || !doc.hex.total) return;
    const t2 = clamp(v, 0, doc.hex.total - 1);
    doc.hex.sel = t2;
    const row = Math.floor(t2 / 16);
    doc.hex.vscroll = clamp(row * doc.hex.rowH - doc.hexBody.clientHeight / 2, 0, hexMaxScroll(doc));
    updateHexSb(doc);
    ensurePages(doc, t2 - 64, t2 + 64);
    scheduleHexRender(doc);
  });

  doc.hexThumb.addEventListener("pointerdown", e => {
    e.preventDefault();
    e.stopPropagation();
    doc.hexThumb.setPointerCapture(e.pointerId);
    const startY = e.clientY;
    const startScroll = doc.hex.vscroll;
    const trackH = doc.hexSb.clientHeight;
    const thumbH = doc.hexThumb.offsetHeight || 24;
    const maxScroll = hexMaxScroll(doc);
    const move = (ev: PointerEvent) => {
      const dy = ev.clientY - startY;
      doc.hex.vscroll = clamp(startScroll + (dy / Math.max(1, trackH - thumbH)) * maxScroll, 0, maxScroll);
      updateHexSb(doc);
      scheduleHexRender(doc);
    };
    const up = () => {
      doc.hexThumb.removeEventListener("pointermove", move);
      doc.hexThumb.removeEventListener("pointerup", up);
    };
    doc.hexThumb.addEventListener("pointermove", move);
    doc.hexThumb.addEventListener("pointerup", up);
  });
  doc.hexSb.addEventListener("pointerdown", e => {
    if ((e.target as HTMLElement) === doc.hexThumb) return;
    const rect = doc.hexSb.getBoundingClientRect();
    const ratio = clamp((e.clientY - rect.top) / Math.max(1, rect.height), 0, 1);
    doc.hex.vscroll = ratio * hexMaxScroll(doc);
    updateHexSb(doc);
    scheduleHexRender(doc);
  });

  docs.push(doc);
  (docsByGroup.get(group) ?? docsByGroup.get(groups[0])!).push(id);
  activeInGroup.set(group, id);
  focusedGroup = group;
  renderLayout(); renderTabs(); updateStatus(); updateToolbar();
  doc.editor.focus();
  watchDoc(doc);
  saveSessionSoon();
  v12DocEvent("open", doc);
  applyPluginLang(doc);
  queueMicrotask(() => notifyDockActiveDocChanged());
  return doc;  
}

async function closeDoc(id: number) {
  const i = docs.findIndex(d => d.id === id);
  if (i < 0) return;
  const doc = docs[i];
  syncIfRich(doc);
  if (doc.dirty || (!doc.path && getText(doc).trim())) {
    const choice = await promptUnsavedClose(doc.name, !doc.path);
    if (choice === "cancel") return;
    if (choice === "save") {
      activate(doc.id);
      await saveActive();
      if (doc.dirty) return;
    }
  }
  v12DocEvent("close", doc);
  clearTimeout(doc.diskDiffTimer);
  unwatchDoc(doc);
  if (!doc.path) invoke("delete_backup", { id: doc.id, kind: "scratch" }).catch(() => {});
  else invoke("delete_backup", { id: doc.id, kind: "dirty" }).catch(() => {});

  const g = groupOfDoc(id);
  const list = docsByGroup.get(g)!;
  const pos = list.indexOf(id);
  list.splice(pos, 1);
  doc.root.remove();
  doc.minimapCtl?.destroy();
  doc.stickyCtl?.destroy();
  doc.editor.destroy();
  docs.splice(i, 1);

  if (!docs.length) {
    resetGroups();
    createDoc();
    return;
  }

  if (activeInGroup.get(g) === id) {
    activeInGroup.set(g, list.length ? list[Math.min(pos, list.length - 1)] : -1);
  }
  if (list.length) {
    if (focusedGroup === g) activate(activeInGroup.get(g)!);
    else { renderLayout(); renderTabs(); }
  } else {
    if (focusedGroup === g) {
      const g2 = groups.find(x => x !== g && (docsByGroup.get(x)?.length ?? 0) > 0);
      if (g2 != null) activate(activeInGroup.get(g2) ?? docsByGroup.get(g2)![0]);
      else { renderLayout(); renderTabs(); updateStatus(); updateToolbar(); }
    } else {
      renderLayout(); renderTabs();
    }
  }
  saveSessionSoon();
}

async function closeOthers(id: number) {
  const g = groupOfDoc(id);
  for (const d of [...docs]) {
    if (d.pinned) continue;
    if (d.id !== id && groupOfDoc(d.id) === g) await closeDoc(d.id);
  }
}

async function closeAllTabs() {
  for (const d of [...docs]) {
    if (d.pinned) continue;
    await closeDoc(d.id);
  }
}

/* ---------- file actions ---------- */

/* ---------- v1.6.0 Scale: Large-File Virtual Mode, Live Log Tail & Multi-Window ---------- */

function openHexAtOffset(doc: Doc, byteOffset: number) {
  if (!doc.showHex) {
    openHexPane(doc);
    updateToolbar();
  }
  const total = doc.hex.total || doc.size;
  if (!total) return;
  const target = clamp(byteOffset, 0, Math.max(0, total - 1));
  doc.hex.sel = target;
  const row = Math.floor(target / 16);
  doc.hex.vscroll = clamp(row * doc.hex.rowH - (doc.hexBody.clientHeight || 400) / 3, 0, hexMaxScroll(doc));
  updateHexSb(doc);
  ensurePages(doc, Math.max(0, target - 64), Math.min(total, target + 256));
  scheduleHexRender(doc);
}

async function openLargeFileTab(path: string, group?: number, encoding?: string): Promise<Doc | null> {
  try {
    const info = await invoke<LargeOpenResult>("large_open", { path, encoding: encoding ?? null });
    const fakePayload: FilePayload = {
      path: info.path,
      name: info.name,
      text: "",
      encoding: info.encoding,
      eol: info.eol,
      size: info.size,
      hex: "",
      hexLen: 0,
      hexTotal: info.size,
    };
    const doc = createDoc(fakePayload, group != null ? { group } : undefined);
    doc.size = info.size;
    doc.byteLen = info.size;
    doc.hex.total = info.size;
    doc.sourceViewEl?.classList.add("hidden");
    doc.richEl.classList.add("hidden");
    doc.treeEl.classList.add("hidden");
    doc.gridEl.classList.add("hidden");
    doc.formatBar.classList.add("hidden");
    doc.largeCtl = new LargeFileController(info, {
      onStatusChange: () => updateStatus(),
      onOpenHexAtOffset: off => openHexAtOffset(doc, off),
      onSwitchToTail: p => { void openLiveLogTailTab(p); },
    });
    doc.mainPaneEl?.appendChild(doc.largeCtl.root);
    pushRecent(info.path);
    renderTabs();
    updateStatus();
    updateToolbar();
    return doc;
  } catch (e) {
    console.error("HexPad large_open failed:", e);
    invoke("show_info", { title: t("HexPad — large file failed"), message: String(e) }).catch(() => {});
    return null;
  }
}

async function openFileInLargeMode() {
  try {
    const p = await invoke<string | null>("open_file_path_only");
    if (p) await openLargeFileTab(p);
  } catch (e) { console.error(e); }
}

async function openLiveLogTailTab(path?: string, group?: number): Promise<Doc | null> {
  try {
    let targetPath = path;
    if (!targetPath) {
      targetPath = (await invoke<string | null>("open_file_path_only")) ?? undefined;
    }
    if (!targetPath) return null;
    const baseName = targetPath.split(/[\\/]/).pop() ?? targetPath;
    const doc = createDoc(undefined, { group, scratchName: `TAIL · ${baseName}` });
    doc.path = targetPath;
    doc.name = `TAIL · ${baseName}`;
    doc.sourceViewEl?.classList.add("hidden");
    doc.richEl.classList.add("hidden");
    doc.treeEl.classList.add("hidden");
    doc.gridEl.classList.add("hidden");
    doc.formatBar.classList.add("hidden");
    doc.tailCtl = new LiveLogTailController(targetPath, () => updateStatus());
    doc.mainPaneEl?.appendChild(doc.tailCtl.root);
    renderTabs();
    updateStatus();
    updateToolbar();
    return doc;
  } catch (e) {
    console.error("HexPad openLiveLogTailTab failed:", e);
    return null;
  }
}

async function toggleLiveLogTailForActive() {
  const doc = activeDoc();
  if (doc?.tailCtl) {
    await closeDoc(doc.id);
    return;
  }
  if (doc?.path) {
    await openLiveLogTailTab(doc.path);
    return;
  }
  await openLiveLogTailTab();
}

async function openNewWindow(path?: string) {
  try {
    await invoke("open_new_window", { path: path ?? null });
  } catch (e) { console.error("HexPad open_new_window failed:", e); }
}

async function openFile() {
  try {
    const picked = await invoke<string | null>("pick_open_file_path");
    if (picked) {
      await openPathsInto([picked], focusedGroup);
    }
  } catch (e) {
    console.error(e);
    invoke("show_info", { title: t("HexPad — open failed"), message: String(e) }).catch(() => {});
  }
}

async function persist(doc: Doc, path: string) {
  const wasScratch = !doc.path;
  const oldPath = doc.path;
  void captureDocSnapshot(doc, "auto-save");
  const size = await invoke<number>("save_file", {
    req: { path, text: getText(doc), encoding: doc.encoding, eol: doc.eol },
  });
  doc.lastWrite = Date.now();
  invoke("delete_backup", { id: doc.id, kind: "dirty" }).catch(() => {});
  if (wasScratch) invoke("delete_backup", { id: doc.id, kind: "scratch" }).catch(() => {});
  doc.path = path;
  doc.size = size;
  doc.byteLen = size;
  doc.dirty = false;
  doc.savedContent = getText(doc);
  doc.diskBaseline = doc.savedContent;
  refreshDiskDiff(doc);
  v12DocEvent("save", doc);
  doc.format = byExt(doc.name);
  doc.editor.dispatch({ effects: doc.compLang.reconfigure(langFor(doc.name)) });
  doc.lazyLang = false;
  requestLazyLang(doc);
  if (oldPath && oldPath !== path) invoke("unwatch_file", { path: oldPath }).catch(() => {});
  invoke("watch_file", { path }).catch(() => {});
  pushRecent(path);
  doc.hex.pages.clear();
  doc.hex.total = size;
  doc.hex.edits = 0;
  doc.hex.sel = null;
  doc.hex.vscroll = 0;
  closeHexInput(doc);
  updateHexNotice(doc);
  if (doc.showHex) scheduleHexRender(doc);
  renderTabs();
  updateStatus();
  void gitRefresh();
}

async function saveActive() {
  const doc = activeDoc();
  if (!doc) return;
  syncIfRich(doc);
  if (doc.hex.edits > 0) {
    const ok = await invoke<boolean>("confirm_action", {
      title: t("HexPad — hex edits on disk"),
      message: tf("\"{name}\" has {n} byte edit(s) written directly to disk.\nSaving the text buffer will overwrite them. Save anyway?", { name: doc.name, n: doc.hex.edits }),
    });
    if (!ok) return;
  }
  if (!doc.path) return saveActiveAs();
  try {
    await persist(doc, doc.path);
  } catch (e) {
    console.error(e);
    await invoke("show_info", { title: t("HexPad — save failed"), message: String(e) }).catch(() => {});
  }
}

async function saveActiveAs() {
  const doc = activeDoc();
  if (!doc) return;
  syncIfRich(doc);
  if (doc.hex.edits > 0) {
    const ok = await invoke<boolean>("confirm_action", {
      title: t("HexPad — hex edits on disk"),
      message: tf("\"{name}\" has {n} byte edit(s) written directly to disk.\nSaving the text buffer will overwrite them. Save anyway?", { name: doc.name, n: doc.hex.edits }),
    });
    if (!ok) return;
  }
  const choice = await showSaveAsDialog(doc);
  if (!choice) return;
  try {
    doc.encoding = choice.encoding;
    doc.eol = choice.eol;
    const name = choice.path.split(/[\\/]/).pop();
    if (name) doc.name = name;
    await persist(doc, choice.path);
    doc.dirty = false;
    renderTabs();
    updateStatus();
  } catch (e) {
    console.error(e);
    await invoke("show_info", { title: t("HexPad — save failed"), message: String(e) }).catch(() => {});
  }
}

interface SaveAsChoice { path: string; encoding: string; eol: string }

const SAVE_AS_ENCODINGS: [string, string][] = [
  ["utf-8", "UTF-8"],
  ["utf-8-bom", "UTF-8 mit BOM"],
  ["utf-16le", "UTF-16 LE"],
  ["utf-16be", "UTF-16 BE"],
  ["windows-1252", "Windows-1252"],
  ["iso-8859-1", "ISO-8859-1 / Latin-1"],
];

/** v2.6.3: HexPad "Save As" dialog with path, encoding and line-ending selection. */
function showSaveAsDialog(doc: Doc): Promise<SaveAsChoice | null> {
  return new Promise(resolve => {
    document.getElementById("saveas-backdrop")?.remove();
    const backdrop = document.createElement("div");
    backdrop.id = "saveas-backdrop";
    backdrop.className = "modal-backdrop";
    const encOpts = SAVE_AS_ENCODINGS.map(([id, label]) =>
      `<option value="${id}"${id === doc.encoding ? " selected" : ""}>${id === "utf-8-bom" ? esc(t("UTF-8 with BOM")) : esc(label)}</option>`).join("");
    const eol = (doc.eol || "LF").toUpperCase();
    const eolOpts = ["CRLF", "LF", "CR"].map(e => `<option value="${e}"${e === eol ? " selected" : ""}>${e}</option>`).join("");
    backdrop.innerHTML = `
      <div class="modal saveas-modal" role="dialog" aria-modal="true" aria-label="${esc(t("Save As…"))}">
        <h2>${esc(t("Save As…"))}</h2>
        <label class="saveas-row"><span>${esc(t("File path"))}</span>
          <span class="saveas-path">
            <input type="text" class="saveas-path-in" spellcheck="false" value="${esc(doc.path ?? doc.name)}" />
            <button type="button" class="saveas-browse">${esc(t("Browse…"))}</button>
          </span>
        </label>
        <div class="saveas-grid">
          <label class="saveas-row"><span>${esc(t("Encoding"))}</span><select class="saveas-enc">${encOpts}</select></label>
          <label class="saveas-row"><span>${esc(t("Line Endings (EOL)"))}</span><select class="saveas-eol">${eolOpts}</select></label>
        </div>
        <div class="saveas-actions">
          <button type="button" class="saveas-cancel">${esc(t("Cancel"))}</button>
          <button type="button" class="saveas-ok primary">${esc(t("Save"))}</button>
        </div>
      </div>`;
    document.body.appendChild(backdrop);
    const pathIn = backdrop.querySelector(".saveas-path-in") as HTMLInputElement;
    const encSel = backdrop.querySelector(".saveas-enc") as HTMLSelectElement;
    const eolSel = backdrop.querySelector(".saveas-eol") as HTMLSelectElement;
    const done = (v: SaveAsChoice | null) => {
      window.removeEventListener("keydown", onKey, true);
      backdrop.remove();
      resolve(v);
    };
    const submit = () => {
      const p = pathIn.value.trim();
      if (!p) { pathIn.focus(); return; }
      done({ path: p, encoding: encSel.value, eol: eolSel.value });
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); done(null); }
      else if (e.key === "Enter" && (e.target as HTMLElement).tagName !== "BUTTON") { e.preventDefault(); submit(); }
    };
    window.addEventListener("keydown", onKey, true);
    (backdrop.querySelector(".saveas-browse") as HTMLButtonElement).addEventListener("click", async () => {
      try {
        const cur = pathIn.value.trim();
        const picked = await invoke<string | null>("plugin_file_dialog", {
          title: t("Save As…"),
          filters: [],
          save: true,
          defaultName: cur.split(/[\\/]/).pop() || doc.name,
        });
        if (picked) pathIn.value = picked;
      } catch (e) { console.error("HexPad save-as browse failed:", e); }
    });
    (backdrop.querySelector(".saveas-cancel") as HTMLButtonElement).addEventListener("click", () => done(null));
    (backdrop.querySelector(".saveas-ok") as HTMLButtonElement).addEventListener("click", submit);
    backdrop.addEventListener("mousedown", e => { if (e.target === backdrop) done(null); });
    pathIn.focus();
    pathIn.select();
  });
}

async function exportHtml() {
  const doc = activeDoc();
  if (!doc || doc.format !== "markdown") return;
  syncIfRich(doc);
  const body = renderMarkdownV15(getText(doc));
  const html =
    `<!doctype html><html><head><meta charset="utf-8"><title>${esc(doc.name)}</title>` +
    `<style>body{font-family:'Segoe UI',system-ui,sans-serif;max-width:800px;margin:40px auto;padding:0 16px;line-height:1.6}` +
    `pre{background:#f5f5f5;padding:12px;border-radius:6px;overflow-x:auto}code{font-family:Consolas,monospace}` +
    `blockquote{border-left:3px solid #ccc;margin:0;padding:2px 14px;color:#555}` +
    `table{border-collapse:collapse}th,td{border:1px solid #ccc;padding:6px 10px}img{max-width:100%}</style>` +
    `</head><body>${body}</body></html>`;
  try {
    await invoke("export_text_file", {
      req: { suggestedName: doc.name.replace(/\.[^.]+$/, "") + ".html", text: html, encoding: "utf-8", eol: "LF" },
    });
  } catch (e) { console.error(e); }
}

function reloadActive() {
  const d = activeDoc();
  if (d?.path) reloadDoc(d);
}

/* ---------- print ---------- */

function doPrint() {
  const doc = activeDoc();
  if (!doc) return;
  syncIfRich(doc);
  const ps = $("#print-source");
  ps.removeAttribute("data-print-mode");
  ps.className = doc.viewMode === "rich" ? "rich" : "source";
  if (doc.viewMode === "rich") ps.innerHTML = doc.richEl.innerHTML;
  else ps.textContent = getText(doc);
  window.print();
}

function exportPdf() {
  const doc = activeDoc();
  if (!doc) return;
  syncIfRich(doc);
  preparePdfPrintContainer($("#print-source"), doc.name, doc.format, getText(doc));
  window.print();
}

/* ---------- find & replace (literal + Unicode-CI + regex) ---------- */

function regexFor(q: string): RegExp | null {
  try { return new RegExp(q, (findCase ? "" : "i") + "gu"); } catch { return null; }
}

function isWordChar(ch: string | undefined): boolean {
  return !!ch && /[\p{L}\p{N}_]/u.test(ch);
}

function setReplaceExpanded(open: boolean) {
  const row = $("#find-replace-row");
  const btn = $("#find-toggle-replace");
  row.classList.toggle("hidden", !open);
  btn.setAttribute("aria-expanded", String(open));
  btn.textContent = open ? "▾" : "▸";
}

function setFindScope(scope: "doc" | "tabs" | "folder") {
  findScope = scope;
  document.querySelectorAll<HTMLButtonElement>(".find-scope-pill").forEach(b => {
    b.classList.toggle("active", b.dataset.scope === scope);
  });
  $("#find-folder-row").classList.toggle("hidden", scope !== "folder");
  if (scope !== "folder") {
    searchFolder = null;
    diskSkip = 0;
    diskMatches = [];
  }
  if (scope === "doc") {
    $("#find-results").classList.add("hidden");
  } else if (scope === "tabs") {
    runAllSearch();
  } else if (scope === "folder" && searchFolder) {
    void runDiskSearch(true);
  } else {
    $("#find-results").classList.add("hidden");
  }
}

function updateFindCount() {
  clearTimeout(findCountTimer);
  findCountTimer = setTimeout(() => {
    const doc = activeDoc();
    const q = findInput.value;
    const label = $("#find-count");
    label.classList.remove("no-match");
    if (!doc || !q || doc.viewMode !== "source") {
      label.textContent = "";
      return;
    }
    if (findRegex && !regexFor(q)) {
      label.textContent = t("Invalid regex");
      label.classList.add("no-match");
      return;
    }
    const positions = docPositions(doc, q);
    const total = positions.length;
    if (!total) {
      label.textContent = "0 / 0";
      label.classList.add("no-match");
      return;
    }
    const sel = doc.editor.state.selection.main;
    let idx = positions.findIndex(p => p[0] === sel.from && p[1] === sel.to);
    if (idx < 0) {
      const before = positions.filter(p => p[0] < sel.from).length;
      idx = Math.min(before, total - 1);
    }
    label.textContent = `${idx + 1} / ${total}`;
  }, 80);
}

function openFind(focusReplace: boolean) {
  const doc = activeDoc();
  if (doc?.largeCtl) { doc.largeCtl.openSearch(); return; }
  if (doc && doc.viewMode !== "source") setViewMode(doc, "source");
  findBar.classList.remove("hidden");
  setReplaceExpanded(focusReplace);
  const el = focusReplace ? replaceInput : findInput;
  el.focus(); el.select();
  updateFindCount();
  scheduleAllSearch();
}

function closeFind() {
  findBar.classList.add("hidden");
  $("#find-results").classList.add("hidden");
  const d = activeDoc();
  if (d) (d.viewMode === "rich" ? d.richEl : d.editor).focus();
}

function docPositions(doc: Doc, q: string): [number, number][] {
  if (!q) return [];
  const text = getText(doc);
  let out: [number, number][] = [];
  if (findRegex) {
    const re = regexFor(q);
    if (!re) return [];
    let m: RegExpExecArray | null;
    let guard = 0;
    while ((m = re.exec(text)) !== null && guard++ < 20000) {
      out.push([m.index, m.index + m[0].length]);
      if (m[0].length === 0) re.lastIndex++;
    }
  } else if (findCase) {
    let i = 0;
    for (;;) {
      const j = text.indexOf(q, i);
      if (j === -1) break;
      out.push([j, j + q.length]);
      i = j + q.length;
    }
  } else {
    const nf = foldStr(q);
    if (!nf) return [];
    out = ciPositions(docFold(doc), nf);
  }
  if (findWord) {
    out = out.filter(([from, to]) => !isWordChar(text[from - 1]) && !isWordChar(text[to]));
  }
  return out;
}

function findNext(dir: 1 | -1 = 1) {
  const doc = activeDoc();
  const q = findInput.value;
  if (!doc || !q || doc.viewMode !== "source") return;
  const positions = docPositions(doc, q);
  if (!positions.length) { updateFindCount(); return; }
  const sel = doc.editor.state.selection.main;
  let match: [number, number] | null = null;
  if (dir === 1) {
    match = positions.find(p => p[0] >= sel.to) ?? positions[0];
  } else {
    for (const p of positions) { if (p[1] <= sel.from) match = p; }
    match = match ?? positions[positions.length - 1];
  }
  doc.editor.focus();
  doc.editor.dispatch({
    selection: { anchor: match[0], head: match[1] },
    effects: EditorView.scrollIntoView(match[0]),
  });
  updateFindCount();
}

function replaceOne() {
  const doc = activeDoc();
  if (!doc || doc.viewMode !== "source") return;
  const sel = doc.editor.state.selection.main;
  const q = findInput.value;
  const positions = docPositions(doc, q);
  const onMatch = positions.some(p => p[0] === sel.from && p[1] === sel.to);
  if (!onMatch) { findNext(1); return; }
  doc.editor.dispatch({
    changes: { from: sel.from, to: sel.to, insert: replaceInput.value },
    selection: { anchor: sel.from + replaceInput.value.length },
  });
  markDirty(doc); updateStatus(); updateFindCount();
  findNext(1);
}

function replaceAll() {
  const doc = activeDoc();
  if (!doc || doc.viewMode !== "source") return;
  const q = findInput.value;
  if (!q) return;
  const positions = docPositions(doc, q);
  if (!positions.length) return;
  const changes = positions.map(([f, t2]) => ({ from: f, to: t2, insert: replaceInput.value }));
  doc.editor.dispatch({ changes });
  markDirty(doc); updateStatus(); updateFindCount();
}

/* all-tabs search */

function scheduleAllSearch() {
  clearTimeout(allSearchTimer);
  allSearchTimer = setTimeout(() => {
    if (searchFolder) void runDiskSearch(true);
    else runAllSearch();
  }, 300);
}

function runAllSearch() {
  const panel = $("#find-results");
  const list = $("#fr-list");
  const head = $("#fr-head");
  if (findScope !== "tabs") {
    panel.classList.add("hidden");
    return;
  }
  const q = findInput.value;
  if (!q) { panel.classList.add("hidden"); return; }
  const results: AllSearchResult[] = [];
  let truncated = false;
  outer:
  for (const d of docs) {
    const text = getText(d);
    const positions = docPositions(d, q);
    const starts: number[] = [0];
    for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) starts.push(i + 1);
    for (const [f, t2] of positions) {
      let lo = 0, hi = starts.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (starts[mid] <= f) lo = mid; else hi = mid - 1;
      }
      const li = lo;
      const lineStart = starts[li];
      const lineEnd = li + 1 < starts.length ? starts[li + 1] - 1 : text.length;
      results.push({
        docId: d.id, name: d.name, ln: li + 1,
        text: text.slice(lineStart, lineEnd),
        from: f, to: t2,
      });
      if (results.length >= 500) { truncated = true; break outer; }
    }
  }
  const tabCount = new Set(results.map(r => r.docId)).size;
  head.textContent = `${results.length}${truncated ? "+" : ""} ${t("match(es)")} ${t("in")} ${tabCount} ${t("tab(s)")}${truncated ? " — " + t("list truncated") : ""}`;
  list.innerHTML = "";
  for (const r of results) {
    const b = document.createElement("button");
    b.className = "fr-row";
    const mStart = Math.max(0, r.from - 40);
    const mEnd = Math.min(r.text.length, r.to + 40);
    const pre = esc(r.text.slice(mStart, r.from));
    const hit = esc(r.text.slice(r.from, r.to));
    const post = esc(r.text.slice(r.to, mEnd));
    b.innerHTML = `<span class="fr-loc">${esc(r.name)}:${r.ln}</span><span class="fr-line">${pre}<mark>${hit}</mark>${post}</span>`;
    b.addEventListener("click", () => {
      const d = byId(r.docId);
      if (!d) return;
      activate(r.docId);
      if (d.viewMode !== "source") setViewMode(d, "source");
      const cur = getText(d);
      const slice = cur.slice(r.from, r.from + (r.to - r.from));
      const eq = findCase ? slice === findInput.value : slice.toLowerCase() === findInput.value.toLowerCase();
      let from = r.from;
      if (!eq) {
        const pos = docPositions(d, findInput.value);
        if (!pos.length) return;
        from = pos[0][0];
      }
      d.editor.focus();
      d.editor.dispatch({
        selection: { anchor: from, head: from + findInput.value.length },
        effects: EditorView.scrollIntoView(from),
      });
    });
    list.appendChild(b);
  }
  panel.classList.remove("hidden");
}

async function replaceAllTabs() {
  const q = findInput.value;
  if (!q) return;
  const jobs: { d: Doc; positions: [number, number][] }[] = [];
  for (const d of docs) {
    const pos = docPositions(d, q);
    if (pos.length) jobs.push({ d, positions: pos });
  }
  const total = jobs.reduce((s, j) => s + j.positions.length, 0);
  if (!total) return;
  const ok = await invoke<boolean>("confirm_action", {
    title: t("HexPad — replace in all tabs"),
    message: tf("Replace {total} occurrence(s) of “{q}” across {n} tab(s)?", { total, q, n: jobs.length }),
  });
  if (!ok) return;
  for (const { d, positions } of jobs) {
    const changes = positions.map(([f, t2]) => ({ from: f, to: t2, insert: replaceInput.value }));
    d.editor.dispatch({ changes });
    markDirty(d);
  }
  scheduleStatus();
  runAllSearch();
}

/* folder (disk) search — continuable */

function setSearchFolder(p: string | null) {
  searchFolder = p; diskSkip = 0; diskMatches = [];
  const pathEl = $("#find-folder-path");
  if (p) {
    pathEl.textContent = p; pathEl.title = p;
    if (findScope !== "folder") setFindScope("folder");
  } else {
    pathEl.textContent = t("No folder selected"); pathEl.title = "";
    $("#find-results").classList.add("hidden");
  }
  scheduleAllSearch();
}
async function runDiskSearch(reset: boolean) {
  if (!searchFolder) return;
  const q = findInput.value;
  const panel = $("#find-results");
  const list = $("#fr-list");
  const head = $("#fr-head");
  if (!q) { panel.classList.add("hidden"); return; }
  if (reset) { diskSkip = 0; diskMatches = []; }
  try {
    const sr = await invoke<SearchInFilesResult>("search_in_files", {
      root: searchFolder, needle: q, caseSensitive: findCase, skip: diskSkip,
    });
    diskMatches = diskMatches.concat(sr.matches);
    diskSkip = sr.nextSkip ?? Number.MAX_SAFE_INTEGER;

    const files = new Set(diskMatches.map(m => m.path)).size;
    const folderName = searchFolder.split(/[\\/]/).pop() ?? searchFolder;
    head.textContent =
      `${diskMatches.length}${sr.nextSkip != null ? "+" : ""} ${t("match(es)")} ${t("in")} ${files} ${t("file(s)")} · ${sr.scanned} ${t("scanned")}` +
      (sr.walkCapped ? " · " + t("folder walk capped") : "") + (findRegex ? " · " + t("literal (folder search ignores regex)") : "") +
      ` · 📁 ${folderName}`;

    list.innerHTML = "";
    for (const m of diskMatches) {
      const b = document.createElement("button");
      b.className = "fr-row";
      const base = m.path.split(/[\\/]/).pop() ?? m.path;
      let lineHtml = esc(m.text);
      if (m.col + q.length <= m.text.length) {
        lineHtml =
          esc(m.text.slice(0, m.col)) +
          "<mark>" + esc(m.text.slice(m.col, m.col + q.length)) + "</mark>" +
          esc(m.text.slice(m.col + q.length));
      }
      b.innerHTML = `<span class="fr-loc" title="${esc(m.path)}">${esc(base)}:${m.line}</span><span class="fr-line">${lineHtml}</span>`;
      b.addEventListener("click", () => void jumpToDiskMatch(m));
      list.appendChild(b);
    }
    if (sr.nextSkip != null) {
      const more = document.createElement("button");
      more.className = "fr-more";
      more.textContent = tf("Show more — scanning continues ({n} files in scope)", { n: sr.totalFiles });
      more.addEventListener("click", () => void runDiskSearch(false));
      list.appendChild(more);
    }
    panel.classList.remove("hidden");
  } catch (e) { console.error(e); }
}

async function jumpToDiskMatch(m: DiskMatch) {
  let d = docs.find(x => x.path === m.path);
  if (!d) {
    try {
      const fp = await invoke<FilePayload>("open_path", { path: m.path });
      d = createDoc(fp);
      pushRecent(m.path);
    } catch { return; }
  }
  activate(d.id);
  if (d.viewMode !== "source") setViewMode(d, "source");
  const q = findInput.value;
  const total = d.editor.state.doc.lines;
  const line = d.editor.state.doc.line(Math.min(Math.max(1, m.line), total));
  let u16 = 0, cp = 0;
  for (const ch of line.text) {
    if (cp >= m.col) break;
    u16 += ch.length;
    cp++;
  }
  const from = Math.min(line.from + u16, line.to);
  const to = Math.min(from + q.length, line.to);
  d.editor.focus();
  d.editor.dispatch({
    selection: { anchor: from, head: to },
    effects: EditorView.scrollIntoView(from),
  });
}

async function replaceInFolder() {
  const q = findInput.value;
  if (!q || !searchFolder) return;
  let sr: SearchInFilesResult;
  try {
    sr = await invoke<SearchInFilesResult>("search_in_files", {
      root: searchFolder, needle: q, caseSensitive: findCase, skip: 0,
    });
  } catch (e) {
    await invoke("show_info", { title: t("HexPad — search failed"), message: String(e) }).catch(() => {});
    return;
  }
  const total = sr.matches.length;
  const files = new Set(sr.matches.map(m => m.path)).size;
  if (!total) return;
  const ok = await invoke<boolean>("confirm_action", {
    title: t("HexPad — replace in folder"),
    message: tf("Replace {total} occurrence(s) of “{q}” in {n} file(s) under “{root}”?\nFiles are written to disk immediately; each file's encoding and line endings are preserved.", { total, q, n: files, root: searchFolder }),
  });
  if (!ok) return;
  try {
    const rr = await invoke<ReplaceInFilesResult>("replace_in_files", {
      root: searchFolder, needle: q, replacement: replaceInput.value, caseSensitive: findCase,
    });
    const occ = rr.results.reduce((s, r) => s + r.count, 0);
    let msg = tf("Replaced {n} occurrence(s) in {m} file(s).", { n: occ, m: rr.results.length });
    if (rr.skipped.length) {
      msg += `\n\n${tf("Skipped {n} file(s) that could not be safely re-encoded:", { n: rr.skipped.length })}\n` +
        rr.skipped.slice(0, 8).map(p => "• " + p).join("\n") +
        (rr.skipped.length > 8 ? `\n${tf("… and {n} more", { n: rr.skipped.length - 8 })}` : "");
    }
    if (rr.incomplete) {
      msg += "\n\n" + t("Read budget reached — not all files were processed.\nRe-running the same replace continues where it left off.");
    }
    await invoke("show_info", { title: t("HexPad — replace in folder"), message: msg }).catch(() => {});
  } catch (e) {
    await invoke("show_info", { title: t("HexPad — replace failed"), message: String(e) }).catch(() => {});
  }
  void runDiskSearch(true);
}

/* ---------- edit commands ---------- */

function doUndo() {
  const d = activeDoc(); if (!d) return;
  if (d.showHex && d.hex.undoStack.length && (d.hexPane.contains(document.activeElement) || d.hex.lastEditInHex)) {
    void hexUndo(d);
    return;
  }
  if (d.viewMode === "rich") document.execCommand("undo");
  else { d.editor.focus(); undoCmd(d.editor); }
}
function doRedo() {
  const d = activeDoc(); if (!d) return;
  if (d.showHex && d.hex.redoStack.length && (d.hexPane.contains(document.activeElement) || d.hex.lastEditInHex)) {
    void hexRedo(d);
    return;
  }
  if (d.viewMode === "rich") document.execCommand("redo");
  else { d.editor.focus(); redoCmd(d.editor); }
}
function doCut() {
  const d = activeDoc(); if (!d) return;
  if (d.viewMode === "rich") document.execCommand("cut");
  else { d.editor.focus(); document.execCommand("cut"); }
}
function doCopy() {
  const d = activeDoc(); if (!d) return;
  if (d.viewMode === "rich") document.execCommand("copy");
  else { d.editor.focus(); document.execCommand("copy"); }
}

async function doPaste() {
  const doc = activeDoc(); if (!doc) return;
  try {
    const txt = await navigator.clipboard.readText();
    if (!txt) return;
    if (doc.viewMode === "rich") {
      doc.richEl.focus();
      document.execCommand("insertText", false, txt);
    } else {
      doc.editor.focus();
      doc.editor.dispatch(doc.editor.state.replaceSelection(txt));
      markDirty(doc); scheduleStatus();
    }
  } catch { /* clipboard permission denied */ }
}

function doSelectAll() {
  const d = activeDoc(); if (!d) return;
  if (d.viewMode === "rich") { d.richEl.focus(); document.execCommand("selectAll"); }
  else {
    d.editor.focus();
    d.editor.dispatch({ selection: { anchor: 0, head: d.editor.state.doc.length } });
  }
}

async function formatJson() {
  const doc = activeDoc();
  if (!doc || doc.format !== "json") return;
  try {
    const parsed = JSON.parse(getText(doc));
    setText(doc, JSON.stringify(parsed, null, 2));
    markDirty(doc); updateStatus();
  } catch (err) {
    await invoke("show_info", { title: t("HexPad — invalid JSON"), message: String(err) });
  }
}

/* ---------- settings / theme / mica ---------- */

function updateThemeQuickButton() {
  const btn = document.getElementById("q-theme") as HTMLButtonElement | null;
  if (!btn) return;
  const dark = effectiveDark();
  btn.innerHTML = svgIcon(dark ? "sun" : "moon");
  const tip = dark ? t("Switch to light theme") : t("Switch to dark theme");
  btn.title = tip;
  btn.setAttribute("aria-label", tip);
  btn.dataset.mode = dark ? "dark" : "light";
}

function toggleQuickTheme() {
  const mode = effectiveDark() ? "light" : "dark";
  const def = resolveThemeDefault(mode === "dark" ? settings.defaultDarkTheme : settings.defaultLightTheme, mode);
  settings.theme = def.themeId;
  if (def.customJson) settings.customThemeJson = def.customJson;
  applyTheme(settings.theme);
  syncCustomThemeOption(settings.customThemeJson);
  const sel = document.getElementById("set-theme") as HTMLSelectElement | null;
  if (sel) sel.value = settings.theme;
  persistSettings();
}

let draftAccentColor = "";
let draftCustomThemeJson = "";

function setThemeStatus(msg: string, kind: "ok" | "err" | "") {
  const el = document.getElementById("set-theme-status");
  if (!el) return;
  if (!msg || !kind) {
    el.textContent = "";
    el.className = "set-theme-status hidden";
    return;
  }
  el.textContent = msg;
  el.className = "set-theme-status " + kind;
}

function syncCustomThemeOption(customJson: string) {
  const opt = document.getElementById("set-theme-custom") as HTMLOptionElement | null;
  if (!opt) return;
  const spec = getCustomTheme(customJson);
  if (spec) {
    opt.classList.remove("hidden");
    opt.textContent = `${t("Custom theme")}: ${spec.name}`;
  } else {
    opt.classList.add("hidden");
    opt.textContent = t("Custom theme");
  }
}

function renderAccentSwatches(selected: string) {
  const host = document.getElementById("set-accent-swatches");
  if (!host) return;
  host.innerHTML = "";
  for (const sw of ACCENT_SWATCHES) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "accent-swatch" + (sw.color ? "" : " default-swatch") + (selected === sw.color ? " active" : "");
    b.dataset.accent = sw.color;
    b.setAttribute("role", "radio");
    b.setAttribute("aria-checked", String(selected === sw.color));
    b.title = t(sw.label);
    b.setAttribute("aria-label", t(sw.label));
    if (sw.color) b.style.background = sw.color;
    else b.textContent = "↺";
    b.addEventListener("click", () => {
      draftAccentColor = sw.color;
      renderAccentSwatches(draftAccentColor);
      const previewTheme = ($("#set-theme") as HTMLSelectElement).value;
      applyThemeEngine(previewTheme, draftAccentColor, draftCustomThemeJson);
      reconfigureEditorThemes();
      updateThemeQuickButton();
    });
    host.appendChild(b);
  }
}

function applyTheme(theme: string) {
  applyThemeEngine(theme, settings.accentColor, settings.customThemeJson);
  reconfigureEditorThemes();
  updateThemeQuickButton();
}

function applySettingsLive() {
  applyTheme(settings.theme);
  $("#statusbar").style.display = settings.showStatusbar ? "flex" : "none";
  for (const d of docs) {
    d.wordWrap = settings.wordWrap;
    d.editor.dispatch({
      effects: [
        d.compTab.reconfigure([EditorState.tabSize.of(settings.tabSize), indentUnit.of("\t")]),
        d.compWrap.reconfigure(settings.wordWrap ? EditorView.lineWrapping : []),
      ],
    });
    setZoom(d, settings.defaultZoom);
    syncExtras(d);
  }
  for (const d of docs) {
    d.editor.dispatch({
      effects: [
        d.compGit.reconfigure(settings.gitGutter && !safeMode ? createGitGutterExt(() => d.path) : []),
        d.compDiskDiff.reconfigure(settings.diskDiffGutter && !safeMode ? diskDiffGutterExt : []),
      ],
    });
    refreshDiskDiff(d);
  }
  if (settings.gitGutter && !safeMode) void gitGutterRefresh();
  updateStatus();
}

function persistSettings() {
  invoke("save_settings", { settings }).catch(console.error);
}

function toggleStatusbar() {
  settings.showStatusbar = !settings.showStatusbar;
  $("#statusbar").style.display = settings.showStatusbar ? "flex" : "none";
  persistSettings();
}

async function applyMica(on: boolean) {
  const root = document.documentElement;
  if (safeMode) { root.removeAttribute("data-mica"); return; }
  try {
    if (on) await getCurrentWindow().setEffects({ effects: [Effect.Mica] });
    else await getCurrentWindow().clearEffects();
    if (on) root.setAttribute("data-mica", "on");
    else root.removeAttribute("data-mica");
  } catch {
    root.removeAttribute("data-mica"); // not supported → stay opaque
  }
}

function selectSettingsTab(key: string) {
  document.querySelectorAll<HTMLButtonElement>(".set-nav-item").forEach(b => {
    const active = b.dataset.setTab === key;
    b.classList.toggle("active", active);
    b.setAttribute("aria-selected", active ? "true" : "false");
  });
  document.querySelectorAll<HTMLElement>(".set-page").forEach(p => {
    p.classList.toggle("active", p.dataset.setPage === key);
  });
}

async function openSettings(tab = "appearance") {
  draftAccentColor = settings.accentColor || "";
  draftCustomThemeJson = settings.customThemeJson || "";
  syncCustomThemeOption(draftCustomThemeJson);
  ($("#set-theme") as HTMLSelectElement).value = settings.theme;
  renderAccentSwatches(draftAccentColor);
  setThemeStatus("", "");
  ($("#set-zoom") as HTMLSelectElement).value = String(settings.defaultZoom);
  ($("#set-tabsize") as HTMLSelectElement).value = String(settings.tabSize);
  ($("#set-wrap") as HTMLInputElement).checked = settings.wordWrap;
  ($("#set-diskdiff") as HTMLInputElement).checked = settings.diskDiffGutter;
  ($("#set-status") as HTMLInputElement).checked = settings.showStatusbar;
  ($("#set-lang") as HTMLSelectElement).value = settings.language;
  ($("#set-mica") as HTMLInputElement).checked = settings.mica;
  ($("#set-tray") as HTMLInputElement).checked = settings.tray;
  ($("#set-minimap") as HTMLInputElement).checked = settings.minimap;
  ($("#set-sticky") as HTMLInputElement).checked = settings.stickyScroll;
  const smEl = document.getElementById("set-sticky-max") as HTMLSelectElement | null;
  if (smEl) smEl.value = String(settings.stickyMaxLines ?? 3);
  ($("#set-git") as HTMLInputElement).checked = settings.gitGutter;
  selectSettingsTab(tab);
  $("#settings-modal").classList.remove("hidden");
  void refreshSettingsLongevity();
}

function closeModals() {
  if (currentLang() !== resolveLang(settings.language)) applyLanguage();
  for (const id of ["settings-modal", "about-modal", "diff-modal", "snippets-modal", "palette-modal", "shortcuts-modal"]) {
    $("#" + id).classList.add("hidden");
  }
  closeV13Modals();
  closeV14Modals();
  closeV180Modals();
  closeV200Modals();
}

function applyLanguage(lang: string = settings.language) {
  switchLanguageLive(resolveLang(lang), () => {
    applyStaticI18n();
    buildToolbar();
    buildMenubarButtons();
    renderPluginToolbarSlot();
    updateToolbar();
    updateThemeQuickButton();
    refreshPluginDockI18n();
    updateStatus();
    rebuildAccelMap();
    renderTabs();
    if (!$("#settings-modal").classList.contains("hidden")) {
      syncCustomThemeOption(draftCustomThemeJson);
      renderAccentSwatches(draftAccentColor);
      void refreshSettingsLongevity();
    }
  });
  if (settings.tray && !safeMode) {
    invoke("set_tray", { enabled: true, showLabel: t("Show HexPad"), quitLabel: t("Exit HexPad") }).catch(() => {});
  }
}

/* ---------- session & autosave ---------- */

function buildSession(): Session {
  return {
    v: 4,
    focusedGroup: Math.max(0, groups.indexOf(focusedGroup)),
    sidebarRoot: sidebarRoot() ?? undefined,
    sidebarExpanded: sidebarRoot() ? [...sbExpandedSnapshot()] : undefined,
    groups: groups.map(g => ({
      activeId: activeInGroup.get(g) ?? null,
      w: groupWidths.get(g),
      docs: (docsByGroup.get(g) ?? []).map(id => {
        const d = byId(id)!;
        const base: SessionDocEntry = d.path
          ? { id, kind: "file", path: d.path }
          : { id, kind: "scratch", name: d.name };
        return { ...base, mode: d.viewMode, hex: d.showHex, hexSide: d.hexSide, zoom: d.zoom, pinned: d.pinned };
      }),
    })),
  };
}

function sbExpandedSnapshot(): string[] {
  // v13 owns the set; expose via a tiny bridge instead of importing internals
  return sidebarExpandedSnapshot();
}

function saveSessionNow(): Promise<void> {
  return invoke("save_session", { json: JSON.stringify(buildSession()) }).catch(() => {}) as Promise<void>;
}

async function applySessionData(sess: Session): Promise<boolean> {
  if (!sess?.groups?.length) return false;
  resetGroups();
  if (sess.sidebarRoot) setSidebarState(sess.sidebarRoot, sess.sidebarExpanded);
  let restored = 0;
  for (const gs of sess.groups) {
    const g = addGroup();
    if (typeof gs.w === "number" && gs.w >= 160) groupWidths.set(g, gs.w);
    for (const sd of gs.docs ?? []) {
      try {
        if (sd.kind === "file" && sd.path) {
          const p = await invoke<FilePayload>("open_path", { path: sd.path });
          if (!(await guardLarge(p))) continue;
          const d = createDoc(p, { id: sd.id, group: g });
          try {
            const backup = await invoke<string | null>("load_backup", { id: sd.id, kind: "dirty" });
            if (backup != null && backup !== getText(d)) {
              setText(d, backup);
              d.dirty = true;
              d.byteLen = new TextEncoder().encode(backup).length;
            }
          } catch { /* no backup */ }
          d.pinned = !!sd.pinned;
          applySessionViewState(d, sd);
          restored++;
        } else if (sd.kind === "scratch") {
          const text = await invoke<string | null>("load_backup", { id: sd.id, kind: "scratch" });
          if (text != null) {
            const d = createDoc(undefined, { id: sd.id, group: g, scratchName: sd.name ?? `Untitled-${sd.id}` });
            setText(d, text);
            if (text.length > 0) d.dirty = true;
            d.pinned = !!sd.pinned;
            applySessionViewState(d, sd);
            restored++;
          }
        }
      } catch { /* file vanished — skip tab */ }
    }
    const ids = docsByGroup.get(g)!;
    if (gs.activeId != null && ids.includes(gs.activeId)) activeInGroup.set(g, gs.activeId);
    else if (ids.length) activeInGroup.set(g, ids[0]);
  }
  if (!restored) {
    if (groups.length) { createDoc(undefined, { group: groups[0] }); return true; }
    resetGroups();
    return false;
  }
  const fg = typeof sess.focusedGroup === "number" ? sess.focusedGroup : 0;
  let target = groups[clamp(fg, 0, groups.length - 1)];
  if (!(docsByGroup.get(target)?.length ?? 0)) {
    target = groups.find(x => (docsByGroup.get(x)?.length ?? 0) > 0) ?? target;
  }
  focusedGroup = target;
  const aid = activeInGroup.get(target);
  const d = aid != null ? byId(aid) : undefined;
  if (d) (d.viewMode === "rich" ? d.richEl : d.editor).focus();
  return true;
}

let sessionTimer: ReturnType<typeof setTimeout> | undefined;
function saveSessionSoon() {
  clearTimeout(sessionTimer);
  sessionTimer = setTimeout(() => saveSessionNow(), 500);
}

async function flushUnsaved() {
  await Promise.all(
    docs
      .filter(d => !d.path || d.dirty)
      .map(d => {
        const kind = d.path ? "dirty" : "scratch";
        return invoke("write_backup", { id: d.id, kind, ext: extOf(d), text: getText(d) }).catch(() => {});
      })
  );
}

function applySessionViewState(d: Doc, sd: SessionDocEntry) {
  if (sd.mode && sd.mode !== "source" && viewModesFor(d.format).includes(sd.mode)) {
    setViewMode(d, sd.mode);
  }
  if (sd.hexSide === "left") {
    d.hexSide = "left";
    d.root.classList.add("hex-left");
  }
  if (sd.hex) openHexPane(d);
  if (typeof sd.zoom === "number" && sd.zoom > 0) setZoom(d, sd.zoom);
}

async function restoreSession(): Promise<boolean> {
  let raw: string | null = null;
  try { raw = await invoke<string | null>("load_session"); } catch { return false; }
  if (!raw) return false;
  let sess: Session;
  try { sess = JSON.parse(raw); } catch { return false; }
  return applySessionData(sess);
}

function pruneBackups() {
  const keep = docs.map(d => `${d.path ? "dirty" : "scratch"}-${d.id}`);
  invoke("prune_backups", { keep }).catch(console.error);
}

/* ---------- quit ---------- */

let titlebarCtl: TitlebarCtl | null = null;

async function tryQuit() {
  for (const d of [...docs]) {
    syncIfRich(d);
  }
  await flushUnsaved();
  await saveSessionNow();
  try {
    await invoke("exit_app");
  } catch {
    try { getCurrentWindow().destroy(); } catch { /* browser mock */ }
  }
}

if (!window.location.hash.startsWith("#snip-overlay") && getCurrentWindow().label === "main") {
  getCurrentWindow().onCloseRequested(async event => {
    event.preventDefault();
    await tryQuit();
  });
}

async function toggleSidebarUI() {
  if (!sidebarVisible() && !sidebarRoot()) {
    try {
      const p = await invoke<string | null>("pick_folder", { start: null });
      if (!p) return;
      setSidebarRoot(p);
    } catch { return; }
  } else {
    toggleSidebar();
  }
  renderLayout();
  updateToolbar();
  saveSessionSoon();
}

/* ---------- pictogram toolbar ---------- */

const ICONS: Record<string, string> = {
  new: '<rect x="3" y="1.5" width="10" height="13" rx="1.5"/><path d="M8 5v6M5 8h6"/>',
  open: '<path d="M1.5 4.5a1 1 0 0 1 1-1H6l1.5 2h6a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-12a1 1 0 0 1-1-1z"/>',
  save: '<path d="M2.5 2.5h8.5l2.5 2.5v8.5h-11z"/><path d="M5 2.5v3.5h5.5V2.5"/><rect x="5" y="8.5" width="6" height="5.5"/>',
  saveas: '<path d="M2.5 2.5h8.5l2.5 2.5v8.5h-11z"/><path d="M5 2.5v3.5h5.5V2.5"/><path d="M10 10.5h3M11.5 9v3"/>',
  undo: '<path d="M3.5 6.5h6a3.5 3.5 0 0 1 0 7H7"/><path d="M6 3.5l-3 3 3 3"/>',
  redo: '<path d="M12.5 6.5h-6a3.5 3.5 0 0 0 0 7H9"/><path d="M10 3.5l3 3-3 3"/>',
  hex: '<path d="M8 1.8l5 2.9v6.6l-5 2.9-5-2.9V4.7z"/><path d="M8 5.2v5.6M5.7 6.5l4.6 2.8M10.3 6.5l-4.6 2.8"/>',
  find: '<circle cx="7" cy="7" r="4.2"/><path d="M10.2 10.2L14 14"/>',
  diff: '<rect x="1.5" y="3" width="5" height="10" rx="1"/><rect x="9.5" y="3" width="5" height="10" rx="1"/><path d="M4 6.5v3M2.5 8h3M11 8h2.5"/>',
  snip: '<path d="M9 1.5L4 8.5h3.5L6.5 14.5 12 7.5H8.5z"/>',
  palette: '<circle cx="7" cy="7" r="4.2"/><path d="M10.2 10.2L14 14"/><path d="M5.2 7h3.6M7 5.2v3.6"/>',
  wrap: '<path d="M2 4h12M2 8h8a2.5 2.5 0 0 1 0 5H6"/><path d="M8 11l-2.5 2L8 15"/>',
  eye: '<path d="M1.5 8s2.5-4.5 6.5-4.5S14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z"/><circle cx="8" cy="8" r="2"/>',
  tree: '<circle cx="8" cy="3" r="1.5"/><circle cx="3.5" cy="12" r="1.5"/><circle cx="12.5" cy="12" r="1.5"/><path d="M8 4.5v2M8 6.5L4 10.5M8 6.5l4 4"/>',
  grid: '<rect x="2" y="2" width="5" height="5" rx="1"/><rect x="9" y="2" width="5" height="5" rx="1"/><rect x="2" y="9" width="5" height="5" rx="1"/><rect x="9" y="9" width="5" height="5" rx="1"/>',
  code: '<path d="M5.5 4L2 8l3.5 4M10.5 4L14 8l-3.5 4"/>',
  sidebar: '<rect x="2" y="2" width="4" height="12" rx="1"/><path d="M8.5 4.5H14M8.5 8H14M8.5 11.5H14"/>',
  sun: '<circle cx="8" cy="8" r="3"/><path d="M8 1.5v1.8M8 12.7v1.8M1.5 8h1.8M12.7 8h1.8M3.4 3.4l1.3 1.3M11.3 11.3l1.3 1.3M12.6 3.4l-1.3 1.3M4.7 11.3l-1.3 1.3"/>',
  moon: '<path d="M13 9.8A5.5 5.5 0 0 1 6.2 3a5.5 5.5 0 1 0 6.8 6.8z"/>',
  tail: '<path d="M2 4h8M2 8h10M2 12h6"/><circle cx="12.5" cy="12" r="2.2"/>',
};

const svgIcon = (name: string) =>
  `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">${ICONS[name] ?? ""}</svg>`;

function buildToolbar() {
  const q = $("#qbuttons");
  q.innerHTML = "";
  const sep = () => {
    const s = document.createElement("span");
    s.className = "tb-sep";
    q.appendChild(s);
  };
  const add = (id: string, icon: string, title: string, onClick: () => void) => {
    const b = document.createElement("button");
    b.className = "qbtn icon";
    b.id = id;
    b.title = title;
    b.setAttribute("aria-label", title);
    b.innerHTML = svgIcon(icon);
    b.addEventListener("click", onClick);
    q.appendChild(b);
    return b;
  };
  add("q-palette", "palette", `${t("Command palette")} (${accelOf("tools.palette") ?? ""})`, openPalette);
  add("q-sidebar", "sidebar", `${t("Folder sidebar")} (${accelOf("view.sidebar") ?? ""})`, () => { void toggleSidebarUI(); });
  add("q-new", "new", `${t("New tab")} (${accelOf("file.new") ?? ""})`, () => createDoc());
  add("q-open", "open", `${t("Open")}… (${accelOf("file.open") ?? ""})`, openFile);
  add("q-save", "save", `${t("Save")} (${accelOf("file.save") ?? ""})`, saveActive);
  add("q-saveas", "saveas", `${t("Save as")}… (${accelOf("file.saveAs") ?? ""})`, saveActiveAs);
  sep();
  add("q-undo", "undo", `${t("Undo")} (${accelOf("edit.undo") ?? ""})`, doUndo);
  add("q-redo", "redo", `${t("Redo")} (${accelOf("edit.redo") ?? ""})`, doRedo);
  sep();
  add("q-view", "view", t("Toggle structured view"), toggleView);
  add("q-wrap", "wrap", t("Word wrap"), toggleWrap);
  add("q-hex", "hex", `${t("Hex view")} (${accelOf("view.hex") ?? ""})`, toggleHex);
  add("q-find", "find", `${t("Find & replace")} (${accelOf("search.find") ?? ""})`, () => openFind(false));
  sep();
  add("q-diff", "diff", `${t("Compare with another tab")} (${accelOf("tools.diff") ?? ""})`, openDiff);
  add("q-snip", "snip", t("Snippets"), openSnippets);
  add("q-tail", "tail", t("Live Log Tail"), () => { void toggleLiveLogTailForActive(); });
  renderPluginToolbarSlot();
  updateToolbar();
}

function renderPluginToolbarSlot() {
  const slot = document.getElementById("plugin-tabbar-slot");
  if (!slot) return;
  slot.innerHTML = "";
  const btns = getPluginToolbarButtons();
  if (!btns.length) {
    slot.classList.add("hidden");
    return;
  }
  slot.classList.remove("hidden");
  for (const bdef of btns) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "g-qbtn plugin-qbtn";
    b.id = `q-plugin-${bdef.id}`;
    b.setAttribute("data-plugin-btn", bdef.id);
    b.setAttribute("data-plugin-id", bdef.pluginId);
    b.title = bdef.title;
    b.setAttribute("aria-label", bdef.title);
    b.innerHTML = bdef.iconSvg;
    // v2.6.4: Dock buttons toggle their panel (open -> expand if minimized -> close if expanded)
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      const dockId = dockIdForToolbarButton(bdef.id, bdef.pluginId);
      if (dockId && isDockPanelActiveVisible(dockId)) {
        closeDockPanel(dockId);
        return;
      }
      if (dockId && isDockPanelOpen(dockId)) {
        openDockPanel(dockId);
        return;
      }
      bdef.onClick();
      syncDockToolbarActive();
    });
    slot.appendChild(b);
  }
  syncDockToolbarActive();
}

const TOOLBAR_DOCK_ALIASES: Record<string, string> = {};
function dockIdForToolbarButton(btnId: string, pluginId: string): string | null {
  for (const cand of [btnId, TOOLBAR_DOCK_ALIASES[btnId], pluginId]) {
    if (cand && (isDockPanelOpen(cand) || isDockPanelActiveVisible(cand))) return cand;
  }
  // not open yet: assume the button id (or plugin id) is the dock id; harmless if not a dock
  return btnId || pluginId || null;
}
function syncDockToolbarActive() {
  document.querySelectorAll<HTMLElement>(".plugin-qbtn[data-plugin-btn]").forEach(b => {
    const id = b.getAttribute("data-plugin-btn") || "";
    const pid = b.getAttribute("data-plugin-id") || "";
    const visible = isDockPanelActiveVisible(id) || isDockPanelActiveVisible(pid);
    const open = isDockPanelOpen(id) || isDockPanelOpen(pid);
    b.classList.toggle("dock-active", open);
    b.classList.toggle("dock-minimized", open && !visible);
    b.setAttribute("aria-pressed", open ? "true" : "false");
  });
}
window.addEventListener("hexpad-dock-changed", () => syncDockToolbarActive());

/* ---------- shortcut registry ---------- */

const DEFAULT_ACCELS: Record<string, string> = {
  "file.new": "Ctrl+T", "file.open": "Ctrl+O", "file.save": "Ctrl+S", "file.saveAs": "Ctrl+Shift+S",
  "file.reload": "F5", "file.print": "Ctrl+Shift+Alt+P",
  "edit.undo": "Ctrl+Z", "edit.redo": "Ctrl+Y", "edit.cut": "Ctrl+X", "edit.copy": "Ctrl+C",
  "edit.paste": "Ctrl+V", "edit.selectAll": "Ctrl+A",
  "view.toggle": "Ctrl+Shift+V", "view.hex": "Ctrl+Shift+X",
  "view.moveTabNext": "Ctrl+PgDn", "view.moveTabPrev": "Ctrl+PgUp",
  "view.group1": "Ctrl+1", "view.group2": "Ctrl+2", "view.group3": "Ctrl+3",
  "view.zoomIn": "Ctrl+=", "view.zoomOut": "Ctrl+-", "view.zoomReset": "Ctrl+0",
  "search.find": "Ctrl+F", "search.replace": "Ctrl+H",
  "tools.diff": "Ctrl+Shift+D", "tools.palette": "Ctrl+Shift+P",
  "tab.close": "Ctrl+W", "tab.cycle": "Ctrl+Tab",
  "view.sidebar": "Ctrl+B", "tools.switcher": "Ctrl+P",
  "view.splitEditor": "Ctrl+\\", "view.minimap": "Ctrl+Shift+M",
  "search.folder": "Ctrl+Shift+F", "search.folderReplace": "Ctrl+Shift+H",
  "tools.macroRec": "Ctrl+Alt+R", "tools.macroPlay": "Ctrl+Alt+P",
};
/* global = we bind it at window level; editor-internal ones (undo/copy/…) are handled by CodeMirror */
const NON_GLOBAL = new Set(["edit.undo", "edit.redo", "edit.cut", "edit.copy", "edit.paste", "edit.selectAll"]);

function accelOf(id: string): string | null {
  if (Object.prototype.hasOwnProperty.call(settings.shortcuts, id)) {
    return settings.shortcuts[id] || null;
  }
  return DEFAULT_ACCELS[id] ?? null;
}

function comboFromEvent(e: KeyboardEvent): string {
  const parts: string[] = [];
  if (e.ctrlKey || e.metaKey) parts.push("Ctrl");
  if (e.altKey) parts.push("Alt");
  if (e.shiftKey) parts.push("Shift");
  let key = e.key;
  if (key === " ") key = "Space";
  else if (key === "PageDown") key = "PgDn";
  else if (key === "PageUp") key = "PgUp";
  else if (key.length === 1) key = key.toUpperCase();
  parts.push(key);
  return parts.join("+");
}

interface ActionDef { id: string; group: string; label: string; global: boolean; enabled?: () => boolean; run: () => void; }

function actionsDef(): ActionDef[] {
  const out: ActionDef[] = [];
  const walk = (menu: string, entries: MenuEntry[]) => {
    for (const en of entries) {
      if (en.children) walk(menu, en.children);
      if (!en.id || !en.action) continue;
      const fn = en.action;
      const enCheck = en.enabled;
      out.push({
        id: en.id,
        group: menu,
        label: typeof en.label === "function" ? en.label() : en.label ?? en.id,
        global: !NON_GLOBAL.has(en.id),
        enabled: enCheck,
        run: () => { if (!enCheck || enCheck()) fn(); },
      });
    }
  };
  for (const [menu, entries] of menus()) walk(menu, entries);
  out.push({ id: "tab.close", group: t("Tabs"), label: t("Close tab"), global: true, run: () => {
    const d = activeDoc();
    if (!d) return;
    if (d.pinned) {
      const list = docsByGroup.get(focusedGroup) ?? [];
      const next = list.find(x => { const dd = byId(x); return dd && !dd.pinned; });
      if (next != null) activate(next);
      return;
    }
    void closeDoc(d.id);
  } });
  out.push({ id: "tab.cycle", group: t("Tabs"), label: t("Cycle tabs"), global: true, run: cycleTab });
  return out;
}

let accelMap = new Map<string, () => void>();

function rebuildAccelMap() {
  const m = new Map<string, () => void>();
  for (const a of actionsDef()) {
    if (!a.global) continue;
    const acc = accelOf(a.id);
    if (acc) m.set(acc, a.run);
  }
  accelMap = m;
}

/* shortcut recorder (capture phase — swallows everything while active) */
window.addEventListener("keydown", (e: KeyboardEvent) => {
  if (!recording) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  if (e.key === "Escape") { cancelRecording(); return; }
  if (e.key === "Delete" || e.key === "Backspace") {
    settings.shortcuts[recording.actionId] = "";
    persistSettings();
    rebuildAccelMap();
    buildToolbar();
    refreshShortcutsList();
    cancelRecording();
    return;
  }
  if (["Control", "Shift", "Alt", "Meta"].includes(e.key)) return;
  const combo = comboFromEvent(e);
  const isFKey = /^F([1-9]|1[0-2])$/.test(e.key);
  if (!(e.ctrlKey || e.metaKey) && !isFKey) {
    const btn = recording.btn;
    btn.textContent = t("Must include Ctrl or use F1–F12");
    setTimeout(() => { if (recording?.btn === btn) btn.textContent = t("Press keys…"); }, 900);
    return;
  }
  settings.shortcuts[recording.actionId] = combo;
  persistSettings();
  rebuildAccelMap();
  buildToolbar();
  refreshShortcutsList();
  cancelRecording();
}, true);

function cancelRecording() {
  if (recording) {
    recording.btn.classList.remove("recording");
    recording = null;
  }
}

function startRecording(actionId: string, btn: HTMLElement) {
  cancelRecording();
  recording = { actionId, btn };
  btn.classList.add("recording");
  btn.textContent = t("Press keys…");
}

function refreshShortcutsList() {
  const list = $("#sc-list");
  const filter = ($("#sc-filter") as HTMLInputElement).value.toLowerCase();
  const comboIds = new Map<string, string[]>();
  for (const a of actionsDef()) {
    const acc = accelOf(a.id);
    if (!acc) continue;
    const arr = comboIds.get(acc) ?? [];
    arr.push(a.id);
    comboIds.set(acc, arr);
  }
  list.innerHTML = "";
  for (const a of actionsDef()) {
    if (filter && !(a.label.toLowerCase().includes(filter) || a.id.includes(filter))) continue;
    const row = document.createElement("div");
    row.className = "sc-row";
    const lab = document.createElement("span");
    lab.className = "sc-label";
    lab.textContent = `${a.group}: ${a.label}`;
    const acc = accelOf(a.id);
    const btn = document.createElement("button");
    btn.className = "sc-accel";
    const others = acc ? (comboIds.get(acc) ?? []).filter(x => x !== a.id).join(", ") : "";
    if (others) btn.classList.add("conflict");
    btn.textContent = acc ?? "—";
    btn.title = t("Click to rebind · Del clears") + (others ? ` ⚠ ${t("conflicts with")} ${others}` : "");
    btn.addEventListener("click", () => startRecording(a.id, btn));
    const reset = document.createElement("button");
    reset.className = "sc-reset";
    reset.textContent = "↺";
    reset.title = t("Reset");
    reset.disabled = !Object.prototype.hasOwnProperty.call(settings.shortcuts, a.id);
    reset.addEventListener("click", () => {
      delete settings.shortcuts[a.id];
      persistSettings();
      rebuildAccelMap();
      buildToolbar();
      refreshShortcutsList();
    });
    row.append(lab, btn, reset);
    list.appendChild(row);
  }
}

function openShortcutsEditor() {
  ($("#sc-filter") as HTMLInputElement).value = "";
  refreshShortcutsList();
  $("#shortcuts-modal").classList.remove("hidden");
  ($("#sc-filter") as HTMLInputElement).focus();
}

/* ---------- command palette ---------- */

let paletteItems: PaletteItem[] = [];
let paletteVisible: PaletteItem[] = [];
let paletteSel = 0;

function fuzzyScore(q: string, text: string): number {
  if (!q) return 1;
  const txt = text.toLowerCase();
  const n = q.toLowerCase();
  let score = 0, ti = 0, streak = 0;
  for (let qi = 0; qi < n.length; qi++) {
    const ch = n[qi];
    const found = txt.indexOf(ch, ti);
    if (found === -1) return -1;
    streak = found === ti ? streak + 1 : 0;
    score += 1 + streak * 2 + ((found === 0 || /[\s(/:]/.test(txt[found - 1] ?? "")) ? 4 : 0);
    ti = found + 1;
  }
  return score + Math.max(0, 20 - text.length / 4);
}

function buildPaletteItems(): PaletteItem[] {
  const items: PaletteItem[] = actionsDef().map(a => ({
    label: `${a.group}: ${a.label}`,
    accel: accelOf(a.id) ?? undefined,
    run: a.run,
  }));
  for (const d of docs) {
    items.push({ label: `${t("Go to tab")}: ${d.name}`, hint: d.path ?? "", run: () => activate(d.id) });
  }
  for (const p of settings.recentFiles.slice(0, 10)) {
    items.push({ label: `${t("Open recent")}: ${p.split(/[\\/]/).pop()}`, hint: p, run: () => void openPathsInto([p], focusedGroup) });
  }
  items.push(...pluginPaletteItems(), ...v200PaletteItems(), ...v230PaletteItems());
  return items;
}

function renderPaletteList() {
  const list = $("#palette-list");
  list.innerHTML = "";
  paletteVisible.forEach((it, i) => {
    const b = document.createElement("button");
    b.className = "pal-item" + (i === paletteSel ? " sel" : "");
    const lab = document.createElement("span");
    lab.className = "pal-label";
    lab.textContent = it.label;
    b.appendChild(lab);
    if (it.accel) {
      const acc = document.createElement("span");
      acc.className = "pal-accel";
      acc.textContent = it.accel;
      b.appendChild(acc);
    }
    if (it.hint) b.title = it.hint;
    b.addEventListener("click", () => { closePalette(); it.run(); });
    b.addEventListener("mouseenter", () => { paletteSel = i; list.querySelectorAll(".pal-item.sel").forEach(el => el.classList.remove("sel")); b.classList.add("sel"); });
    list.appendChild(b);
  });
  const sel = list.querySelector(".pal-item.sel") as HTMLElement | null;
  sel?.scrollIntoView({ block: "nearest" });
}

function renderPaletteFilter() {
  const q = paletteInput.value.trim();
  if (!q) {
    paletteVisible = paletteItems.slice(0, 40);
  } else {
    paletteVisible = paletteItems
      .map(it => ({ it, s: fuzzyScore(q, it.label) }))
      .filter(x => x.s >= 0)
      .sort((a, b) => b.s - a.s)
      .slice(0, 40)
      .map(x => x.it);
  }
  paletteSel = 0;
  renderPaletteList();
}

function openPalette() {
  paletteItems = buildPaletteItems();
  paletteInput.value = "";
  paletteSel = 0;
  renderPaletteFilter();
  $("#palette-modal").classList.remove("hidden");
  paletteInput.focus();
}

function closePalette() {
  $("#palette-modal").classList.add("hidden");
}

paletteInput.addEventListener("input", renderPaletteFilter);
paletteInput.addEventListener("keydown", e => {
  if (e.key === "ArrowDown") {
    e.preventDefault(); e.stopPropagation();
    paletteSel = Math.min(paletteSel + 1, paletteVisible.length - 1);
    renderPaletteList();
  } else if (e.key === "ArrowUp") {
    e.preventDefault(); e.stopPropagation();
    paletteSel = Math.max(paletteSel - 1, 0);
    renderPaletteList();
  } else if (e.key === "Enter") {
    e.preventDefault(); e.stopPropagation();
    const it = paletteVisible[paletteSel];
    if (it) { closePalette(); it.run(); }
  }
});

/* ---------- menubar ---------- */

function menus(): [string, MenuEntry[]][] {
  const recentPaths = settings.recentFiles.slice(0, 10);
  const baseCount = new Map<string, number>();
  for (const p of recentPaths) {
    const b = p.split(/[\\/]/).pop() ?? p;
    baseCount.set(b, (baseCount.get(b) ?? 0) + 1);
  }
  const recentChildren: MenuEntry[] = recentPaths.length
    ? recentPaths.map((p): MenuEntry => {
        const segs = p.split(/[\\/]/);
        const base = segs.pop() ?? p;
        const parent = segs.pop() ?? "";
        return {
          label: (baseCount.get(base) ?? 0) > 1 && parent ? `${base} — ${parent}` : base,
          title: p,
          action: () => { void openPathsInto([p], focusedGroup); },
        };
      })
    : [{ label: t("No recent files"), enabled: () => false }];

  const savedWs = workspaceMenuEntries();
  const wsChildren: MenuEntry[] = [
    { label: t("Open Folder as Workspace…"), action: async () => {
      try {
        const p = await invoke<string | null>("pick_folder", { start: null });
        if (p) { setSidebarRoot(p); renderLayout(); saveSessionSoon(); void gitRefresh(); }
      } catch { /* cancelled */ }
    } },
    { label: t("Save current workspace…"), action: openWorkspaceSaveModal },
    { sep: true },
    ...(savedWs.length
      ? savedWs.map(w => ({ label: w.label, action: w.action }))
      : [{ label: t("No saved workspaces"), enabled: () => false }]),
  ];

  return [
    [t("File"), [
      { id: "file.new", label: t("New Tab"), accel: accelOf("file.new") ?? undefined, action: () => createDoc() },
      { id: "file.newWindow", label: t("New Window"), action: () => { void openNewWindow(); } },
      { id: "file.open", label: t("Open…"), accel: accelOf("file.open") ?? undefined, action: openFile },
      { label: t("Open Special"), children: [
        { id: "file.openLarge", label: t("Large-File Mode…"), action: () => { void openFileInLargeMode(); } },
        { id: "file.openTail", label: t("Live Log Tail…"), action: () => { void openLiveLogTailTab(); } },
        ...(() => {
          const items = getPluginMenuItems("file.openSpecial");
          return items.length ? [{ sep: true } as MenuEntry, ...items.map(it => ({ id: it.id, label: it.label, accel: it.accel, action: it.action }))] : [];
        })(),
      ] },
      ...(() => {
        const items = getPluginMenuItems("file");
        return items.length ? [...items.map(it => ({ id: it.id, label: it.label, accel: it.accel, action: it.action }))] : [];
      })(),
      { label: t("Recent Files"), children: recentChildren },
      { label: t("Workspaces"), children: wsChildren },
      { sep: true },
      { id: "file.save", label: t("Save"), accel: accelOf("file.save") ?? undefined, action: saveActive },
      { id: "file.saveAs", label: t("Save As…"), accel: accelOf("file.saveAs") ?? undefined, action: saveActiveAs },
      { id: "file.close", label: t("Close Tab"), accel: "Ctrl+W", action: () => { const d = activeDoc(); if (d) void closeDoc(d.id); }, enabled: () => !!activeDoc() },
      { label: t("Export & Snapshots"), children: [
        { label: t("Export as HTML…"), action: exportHtml, enabled: () => activeDoc()?.format === "markdown" },
        { id: "file.exportPdf", label: t("Export as PDF…"), action: exportPdf, enabled: () => !!activeDoc() },
        { sep: true },
        { id: "file.snapshots", label: t("Version Snapshots…"), action: () => { void openSnapshotsModal(); }, enabled: () => !!activeDoc() },
        { id: "file.reload", label: t("Reload from Disk"), accel: accelOf("file.reload") ?? undefined, action: reloadActive, enabled: () => !!activeDoc()?.path },
      ] },
      { sep: true },
      {
        label: t("Encoding"),
        children: [
          ...ENCODING_OPTIONS.map(opt => ({
            label: opt.label,
            checked: () => activeDoc()?.encoding === opt.id,
            action: () => { const d = activeDoc(); if (d) setDocEncoding(d, opt.id); },
          })),
          { sep: true },
          ...ENCODING_OPTIONS.map(opt => ({
            label: tf("Reopen as {enc}", { enc: opt.label }),
            enabled: () => !!activeDoc()?.path,
            action: () => { const d = activeDoc(); if (d) void reopenDocWithEncoding(d, opt.id); },
          })),
        ],
      },
      {
        label: t("Line Endings (EOL)"),
        children: EOL_OPTIONS.map(opt => ({
          label: opt.label,
          checked: () => activeDoc()?.eol === opt.id,
          action: () => { const d = activeDoc(); if (d) setDocEol(d, opt.id); },
        })),
      },
      { sep: true },
      { id: "file.print", label: t("Print"), accel: accelOf("file.print") ?? undefined, action: doPrint },
      { sep: true },
      { label: t("Settings…"), action: openSettings },
      { label: t("Exit"), action: tryQuit },
    ]],
    [t("Edit"), [
      { id: "edit.undo", label: t("Undo"), accel: accelOf("edit.undo") ?? undefined, action: doUndo },
      { id: "edit.redo", label: t("Redo"), accel: accelOf("edit.redo") ?? undefined, action: doRedo },
      { sep: true },
      { id: "edit.cut", label: t("Cut"), accel: accelOf("edit.cut") ?? undefined, action: doCut },
      { id: "edit.copy", label: t("Copy"), accel: accelOf("edit.copy") ?? undefined, action: doCopy },
      { id: "edit.paste", label: t("Paste"), accel: accelOf("edit.paste") ?? undefined, action: doPaste },
      { id: "edit.selectAll", label: t("Select All"), accel: accelOf("edit.selectAll") ?? undefined, action: doSelectAll },
      { label: t("Select Next Occurrence"), accel: "Ctrl+D", action: () => { const d = activeDoc(); if (d) { selectNextOccurrence(d.editor); d.editor.focus(); } } },
      { sep: true },
      { label: t("Bookmarks"), children: [
        { label: t("Toggle Bookmark"), accel: "Ctrl+F2", action: () => { const d = activeDoc(); if (d) toggleBookmark(d.editor); } },
        { label: t("Next Bookmark"), accel: "F2", action: () => { const d = activeDoc(); if (d) nextBookmark(d.editor); } },
        { label: t("Previous Bookmark"), accel: "Shift+F2", action: () => { const d = activeDoc(); if (d) prevBookmark(d.editor); } },
        { sep: true },
        { label: t("Copy Bookmarked Lines"), action: () => { const d = activeDoc(); if (!d) return; const txt = getBookmarkedText(d.editor); if (txt) { void navigator.clipboard.writeText(txt).catch(() => {}); showV200Toast(t("Bookmarked lines copied")); } } },
        { label: t("Extract Bookmarked Lines to New Tab"), action: () => { const d = activeDoc(); if (!d) return; const txt = getBookmarkedText(d.editor); if (!txt) return; const nd = createDoc(undefined, { scratchName: `bookmarks-${d.name}` }); setText(nd, txt); markDirty(nd); activate(nd.id); } },
        { label: t("Delete Bookmarked Lines"), action: () => { const d = activeDoc(); if (!d) return; const n = deleteBookmarkedLines(d.editor); if (n) showV200Toast(`${n} ${t("bookmarked lines deleted")}`); } },
        { sep: true },
        { label: t("Clear All Bookmarks"), action: () => { const d = activeDoc(); if (d) clearBookmarks(d.editor); } },
      ] },
      { sep: true },
      { label: t("Line Tools"), children: [
        { id: "edit.sortAsc", label: t("Sort Lines A–Z"), action: () => runActiveLineTool("sortAsc"), enabled: () => !!activeDoc() },
        { id: "edit.sortDesc", label: t("Sort Lines Z–A"), action: () => runActiveLineTool("sortDesc"), enabled: () => !!activeDoc() },
        { id: "edit.removeDuplicates", label: t("Remove Duplicate Lines"), action: () => runActiveLineTool("removeDuplicates"), enabled: () => !!activeDoc() },
        { id: "edit.joinLines", label: t("Join Lines"), action: () => runActiveLineTool("joinLines"), enabled: () => !!activeDoc() },
        { id: "edit.trimTrailing", label: t("Trim Trailing Whitespace"), action: () => runActiveLineTool("trimTrailing"), enabled: () => !!activeDoc() },
      ] },
      { label: t("Format JSON"), action: formatJson, enabled: () => activeDoc()?.format === "json" },
      { label: t("Writing Direction"), children: [
        { id: "edit.dir.ltr", label: t("Left-to-Right (LTR)"), checked: () => (activeDoc()?.textDir ?? "ltr") !== "rtl", enabled: () => !!activeDoc(), action: () => { const d = activeDoc(); if (d) setDocTextDir(d, "ltr"); } },
        { id: "edit.dir.rtl", label: t("Right-to-Left (RTL)"), checked: () => activeDoc()?.textDir === "rtl", enabled: () => !!activeDoc(), action: () => { const d = activeDoc(); if (d) setDocTextDir(d, "rtl"); } },
      ] },
      ...(() => {
        const items = getPluginMenuItems("edit");
        return items.length ? [{ sep: true } as MenuEntry, ...items.map(it => ({ id: it.id, label: it.label, accel: it.accel, action: it.action }))] : [];
      })(),
    ]],
    [t("View"), [
      { id: "view.toggle", label: t("Toggle View"), accel: accelOf("view.toggle") ?? undefined, action: toggleView },
      { label: t("View Mode"), children: [
        { label: t("Source View"), action: () => { const d = activeDoc(); if (d) setViewMode(d, "source"); }, enabled: () => !!activeDoc(), checked: () => activeDoc()?.viewMode === "source" },
        { label: t("Rich View (Markdown/HTML)"), action: () => { const d = activeDoc(); if (d) setViewMode(d, "rich"); }, enabled: () => { const d = activeDoc(); return !!d && (d.format === "markdown" || d.format === "html"); }, checked: () => activeDoc()?.viewMode === "rich" },
        { label: t("Tree View (JSON)"), action: () => { const d = activeDoc(); if (d) setViewMode(d, "tree"); }, enabled: () => activeDoc()?.format === "json", checked: () => activeDoc()?.viewMode === "tree" },
        { label: t("Grid View (CSV)"), action: () => { const d = activeDoc(); if (d) setViewMode(d, "grid"); }, enabled: () => activeDoc()?.format === "csv", checked: () => activeDoc()?.viewMode === "grid" },
      ] },
      { sep: true },
      { id: "view.hex", label: t("Hex View"), accel: accelOf("view.hex") ?? undefined, action: toggleHex, checked: () => !!activeDoc()?.showHex, enabled: () => !!activeDoc() },
      {
        label: () => activeDoc()?.hexSide === "left" ? t("Hex Panel: Move Right") : t("Hex Panel: Move Left"),
        action: () => { const d = activeDoc(); if (d) toggleHexSide(d); },
        enabled: () => !!activeDoc()?.showHex,
      },
      { sep: true },
      { id: "view.splitEditor", label: t("Split Editor (Side-by-Side)"), accel: accelOf("view.splitEditor") ?? undefined, checked: () => groups.length > 1, action: toggleSplitEditor },
      { label: t("Groups"), children: [
        { id: "view.splitSyncScroll", label: t("Split Sync-Scroll"), checked: () => isSplitSyncScroll(), enabled: () => groups.length > 1, action: () => { setSplitSyncScroll(!isSplitSyncScroll()); renderLayout(); } },
        { id: "view.splitLiveDiff", label: t("Split Live-Diff Highlight"), checked: () => isSplitLiveDiff(), enabled: () => groups.length > 1, action: () => { setSplitLiveDiff(!isSplitLiveDiff()); renderLayout(); } },
        { id: "view.mergeGroups", label: t("Merge All Groups"), enabled: () => groups.length > 1, action: mergeAllGroups },
        { sep: true },
        { id: "view.moveTabNext", label: t("Move Tab to Next Group"), accel: accelOf("view.moveTabNext") ?? undefined, action: moveTabToOtherGroup, enabled: () => !!activeDoc() },
        { id: "view.moveTabPrev", label: t("Move Tab to Previous Group"), accel: accelOf("view.moveTabPrev") ?? undefined, action: moveTabToPreviousGroup, enabled: () => !!activeDoc() },
        { sep: true },
        { id: "view.group1", label: t("Focus Group 1"), accel: accelOf("view.group1") ?? undefined, action: () => focusGroupByIndex(0), enabled: () => groups.length >= 1 },
        { id: "view.group2", label: t("Focus Group 2"), accel: accelOf("view.group2") ?? undefined, action: () => focusGroupByIndex(1), enabled: () => groups.length >= 2 },
        { id: "view.group3", label: t("Focus Group 3"), accel: accelOf("view.group3") ?? undefined, action: () => focusGroupByIndex(2), enabled: () => groups.length >= 3 },
      ] },
      { label: t("Zoom"), children: [
        { id: "view.zoomIn", label: t("Zoom In"), accel: accelOf("view.zoomIn") ?? undefined, action: () => zoomBy(1.1) },
        { id: "view.zoomOut", label: t("Zoom Out"), accel: accelOf("view.zoomOut") ?? undefined, action: () => zoomBy(1 / 1.1) },
        { id: "view.zoomReset", label: t("Reset Zoom"), accel: accelOf("view.zoomReset") ?? undefined, action: () => { const d = activeDoc(); if (d) setZoom(d, 1); } },
      ] },
      { sep: true },
      { label: t("Word Wrap"), checked: () => !!activeDoc()?.wordWrap, action: toggleWrap, enabled: () => !!activeDoc() },
      { id: "view.minimap", label: t("Minimap"), accel: accelOf("view.minimap") ?? undefined, checked: () => settings.minimap, action: () => { settings.minimap = !settings.minimap; applySettingsLive(); persistSettings(); } },
      { label: t("Sticky Scroll"), checked: () => settings.stickyScroll, action: () => { settings.stickyScroll = !settings.stickyScroll; applySettingsLive(); persistSettings(); } },
      { label: t("Git Gutter"), checked: () => settings.gitGutter, action: () => { settings.gitGutter = !settings.gitGutter; applySettingsLive(); persistSettings(); if (settings.gitGutter) void gitGutterRefresh(); } },
      { label: t("Next Git Change"), accel: "Alt+F5", action: () => { const d = activeDoc(); if (d) jumpToGitHunk(d.editor, 1); }, enabled: () => settings.gitGutter },
      { label: t("Previous Git Change"), accel: "Shift+Alt+F5", action: () => { const d = activeDoc(); if (d) jumpToGitHunk(d.editor, -1); }, enabled: () => settings.gitGutter },
      { label: t("Disk Diff Gutter"), checked: () => settings.diskDiffGutter, action: () => { settings.diskDiffGutter = !settings.diskDiffGutter; applySettingsLive(); persistSettings(); } },
      { sep: true },
      { label: t("Theme Editor…"), action: openVisualThemeEditor },
      { id: "view.sidebar", label: t("Folder sidebar"), accel: accelOf("view.sidebar") ?? undefined, checked: sidebarVisible, action: () => { void toggleSidebarUI(); } },
      { label: t("Status Bar"), checked: () => settings.showStatusbar, action: toggleStatusbar },
      ...(() => {
        const items = getPluginMenuItems("view");
        return items.length ? [{ sep: true } as MenuEntry, ...items.map(it => ({ id: it.id, label: it.label, accel: it.accel, action: it.action }))] : [];
      })(),
    ]],
    [t("Tools"), [
      { id: "tools.palette", label: t("Command Palette…"), accel: accelOf("tools.palette") ?? undefined, action: openPalette },
      { id: "tools.switcher", label: t("Quick Open…"), accel: accelOf("tools.switcher") ?? undefined, action: openQuickOpenPalette },
      { label: t("Keyboard Shortcuts…"), action: openShortcutsEditor },
      { label: t("Compare & Merge"), children: [
        { id: "tools.diff", label: t("Compare with Another Tab…"), accel: accelOf("tools.diff") ?? undefined, action: openDiff, enabled: () => docs.length >= 2 },
        { label: t("3-Way Merge (diff3)…"), action: openMerge3, enabled: () => docs.length >= 2 },
        { label: t("JSON Structural Diff…"), action: () => openStructuredDiff("json"), enabled: () => docs.length >= 2 },
        { label: t("CSV Structural Diff…"), action: () => openStructuredDiff("csv"), enabled: () => docs.length >= 2 },
      ] },
      { id: "tools.plugins", label: t("Plugins & Extensions…"), action: () => void openPluginManager() },
      { label: t("Installed Plugins & Panels"), children: (() => {
        const active = getActivePluginMenuEntries();
        const extra = getPluginMenuItems("plugins").map(it => ({ id: it.id, label: it.label, accel: it.accel, action: it.action }));
        const combined = [...active, ...extra];
        return combined.length
          ? combined
          : [{ label: t("No plugins installed — Open Plugin Manager…"), action: () => void openPluginManager("catalog") }];
      })() },
      ...(() => {
        const items = getPluginMenuItems("tools");
        return items.length ? [{ sep: true } as MenuEntry, ...items.map(it => ({ id: it.id, label: it.label, accel: it.accel, action: it.action })), { sep: true } as MenuEntry] : [];
      })(),
      { id: "tools.macros", label: t("Macro Recorder…"), action: openMacroModal },
      { id: "tools.macroRec", label: t("Start / Stop Macro Recording"), accel: accelOf("tools.macroRec") ?? undefined, action: () => { const on = toggleMacroRecordingQuick(); showV200Toast(on ? t("Macro recording started") : t("Macro recording stopped")); } },
      { id: "tools.macroPlay", label: t("Play Last Macro"), accel: accelOf("tools.macroPlay") ?? undefined, action: () => { const r = playLastMacroQuick(); showV200Toast(r.message); } },
      { id: "tools.jsonSchema", label: t("Validate JSON Schema…"), action: openJsonSchemaModal, enabled: () => !!activeDoc() },
      { sep: true },
      { id: "tools.tail", label: t("Live Log Tail"), action: () => { void toggleLiveLogTailForActive(); } },
      { label: t("Snippets…"), action: openSnippets },
    ]],
    [t("Search"), [
      { id: "search.find", label: t("Find…"), accel: accelOf("search.find") ?? undefined, action: () => openFind(false) },
      { id: "search.replace", label: t("Replace…"), accel: accelOf("search.replace") ?? undefined, action: () => openFind(true) },
      { label: t("Search All Tabs"), action: () => { openFind(false); setFindScope("tabs"); } },
      { id: "search.folder", label: t("Search in Folder…"), accel: accelOf("search.folder") ?? undefined, action: async () => {
        openFind(false);
        const root = sidebarRoot();
        if (root) { setSearchFolder(root); return; }
        try {
          const p = await invoke<string | null>("pick_folder", { start: null });
          if (p) setSearchFolder(p);
        } catch { /* cancelled */ }
      } },
      { id: "search.folderReplace", label: t("Replace in Folder…"), accel: accelOf("search.folderReplace") ?? undefined, action: async () => {
        openFind(true);
        const root = sidebarRoot();
        if (root) { setSearchFolder(root); return; }
        try {
          const p = await invoke<string | null>("pick_folder", { start: null });
          if (p) setSearchFolder(p);
        } catch { /* cancelled */ }
      } },
    ]],
    [t("Help"), [
      { id: "help.diagnostics", label: t("Diagnostics & Recovery…"), action: () => { void openDiagnosticsModal(); } },
      { label: t("Crash Reports Folder"), action: () => { invoke("open_crash_dir").catch(console.error); } },
      { sep: true },
      { label: t("About HexPad"), action: () => $("#about-modal").classList.remove("hidden") },
    ]],
  ];
}

let openDropdown: HTMLElement | null = null;
let openDropdownWrap: HTMLElement | null = null;
let openedByHover = false;

function closeMenus() {
  openDropdown?.remove();
  openDropdown = null;
  openDropdownWrap?.classList.remove("open");
  openDropdownWrap = null;
  openedByHover = false;
}

function dedupeMenuEntries(entries: MenuEntry[]): MenuEntry[] {
  const seenIds = new Set<string>();
  const seenLabels = new Set<string>();
  const out: MenuEntry[] = [];
  for (const en of entries) {
    if (en.sep) {
      if (out.length > 0 && !out[out.length - 1].sep) out.push(en);
      continue;
    }
    const rawLabel = typeof en.label === "function" ? en.label() : (en.label ?? "");
    const normLabel = rawLabel.replace(/^[\p{Emoji}\p{Extended_Pictographic}\u200D\uFE0F\s]+/u, "").trim().toLowerCase();
    if (en.id && seenIds.has(en.id)) continue;
    if (normLabel && seenLabels.has(normLabel)) continue;
    if (en.id) seenIds.add(en.id);
    if (normLabel) seenLabels.add(normLabel);
    out.push(en);
  }
  while (out.length > 0 && out[out.length - 1].sep) out.pop();
  return out;
}

function buildDropdownEl(entries: MenuEntry[], isSub = false): HTMLDivElement {
  const dd = document.createElement("div");
  dd.className = "dropdown" + (isSub ? " submenu" : "");
  let activeSub: HTMLElement | null = null;
  const closeSub = () => { activeSub?.remove(); activeSub = null; };

  for (const en of dedupeMenuEntries(entries)) {
    if (en.sep) {
      const s = document.createElement("div");
      s.className = "dd-sep";
      dd.appendChild(s);
      continue;
    }
    if (en.children) {
      const sw = document.createElement("div");
      sw.className = "dd-subwrap";
      const it = document.createElement("button");
      it.className = "dd-item";
      const disabled = en.enabled ? !en.enabled() : false;
      if (disabled) it.classList.add("disabled");
      const chk = document.createElement("span");
      chk.className = "dd-check";
      const lab = document.createElement("span");
      lab.className = "dd-label";
      lab.textContent = typeof en.label === "function" ? en.label() : en.label ?? "";
      const arr = document.createElement("span");
      arr.className = "dd-arrow";
      arr.textContent = "▸";
      it.append(chk, lab, arr);
      const openSub = () => {
        if (disabled) return;
        closeSub();
        const sub = buildDropdownEl(en.children!, true);
        sw.appendChild(sub);
        const r = sub.getBoundingClientRect();
        if (r.right > window.innerWidth - 8) sub.classList.add("flip-left");
        activeSub = sub;
      };
      sw.addEventListener("mouseenter", openSub);
      it.addEventListener("mousedown", e => e.preventDefault());
      it.addEventListener("click", e => { e.stopPropagation(); openSub(); });
      sw.appendChild(it);
      dd.appendChild(sw);
      continue;
    }
    const it = document.createElement("button");
    it.className = "dd-item";
    const disabled = en.enabled ? !en.enabled() : false;
    if (disabled) it.classList.add("disabled");
    if (en.title) it.title = en.title;
    const chk = document.createElement("span");
    chk.className = "dd-check";
    chk.textContent = en.checked?.() ? "✓" : "";
    const lab = document.createElement("span");
    lab.className = "dd-label";
    lab.textContent = typeof en.label === "function" ? en.label() : en.label ?? "";
    const acc = document.createElement("span");
    acc.className = "dd-accel";
    acc.textContent = en.accel ?? "";
    it.append(chk, lab, acc);
    it.addEventListener("mouseenter", closeSub);
    it.addEventListener("mousedown", e => e.preventDefault());
    it.addEventListener("click", () => { if (disabled) return; closeMenus(); en.action?.(); });
    dd.appendChild(it);
  }
  return dd;
}

function openMenu(wrap: HTMLElement, entries: MenuEntry[], viaHover = false) {
  closeMenus();
  const dd = buildDropdownEl(entries, false);
  wrap.appendChild(dd);
  wrap.classList.add("open");
  openDropdown = dd;
  openDropdownWrap = wrap;
  openedByHover = viaHover;
}

function buildMenubarButtons() {
  const mb = $("#menubar");
  mb.querySelectorAll(".menu-wrap, .menu-btn").forEach(b => b.remove());
  const spacer = mb.querySelector(".tb-spacer") as HTMLElement;
  for (const [name] of menus()) {
    const wrap = document.createElement("div");
    wrap.className = "menu-wrap";
    const b = document.createElement("button");
    b.className = "menu-btn";
    b.textContent = name;
    b.addEventListener("mousedown", e => e.preventDefault());
    const entriesFor = () => menus().find(m => m[0] === name)![1];
    b.addEventListener("click", () => {
      if (openDropdownWrap === wrap) {
        if (openedByHover) { openedByHover = false; return; }
        closeMenus();
      } else {
        openMenu(wrap, entriesFor(), false);
      }
    });
    b.addEventListener("mouseenter", () => {
      if (openDropdown && openDropdownWrap !== wrap) openMenu(wrap, entriesFor(), true);
    });
    wrap.appendChild(b);
    mb.insertBefore(wrap, spacer);
  }
}

document.addEventListener("click", e => {
  if (!(e.target as HTMLElement).closest("#menubar")) closeMenus();
});

/* ---------- context menus ---------- */

let ctxEl: HTMLDivElement | null = null;
function closeCtx() { ctxEl?.remove(); ctxEl = null; }

function showCtx(x: number, y: number, items: CtxItem[]) {
  closeCtx();
  closeMenus();
  const dd = document.createElement("div");
  dd.className = "ctx";
  for (const it of items) {
    if (it.sep) {
      const s = document.createElement("div");
      s.className = "dd-sep";
      dd.appendChild(s);
      continue;
    }
    const b = document.createElement("button");
    b.className = "dd-item" + (it.disabled ? " disabled" : "");
    const chk = document.createElement("span");
    chk.className = "dd-check";
    const lab = document.createElement("span");
    lab.className = "dd-label";
    lab.textContent = it.label ?? "";
    const acc = document.createElement("span");
    acc.className = "dd-accel";
    acc.textContent = it.accel ?? "";
    b.append(chk, lab, acc);
    b.addEventListener("click", () => { if (it.disabled) return; closeCtx(); it.action?.(); });
    dd.appendChild(b);
  }
  document.body.appendChild(dd);
  const r = dd.getBoundingClientRect();
  dd.style.left = `${Math.max(4, Math.min(x, window.innerWidth - r.width - 8))}px`;
  dd.style.top = `${Math.max(4, Math.min(y, window.innerHeight - r.height - 8))}px`;
  ctxEl = dd;
}

document.addEventListener("pointerdown", e => {
  if (ctxEl && !ctxEl.contains(e.target as Node)) closeCtx();
}, true);
document.addEventListener("contextmenu", e => {
  if (!(e.target as HTMLElement).closest(".tab") &&
      !(e.target as HTMLElement).closest(".group-tabs") &&
      !(e.target as HTMLElement).closest(".group-empty") &&
      !(e.target as HTMLElement).closest(".csv-table") &&
      !(e.target as HTMLElement).closest(".tree-view")) {
    closeCtx(); closeMenus();
  }
}, true);

/* ---------- statusbar encoding & EOL popups ---------- */
$("#st-enc").addEventListener("click", () => {
  const d = activeDoc(); if (!d) return;
  openEncodingPopup($("#st-enc"), d.encoding, !!d.path, enc => setDocEncoding(d, enc), enc => { void reopenDocWithEncoding(d, enc); });
});
$("#st-eol").addEventListener("click", () => {
  const d = activeDoc(); if (!d) return;
  openEolPopup($("#st-eol"), d.eol, eol => setDocEol(d, eol));
});

/* ---------- find bar / modal wiring ---------- */
findInput.addEventListener("input", () => { updateFindCount(); scheduleAllSearch(); });
for (const el of [findInput, replaceInput]) {
  el.addEventListener("keydown", e => {
    if (e.key === "Enter") { e.preventDefault(); findNext(e.shiftKey ? -1 : 1); }
    if (e.key === "Escape") closeFind();
  });
}
$("#find-toggle-replace").addEventListener("click", () => {
  const open = $("#find-replace-row").classList.contains("hidden");
  setReplaceExpanded(open); if (open) replaceInput.focus();
});
$("#find-next").addEventListener("click", () => findNext(1));
$("#find-prev").addEventListener("click", () => findNext(-1));
$("#find-case").addEventListener("click", () => { findCase = !findCase; $("#find-case").setAttribute("aria-pressed", String(findCase)); updateFindCount(); scheduleAllSearch(); });
$("#find-word").addEventListener("click", () => { findWord = !findWord; $("#find-word").setAttribute("aria-pressed", String(findWord)); updateFindCount(); scheduleAllSearch(); });
$("#find-regex").addEventListener("click", () => { findRegex = !findRegex; $("#find-regex").setAttribute("aria-pressed", String(findRegex)); updateFindCount(); scheduleAllSearch(); });
document.querySelectorAll<HTMLButtonElement>(".find-scope-pill").forEach(btn => {
  btn.addEventListener("click", () => setFindScope((btn.dataset.scope ?? "doc") as "doc" | "tabs" | "folder"));
});
$("#find-folder").addEventListener("click", async () => {
  try { const p = await invoke<string | null>("pick_folder", { start: sidebarRoot() }); if (p) setSearchFolder(p); } catch { /* cancelled */ }
});
$("#find-replace").addEventListener("click", replaceOne);
$("#find-replace-all").addEventListener("click", () => {
  if (findScope === "folder" && searchFolder) { void replaceInFolder(); return; }
  if (findScope === "tabs") { void replaceAllTabs(); return; }
  replaceAll();
});
$("#find-close").addEventListener("click", closeFind);
$("#sc-filter").addEventListener("input", refreshShortcutsList);
 $("#sc-reset-all").addEventListener("click", () => {
  settings.shortcuts = {};
  persistSettings();
  rebuildAccelMap();
  buildToolbar();
  refreshShortcutsList();
});
 $("#sc-close").addEventListener("click", closeModals);

 $("#set-save").addEventListener("click", async () => {
  settings.theme = ($("#set-theme") as HTMLSelectElement).value;
  settings.accentColor = draftAccentColor;
  settings.customThemeJson = draftCustomThemeJson;
  settings.defaultZoom = parseFloat(($("#set-zoom") as HTMLSelectElement).value);
  settings.tabSize = parseInt(($("#set-tabsize") as HTMLSelectElement).value, 10);
  settings.wordWrap = ($("#set-wrap") as HTMLInputElement).checked;
  settings.diskDiffGutter = ($("#set-diskdiff") as HTMLInputElement).checked;
  settings.showStatusbar = ($("#set-status") as HTMLInputElement).checked;
  settings.language = ($("#set-lang") as HTMLSelectElement).value;
  settings.mica = ($("#set-mica") as HTMLInputElement).checked;
  settings.tray = ($("#set-tray") as HTMLInputElement).checked;
  settings.minimap = ($("#set-minimap") as HTMLInputElement).checked;
  settings.stickyScroll = ($("#set-sticky") as HTMLInputElement).checked;
  const smEl2 = document.getElementById("set-sticky-max") as HTMLSelectElement | null;
  if (smEl2) settings.stickyMaxLines = Math.max(1, Math.min(5, Number(smEl2.value) || 3));
  settings.gitGutter = ($("#set-git") as HTMLInputElement).checked;
  applyLanguage();
  applySettingsLive();
  persistSettings();
  setSwitcherRecents(settings.recentFiles);

  void applyMica(settings.mica);
  invoke("set_tray", { enabled: settings.tray && !safeMode, showLabel: t("Show HexPad"), quitLabel: t("Exit HexPad") }).catch(console.error);

  closeModals();
});
 $("#set-export").addEventListener("click", async () => {
  try {
    const snippetsJSON = await invoke<string | null>("snippets_load");
    const bundle = JSON.stringify({
      hexpadBundle: 1,
      schema: "hexpad-profile-v1",
      version: "1.8.0",
      exportedAt: new Date().toISOString(),
      settings,
      snippets: snippetsJSON ? JSON.parse(snippetsJSON) : [],
      macros: getSavedMacros(),
      session: JSON.parse(await invoke<string | null>("load_session") ?? "null"),
    }, null, 2);
    await invoke("export_bundle", {
      req: { suggestedName: "hexpad-profile.hexpad-profile.json", text: bundle, encoding: "utf-8", eol: "LF" },
    });
  } catch (e) { console.error(e); }
});
 $("#set-import").addEventListener("click", async () => {
  try {
    const raw = await invoke<string | null>("import_bundle");
    if (!raw) return;
    const b = JSON.parse(raw);
    if (b?.hexpadBundle !== 1) {
      await invoke("show_info", { title: "HexPad", message: t("Invalid HexPad bundle") });
      return;
    }
    if (b.settings) {
      settings = { ...DEFAULTS, ...b.settings };
      settings.shortcuts = settings.shortcuts ?? {};
      await invoke("save_settings", { settings });
    }
    if (Array.isArray(b.snippets)) {
      await invoke("snippets_save", { json: JSON.stringify(b.snippets) });
      await loadSnippets();
    }
    if (Array.isArray(b.macros)) {
      setSavedMacros(b.macros);
    }
    const applyLayout = b.session
      ? await invoke<boolean>("confirm_action", {
          title: "HexPad",
          message: t("Restore the saved tab layout too? (replaces the current one)"),
        })
      : false;
    if (applyLayout && b.session) {
      await invoke("save_session", { json: JSON.stringify(b.session) });
      location.reload();
      return;
    }
    await invoke("show_info", { title: "HexPad", message: t("Imported — theme & language applied; other settings take effect after restart.") });
    applyLanguage();
    applySettingsLive();
  } catch (e) {
    await invoke("show_info", { title: "HexPad", message: String(e) }).catch(() => {});
  }
});
 $("#set-theme").addEventListener("change", () => {
  const previewTheme = ($("#set-theme") as HTMLSelectElement).value;
  applyThemeEngine(previewTheme, draftAccentColor, draftCustomThemeJson);
  reconfigureEditorThemes();
  updateThemeQuickButton();
});
 $("#set-theme-import").addEventListener("click", async () => {
  try {
    const raw = await invoke<string | null>("import_bundle");
    if (!raw) return;
    const res = parseAndValidateThemeJson(raw);
    if (!res.ok) {
      setThemeStatus(`${t("Invalid theme JSON")}: ${res.error}`, "err");
      await invoke("show_info", { title: t("Invalid theme JSON"), message: res.error }).catch(() => {});
      return;
    }
    draftCustomThemeJson = JSON.stringify(res.theme);
    if (res.theme.accent) draftAccentColor = res.theme.accent;
    syncCustomThemeOption(draftCustomThemeJson);
    ($("#set-theme") as HTMLSelectElement).value = "custom";
    renderAccentSwatches(draftAccentColor);
    applyThemeEngine("custom", draftAccentColor, draftCustomThemeJson);
    reconfigureEditorThemes();
    updateThemeQuickButton();
    setThemeStatus(tf("Theme imported: {name}", { name: res.theme.name }), "ok");
  } catch (e) {
    setThemeStatus(String(e), "err");
  }
});
 $("#set-lang").addEventListener("change", () => {
  applyLanguage(($("#set-lang") as HTMLSelectElement).value);
});
 $("#set-cancel").addEventListener("click", () => {
  applyTheme(settings.theme);
  closeModals();
});
$("#q-theme").addEventListener("click", toggleQuickTheme);
document.querySelectorAll<HTMLButtonElement>(".set-nav-item").forEach(btn => {
  btn.addEventListener("click", () => {
    if (btn.dataset.setTab) selectSettingsTab(btn.dataset.setTab);
  });
});
const setNavEl = document.querySelector(".set-nav");
setNavEl?.addEventListener("keydown", e => {
  const ke = e as KeyboardEvent;
  const items = Array.from(document.querySelectorAll<HTMLButtonElement>(".set-nav-item"));
  const idx = items.findIndex(b => b.classList.contains("active"));
  if (idx < 0) return;
  let next = idx;
  if (ke.key === "ArrowDown") next = (idx + 1) % items.length;
  else if (ke.key === "ArrowUp") next = (idx - 1 + items.length) % items.length;
  else if (ke.key === "Home") next = 0;
  else if (ke.key === "End") next = items.length - 1;
  else return;
  ke.preventDefault();
  const target = items[next];
  if (target?.dataset.setTab) {
    selectSettingsTab(target.dataset.setTab);
    target.focus();
  }
});
 $("#about-ok").addEventListener("click", closeModals);
getVersion().then(ver => {
  const el = document.getElementById("about-version");
  if (el && ver) el.innerHTML = "<strong>HexPad v" + ver + " — Lean Core &amp; Modular Plugin Ecosystem</strong>";
}).catch(() => {});
for (const id of ["settings-modal", "about-modal", "diff-modal", "snippets-modal", "palette-modal", "shortcuts-modal"]) {
  const m = $("#" + id);
  m.addEventListener("click", e => {
    if (e.target !== m) return;
    m.classList.add("hidden");
    if (id === "settings-modal" && currentLang() !== resolveLang(settings.language)) applyLanguage();
  });
}

/* ---------- global key dispatch (registry) ---------- */

window.addEventListener("keydown", e => {
  if (e.key === "Escape") {
    pendingStops = null;
    cancelRecording();
    closeCtx(); closeMenus(); closeStatusPopup(); closeModals();
    if (!findBar.classList.contains("hidden")) closeFind();
    return;
  }
  const combo = comboFromEvent(e);
  if (combo === "Ctrl+Shift+H") { e.preventDefault(); openFind(true); return; }
  if (combo === "Ctrl+F2") { const d = activeDoc(); if (d) { e.preventDefault(); toggleBookmark(d.editor); return; } }
  if (combo === "F2") { const d = activeDoc(); if (d) { e.preventDefault(); nextBookmark(d.editor); return; } }
  if (combo === "Shift+F2") { const d = activeDoc(); if (d) { e.preventDefault(); prevBookmark(d.editor); return; } }
  if (combo === "Alt+F5") { const d = activeDoc(); if (d) { e.preventDefault(); jumpToGitHunk(d.editor, 1); return; } }
  if (combo === "Shift+Alt+F5") { const d = activeDoc(); if (d) { e.preventDefault(); jumpToGitHunk(d.editor, -1); return; } }
  const run = accelMap.get(combo) ?? ((combo === "Ctrl++" || combo === "Ctrl+Shift++") ? accelMap.get("Ctrl+=") : undefined);
  if (run) {
    e.preventDefault();
    run();
  }
});

window.addEventListener("resize", () => {
  for (const d of docs) if (d.showHex) scheduleHexRender(d);
});


function openVisualThemeEditor() {
  openThemeEditor({
    currentThemeId: settings.theme,
    currentCustomJson: settings.customThemeJson,
    defaults: { dark: settings.defaultDarkTheme || "", light: settings.defaultLightTheme || "" },
    onSetDefault: (mode, value) => {
      if (mode === "dark") settings.defaultDarkTheme = value; else settings.defaultLightTheme = value;
      persistSettings();
    },
    onApplyLive: (themeId, customJson) => {
      applyThemeEngine(themeId, settings.accentColor, customJson);
      for (const d of docs) d.editor.dispatch({ effects: d.compTheme.reconfigure(cmThemeExt()) });
      updateThemeQuickButton();
    },
    onCommit: (themeId, customJson) => {
      settings.theme = themeId;
      settings.customThemeJson = customJson;
      draftCustomThemeJson = customJson;
      applyThemeEngine(settings.theme, settings.accentColor, settings.customThemeJson);
      syncCustomThemeOption(customJson);
      for (const d of docs) d.editor.dispatch({ effects: d.compTheme.reconfigure(cmThemeExt()) });
      updateThemeQuickButton();
      persistSettings();
      const customOpt = document.getElementById("set-theme-custom");
      if (customOpt && customJson) customOpt.classList.remove("hidden");
      const sel = document.getElementById("set-theme") as HTMLSelectElement | null;
      if (sel) sel.value = settings.theme;
    },
    onExportJson: async (json, suggestedName) => {
      await invoke("export_text_file", { req: { suggestedName, text: json, encoding: "utf-8", eol: "LF" } });
    },
    onImportJson: async () => {
      try {
        const res = await invoke<FilePayload | null>("open_file");
        return res?.text ?? null;
      } catch { return null; }
    },
  });
}

function openQuickOpenPalette() {
  openQuickOpen({
    getTabs: () => docs.map(d => ({
      kind: "tab",
      title: d.name,
      subtitle: d.path ?? "",
      badge: binaryBadge(d) ?? formatLabelForName(d.name, d.format),
      dirty: d.dirty,
      tabId: d.id,
      path: d.path ?? undefined,
    })),
    getRecent: () => settings.recentFiles.map(p => {
      const name = p.split(/[\\/]/).pop() || p;
      return {
        kind: "recent",
        title: name,
        subtitle: p,
        badge: formatLabelForName(name, "text"),
        path: p,
      };
    }),
    getWorkspaceRoot: () => sidebarRoot(),
    onSelectTab: (tabId) => activate(tabId),
    onOpenPath: (path) => openPathsInto([path], focusedGroup),
  });
}

document.getElementById("set-theme-editor")?.addEventListener("click", () => {
  closeModals();
  openVisualThemeEditor();
});

/* ---------- boot ---------- */

(async function boot() {
  try {
    settings = { ...DEFAULTS, ...(await invoke<AppSettings>("load_settings")) };
  } catch { /* defaults */ }
  settings.shortcuts = settings.shortcuts ?? {};
  
  let jsErrCount = 0;
  let jsFlagged = false;
  const bootT0 = Date.now();
  const flagJs = (msg: string) => {
    if (jsFlagged) return;
    jsFlagged = true;
    invoke("flag_js_crash", { message: msg.slice(0, 4000) }).catch(() => {});
  };
  window.addEventListener("error", ev => {
    jsErrCount++;
    const stack = ev.error instanceof Error ? ev.error.stack ?? "" : "";
    const msg = `JS error: ${ev.message} @ ${ev.filename}:${ev.lineno}:${ev.colno}\n${stack}`;
    if (Date.now() - bootT0 < 15_000 || jsErrCount >= 3) flagJs(msg);
  });
  window.addEventListener("unhandledrejection", ev => {
    jsErrCount++;
    const r = ev.reason;
    const msg = `Unhandled rejection: ${r instanceof Error ? r.stack ?? String(r) : String(r)}`;
    if (Date.now() - bootT0 < 15_000 || jsErrCount >= 3) flagJs(msg);
  });

  /* crash / hard-kill detection → Safe Mode */
  try {
    const bs = await invoke<BootState>("boot_state");
    if (bs.crashed) {
      const msg =
        t("HexPad exited unexpectedly.") +
        (bs.crashReport ? " " + t("A crash report was saved.") : "") +
        "\n\n" + t("Start in Safe Mode? Safe Mode skips session restore and disables experimental features.");
      safeMode = await invoke<boolean>("confirm_action", {
        title: t("HexPad — recovery"),
        message: msg,
      });
    }
  } catch { /* ignore */ }

  setLang(resolveLang(settings.language));
  applyStaticI18n();
  applyTheme(settings.theme);
  $("#statusbar").style.display = settings.showStatusbar ? "flex" : "none";

  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
    if (settings.theme === "system") {
      document.documentElement.setAttribute("data-theme", "system");
      reconfigureEditorThemes();
    }
  });

  await loadSnippets();

  initV13({
    activeGroup: () => (focusedGroup >= 0 ? focusedGroup : undefined),
    openPathInto: (paths, group) => openPathsInto(paths, group),
    fuzzy: fuzzyScore,
    gitFileStatus: gitStatusFor,
    hexRead: async (d, off, len) => {
      const h = d.hex;
      if (off + len > h.total) return null;
      const buf = h.pages.get(Math.floor(off / HEX_PAGE));
      if (buf && buf.length) {
        const start = off % HEX_PAGE;
        if (start + len <= buf.length) return buf.slice(start, start + len);
      }
      if (!d.path) return null;
      try {
        const c = await invoke<HexChunk>("read_hex", { path: d.path, offset: off, length: Math.max(len, 64) });
        return b64ToBytes(c.base64).slice(0, len);
      } catch { return null; }
    },
    hexJump: (d, abs) => {
      const doc = byId(d.id);
      if (!doc) return;
      doc.hex.sel = abs;
      const row = Math.floor(abs / 16);
      doc.hex.vscroll = clamp(row * doc.hex.rowH - doc.hexBody.clientHeight / 2, 0, hexMaxScroll(doc));
      updateHexSb(doc);
      ensurePages(doc, abs - 64, abs + 64);
      scheduleHexRender(doc);
    },
    getSessionJSON: () => JSON.stringify(buildSession()),
    applySessionJSON: async (json) => {
      try {
        const sess: Session = JSON.parse(json);
        const ok = await applySessionData(sess);
        renderLayout(); renderTabs(); updateStatus(); updateToolbar();
        void gitRefresh();
        return ok;
      } catch { return false; }
    },
    refreshTabs: () => { renderLayout(); renderTabs(); updateToolbar(); },
  });
  setSwitcherRecents(settings.recentFiles);

  initV12({
    activeDoc: () => activeDoc(),
    allDocs: () => [...docs],
    getText, setText, markDirty,
    syncRich: syncRichToSource,
    rerenderTree: renderJsonTree,
    setViewMode: (d, m) => setViewMode(d as Doc, m as ViewMode),
    scrollIntoView: (d, pos) => {
      d.editor.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos) });
    },
    showInfo: (title, msg) => { invoke("show_info", { title, message: msg }).catch(() => {}); },
    hexJump: (d, abs) => {
      d.hex.sel = abs;
      const row = Math.floor(abs / 16);
      d.hex.vscroll = clamp(row * d.hex.rowH - d.hexBody.clientHeight / 2, 0, hexMaxScroll(d as Doc));
      updateHexSb(d as Doc);
      ensurePages(d as Doc, abs - 64, abs + 64);
      scheduleHexRender(d as Doc);
    },
    pluginState: {
      get: () => settings.plugins ?? {},
      set: v => { settings.plugins = v; persistSettings(); },
    },
    getActiveDocInfo: () => {
      const d = activeDoc();
      if (!d) return null;
      const sel = d.editor.state.selection.main;
      return {
        id: d.id,
        name: d.name,
        path: d.path,
        lang: d.format,
        text: getText(d),
        selection: { from: sel.from, to: sel.to, text: d.editor.state.sliceDoc(sel.from, sel.to) },
      };
    },
    insertActiveText: (text: string) => {
      const d = activeDoc();
      if (!d) return;
      const sel = d.editor.state.selection.main;
      d.editor.dispatch({
        changes: { from: sel.from, to: sel.to, insert: text },
        selection: { anchor: sel.from + text.length },
      });
      markDirty(d);
    },
    registerPluginPanel,
    updatePluginPanel,
    removePluginPanel,
    clearPluginPanels,
    pluginApiHost: (() => {
      const api = {
        getCursor: () => {
          const d = activeDoc(); if (!d) return null;
          const pos = d.editor.state.selection.main.head;
          const ln = d.editor.state.doc.lineAt(pos);
          return { pos, line: ln.number, col: pos - ln.from + 1 };
        },
        setCursor: (target: number | { line: number; col?: number }) => {
          const d = activeDoc(); if (!d) return false;
          const docLen = d.editor.state.doc.length;
          let pos = 0;
          if (typeof target === "number") {
            pos = clamp(target, 0, docLen);
          } else if (target && typeof target.line === "number") {
            const lnNum = clamp(target.line, 1, d.editor.state.doc.lines);
            const ln = d.editor.state.doc.line(lnNum);
            const col = Math.max(1, target.col ?? 1);
            pos = clamp(ln.from + col - 1, ln.from, ln.to);
          }
          d.editor.dispatch({ selection: { anchor: pos, head: pos }, effects: EditorView.scrollIntoView(pos, { y: "center" }) });
          d.editor.focus();
          return true;
        },
        getSelection: () => {
          const d = activeDoc(); if (!d) return null;
          const s = d.editor.state.selection.main;
          return { from: s.from, to: s.to, text: d.editor.state.sliceDoc(s.from, s.to) };
        },
        setSelection: (from: number, to: number) => {
          const d = activeDoc(); if (!d) return false;
          const len = d.editor.state.doc.length;
          const f = clamp(from, 0, len);
          const t2 = clamp(to, 0, len);
          d.editor.dispatch({ selection: { anchor: f, head: t2 }, effects: EditorView.scrollIntoView(f, { y: "center" }) });
          return true;
        },
        replaceSelection: (text: string) => {
          const d = activeDoc(); if (!d) return false;
          const s = d.editor.state.selection.main;
          d.editor.dispatch({ changes: { from: s.from, to: s.to, insert: text }, selection: { anchor: s.from + text.length } });
          markDirty(d); scheduleStatus();
          return true;
        },
        replaceRange: (from: number, to: number, text: string) => {
          const d = activeDoc(); if (!d) return false;
          const len = d.editor.state.doc.length;
          const f = clamp(from, 0, len);
          const t2 = clamp(to, f, len);
          d.editor.dispatch({ changes: { from: f, to: t2, insert: text } });
          markDirty(d); scheduleStatus();
          return true;
        },
        getLine: (lineNumber: number) => {
          const d = activeDoc(); if (!d) return null;
          if (lineNumber < 1 || lineNumber > d.editor.state.doc.lines) return null;
          return d.editor.state.doc.line(lineNumber).text;
        },
        getLineCount: () => activeDoc()?.editor.state.doc.lines ?? 0,
        getDocMeta: () => {
          const d = activeDoc(); if (!d) return null;
          return { id: d.id, name: d.name, path: d.path, format: d.format, encoding: d.encoding, eol: d.eol, dirty: d.dirty, size: d.byteLen };
        },
        openNewTab: (name: string, content: string, _format?: string) => {
          const created = createDoc(undefined, { scratchName: name || "untitled.txt" });
          setText(created, content);
          created.format = byExt(created.name);
          created.editor.dispatch({ effects: created.compLang.reconfigure(langFor(created.name)) });
          created.lazyLang = false;
          requestLazyLang(created);
          markDirty(created);
          updateStatus();
          updateToolbar();
          return created.id;
        },
        listTabs: () => {
          const cur = activeDoc()?.id ?? -1;
          return docs.map(d => ({ id: d.id, name: d.name, path: d.path, format: d.format, dirty: d.dirty, active: d.id === cur }));
        },
        switchTab: (id: number) => {
          if (!byId(id)) return false;
          activate(id);
          return true;
        },
        setStatusBadge: (id: string, text: string, title?: string) => {
          const sb = document.getElementById("statusbar"); if (!sb) return;
          const safeId = "st-plg-" + id.replace(/[^a-zA-Z0-9_-]/g, "_");
          let el = document.getElementById(safeId);
          if (!el) {
            el = document.createElement("span");
            el.id = safeId;
            el.className = "st-plugin-badge";
            sb.insertBefore(el, document.getElementById("st-zoom"));
          }
          el.textContent = text;
          if (title) el.title = title;
        },
        clearStatusBadge: (id: string) => {
          const safeId = "st-plg-" + id.replace(/[^a-zA-Z0-9_-]/g, "_");
          document.getElementById(safeId)?.remove();
        },
        showToast: (message: string, level?: "info" | "ok" | "warn" | "error") => {
          showV200Toast(message, level ?? "info");
        },
      };
      (window as any).__hexpadPluginApi = api;
      return api;
    })(),
  });
  initV180({
    activeDoc: () => activeDoc() ?? null,
    allDocs: () => docs,
    getText: (d) => getText(d as Doc),
    onSettingsReset: async () => {
      settings = { ...DEFAULTS, shortcuts: {} };
      applyLanguage();
      applySettingsLive();
    },
  });
  wireSettingsLongevityButtons();
  setSettingsPluginHost({ list: listInstalledPlugins, manage: () => void openPluginManager(), reload: reloadAllInstalledPlugins });
  setBeforePortableSwitch(async () => {
    await invoke("save_settings", { settings }).catch(() => {});
    await saveSessionNow();
  });
  initV200({
    activeDoc: () => activeDoc() ?? null,
    getText: (d) => getText(d as Doc),
    setText: (d, text) => { setText(d as Doc, text); markDirty(d as Doc); scheduleStatus(); },
    createDocFromText: (name, text, opts) => {
      const created = createDoc(undefined, { scratchName: name });
      setText(created, text);
      created.format = byExt(name);
      created.editor.dispatch({ effects: created.compLang.reconfigure(langFor(name)) });
      created.lazyLang = false;
      requestLazyLang(created);
      if (opts?.viewMode && viewModesFor(created.format).includes(opts.viewMode)) {
        setViewMode(created, opts.viewMode);
      }
      markDirty(created);
      updateStatus();
      updateToolbar();
    },
    toast: (msg) => { showV200Toast(msg, "ok"); },
    openFindWithPattern: (pattern, isRegex) => {
      settings.regexFind = isRegex;
      openFind(false);
      const inp = document.getElementById("find-q") as HTMLInputElement | null;
      if (inp) { inp.value = pattern; inp.dispatchEvent(new Event("input")); }
    },
    pluginEnabled: (id) => settings.plugins[id] !== false,
    setPluginEnabled: (id, enabled) => { settings.plugins[id] = enabled; persistSettings(); },
  });
  initV220({
    activeDoc: () => {
      const d = activeDoc();
      return d ? { id: d.id, name: d.name, path: d.path, format: d.format, showHex: d.showHex, pluginViewId: d.pluginView?.viewId } : null;
    },
    getText: () => { const d = activeDoc(); return d ? getText(d) : ""; },
    setText: (text: string) => { const d = activeDoc(); if (!d) return; setText(d, text); markDirty(d); scheduleStatus(); notifyDockActiveDocChanged(); },
    getSelection: () => {
      const d = activeDoc();
      if (!d) return null;
      const sel = d.editor.state.selection.main;
      return { from: sel.from, to: sel.to, text: d.editor.state.sliceDoc(sel.from, sel.to) };
    },
    replaceSelection: (text: string) => {
      const d = activeDoc();
      if (!d) return false;
      const sel = d.editor.state.selection.main;
      d.editor.dispatch({ changes: { from: sel.from, to: sel.to, insert: text }, selection: { anchor: sel.from + text.length } });
      markDirty(d); scheduleStatus();
      return true;
    },
    insertAtCursor: (text: string) => {
      const d = activeDoc();
      if (!d) return false;
      const pos = d.editor.state.selection.main.head;
      d.editor.dispatch({ changes: { from: pos, to: pos, insert: text }, selection: { anchor: pos + text.length } });
      markDirty(d); scheduleStatus();
      return true;
    },
    scrollToLine: (line: number) => {
      const d = activeDoc();
      if (!d) return;
      const ln = d.editor.state.doc.line(clamp(line, 1, d.editor.state.doc.lines));
      d.editor.dispatch({ selection: { anchor: ln.from }, effects: EditorView.scrollIntoView(ln.from, { y: "start", yMargin: 48 }) });
      d.editor.focus();
    },
    createDocFromText: (name: string, text: string, opts?: { openHex?: boolean }) => {
      const created = createDoc(undefined, { scratchName: name });
      setText(created, text);
      created.format = byExt(name);
      created.editor.dispatch({ effects: created.compLang.reconfigure(langFor(name)) });
      created.lazyLang = false;
      requestLazyLang(created);
      if (opts?.openHex && !created.showHex) toggleHex();
      markDirty(created);
      updateStatus();
      updateToolbar();
      return created.id;
    },
    createDocFromBase64: (name: string, base64: string, openHex = true) => {
      const bin = atob(base64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const created = createDoc(undefined, { scratchName: name });
      if (openHex && !created.showHex) toggleHex();
      created.hex.total = bytes.length;
      created.hex.pages.clear();
      created.hex.pages.set(0, bytes);
      renderHexVirtual(created);
      updateStatus();
      updateToolbar();
      return created.id;
    },
    openPluginViewTab: (opts) => {
      const viewDef = getRegisteredView(opts.viewId);
      const created = createDoc(undefined, { scratchName: opts.name, group: opts.group });
      if (opts.path) created.path = opts.path;
      const hostEl = document.createElement("div");
      hostEl.className = "plugin-view-host";
      hostEl.dataset.viewId = opts.viewId;
      created.pluginView = { viewId: opts.viewId, badge: opts.badge ?? "VIEW", hostEl };
      created.root.classList.add("has-plugin-view");
      created.root.appendChild(hostEl);
      if (viewDef) {
        viewDef.render(hostEl, { id: created.id, name: created.name, path: created.path, badge: opts.badge, data: opts.data }, (window as any).__hexpadV220Ctx);
      }
      renderTabs();
      updateStatus();
      updateToolbar();
      notifyDockActiveDocChanged();
      return created.id;
    },
    openFindWithPattern: (pattern: string, isRegex: boolean) => {
      findRegex = isRegex;
      openFind(false);
      findInput.value = pattern;
      findInput.dispatchEvent(new Event("input"));
    },
    getHexBytes: (maxBytes = 8192) => {
      const d = activeDoc();
      if (!d) return new Uint8Array(0);
      if (d.hex.total > 0 && d.hex.pages.size > 0) {
        const len = Math.min(d.hex.total, maxBytes);
        const out = new Uint8Array(len);
        for (let i = 0; i < len; i++) out[i] = hexGetByte(d, i) ?? 0;
        return out;
      }
      return new TextEncoder().encode(getText(d)).slice(0, maxBytes);
    },
    selectHexRange: (offset: number, length: number) => {
      const d = activeDoc();
      if (!d) return false;
      if (!d.showHex) toggleHex();
      if (!d.hex.total) {
        const raw = new TextEncoder().encode(getText(d));
        d.hex.total = raw.length;
        d.hex.pages.set(0, raw);
      }
      if (!d.hex.total) return false;
      const start = clamp(offset, 0, d.hex.total - 1);
      const end = clamp(offset + Math.max(1, length) - 1, start, d.hex.total - 1);
      d.hex.selStart = start;
      d.hex.selEnd = end;
      d.hex.sel = start;
      d.hex.editMode = "hex";
      hexEnsureVisible(d, Math.floor(start / 16));
      ensurePages(d, Math.max(0, start - 32), Math.min(d.hex.total, end + 32));
      renderHexVirtual(d);
      return true;
    },
    toast: (msg, level) => showV200Toast(msg, level ?? "info"),
    pluginEnabled: (id) => settings.plugins[id] !== false,
    listDocs: () => docs.filter(d => !d.pluginView).map(d => ({ id: d.id, name: d.name, path: d.path, format: d.format })),
    getDocText: (id: number) => { const d = byId(id); return d ? getText(d) : ""; },
    highlightRanges: (ranges: PluginHighlight[], opts?: { docId?: number; scroll?: boolean }) => {
      const d = opts?.docId != null ? byId(opts.docId) : activeDoc();
      if (!d || d.pluginView) return false;
      highlightInView(d.editor, Array.isArray(ranges) ? ranges : [], !!opts?.scroll);
      return true;
    },
    getCursor: () => activeDoc()?.editor.state.selection.main.head ?? 0,
    selectRange: (from: number, to: number) => {
      const d = activeDoc();
      if (!d) return;
      const len = d.editor.state.doc.length;
      const a = clamp(from, 0, len), b = clamp(to, 0, len);
      d.editor.dispatch({ selection: { anchor: a, head: b }, effects: EditorView.scrollIntoView(a, { y: "center" }) });
    },
    renameViewTab: (id: number, name: string, path?: string | null) => {
      const d = byId(id);
      if (!d) return;
      d.name = name;
      if (path !== undefined) d.path = path;
      renderTabs();
      updateStatus();
      updateToolbar();
    },
  });
  setOnPluginsChanged(() => { buildMenubarButtons(); renderPluginToolbarSlot(); });
  void initV230();
  initV14({
    allDocs: () => docs.map(d => ({ id: d.id, name: d.name, path: d.path, format: d.format, getText: () => getText(d) })),
    activeDoc: () => {
      const d = activeDoc();
      return d ? { id: d.id, name: d.name, path: d.path, format: d.format, getText: () => getText(d) } : null;
    },
    createMergedDoc: (name, text) => {
      const d = createDoc(undefined, { scratchName: name });
      setText(d, text);
      markDirty(d);
    },
    replaceActiveText: text => {
      const d = activeDoc();
      if (!d) return;
      setText(d, text);
      markDirty(d);
    },
    showInfo: (title, message) => { invoke("show_info", { title, message }).catch(() => {}); },
  });
  setChoicePickedHandler(() => {
    const doc = activeDoc();
    if (!doc || !pendingStops || pendingStops.docId !== doc.id) return;
    pendingStops.gi++;
    if (pendingStops.gi >= pendingStops.groups.length) { pendingStops = null; return; }
    selectStopGroup(doc, pendingStops, pendingStops.gi);
  });

  buildToolbar();
  buildMenubarButtons();
  rebuildAccelMap();
  titlebarCtl = initCustomTitlebar({ onRequestClose: tryQuit });

  addGroup();
  document.getElementById("st-tail")?.addEventListener("click", () => { void toggleLiveLogTailForActive(); });
  window.addEventListener("keydown", e => {
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "g") {
      const d = activeDoc();
      if (d?.largeCtl) { e.preventDefault(); d.largeCtl.focusGoToLine(); }
    }
  });
  let launchPaths: string[] = [];
  try {
    launchPaths = (await invoke<string[]>("get_launch_paths")) ?? [];
  } catch { /* none */ }
  const initPath = (window as unknown as { __HEXPAD_INITIAL_PATH?: string }).__HEXPAD_INITIAL_PATH;
  if (initPath && !launchPaths.includes(initPath)) launchPaths.push(initPath);

  if (!safeMode) await restoreSession();
  if (launchPaths.length) {
    await openPaths(launchPaths);
  }
  if (!docs.length) createDoc();
  updateThemeQuickButton();
  renderLayout(); renderTabs(); updateStatus(); updateToolbar();
  pruneBackups();
  void gitRefresh();

  if (settings.mica && !safeMode) void applyMica(true);
  if (settings.tray && !safeMode) invoke("set_tray", { enabled: true, showLabel: t("Show HexPad"), quitLabel: t("Exit HexPad") }).catch(console.error);

  await listen<string[]>("hexpad://open-paths", ev => openPaths(ev.payload));
  await listen<string>("hexpad://fs-event", ev => onFsEvent(ev.payload));
  await listen("hexpad://tray-quit", () => { void tryQuit(); });
  await setupDragDrop();

  setInterval(() => { if (docs.length) saveSessionNow(); }, 10_000);
})();
