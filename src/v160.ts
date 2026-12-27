import { invoke } from "@tauri-apps/api/core";
import { t, tf } from "./i18n";

export interface LargeOpenResult {
  handle: number;
  path: string;
  name: string;
  size: number;
  encoding: string;
  eol: string;
  totalLines: number;
}

export interface LargeLine {
  lineNumber: number;
  byteOffset: number;
  text: string;
}

export interface LargeLinesResult {
  startLine: number;
  totalLines: number;
  lines: LargeLine[];
}

export interface LargeSearchMatch {
  lineNumber: number;
  byteOffset: number;
  col: number;
  matchLen: number;
  preview: string;
}

export interface LargeSearchResult {
  matches: LargeSearchMatch[];
  totalMatched: number;
  truncated: boolean;
  scannedBytes: number;
  elapsedMs: number;
}

export interface TailAppendResult {
  text: string;
  newOffset: number;
  fileSize: number;
  bytesRead: number;
  rotated: boolean;
}

const esc = (s: string) =>
  s.replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c] as string));

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function humanSize(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1048576) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1073741824) return `${(n / 1048576).toFixed(1)} MB`;
  return `${(n / 1073741824).toFixed(2)} GB`;
}

function fmtNum(n: number): string {
  return n.toLocaleString("en-US");
}

function hexOff(off: number): string {
  return "0x" + Math.max(0, off).toString(16).padStart(8, "0").toUpperCase();
}

function parseOffsetInput(raw: string): number | null {
  const s = raw.trim();
  if (!s) return null;
  const v = /^0x/i.test(s) ? parseInt(s.slice(2), 16) : parseInt(s, 10);
  return Number.isFinite(v) && v >= 0 ? v : null;
}

/* ============================================================================
   1. Virtualized Large-File Controller + Streaming Disk Search
   ============================================================================ */

export interface LargeViewCallbacks {
  onStatusChange: () => void;
  onOpenHexAtOffset: (byteOffset: number) => void;
  onSwitchToTail: (path: string) => void;
}

const PAGE_LINES = 120;
const MAX_CACHED_PAGES = 40;
const ROW_HEIGHT = 21;

export class LargeFileController {
  readonly root: HTMLDivElement;
  readonly info: LargeOpenResult;
  private cb: LargeViewCallbacks;

  private viewport: HTMLDivElement;
  private linesHost: HTMLDivElement;
  private sb: HTMLDivElement;
  private sbThumb: HTMLDivElement;
  private gotoLineIn: HTMLInputElement;
  private gotoOffIn: HTMLInputElement;
  private searchPanel: HTMLDivElement;
  private searchInput: HTMLInputElement;
  private searchMeta: HTMLSpanElement;
  private searchList: HTMLDivElement;
  private optCaseBtn: HTMLButtonElement;
  private optWordBtn: HTMLButtonElement;
  private optRegexBtn: HTMLButtonElement;
  private searchToggleBtn: HTMLButtonElement;

  private optCase = false;
  private optWord = false;
  private optRegex = false;
  private lastQuery = "";

  private scrollLine = 0;
  private activeLine = 1;
  private activeOffset = 0;
  private highlightLine: number | null = null;

  private pageCache = new Map<number, LargeLine[]>();
  private loadingPages = new Set<number>();
  private destroyed = false;
  private renderQueued = false;
  private sbDragging = false;
  private sbDragStartY = 0;
  private sbDragStartLine = 0;

