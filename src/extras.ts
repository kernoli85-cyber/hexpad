import { EditorState, EditorSelection, RangeSetBuilder, StateEffect, StateField } from "@codemirror/state";
import type { Text } from "@codemirror/state";
import type { Extension } from "@codemirror/state";
import { EditorView, ViewPlugin, ViewUpdate, Decoration, gutter, GutterMarker, } from "@codemirror/view";
import type { DecorationSet } from "@codemirror/view";
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);

/* ---------- multi-cursor ---------- */

export const altClickAddsCursor: Extension =
  EditorView.clickAddsSelectionRange.of((event: MouseEvent) => event.altKey);

function addCursor(dir: 1 | -1): (view: EditorView) => boolean {
  return (view: EditorView): boolean => {
    const { state } = view;
    const ranges = state.selection.ranges.map(r => {
      const line = state.doc.lineAt(r.head);
      const n = Math.min(Math.max(1, line.number + dir), state.doc.lines);
      const target = state.doc.line(n);
      const anchor = Math.min(target.from + (r.anchor - line.from), target.to);
      const head = Math.min(target.from + (r.head - line.from), target.to);
      return EditorSelection.range(anchor, head);
    });
    view.dispatch({ selection: EditorSelection.create(ranges, state.selection.mainIndex) });
    return true;
  };
}
export const addCursorDown = addCursor(1);
export const addCursorUp = addCursor(-1);

/* ---------- indent guides (level-exact for mixed tabs/spaces) ---------- */

const guideMark = Decoration.mark({ class: "cm-ig" });

/// One mark per indent LEVEL; the CSS draws a 1px line at the mark's right
/// edge. Because a tab always renders to the next multiple of tabSize, every
/// level boundary coincides with a character boundary — so the mark's box ends
/// exactly on the level's rendered column, for any mix of tabs and spaces.
function buildGuides(view: EditorView): DecorationSet {
  const tabSize = view.state.facet(EditorState.tabSize);
  const b = new RangeSetBuilder<Decoration>();
  for (const { from, to } of view.visibleRanges) {
    let pos = from;
    while (pos <= to) {
      const line = view.state.doc.lineAt(pos);
      const m = /^[ \t]+/.exec(line.text);
      if (m) {
        const ws = m[0];
        let col = 0;
        let level = 0;
        let segStart = 0;
        for (let i = 0; i < ws.length && level < 48; i++) {
          col = ws[i] === "\t" ? (Math.floor(col / tabSize) + 1) * tabSize : col + 1;
          const lvl = Math.floor(col / tabSize);
          if (lvl > level) {
            level = lvl;
            b.add(line.from + segStart, line.from + i + 1, guideMark);
            segStart = i + 1;
          }
        }
      }
      if (line.to >= to || line.to >= view.state.doc.length) break;
      pos = line.to + 1;
    }
  }
  return b.finish();
}

export function indentGuides(): Extension {
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) { this.decorations = buildGuides(view); }
      update(u: ViewUpdate) {
        const tabChanged = u.startState.facet(EditorState.tabSize) !== u.state.facet(EditorState.tabSize);
        if (u.docChanged || u.viewportChanged || tabChanged) this.decorations = buildGuides(u.view);
      }
    },
    { decorations: v => v.decorations },
  );
}

/* ---------- rainbow brackets (syntax-tree based) ---------- */

const BRACKET_NAMES = new Set(["(", ")", "[", "]", "{", "}"]);
const rbMarks = [0, 1, 2, 3, 4].map(i => Decoration.mark({ class: `cm-rb-${i}` }));

function buildRainbow(view: EditorView): DecorationSet {
  const tree = ensureSyntaxTree(view.state, view.viewport.to, 60) ?? syntaxTree(view.state);
  const b = new RangeSetBuilder<Decoration>();
  let depth = 0;
  tree.iterate({
    enter(node) {
      if (!BRACKET_NAMES.has(node.name)) return;
      const isOpen = node.name === "(" || node.name === "[" || node.name === "{";
      const cls = isOpen ? depth : Math.max(0, depth - 1);
      b.add(node.from, node.to, rbMarks[cls % 5]);
      depth = isOpen ? Math.min(depth + 1, 5) : Math.max(0, depth - 1);
    },
  });
  return b.finish();
}