  constructor(info: LargeOpenResult, cb: LargeViewCallbacks) {
    this.info = info;
    this.cb = cb;

    this.root = document.createElement("div");
    this.root.className = "large-view";

    const tb = document.createElement("div");
    tb.className = "large-toolbar";

    const badge = document.createElement("span");
    badge.className = "large-badge";
    badge.textContent = `LARGE · ${humanSize(info.size)} · ${fmtNum(info.totalLines)} ${t("lines")}`;

    const gotoWrap = document.createElement("div");
    gotoWrap.className = "large-goto-group";
    this.gotoLineIn = document.createElement("input");
    this.gotoLineIn.className = "large-in";
    this.gotoLineIn.type = "text";
    this.gotoLineIn.placeholder = t("Line # (Ctrl+G)");
    this.gotoLineIn.title = t("Jump to line number (Ctrl+G)");
    const gotoLineBtn = document.createElement("button");
    gotoLineBtn.type = "button";
    gotoLineBtn.className = "large-btn";
    gotoLineBtn.textContent = t("Go");

    this.gotoOffIn = document.createElement("input");
    this.gotoOffIn.className = "large-in large-in-off";
    this.gotoOffIn.type = "text";
    this.gotoOffIn.placeholder = t("Offset (0x…)");
    this.gotoOffIn.title = t("Jump to byte offset (decimal or 0x hex)");
    const gotoOffBtn = document.createElement("button");
    gotoOffBtn.type = "button";
    gotoOffBtn.className = "large-btn";
    gotoOffBtn.textContent = t("Offset");
    gotoWrap.append(this.gotoLineIn, gotoLineBtn, this.gotoOffIn, gotoOffBtn);

    const actions = document.createElement("div");
    actions.className = "large-actions";
    this.searchToggleBtn = document.createElement("button");
    this.searchToggleBtn.type = "button";
    this.searchToggleBtn.className = "large-btn primary-soft";
    this.searchToggleBtn.textContent = t("Streaming Search");
    this.searchToggleBtn.title = t("Search file on disk (Ctrl+F)");

    const hexBtn = document.createElement("button");
    hexBtn.type = "button";
    hexBtn.className = "large-btn";
    hexBtn.textContent = t("Hex @ Offset");
    hexBtn.title = t("Open Hex Viewer at current line offset");

    const tailBtn = document.createElement("button");
    tailBtn.type = "button";
    tailBtn.className = "large-btn";
    tailBtn.textContent = t("Live Tail");
    tailBtn.title = t("Follow appended log lines in real time");
    actions.append(this.searchToggleBtn, hexBtn, tailBtn);

    tb.append(badge, gotoWrap, actions);

    this.searchPanel = document.createElement("div");
    this.searchPanel.className = "large-search-panel hidden";
    const sRow = document.createElement("div");
    sRow.className = "large-search-row";
    this.searchInput = document.createElement("input");
    this.searchInput.className = "large-search-input";
    this.searchInput.placeholder = t("Streaming search on disk (Enter to run)…");
    this.searchInput.autocomplete = "off";
    this.searchInput.spellcheck = false;

    this.optCaseBtn = this.makeOptBtn("Aa", t("Match case"), () => { this.optCase = !this.optCase; this.syncSearchOpts(); });
    this.optWordBtn = this.makeOptBtn("ab", t("Match whole word"), () => { this.optWord = !this.optWord; this.syncSearchOpts(); });
    this.optRegexBtn = this.makeOptBtn(".*", t("Regular expression"), () => { this.optRegex = !this.optRegex; this.syncSearchOpts(); });

    const runBtn = document.createElement("button");
    runBtn.type = "button";
    runBtn.className = "large-btn primary";
    runBtn.textContent = t("Search");

    this.searchMeta = document.createElement("span");
    this.searchMeta.className = "large-search-meta";

    const closeSearchBtn = document.createElement("button");
    closeSearchBtn.type = "button";
    closeSearchBtn.className = "large-btn";
    closeSearchBtn.textContent = "✕";
    closeSearchBtn.title = t("Close");

    sRow.append(this.searchInput, this.optCaseBtn, this.optWordBtn, this.optRegexBtn, runBtn, this.searchMeta, closeSearchBtn);
    this.searchList = document.createElement("div");
    this.searchList.className = "large-search-results";
    this.searchPanel.append(sRow, this.searchList);

    const bodyWrap = document.createElement("div");
    bodyWrap.className = "large-body-wrap";

    this.viewport = document.createElement("div");
    this.viewport.className = "large-viewport";
    this.viewport.tabIndex = 0;

    this.linesHost = document.createElement("div");
    this.linesHost.className = "large-lines";
    this.viewport.appendChild(this.linesHost);

    this.sb = document.createElement("div");
    this.sb.className = "large-sb";
    this.sbThumb = document.createElement("div");
    this.sbThumb.className = "large-sb-thumb";
    this.sb.appendChild(this.sbThumb);

    bodyWrap.append(this.viewport, this.sb);
    this.root.append(tb, this.searchPanel, bodyWrap);

    const doGotoLine = () => {
      const n = parseInt(this.gotoLineIn.value.trim(), 10);
      if (Number.isFinite(n) && n >= 1) void this.jumpToLine(n, true);
    };
    gotoLineBtn.addEventListener("click", doGotoLine);
    this.gotoLineIn.addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); doGotoLine(); } });

    const doGotoOff = () => {
      const off = parseOffsetInput(this.gotoOffIn.value);
      if (off != null) void this.jumpToOffset(off);
    };
    gotoOffBtn.addEventListener("click", doGotoOff);
    this.gotoOffIn.addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); doGotoOff(); } });

    this.searchToggleBtn.addEventListener("click", () => this.toggleSearch());
    closeSearchBtn.addEventListener("click", () => this.closeSearch());
    runBtn.addEventListener("click", () => { void this.runStreamingSearch(); });
    this.searchInput.addEventListener("keydown", e => {
      if (e.key === "Enter") { e.preventDefault(); void this.runStreamingSearch(); }
      else if (e.key === "Escape") { e.preventDefault(); this.closeSearch(); }
    });

    hexBtn.addEventListener("click", () => this.cb.onOpenHexAtOffset(this.activeOffset));
    tailBtn.addEventListener("click", () => this.cb.onSwitchToTail(this.info.path));

    this.viewport.addEventListener("wheel", e => {
      e.preventDefault();
      const deltaLines = Math.round(e.deltaY / 28) || (e.deltaY > 0 ? 3 : -3);
      this.scrollToLine(this.scrollLine + deltaLines);
    }, { passive: false });

    this.viewport.addEventListener("keydown", e => {
      const vis = this.visibleCount();
      if (e.key === "ArrowDown") { e.preventDefault(); this.scrollToLine(this.scrollLine + 1); }
      else if (e.key === "ArrowUp") { e.preventDefault(); this.scrollToLine(this.scrollLine - 1); }
      else if (e.key === "PageDown") { e.preventDefault(); this.scrollToLine(this.scrollLine + Math.max(1, vis - 2)); }
      else if (e.key === "PageUp") { e.preventDefault(); this.scrollToLine(this.scrollLine - Math.max(1, vis - 2)); }
      else if (e.key === "Home" && e.ctrlKey) { e.preventDefault(); this.scrollToLine(0); }
      else if (e.key === "End" && e.ctrlKey) { e.preventDefault(); this.scrollToLine(Math.max(0, this.info.totalLines - vis)); }
    });

    this.linesHost.addEventListener("click", e => {
      const row = (e.target as HTMLElement).closest(".large-row") as HTMLElement | null;
      if (!row) return;
      const ln = Number(row.dataset.ln);
      const off = Number(row.dataset.off);
      if (Number.isFinite(ln)) this.activeLine = ln;
      if (Number.isFinite(off)) this.activeOffset = off;
      this.highlightLine = this.activeLine;
      this.scheduleRender();
      this.cb.onStatusChange();
    });

    this.sbThumb.addEventListener("mousedown", e => {
      e.preventDefault();
      e.stopPropagation();
      this.sbDragging = true;
      this.sbDragStartY = e.clientY;
      this.sbDragStartLine = this.scrollLine;
    });
    window.addEventListener("mousemove", this.onWinMouseMove);
    window.addEventListener("mouseup", this.onWinMouseUp);
    this.sb.addEventListener("mousedown", e => {
      if (e.target === this.sbThumb) return;
      const rect = this.sb.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (e.clientY - rect.top) / Math.max(1, rect.height)));
      const maxTop = Math.max(0, this.info.totalLines - this.visibleCount());
      this.scrollToLine(Math.round(ratio * maxTop));
    });

    this.scheduleRender();
  }

  private onWinMouseMove = (e: MouseEvent) => {
    if (!this.sbDragging || this.destroyed) return;
    const trackH = Math.max(1, this.sb.clientHeight - this.sbThumb.clientHeight);
    const maxTop = Math.max(0, this.info.totalLines - this.visibleCount());
    const deltaPx = e.clientY - this.sbDragStartY;
    const deltaLines = Math.round((deltaPx / trackH) * maxTop);
    this.scrollToLine(this.sbDragStartLine + deltaLines);
  };

  private onWinMouseUp = () => { this.sbDragging = false; };

  private makeOptBtn(label: string, title: string, onClick: () => void): HTMLButtonElement {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "find-btn find-opt";
    b.textContent = label;
    b.title = title;
    b.setAttribute("aria-pressed", "false");
    b.addEventListener("click", onClick);
    return b;
  }

  private syncSearchOpts() {
    this.optCaseBtn.classList.toggle("on", this.optCase);
    this.optCaseBtn.setAttribute("aria-pressed", String(this.optCase));
    this.optWordBtn.classList.toggle("on", this.optWord);
    this.optWordBtn.setAttribute("aria-pressed", String(this.optWord));
    this.optRegexBtn.classList.toggle("on", this.optRegex);
    this.optRegexBtn.setAttribute("aria-pressed", String(this.optRegex));
  }

  getStatusSummary(): { line: number; totalLines: number; byteOffset: number; size: number } {
    return {
      line: this.activeLine,
      totalLines: this.info.totalLines,
      byteOffset: this.activeOffset,
      size: this.info.size,
    };
  }

  openSearch() {
    this.searchPanel.classList.remove("hidden");
    this.searchToggleBtn.classList.add("on");
    this.searchInput.focus();
    this.searchInput.select();
  }

  closeSearch() {
    this.searchPanel.classList.add("hidden");
    this.searchToggleBtn.classList.remove("on");
    this.viewport.focus();
  }

  toggleSearch() {
    if (this.searchPanel.classList.contains("hidden")) this.openSearch();
    else this.closeSearch();
  }

  focusGoToLine() {
    this.gotoLineIn.focus();
    this.gotoLineIn.select();
  }

  async jumpToLine(line1Based: number, highlight = true) {
    const clamped = Math.max(1, Math.min(this.info.totalLines || 1, Math.floor(line1Based)));
    this.activeLine = clamped;
    this.highlightLine = highlight ? clamped : null;
    const vis = this.visibleCount();
    const top = Math.max(0, Math.min(Math.max(0, this.info.totalLines - vis), clamped - 1 - Math.floor(vis / 3)));
    this.scrollLine = top;
    await this.ensurePage(Math.floor((clamped - 1) / PAGE_LINES));
    const page = this.pageCache.get(Math.floor((clamped - 1) / PAGE_LINES));
    const hit = page?.find(l => l.lineNumber === clamped);
    if (hit) this.activeOffset = hit.byteOffset;
    this.scheduleRender();
    this.cb.onStatusChange();
  }

  async jumpToOffset(byteOffset: number) {
    try {
      const ln = await invoke<number>("large_line_for_offset", {
        handle: this.info.handle,
        byteOffset: Math.max(0, Math.min(this.info.size, byteOffset)),
      });
      this.activeOffset = byteOffset;
      await this.jumpToLine(ln, true);
    } catch (e) {
      console.error("HexPad large_line_for_offset failed:", e);
    }
  }

  async runStreamingSearch(queryOverride?: string) {
    if (queryOverride != null) this.searchInput.value = queryOverride;
    const query = this.searchInput.value;
    this.lastQuery = query;
    if (!query) {
      this.searchMeta.textContent = "";
      this.searchList.innerHTML = "";
      return;
    }
    this.searchMeta.textContent = t("Searching…");
    this.searchList.innerHTML = "";
    try {
      const res = await invoke<LargeSearchResult>("large_search", {
        req: {
          path: this.info.path,
          query,
          caseSensitive: this.optCase,
          wholeWord: this.optWord,
          regex: this.optRegex,
          encoding: this.info.encoding,
          maxResults: 500,
          startLine: 1,
        },
      });
      const trunc = res.truncated ? "+" : "";
      this.searchMeta.textContent = tf("{count}{trunc} matches · {size} in {ms} ms", {
        count: String(res.matches.length),
        trunc,
        size: humanSize(res.scannedBytes),
        ms: String(res.elapsedMs),
      });
      if (!res.matches.length) {
        this.searchList.innerHTML = `<div class="large-search-empty">${esc(t("No matches found"))}</div>`;
        return;
      }
      const frag = document.createDocumentFragment();
      for (const m of res.matches) {
        const item = document.createElement("button");
        item.type = "button";
        item.className = "large-search-hit";
        item.innerHTML =
          `<span class="lsh-ln">Ln ${fmtNum(m.lineNumber)}</span>` +
          `<span class="lsh-off">${hexOff(m.byteOffset)}</span>` +
          `<span class="lsh-txt">${this.highlightPreview(m.preview, query)}</span>`;
        item.addEventListener("click", () => {
          this.searchList.querySelectorAll(".large-search-hit.active").forEach(el => el.classList.remove("active"));
          item.classList.add("active");
          this.activeOffset = m.byteOffset;
          void this.jumpToLine(m.lineNumber, true);
        });
        frag.appendChild(item);
      }
      this.searchList.appendChild(frag);
    } catch (e) {
      this.searchMeta.textContent = String(e);
    }
  }

  private highlightPreview(preview: string, query: string): string {
    if (!query) return esc(preview);
    try {
      const pat = this.optRegex ? query : escapeRegex(query);
      const re = new RegExp(this.optWord ? `\\b(?:${pat})\\b` : pat, this.optCase ? "g" : "gi");
      let out = "";
      let last = 0;
      let match: RegExpExecArray | null;
      let guard = 0;
      while ((match = re.exec(preview)) && guard++ < 20) {
        if (!match[0].length) break;
        out += esc(preview.slice(last, match.index));
        out += `<mark class="lsh-mark">${esc(match[0])}</mark>`;
        last = match.index + match[0].length;
      }
      out += esc(preview.slice(last));
      return out;
    } catch {
      return esc(preview);
    }
  }

  private visibleCount(): number {
    const h = this.viewport.clientHeight || 520;
    return Math.max(10, Math.ceil(h / ROW_HEIGHT) + 1);
  }

  private scrollToLine(line0Based: number) {
    const maxTop = Math.max(0, this.info.totalLines - this.visibleCount() + 2);
    this.scrollLine = Math.max(0, Math.min(maxTop, line0Based));
    this.scheduleRender();
  }

  private async ensurePage(pageIdx: number) {
    if (this.destroyed || pageIdx < 0) return;
    if (this.pageCache.has(pageIdx) || this.loadingPages.has(pageIdx)) return;
    const startLine = pageIdx * PAGE_LINES;
    if (startLine >= this.info.totalLines) return;
    this.loadingPages.add(pageIdx);
    try {
      const res = await invoke<LargeLinesResult>("large_read_lines", {
        handle: this.info.handle,
        startLine,
        count: PAGE_LINES,
      });
      if (this.destroyed) return;
      this.pageCache.set(pageIdx, res.lines);
      if (this.pageCache.size > MAX_CACHED_PAGES) {
        const oldest = this.pageCache.keys().next().value;
        if (oldest != null) this.pageCache.delete(oldest);
      }
      this.scheduleRender();
    } catch (e) {
      console.error("HexPad large_read_lines failed:", e);
    } finally {
      this.loadingPages.delete(pageIdx);
    }
  }

  private scheduleRender() {
    if (this.renderQueued || this.destroyed) return;
    this.renderQueued = true;
    requestAnimationFrame(() => {
      this.renderQueued = false;
      if (!this.destroyed) this.render();
    });
  }

  private render() {
    const vis = this.visibleCount();
    const start = this.scrollLine;
    const end = Math.min(this.info.totalLines, start + vis);

    const firstPage = Math.floor(start / PAGE_LINES);
    const lastPage = Math.floor(Math.max(start, end - 1) / PAGE_LINES);
    for (let p = firstPage; p <= lastPage; p++) void this.ensurePage(p);
    if ((lastPage + 1) * PAGE_LINES < this.info.totalLines) void this.ensurePage(lastPage + 1);

    const parts: string[] = [];
    for (let idx = start; idx < end; idx++) {
      const pIdx = Math.floor(idx / PAGE_LINES);
      const page = this.pageCache.get(pIdx);
      const lineObj = page ? page[idx - pIdx * PAGE_LINES] : null;
      const ln = idx + 1;
      const isHit = this.highlightLine === ln;
      const isAct = this.activeLine === ln;
      const cls = "large-row" + (isHit ? " large-line-hit" : "") + (isAct ? " large-line-active" : "");
      if (lineObj) {
        const txtHtml = this.lastQuery && isHit ? this.highlightPreview(lineObj.text, this.lastQuery) : esc(lineObj.text);
        parts.push(
          `<div class="${cls}" data-ln="${ln}" data-off="${lineObj.byteOffset}">` +
          `<span class="large-ln">${ln}</span>` +
          `<span class="large-txt">${txtHtml || " "}</span></div>`
        );
      } else {
        parts.push(
          `<div class="${cls} loading" data-ln="${ln}" data-off="0">` +
          `<span class="large-ln">${ln}</span>` +
          `<span class="large-txt">…</span></div>`
        );
      }
    }
    this.linesHost.innerHTML = parts.join("");
    this.updateScrollbar(vis);
  }

  private updateScrollbar(vis: number) {
    const total = Math.max(1, this.info.totalLines);
    const trackH = this.sb.clientHeight || 400;
    const thumbH = Math.max(24, Math.min(trackH, Math.round((vis / total) * trackH)));
    const maxTop = Math.max(1, total - vis + 2);
    const ratio = Math.max(0, Math.min(1, this.scrollLine / maxTop));
    const topPx = Math.round(ratio * Math.max(0, trackH - thumbH));
    this.sbThumb.style.height = `${thumbH}px`;
    this.sbThumb.style.transform = `translateY(${topPx}px)`;
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    window.removeEventListener("mousemove", this.onWinMouseMove);
    window.removeEventListener("mouseup", this.onWinMouseUp);
    invoke("large_close", { handle: this.info.handle }).catch(() => {});
  }
}

/* ============================================================================
   2. Live Log Tail Controller (tail -f, rotation detection, filters, timestamps)
   ============================================================================ */

type LogLevel = "all" | "error" | "warn" | "info" | "debug";

interface TailEntry {
  seq: number;
  text: string;
  level: "error" | "warn" | "info" | "debug" | "other";
  system?: boolean;
}

const MAX_TAIL_LINES = 25_000;

function detectLogLevel(line: string): TailEntry["level"] {
  if (/\b(FATAL|CRITICAL|ERROR|ERR|EXCEPTION|PANIC)\b/i.test(line)) return "error";
  if (/\b(WARN|WARNING)\b/i.test(line)) return "warn";
  if (/\b(INFO|NOTICE)\b/i.test(line)) return "info";
  if (/\b(DEBUG|TRACE|VERBOSE)\b/i.test(line)) return "debug";
  return "other";
}

export class LiveLogTailController {
  readonly root: HTMLDivElement;
  readonly path: string;
  private onStatusChange: () => void;

  private statusPill: HTMLSpanElement;
  private followBtn: HTMLButtonElement;
  private pauseBtn: HTMLButtonElement;
  private filterInput: HTMLInputElement;
  private regexBtn: HTMLButtonElement;
  private tsInput: HTMLInputElement;
  private statsEl: HTMLSpanElement;
  private bodyEl: HTMLDivElement;
  private levelBtns = new Map<LogLevel, HTMLButtonElement>();