export function rainbowBrackets(): Extension {
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) { this.decorations = buildRainbow(view); }
      update(u: ViewUpdate) { if (u.docChanged || u.viewportChanged) this.decorations = buildRainbow(u.view); }
    },
    { decorations: v => v.decorations },
  );
}

/* ---------- minimap (token-colored, theme-aware, proper thumb drag) ---------- */

export interface OverlayCtl { destroy(): void }

function isDarkMode(): boolean {
  const th = document.documentElement.getAttribute("data-theme");
  if (th === "dark") return true;
  if (th === "light") return false;
  return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

const MM_PAL_FALLBACK: Record<"dark" | "light", Record<string, string>> = {
  dark: {
    k: "rgba(86,156,214,.9)", s: "rgba(110,192,110,.85)", n: "rgba(220,170,110,.9)",
    c: "rgba(140,150,165,.48)", h: "rgba(197,146,234,.9)", t: "rgba(78,201,176,.85)",
    d: "rgba(163,173,186,.62)",
  },
  light: {
    k: "rgba(0,103,192,.85)", s: "rgba(10,125,51,.8)", n: "rgba(154,83,0,.85)",
    c: "rgba(120,130,145,.45)", h: "rgba(139,47,158,.85)", t: "rgba(3,121,124,.8)",
    d: "rgba(90,100,115,.6)",
  },
};

function classifyNode(name: string): string {
  const n = name.toLowerCase();
  if (n.includes("comment")) return "c";
  if (n.includes("string") || n.includes("regexp")) return "s";
  if (n.includes("keyword") || n.includes("atom") || n.includes("bool")) return "k";
  if (n.includes("number") || n.includes("integer")) return "n";
  if (n.includes("heading") || n.includes("emphasis") || n.includes("strong") || n.includes("link")) return "h";
  if (n.includes("tag") || n.includes("typename") || n.includes("propertyname") || n.includes("property")) return "t";
  return "d";
}

function readLiveThemePalette(view: EditorView): Record<string, string> {
  const base = { ...MM_PAL_FALLBACK[isDarkMode() ? "dark" : "light"] };
  try {
    const contentStyle = getComputedStyle(view.contentDOM);
    if (contentStyle.color) base.d = contentStyle.color;
    const rootStyle = getComputedStyle(document.documentElement);
    const accent = rootStyle.getPropertyValue("--accent").trim();
    if (accent) base.h = accent;
    // Sample real rendered CodeMirror syntax tokens from the active document & theme
    const tree = syntaxTree(view.state);
    const seen = new Set<string>();
    const spans = view.contentDOM.querySelectorAll<HTMLElement>("span[class]");
    for (let i = 0; i < spans.length && seen.size < 6; i++) {
      const sp = spans[i];
      if (!sp.textContent || !sp.textContent.trim()) continue;
      let pos = -1;
      try { pos = view.posAtDOM(sp); } catch { continue; }
      if (pos < 0 || pos >= view.state.doc.length) continue;
      const node = tree.resolveInner(pos, 1);
      const cls = classifyNode(node.name);
      if (cls !== "d" && !seen.has(cls)) {
        const col = getComputedStyle(sp).color;
        if (col && col !== base.d) {
          base[cls] = col;
          seen.add(cls);
        }
      }
    }
  } catch { /* fallback to theme palette */ }
  return base;
}

export interface MinimapOpts {
  onHide?: () => void;
}

export function attachMinimap(view: EditorView, host: HTMLElement, opts?: MinimapOpts): OverlayCtl {
  const wrap = document.createElement("div");
  wrap.className = "cm-minimap";
  const canvas = document.createElement("canvas");
  const vp = document.createElement("div");
  vp.className = "mm-vp";
  wrap.append(canvas, vp);
  host.appendChild(wrap);

  const W = 84;
  const LINE_H = 3;
  let raf = 0;
  let needDraw = true;
  let lastDoc: unknown = null;
  let lastH = -1;
  let lastDark = isDarkMode();
  let lastMmScroll = -1;
  let lastThemeSig = "";
  let useSyntaxColors = true;
  let ctxMenu: HTMLDivElement | null = null;
  const baseFg = () => getComputedStyle(view.contentDOM).color || MM_PAL_FALLBACK[isDarkMode() ? "dark" : "light"].d;
  const closeCtxMenu = () => { if (ctxMenu) { ctxMenu.remove(); ctxMenu = null; } };
  const onDocPointerDown = (e: PointerEvent) => {
    if (ctxMenu && !ctxMenu.contains(e.target as Node)) closeCtxMenu();
  };
  const onDocKeyDown = (e: KeyboardEvent) => { if (e.key === "Escape") closeCtxMenu(); };
  document.addEventListener("pointerdown", onDocPointerDown, true);
  document.addEventListener("keydown", onDocKeyDown);
  wrap.addEventListener("contextmenu", e => {
    e.preventDefault();
    e.stopPropagation();
    closeCtxMenu();
    const m = document.createElement("div");
    m.className = "mm-ctx-menu";
    m.innerHTML = `
      <button type="button" class="mm-ctx-item" data-act="syntax">${useSyntaxColors ? "✓ " : "  "}Syntax Colors</button>
      <div class="mm-ctx-sep"></div>
      <button type="button" class="mm-ctx-item" data-act="hide">Hide Minimap</button>
    `;
    document.body.appendChild(m);
    const x = Math.min(e.clientX, window.innerWidth - 170);
    const y = Math.min(e.clientY, window.innerHeight - 90);
    m.style.left = `${Math.max(6, x)}px`;
    m.style.top = `${Math.max(6, y)}px`;
    m.querySelector('[data-act="syntax"]')!.addEventListener("click", () => {
      useSyntaxColors = !useSyntaxColors;
      needDraw = true;
      closeCtxMenu();
    });
    m.querySelector('[data-act="hide"]')!.addEventListener("click", () => {
      closeCtxMenu();
      opts?.onHide?.();
    });
    ctxMenu = m;
  });

  const getScroller = () => view.dom.querySelector(".cm-scroller") as HTMLElement | null;

  const metrics = () => {
    const scroller = getScroller();
    const h = Math.max(1, host.clientHeight);
    const totalLines = Math.max(1, view.state.doc.lines);
    const contentPx = totalLines * LINE_H;
    const renderedH = Math.min(h, contentPx);
    const scrollH = scroller ? Math.max(1, scroller.scrollHeight) : h;
    const clientH = scroller ? Math.max(1, scroller.clientHeight) : h;
    const maxScroll = Math.max(0, scrollH - clientH);
    const scrollTop = scroller ? clamp(scroller.scrollTop, 0, maxScroll) : 0;
    const scrollFrac = maxScroll > 0 ? scrollTop / maxScroll : 0;
    const mmScroll = contentPx > h ? scrollFrac * (contentPx - h) : 0;
    const visFrac = clamp(clientH / scrollH, 0.02, 1);
    const vpH = clamp(visFrac * contentPx, 18, Math.max(18, renderedH));
    const trackH = Math.max(0, renderedH - vpH);
    const vpTop = maxScroll > 0 ? scrollFrac * trackH : 0;
    return { scroller, h, totalLines, contentPx, renderedH, maxScroll, scrollTop, scrollFrac, mmScroll, vpH, trackH, vpTop };
  };

  const draw = () => {
    const m = metrics();
    if (m.h < 20) return;
    const dpr = window.devicePixelRatio || 1;
    const cw = Math.round(W * dpr);
    const chh = Math.round(m.h * dpr);
    if (canvas.width !== cw || canvas.height !== chh) {
      canvas.width = cw;
      canvas.height = chh;
      canvas.style.width = `${W}px`;
      canvas.style.height = `${m.h}px`;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, m.h);

    const pal = useSyntaxColors ? readLiveThemePalette(view) : { k: baseFg(), s: baseFg(), n: baseFg(), c: baseFg(), h: baseFg(), t: baseFg(), d: baseFg() };
    const state = view.state;
    const tree = syntaxTree(state);
    const charW = (W - 8) / 92;

    const firstLine = Math.max(1, Math.floor(m.mmScroll / LINE_H) + 1);
    const lastLine = Math.min(m.totalLines, Math.ceil((m.mmScroll + m.h) / LINE_H) + 1);

    for (let ln = firstLine; ln <= lastLine; ln++) {
      const y = (ln - 1) * LINE_H - m.mmScroll;
      if (y + LINE_H < 0 || y > m.h) continue;
      const line = state.doc.line(ln);
      if (!line.text.trim()) continue;
      const lead = line.text.length - line.text.trimStart().length;
      const x0 = 4 + Math.min(36, lead) * charW;
      let x = x0;
      let drew = false;
      const lim = Math.min(line.to, line.from + 200);
      tree.iterate({
        from: line.from,
        to: lim,
        enter: node => {
          if (node.node.firstChild) return;
          const len = node.to - node.from;
          if (len <= 0 || len > 400) return;
          const text = state.sliceDoc(node.from, Math.min(node.to, lim));
          if (!text.trim()) { x += len * charW; return; }
          drew = true;
          const avail = W - 4 - x;
          if (avail > 0) {
            ctx.fillStyle = pal[classifyNode(node.name)];
            ctx.fillRect(x, y, Math.min(Math.max(1, len * charW), avail), 2);
          }
          x += len * charW;
        },
      });
      if (!drew) {
        const content = line.text.trimEnd().length - lead;
        const avail = W - 4 - x0;
        if (content > 0 && avail > 0) {
          ctx.fillStyle = pal.d;
          ctx.fillRect(x0, y, Math.min(Math.max(1, content * charW), avail), 2);
        }
      }
    }
    lastMmScroll = m.mmScroll;
  };

  const updateVp = () => {
    const m = metrics();
    if (!m.scroller) return;
    if (m.maxScroll <= 0) {
      vp.style.display = "block";
      vp.style.top = "0px";
      vp.style.height = `${m.renderedH}px`;
      return;
    }
    vp.style.display = "block";
    vp.style.height = `${m.vpH}px`;
    vp.style.top = `${m.vpTop}px`;
    if (Math.abs(m.mmScroll - lastMmScroll) >= 0.5) needDraw = true;
  };

  const tick = () => {
    raf = requestAnimationFrame(tick);
    updateVp();
    const doc = view.state.doc;
    const h = host.clientHeight;
    const dk = isDarkMode();
    const themeSig = (document.documentElement.getAttribute("data-theme") || "") + "|" + getComputedStyle(document.documentElement).getPropertyValue("--bg") + "|" + getComputedStyle(document.documentElement).getPropertyValue("--accent");
    if (doc !== lastDoc || h !== lastH || dk !== lastDark || themeSig !== lastThemeSig) {
      lastDoc = doc; lastH = h; lastDark = dk; lastThemeSig = themeSig;
      needDraw = true;
    }
    if (needDraw) {
      needDraw = false;
      draw();
    }
  };

  let dragging = false;
  let dragGrabOffset = 0;

  const scrollFromClientY = (clientY: number) => {
    const m = metrics();
    if (!m.scroller || m.maxScroll <= 0) return;
    const rect = wrap.getBoundingClientRect();
    const localY = clientY - rect.top;
    const targetTop = clamp(localY - dragGrabOffset, 0, Math.max(1, m.trackH));
    const frac = m.trackH > 0 ? clamp(targetTop / m.trackH, 0, 1) : 0;
    m.scroller.scrollTop = frac * m.maxScroll;
    updateVp();
    if (needDraw) { needDraw = false; draw(); }
  };

  const onMouseDown = (e: MouseEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const m = metrics();
    const rect = wrap.getBoundingClientRect();
    const localY = e.clientY - rect.top;
    dragging = true;
    wrap.classList.add("dragging");
    document.body.style.userSelect = "none";
    if (localY >= m.vpTop && localY <= m.vpTop + m.vpH) {
      dragGrabOffset = localY - m.vpTop;
    } else {
      dragGrabOffset = m.vpH / 2;
      scrollFromClientY(e.clientY);
    }
  };

  const onMouseMove = (e: MouseEvent) => {
    if (!dragging) return;
    e.preventDefault();
    scrollFromClientY(e.clientY);
  };

  const onMouseUp = () => {
    if (!dragging) return;
    dragging = false;
    wrap.classList.remove("dragging");
    document.body.style.userSelect = "";
  };

  wrap.addEventListener("mousedown", onMouseDown);
  window.addEventListener("mousemove", onMouseMove);
  window.addEventListener("mouseup", onMouseUp);

  const ro = new ResizeObserver(() => { needDraw = true; });
  ro.observe(host);

  raf = requestAnimationFrame(tick);
  return {
    destroy() {
      cancelAnimationFrame(raf);
      wrap.removeEventListener("mousedown", onMouseDown);
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
      if (dragging) document.body.style.userSelect = "";
      ro.disconnect();
      closeCtxMenu(); document.removeEventListener("pointerdown", onDocPointerDown, true); document.removeEventListener("keydown", onDocKeyDown); wrap.remove();
    },
  };
}


/* ---------- sticky scroll (v2.1.0: accurate scope detection, syntax colors, no comment headers) ---------- */

export interface StickyOpts {
  isMarkdown: () => boolean;
  fontSize: () => number;
  maxLines?: () => number;
}

const STICKY_COMMENT_RE = /^\s*(?:\/\/|\/\*|\*|#(?!#{0,5}\s+[\S])|--|;|<!--)/;
const STICKY_CLOSE_ONLY_RE = /^\s*[\}\]\)]+\s*(?:else\b.*)?[;,]?\s*$/;
const STICKY_CODE_HEADER_RE = /^\s*(?:(?:export|default|async|public|private|protected|static|abstract|readonly|virtual|override|inline|pub(?:\([^)]*\))?|unsafe|extern|const|let|var)\s+)*(?:function\b|class\b|interface\b|type\s+\w+\s*=|enum\b|struct\b|impl\b|trait\b|mod\b|fn\b|def\b|namespace\b|module\b|package\b|SELECT\b|CREATE\b|WITH\b|BEGIN\b|CASE\b)|^\s*(?:[A-Za-z_$][\w$]*\s*\([^)]*\)\s*(?::\s*[^{]+)?\{)|^\s*(?:["']?[A-Za-z0-9_.-]+["']?\s*:\s*[\{\[]\s*$)|^\s*\[[^\]]+\]\s*$|^\s*<[A-Za-z][\w:-]*(?:\s[^>]*)?>(?!.*<\/[A-Za-z])/;
const STICKY_YAML_KEY_RE = /^([ \t]*)(?:["']?[A-Za-z0-9_.-]+["']?\s*:\s*(?:#.*)?$)/;

function isCommentOrNoiseLine(text: string, isMarkdown: boolean): boolean {
  const trimmed = text.trim();
  if (!trimmed) return true;
  if (isMarkdown) {
    return !/^#{1,4}\s+\S/.test(trimmed);
  }
  if (/^\s*(?:\/\/|\/\*|\*|<!--|--|;|#\s|#\!|#*$)/.test(text)) return true;
  if (STICKY_COMMENT_RE.test(text)) return true;
  if (STICKY_CLOSE_ONLY_RE.test(text)) return true;
  return false;
}

function lineIndentCols(text: string): number {
  const ws = (text.match(/^[ \t]*/) ?? [""])[0];
  return ws.replace(/\t/g, "    ").length;
}

function isScopeHeaderCandidate(text: string, isMarkdown: boolean): boolean {
  if (isCommentOrNoiseLine(text, isMarkdown)) return false;
  const trimmed = text.trim();
  if (isMarkdown) return /^#{1,4}\s+\S/.test(trimmed);
  if (STICKY_CODE_HEADER_RE.test(text)) return true;
  if (STICKY_YAML_KEY_RE.test(text)) return true;
  // Block opener ending with { or : (e.g., Python def/class/if, JS/TS/Rust/C blocks)
  if (/[\{:]$/.test(trimmed) && !/^(?:else|catch|finally)\b/.test(trimmed)) return true;
  return false;
}

function stickyContext(view: EditorView, isMarkdown: boolean, maxLines: number): number[] {
  const state = view.state;
  const scroller = view.dom.querySelector(".cm-scroller") as HTMLElement | null;
  if (!scroller || scroller.scrollTop < 4) return [];

  const limit = Math.max(1, Math.min(5, maxLines));
  const topBlock = view.lineBlockAtHeight(scroller.scrollTop + 2);
  const firstLine = state.doc.lineAt(topBlock.from).number;
  if (firstLine <= 1) return [];

  if (isMarkdown) {
    const headers: { line: number; level: number }[] = [];
    for (let i = firstLine - 1; i >= 1; i--) {
      const m = /^(#{1,4})\s+\S/.exec(state.doc.line(i).text.trim());
      if (!m) continue;
      const lvl = m[1].length;
      if (!headers.length || lvl < headers[headers.length - 1].level) {
        headers.push({ line: i, level: lvl });
        if (lvl === 1) break;
      }
    }
    headers.reverse();
    return headers.slice(-limit).map(h => h.line);
  }

  // Primary: Syntax-tree ancestor walk, filtering out comments & non-scope nodes
  const vr = view.visibleRanges;
  const treeEnd = vr.length ? Math.min(state.doc.length, vr[vr.length - 1].to) : state.doc.length;
  const tree = ensureSyntaxTree(state, treeEnd, 150) ?? syntaxTree(state);
  const lineObj = state.doc.line(firstLine);
  const probe = Math.min(lineObj.from + (lineObj.text.search(/\S|$/) || 0), lineObj.to);
  let cur = tree.resolveInner(probe, 1);
  const seen = new Set<number>();
  const out: number[] = [];
  let steps = 0;
  while (cur.parent && steps++ < 400) {
    cur = cur.parent;
    if (cur.from < lineObj.from && cur.to > lineObj.from) {
      const nodeName = cur.name;
      if (/Comment|String|Template|Script|Document|Program|File/i.test(nodeName)) continue;
      const ln = state.doc.lineAt(cur.from).number;
      if (ln < firstLine && !seen.has(ln)) {
        const txt = state.doc.line(ln).text;
        if (isScopeHeaderCandidate(txt, false)) {
          seen.add(ln);
          out.push(ln);
        }
      }
    }
  }
  out.reverse();
  if (out.length) return out.slice(-limit);

  // Fallback: Indentation-based scope walk (strictly skipping comments & closing braces)
  let curLine = firstLine;
  while (curLine <= state.doc.lines && state.doc.line(curLine).text.trim() === "") curLine++;
  let lvl = curLine <= state.doc.lines ? lineIndentCols(state.doc.line(curLine).text) : 0;
  const indentOut: number[] = [];
  for (let i = firstLine - 1; i >= 1 && indentOut.length < limit; i--) {
    const txt = state.doc.line(i).text;
    if (isCommentOrNoiseLine(txt, false)) continue;
    const d = lineIndentCols(txt);
    if (d < lvl && isScopeHeaderCandidate(txt, false)) {
      indentOut.unshift(i);
      lvl = d;
      if (lvl === 0) break;
    }
  }
  return indentOut.slice(-limit);
}

function renderStickySyntaxSpans(text: string): DocumentFragment {
  const frag = document.createDocumentFragment();
  // Lightweight token colorizer using our --syn-* CSS variables so sticky lines match editor syntax colors
  const tokRe = /(\/\/.*$|#\s.*$|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\b(?:export|default|async|await|function|class|interface|type|enum|const|let|var|return|struct|impl|trait|pub|fn|mod|def|import|from|SELECT|CREATE|TABLE|WITH|BEGIN)\b|\b\d+(?:\.\d+)?\b|[A-Za-z_$][\w$]*(?=\s*\()|[A-Za-z0-9_.-]+(?=\s*:))/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = tokRe.exec(text)) !== null) {
    if (m.index > last) frag.appendChild(document.createTextNode(text.slice(last, m.index)));
    const tok = m[0];
    const span = document.createElement("span");
    if (tok.startsWith("//") || tok.startsWith("#")) span.className = "cs-tok-comment";
    else if (tok.startsWith('"') || tok.startsWith("'")) span.className = "cs-tok-string";
    else if (/^\d/.test(tok)) span.className = "cs-tok-number";
    else if (/^(?:export|default|async|await|function|class|interface|type|enum|const|let|var|return|struct|impl|trait|pub|fn|mod|def|import|from|SELECT|CREATE|TABLE|WITH|BEGIN)$/.test(tok)) span.className = "cs-tok-keyword";
    else if (text.slice(m.index + tok.length).trimStart().startsWith(":")) span.className = "cs-tok-prop";
    else span.className = "cs-tok-fn";
    span.textContent = tok;
    frag.appendChild(span);
    last = m.index + tok.length;
  }
  if (last < text.length) frag.appendChild(document.createTextNode(text.slice(last)));
  return frag;
}

export function attachSticky(view: EditorView, host: HTMLElement, opts: StickyOpts): OverlayCtl {
  const bar = document.createElement("div");
  bar.className = "cm-sticky";
  bar.style.display = "none";
  host.appendChild(bar);
  let raf = 0;
  let lastTop = -1;
  let lastDoc: unknown = null;
  let lastH = -1;
  let lastKey = "";

  const compute = () => {
    const maxL = opts.maxLines ? opts.maxLines() : 3;
    const sticky = stickyContext(view, opts.isMarkdown(), maxL);
    const fs = opts.fontSize();
    const key = sticky.map(n => n + ":" + view.state.doc.line(n).text).join("\n") + "|" + fs;
    if (key === lastKey) return;
    lastKey = key;

    bar.innerHTML = "";
    if (!sticky.length) {
      bar.style.display = "none";
      bar.style.height = "0px";
      return;
    }
    bar.style.display = "block";
    const lh = Math.round(fs * 1.55);
    bar.style.fontSize = `${fs}px`;
    const barHeight = sticky.length * lh;

    for (const n of sticky) {
      const row = document.createElement("div");
      row.className = "cm-sticky-line";
      row.dataset.line = String(n);
      row.style.height = `${lh}px`;
      const num = document.createElement("span");
      num.className = "cs-num";
      num.textContent = String(n);
      const txt = document.createElement("span");
      txt.className = "cs-text";
      txt.appendChild(renderStickySyntaxSpans(view.state.doc.line(n).text));
      row.append(num, txt);
      row.addEventListener("mousedown", e => e.preventDefault());
      row.addEventListener("click", () => {
        const targetLine = view.state.doc.line(Math.min(n, view.state.doc.lines));
        view.dispatch({
          selection: { anchor: targetLine.from },
          userEvent: "select.sticky",
        });
        view.focus();
        // Scroll so target line sits cleanly BELOW the sticky bar (never hidden behind it)
        const scroller = view.dom.querySelector(".cm-scroller") as HTMLElement | null;
        if (scroller) {
          const block = view.lineBlockAt(targetLine.from);
          const remainingAbove = sticky.indexOf(n);
          const reserve = remainingAbove > 0 ? remainingAbove * lh + 4 : 4;
          scroller.scrollTop = Math.max(0, block.top - reserve);
        } else {
          view.dispatch({ effects: EditorView.scrollIntoView(targetLine.from, { y: "start", yMargin: barHeight + 8 }) });
        }
      });
      bar.appendChild(row);
    }
    bar.style.height = `${barHeight}px`;
  };

  const tick = () => {
    raf = requestAnimationFrame(tick);
    const scroller = view.dom.querySelector(".cm-scroller") as HTMLElement | null;
    if (!scroller) return;
    if (scroller.scrollTop !== lastTop || view.state.doc !== lastDoc || host.clientHeight !== lastH) {
      lastTop = scroller.scrollTop;
      lastDoc = view.state.doc;
      lastH = host.clientHeight;
      compute();
    }
  };
  raf = requestAnimationFrame(tick);
  return { destroy() { cancelAnimationFrame(raf); bar.remove(); } };
}

/* ---------- v1.2: find-bar dry-run match highlighting ---------- */

export const setSearchMatches = StateEffect.define<
  { source: string; caseSensitive: boolean; regexp: boolean } | null
>();

interface MatchQuery { source: string; caseSensitive: boolean; regexp: boolean }

const matchMark = Decoration.mark({ class: "cm-findall" });

function computeMatchDeco(doc: Text, q: MatchQuery): DecorationSet {
  if (!q.source) return Decoration.none;
  let re: RegExp;
  try {
    const src = q.regexp ? q.source : q.source.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    re = new RegExp(src, (q.caseSensitive ? "" : "i") + "gu");
  } catch { return Decoration.none; } // invalid regex → no highlight, bar shows the error
  const b = new RangeSetBuilder<Decoration>();
  const text = doc.sliceString(0);
  let m: RegExpExecArray | null;
  let guard = 0;
  while ((m = re.exec(text)) !== null && guard++ < 2000) {
    if (m[0].length > 0) {
      // Mark decorations must never cross line boundaries — a regex matching
      // across \n would throw inside the field update. Split such spans into
      // per-line fragments so multi-line matches still highlight, legally.
      let pos = m.index;
      const end = m.index + m[0].length;
      while (pos < end) {
        const line = doc.lineAt(pos);
        const seg = Math.min(end, line.to);
        if (seg > pos) b.add(pos, seg, matchMark);
        pos = line.to + 1;
      }
    } else {
      re.lastIndex++;
    }
  }
  return b.finish();
}

export const searchMatchField = StateField.define<{ q: MatchQuery | null; deco: DecorationSet }>({
  create: () => ({ q: null, deco: Decoration.none }),
  update(value, tr) {
    let { q, deco } = value;
    deco = deco.map(tr.changes);
    for (const e of tr.effects) {
      if (e.is(setSearchMatches)) {
        q = e.value;
        deco = q ? computeMatchDeco(tr.state.doc, q) : Decoration.none;
      }
    }
    if (q && tr.docChanged) deco = computeMatchDeco(tr.state.doc, q);
    return { q, deco };
  },
  provide: f => EditorView.decorations.from(f, v => v.deco),
});

/* ---------- v1.2: rectangular (column) selection ---------- */

interface RectSel { line: number; colA: number; colB: number; lo: number; hi: number; at: number }
const rectSels = new WeakMap<EditorView, RectSel>();

function rectApply(view: EditorView, st: RectSel) {
  const doc = view.state.doc;
  const ranges = [];
  const from = Math.min(st.lo, st.hi), to = Math.max(st.lo, st.hi);
  for (let l = from; l <= to; l++) {
    const line = doc.line(Math.min(Math.max(1, l), doc.lines));
    const a = Math.min(line.from + Math.min(st.colA, line.to - line.from), line.to);
    const b2 = Math.min(line.from + Math.min(st.colB, line.to - line.from), line.to);
    ranges.push(EditorSelection.range(a, b2));
  }
  view.dispatch({ selection: EditorSelection.create(ranges, ranges.length - 1) });
}

function columnExtend(view: EditorView, dir: 1 | -1): boolean {
  const prev = rectSels.get(view);
  const now = Date.now();
  if (!prev || now - prev.at > 1500) {
    const sel = view.state.selection.main;
    const la = view.state.doc.lineAt(sel.anchor);
    const lh = view.state.doc.lineAt(sel.head);
    const st: RectSel = { line: lh.number, colA: sel.anchor - la.from, colB: sel.head - lh.from, lo: lh.number, hi: lh.number, at: now };
    st.hi = lh.number + dir;
    rectSels.set(view, st);
    rectApply(view, st);
    return true;
  }
  prev.at = now;
  if (dir === 1) prev.hi += 1; else prev.lo -= 1;
  rectApply(view, prev);
  return true;
}

export const columnSelectDown = (view: EditorView): boolean => columnExtend(view, 1);
export const columnSelectUp = (view: EditorView): boolean => columnExtend(view, -1);

/* ---------- v1.3: git added-lines gutter ---------- */

export const setGitAdded = StateEffect.define<number[] | null>();

class GitPlus extends GutterMarker {
  toDOM() { const el = document.createElement("div"); el.className = "gm-add"; el.textContent = "+"; return el; }
}
const gitPlus = new GitPlus();

const gitAddedField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    let v = value;
    if (tr.docChanged) {
      // typing on a marked line invalidates just that mark — the rest survive
      v = v.update({ filter: (from, to) => !tr.changes.touchesRange(from, to) });
    }
    v = v.map(tr.changes);
    for (const e of tr.effects) {
      if (e.is(setGitAdded)) {
        const doc = tr.state.doc;
        v = Decoration.set(
          (e.value ?? [])
            .filter(n => n >= 1 && n <= doc.lines)
            .map(n => Decoration.line({ class: "cm-git-add" }).range(doc.line(n).from)),
        );
      }
    }
    return v;
  },
  provide: f => EditorView.decorations.from(f),
});

export const gitGutterExt: Extension = [
  gitAddedField,
  gutter({
    class: "cm-git-gutter",
    lineMarker(view, line) {
      const set = view.state.field(gitAddedField);
      // RangeSet.iter() takes no range argument and its cursor's next() returns void,
      // so scan the line's span with between() instead.
      let marked = false;
      set.between(line.from, line.to, () => { marked = true; return false; });
      return marked ? gitPlus : null;
    },
  }),
];