  private entries: TailEntry[] = [];
  private partial = "";
  private nextSeq = 1;
  private offset = 0;
  private fileSize = 0;
  private lastUpdateStr = "—";
  private autoFollow = true;
  private paused = false;
  private rotatedNotice = false;
  private filterText = "";
  private filterRegex = false;
  private levelFilter: LogLevel = "all";
  private pollTimer: number | null = null;
  private polling = false;
  private destroyed = false;

  constructor(path: string, onStatusChange: () => void) {
    this.path = path;
    this.onStatusChange = onStatusChange;

    this.root = document.createElement("div");
    this.root.className = "tail-view";

    const tb = document.createElement("div");
    tb.className = "tail-toolbar";

    const row1 = document.createElement("div");
    row1.className = "tail-row";

    this.statusPill = document.createElement("span");
    this.statusPill.className = "tail-status-pill live";
    this.statusPill.innerHTML = `<span class="tail-dot"></span><span class="tail-state-lbl">LIVE</span>`;

    this.followBtn = document.createElement("button");
    this.followBtn.type = "button";
    this.followBtn.className = "large-btn on";
    this.followBtn.textContent = t("Auto-Follow");

    this.pauseBtn = document.createElement("button");
    this.pauseBtn.type = "button";
    this.pauseBtn.className = "large-btn";
    this.pauseBtn.textContent = t("Pause");

    const clearBtn = document.createElement("button");
    clearBtn.type = "button";
    clearBtn.className = "large-btn";
    clearBtn.textContent = t("Clear View");

    this.statsEl = document.createElement("span");
    this.statsEl.className = "tail-stats";
    this.statsEl.textContent = "0 lines · 0 B";

    row1.append(this.statusPill, this.followBtn, this.pauseBtn, clearBtn, this.statsEl);

    const row2 = document.createElement("div");
    row2.className = "tail-row";

    this.filterInput = document.createElement("input");
    this.filterInput.className = "tail-filter-input";
    this.filterInput.placeholder = t("Live filter (text or regex)…");
    this.filterInput.autocomplete = "off";
    this.filterInput.spellcheck = false;

    this.regexBtn = document.createElement("button");
    this.regexBtn.type = "button";
    this.regexBtn.className = "find-btn find-opt";
    this.regexBtn.textContent = ".*";
    this.regexBtn.title = t("Regular expression");

    const lvlGroup = document.createElement("div");
    lvlGroup.className = "tail-lvl-group";
    for (const [lvl, label] of [
      ["all", "ALL"],
      ["error", "ERR"],
      ["warn", "WARN"],
      ["info", "INFO"],
      ["debug", "DBG"],
    ] as [LogLevel, string][]) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = `tail-lvl-btn lvl-${lvl}${lvl === "all" ? " active" : ""}`;
      b.textContent = label;
      b.addEventListener("click", () => {
        this.levelFilter = lvl;
        for (const [k, btn] of this.levelBtns) btn.classList.toggle("active", k === lvl);
        this.renderAll();
      });
      this.levelBtns.set(lvl, b);
      lvlGroup.appendChild(b);
    }

    const tsWrap = document.createElement("div");
    tsWrap.className = "tail-ts-wrap";
    this.tsInput = document.createElement("input");
    this.tsInput.className = "large-in tail-ts-in";
    this.tsInput.placeholder = t("Timestamp (HH:MM)…");
    const tsBtn = document.createElement("button");
    tsBtn.type = "button";
    tsBtn.className = "large-btn";
    tsBtn.textContent = t("Jump");
    tsWrap.append(this.tsInput, tsBtn);

    row2.append(this.filterInput, this.regexBtn, lvlGroup, tsWrap);
    tb.append(row1, row2);

    this.bodyEl = document.createElement("div");
    this.bodyEl.className = "tail-body";

    this.root.append(tb, this.bodyEl);

    this.followBtn.addEventListener("click", () => {
      this.autoFollow = !this.autoFollow;
      this.followBtn.classList.toggle("on", this.autoFollow);
      if (this.autoFollow) this.scrollToBottom();
    });

    this.pauseBtn.addEventListener("click", () => {
      this.paused = !this.paused;
      this.pauseBtn.textContent = this.paused ? t("Resume") : t("Pause");
      this.pauseBtn.classList.toggle("on", this.paused);
      this.syncStatusPill();
      if (!this.paused) void this.pollNow();
      this.onStatusChange();
    });

    clearBtn.addEventListener("click", () => {
      this.entries = [];
      this.partial = "";
      this.bodyEl.innerHTML = "";
      this.updateStats();
    });

    this.filterInput.addEventListener("input", () => {
      this.filterText = this.filterInput.value;
      this.renderAll();
    });

    this.regexBtn.addEventListener("click", () => {
      this.filterRegex = !this.filterRegex;
      this.regexBtn.classList.toggle("on", this.filterRegex);
      this.renderAll();
    });

    const doJumpTs = () => this.jumpToTimestamp(this.tsInput.value.trim());
    tsBtn.addEventListener("click", doJumpTs);
    this.tsInput.addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); doJumpTs(); } });

    void this.pollNow();
    this.pollTimer = window.setInterval(() => {
      if (!this.paused && !this.destroyed) void this.pollNow();
    }, 650);
  }

  getStatusSummary(): { lines: number; fileSize: number; paused: boolean; live: boolean } {
    return {
      lines: this.entries.length,
      fileSize: this.fileSize,
      paused: this.paused,
      live: !this.paused,
    };
  }

  setFilter(text: string, isRegex = false) {
    this.filterText = text;
    this.filterRegex = isRegex;
    this.filterInput.value = text;
    this.regexBtn.classList.toggle("on", isRegex);
    this.renderAll();
  }

  jumpToTimestamp(needle: string) {
    if (!needle) return;
    const rows = Array.from(this.bodyEl.querySelectorAll(".tail-line")) as HTMLElement[];
    rows.forEach(r => r.classList.remove("tail-ts-hit"));
    const target = rows.find(r => (r.textContent || "").includes(needle));
    if (target) {
      this.autoFollow = false;
      this.followBtn.classList.remove("on");
      target.classList.add("tail-ts-hit");
      target.scrollIntoView({ block: "center" });
    }
  }

  private syncStatusPill() {
    this.statusPill.classList.remove("live", "paused", "rotated");
    const lbl = this.statusPill.querySelector(".tail-state-lbl")!;
    if (this.paused) {
      this.statusPill.classList.add("paused");
      lbl.textContent = "PAUSED";
    } else if (this.rotatedNotice) {
      this.statusPill.classList.add("rotated");
      lbl.textContent = "ROTATED";
    } else {
      this.statusPill.classList.add("live");
      lbl.textContent = "LIVE";
    }
  }

  async pollNow() {
    if (this.polling || this.destroyed) return;
    this.polling = true;
    try {
      const res = await invoke<TailAppendResult>("tail_read_append", {
        path: this.path,
        offset: this.offset,
        maxBytes: 512 * 1024,
      });
      if (this.destroyed) return;
      this.fileSize = res.fileSize;
      this.offset = res.newOffset;

      if (res.rotated) {
        this.rotatedNotice = true;
        this.syncStatusPill();
        this.partial = "";
        this.pushEntry({
          seq: this.nextSeq++,
          text: "── Log file rotated / truncated — resumed from offset 0 ──",
          level: "other",
          system: true,
        });
        setTimeout(() => {
          if (!this.destroyed) { this.rotatedNotice = false; this.syncStatusPill(); }
        }, 4000);
      }

      if (res.text) {
        const now = new Date();
        this.lastUpdateStr = now.toTimeString().slice(0, 8);
        const combined = this.partial + res.text;
        const parts = combined.split(/\r?\n/);
        this.partial = combined.endsWith("\n") ? "" : (parts.pop() ?? "");
        const added: TailEntry[] = [];
        for (const line of parts) {
          if (line === "" && parts.length === 1) continue;
          const entry: TailEntry = {
            seq: this.nextSeq++,
            text: line,
            level: detectLogLevel(line),
          };
          this.entries.push(entry);
          added.push(entry);
        }
        if (this.entries.length > MAX_TAIL_LINES) {
          this.entries.splice(0, this.entries.length - MAX_TAIL_LINES);
          this.renderAll();
        } else {
          this.appendEntries(added);
        }
      }
      this.updateStats();
      this.onStatusChange();
    } catch (e) {
      console.error("HexPad tail_read_append failed:", e);
    } finally {
      this.polling = false;
    }
  }

  private pushEntry(entry: TailEntry) {
    this.entries.push(entry);
    this.appendEntries([entry]);
  }

  private matchesFilter(entry: TailEntry): boolean {
    if (entry.system) return true;
    if (this.levelFilter !== "all" && entry.level !== this.levelFilter) return false;
    if (!this.filterText) return true;
    if (this.filterRegex) {
      try { return new RegExp(this.filterText, "i").test(entry.text); }
      catch { return true; }
    }
    return entry.text.toLowerCase().includes(this.filterText.toLowerCase());
  }

  private buildRowHtml(entry: TailEntry): string {
    if (entry.system) {
      return `<div class="tail-line tail-sys">${esc(entry.text)}</div>`;
    }
    let body = esc(entry.text);
    if (this.filterText) {
      try {
        const pat = this.filterRegex ? this.filterText : escapeRegex(this.filterText);
        const re = new RegExp(pat, "gi");
        body = body.replace(re, m => `<mark class="lsh-mark">${m}</mark>`);
      } catch { /* ignore invalid partial regex */ }
    }
    const lvlBadge = entry.level !== "other"
      ? `<span class="tail-badge tail-b-${entry.level}">${entry.level.toUpperCase()}</span>`
      : `<span class="tail-badge tail-b-other">LOG</span>`;
    return (
      `<div class="tail-line tail-lvl-${entry.level}">` +
      `<span class="tail-ln">${entry.seq}</span>` +
      lvlBadge +
      `<span class="tail-txt">${body || " "}</span></div>`
    );
  }

  private appendEntries(added: TailEntry[]) {
    if (!added.length) return;
    const html: string[] = [];
    for (const e of added) {
      if (this.matchesFilter(e)) html.push(this.buildRowHtml(e));
    }
    if (html.length) {
      this.bodyEl.insertAdjacentHTML("beforeend", html.join(""));
      if (this.autoFollow && !this.paused) this.scrollToBottom();
    }
  }

  private renderAll() {
    const html: string[] = [];
    for (const e of this.entries) {
      if (this.matchesFilter(e)) html.push(this.buildRowHtml(e));
    }
    this.bodyEl.innerHTML = html.length
      ? html.join("")
      : `<div class="large-search-empty">${esc(t("No log lines match the current filter"))}</div>`;
    if (this.autoFollow && !this.paused) this.scrollToBottom();
    this.updateStats();
  }

  private scrollToBottom() {
    this.bodyEl.scrollTop = this.bodyEl.scrollHeight;
  }

  private updateStats() {
    const shown = this.bodyEl.querySelectorAll(".tail-line:not(.tail-sys)").length;
    const total = this.entries.filter(e => !e.system).length;
    const linePart = shown === total ? `${fmtNum(total)} ${t("lines")}` : `${fmtNum(shown)} / ${fmtNum(total)} ${t("lines")}`;
    this.statsEl.textContent = `${linePart} · ${humanSize(this.fileSize)} · ${this.lastUpdateStr}`;
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    if (this.pollTimer != null) clearInterval(this.pollTimer);
  }
}

/* ============================================================================
   3. Hex Value Inspector (v1.6.0 Roadmap: Int/UInt/Float LE & BE at cursor)
   ============================================================================ */

export function renderHexValueInspector(
  el: HTMLElement,
  getByte: (offset: number) => number | null,
  selOffset: number | null,
  totalSize: number,
) {
  if (selOffset == null || !totalSize || selOffset >= totalSize) {
    el.innerHTML = `<span class="hvi-muted">${esc(t("Value Inspector: select a byte to decode Int8/16/32/64 & Float32/64"))}</span>`;
    return;
  }
  const avail = Math.min(8, totalSize - selOffset);
  const bytes = new Uint8Array(8);
  let loaded = 0;
  for (let i = 0; i < avail; i++) {
    const b = getByte(selOffset + i);
    if (b == null) break;
    bytes[i] = b;
    loaded++;
  }
  if (loaded === 0) {
    el.innerHTML = `<span class="hvi-muted">${esc(t("Loading bytes…"))}</span>`;
    return;
  }
  const dv = new DataView(bytes.buffer);
  const i8 = dv.getInt8(0);
  const u8 = dv.getUint8(0);
  const i16le = loaded >= 2 ? String(dv.getInt16(0, true)) : "—";
  const u16le = loaded >= 2 ? String(dv.getUint16(0, true)) : "—";
  const u16be = loaded >= 2 ? String(dv.getUint16(0, false)) : "—";
  const i32le = loaded >= 4 ? String(dv.getInt32(0, true)) : "—";
  const u32be = loaded >= 4 ? String(dv.getUint32(0, false)) : "—";
  const f32le = loaded >= 4 ? Number(dv.getFloat32(0, true).toPrecision(6)).toString() : "—";
  const f64le = loaded >= 8 ? Number(dv.getFloat64(0, true).toPrecision(7)).toString() : "—";

  const cell = (k: string, v: string) =>
    `<span class="hvi-item"><span class="hvi-k">${k}</span><span class="hvi-v">${esc(v)}</span></span>`;

  el.innerHTML =
    cell("Int8/U8", `${i8} / ${u8}`) +
    cell("Int16 LE", i16le) +
    cell("UInt16 LE/BE", `${u16le} / ${u16be}`) +
    cell("Int32 LE", i32le) +
    cell("UInt32 BE", u32be) +
    cell("Float32 LE", f32le) +
    cell("Float64 LE", f64le);
}
