import { invoke } from "@tauri-apps/api/core";
import { StateEffect, StateField, type Extension } from "@codemirror/state";
import { Decoration, type DecorationSet, gutter, GutterMarker } from "@codemirror/view";
import DOMPurify from "dompurify";
import { t, tf } from "./i18n";

/* v1.4 feature module:
   - Disk-diff gutter (unsaved changes vs last opened/saved disk baseline)
   - 3-way merge (diff3) with per-conflict resolution
   - JSON & CSV structural diff
   - Plugin API v1-beta sanitized Dock Panels
*/

export interface V14Doc {
  id: number;
  name: string;
  path: string | null;
  format: string;
  getText(): string;
}

export interface V14Ctx {
  allDocs(): V14Doc[];
  activeDoc(): V14Doc | null;
  createMergedDoc(name: string, text: string): void;
  replaceActiveText(text: string): void;
  showInfo(title: string, message: string): void;
}

let ctx: V14Ctx | null = null;

/* ================= 1. Disk-Diff Gutter ================= */

export interface DiskDiffMarks {
  added: number[];
  changed: number[];
}

export const setDiskDiffMarks = StateEffect.define<DiskDiffMarks | null>();

class DiskMark extends GutterMarker {
  cls: string;
  constructor(cls: string) {
    super();
    this.cls = cls;
  }
  toDOM() {
    const el = document.createElement("div");
    el.className = this.cls;
    return el;
  }
}

const diskAddMarker = new DiskMark("dm-add");
const diskModMarker = new DiskMark("dm-mod");

const diskDiffField = StateField.define<{ added: DecorationSet; changed: DecorationSet }>({
  create: () => ({ added: Decoration.none, changed: Decoration.none }),
  update(value, tr) {
    let added = value.added.map(tr.changes);
    let changed = value.changed.map(tr.changes);
    for (const e of tr.effects) {
      if (e.is(setDiskDiffMarks)) {
        if (!e.value) {
          added = Decoration.none;
          changed = Decoration.none;
        } else {
          const doc = tr.state.doc;
          const addSet = [...new Set(e.value.added)].filter(n => n >= 1 && n <= doc.lines).sort((a, b) => a - b);
          const modSet = [...new Set(e.value.changed)].filter(n => n >= 1 && n <= doc.lines).sort((a, b) => a - b);
          added = Decoration.set(addSet.map(n => Decoration.line({ class: "cm-disk-add" }).range(doc.line(n).from)));
          changed = Decoration.set(modSet.map(n => Decoration.line({ class: "cm-disk-mod" }).range(doc.line(n).from)));
        }
      }
    }
    return { added, changed };
  },
});

export const diskDiffGutterExt: Extension = [
  diskDiffField,
  gutter({
    class: "cm-disk-gutter",
    lineMarkerChange(update) {
      return update.transactions.some(tr => tr.effects.some(e => e.is(setDiskDiffMarks)));
    },
    lineMarker(view, line) {
      const f = view.state.field(diskDiffField);
      let isMod = false;
      f.changed.between(line.from, line.to, () => { isMod = true; return false; });
      if (isMod) return diskModMarker;
      let isAdd = false;
      f.added.between(line.from, line.to, () => { isAdd = true; return false; });
      return isAdd ? diskAddMarker : null;
    },
  }),
];

function splitLinesNorm(text: string): string[] {
  return text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
}

interface LineEdit {
  aStart: number;
  aEnd: number;
  bStart: number;
  bEnd: number;
}

/* Myers-like O(ND) / bounded LCS line diff returning changed hunks */
function diffLineHunks(a: string[], b: string[]): LineEdit[] {
  const n = a.length;
  const m = b.length;
  // Strip common prefix & suffix
  let p = 0;
  while (p < n && p < m && a[p] === b[p]) p++;
  let s = 0;
  while (s < n - p && s < m - p && a[n - 1 - s] === b[m - 1 - s]) s++;
  const an = n - p - s;
  const bm = m - p - s;
  if (an === 0 && bm === 0) return [];
  if (an === 0 || bm === 0) return [{ aStart: p, aEnd: p + an, bStart: p, bEnd: p + bm }];

  // Guard very large files so typing stays instant
  if (an * bm > 400_000) {
    // Fallback: line-by-line positional comparison in the middle region
    const hunks: LineEdit[] = [];
    const maxLen = Math.max(an, bm);
    let i = 0;
    while (i < maxLen) {
      const same = i < an && i < bm && a[p + i] === b[p + i];
      if (same) { i++; continue; }
      const start = i;
      while (i < maxLen && !(i < an && i < bm && a[p + i] === b[p + i])) i++;
      hunks.push({
        aStart: p + Math.min(start, an),
        aEnd: p + Math.min(i, an),
        bStart: p + Math.min(start, bm),
        bEnd: p + Math.min(i, bm),
      });
    }
    return hunks;
  }

  // Standard DP LCS table on trimmed middle slice
  const dp = new Int32Array((an + 1) * (bm + 1));
  const stride = bm + 1;
  for (let i = an - 1; i >= 0; i--) {
    const ai = a[p + i];
    const row = i * stride;
    const nextRow = (i + 1) * stride;
    for (let j = bm - 1; j >= 0; j--) {
      if (ai === b[p + j]) {
        dp[row + j] = dp[nextRow + j + 1] + 1;
      } else {
        const down = dp[nextRow + j];
        const right = dp[row + j + 1];
        dp[row + j] = down >= right ? down : right;
      }
    }
  }

  const hunks: LineEdit[] = [];
  let i = 0, j = 0;
  while (i < an || j < bm) {
    if (i < an && j < bm && a[p + i] === b[p + j]) {
      i++; j++;
      continue;
    }
    const aStart = p + i;
    const bStart = p + j;
    while ((i < an || j < bm) && !(i < an && j < bm && a[p + i] === b[p + j])) {
      if (i < an && (j >= bm || dp[(i + 1) * stride + j] >= dp[i * stride + (j + 1)])) {
        i++;
      } else {
        j++;
      }
    }
    hunks.push({ aStart, aEnd: p + i, bStart, bEnd: p + j });
  }
  return hunks;
}

export function computeDiskDiffLines(baseline: string, current: string): DiskDiffMarks {
  if (baseline === current) return { added: [], changed: [] };
  const a = splitLinesNorm(baseline);
  const b = splitLinesNorm(current);
  const hunks = diffLineHunks(a, b);
  const added: number[] = [];
  const changed: number[] = [];
  for (const h of hunks) {
    const aCount = h.aEnd - h.aStart;
    const bCount = h.bEnd - h.bStart;
    if (bCount === 0) {
      // Deletion only: mark nearest surviving line as changed
      const ln = Math.min(Math.max(1, h.bStart), b.length);
      changed.push(ln);
    } else if (aCount === 0) {
      for (let k = h.bStart; k < h.bEnd; k++) added.push(k + 1);
    } else {
      const modCount = Math.min(aCount, bCount);
      for (let k = 0; k < modCount; k++) changed.push(h.bStart + k + 1);
      for (let k = modCount; k < bCount; k++) added.push(h.bStart + k + 1);
    }
  }
  return { added, changed };
}

/* ================= 2. 3-Way Merge (diff3) ================= */

export type ConflictChoice = "unresolved" | "ours" | "theirs" | "both";

export type MergeChunk =
  | { kind: "ok"; lines: string[] }
  | { kind: "conflict"; id: number; base: string[]; ours: string[]; theirs: string[]; choice: ConflictChoice };

function arraysEqual(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function applyHunksToSlice(base: string[], target: string[], hunks: LineEdit[], from: number, to: number): string[] {
  const out: string[] = [];
  let pos = from;
  for (const h of hunks) {
    if (h.aStart === h.aEnd) {
      if (h.aStart < from || h.aStart > to) continue;
    } else {
      if (h.aEnd <= from || h.aStart >= to) continue;
    }
    if (h.aStart > pos) out.push(...base.slice(pos, Math.min(h.aStart, to)));
    out.push(...target.slice(h.bStart, h.bEnd));
    pos = Math.max(pos, Math.min(h.aEnd, to));
  }
  if (pos < to) out.push(...base.slice(pos, to));
  return out;
}

export function diff3Merge(baseText: string, oursText: string, theirsText: string): MergeChunk[] {
  const base = splitLinesNorm(baseText);
  const ours = splitLinesNorm(oursText);
  const theirs = splitLinesNorm(theirsText);
  const hOurs = diffLineHunks(base, ours);
  const hTheirs = diffLineHunks(base, theirs);

  // Merge overlapping base-intervals from both sides into unified regions
  interface Interval { start: number; end: number; hasOurs: boolean; hasTheirs: boolean }
  const raw: Interval[] = [
    ...hOurs.map(h => ({ start: h.aStart, end: h.aEnd, hasOurs: true, hasTheirs: false })),
    ...hTheirs.map(h => ({ start: h.aStart, end: h.aEnd, hasOurs: false, hasTheirs: true })),
  ].sort((x, y) => x.start - y.start || x.end - y.end);

  const regions: Interval[] = [];
  for (const iv of raw) {
    const prev = regions[regions.length - 1];
    const overlaps = prev && (
      iv.start < prev.end ||
      (iv.start === prev.end && (prev.start === prev.end || iv.start === iv.end))
    );
    if (overlaps) {
      prev.end = Math.max(prev.end, iv.end);
      prev.hasOurs = prev.hasOurs || iv.hasOurs;
      prev.hasTheirs = prev.hasTheirs || iv.hasTheirs;
    } else {
      regions.push({ ...iv });
    }
  }

  const chunks: MergeChunk[] = [];
  const pushOk = (lines: string[]) => {
    if (!lines.length) return;
    const prev = chunks[chunks.length - 1];
    if (prev && prev.kind === "ok") prev.lines.push(...lines);
    else chunks.push({ kind: "ok", lines: [...lines] });
  };

  let cur = 0;
  let cid = 1;
  for (const r of regions) {
    if (r.start > cur) pushOk(base.slice(cur, r.start));
    const baseSlice = base.slice(r.start, r.end);
    const oursSlice = r.hasOurs ? applyHunksToSlice(base, ours, hOurs, r.start, r.end) : baseSlice;
    const theirsSlice = r.hasTheirs ? applyHunksToSlice(base, theirs, hTheirs, r.start, r.end) : baseSlice;

    if (!r.hasTheirs) {
      pushOk(oursSlice);
    } else if (!r.hasOurs) {
      pushOk(theirsSlice);
    } else if (arraysEqual(oursSlice, theirsSlice)) {
      pushOk(oursSlice);
    } else {
      chunks.push({
        kind: "conflict",
        id: cid++,
        base: baseSlice,
        ours: oursSlice,
        theirs: theirsSlice,
        choice: "unresolved",
      });
    }
    cur = r.end;
  }
  if (cur < base.length) pushOk(base.slice(cur));
  return chunks;
}

export function renderMergedText(chunks: MergeChunk[], oursLabel: string, theirsLabel: string): string {
  const out: string[] = [];
  for (const c of chunks) {
    if (c.kind === "ok") {
      out.push(...c.lines);
    } else if (c.choice === "ours") {
      out.push(...c.ours);
    } else if (c.choice === "theirs") {
      out.push(...c.theirs);
    } else if (c.choice === "both") {
      out.push(...c.ours, ...c.theirs);
    } else {
      out.push(`<<<<<<< ${oursLabel}`, ...c.ours, "=======", ...c.theirs, `>>>>>>> ${theirsLabel}`);
    }
  }
  return out.join("\n");
}

let mergeModal: HTMLElement | null = null;
let mergeChunks: MergeChunk[] = [];
let loadedBaseFile: { name: string; text: string } | null = null;

export function openMerge3() {
  if (!ctx) return;
  const docs = ctx.allDocs();
  if (docs.length < 2) {
    ctx.showInfo("HexPad", t("Open at least two tabs to run a 3-way merge."));
    return;
  }
  if (!mergeModal) {
    mergeModal = document.createElement("div");
    mergeModal.className = "modal-backdrop hidden";
    mergeModal.id = "merge3-modal";
    document.body.appendChild(mergeModal);
    mergeModal.addEventListener("click", e => {
      if (e.target === mergeModal) mergeModal!.classList.add("hidden");
    });
  }
  loadedBaseFile = null;
  buildMergeModal();
  mergeModal.classList.remove("hidden");
}

function buildMergeModal() {
  if (!mergeModal || !ctx) return;
  const docs = ctx.allDocs();
  const active = ctx.activeDoc();

  mergeModal.innerHTML = `
    <div class="modal merge-modal">
      <h2>${esc(t("3-Way Merge (diff3)"))}</h2>
      <div class="merge-pickers">
        <label class="merge-pick"><span>${esc(t("Base"))}</span><select id="m3-base"></select></label>
        <label class="merge-pick"><span>${esc(t("Ours"))}</span><select id="m3-ours"></select></label>
        <label class="merge-pick"><span>${esc(t("Theirs"))}</span><select id="m3-theirs"></select></label>
        <button type="button" id="m3-load-base">${esc(t("Base file…"))}</button>
      </div>
      <div class="merge-bar">
        <span id="m3-summary"></span>
        <span class="merge-bar-btns">
          <button type="button" id="m3-all-ours">${esc(t("All Ours"))}</button>
          <button type="button" id="m3-all-theirs">${esc(t("All Theirs"))}</button>
        </span>
      </div>
      <div id="m3-body" class="merge-body"></div>
      <div class="modal-actions">
        <button type="button" id="m3-apply-active">${esc(t("Apply to Active Tab"))}</button>
        <button type="button" class="primary" id="m3-apply-new">${esc(t("Apply to New Tab"))}</button>
        <button type="button" id="m3-close">${esc(t("Close"))}</button>
      </div>
    </div>`;

  const selBase = mergeModal.querySelector("#m3-base") as HTMLSelectElement;
  const selOurs = mergeModal.querySelector("#m3-ours") as HTMLSelectElement;
  const selTheirs = mergeModal.querySelector("#m3-theirs") as HTMLSelectElement;

  const fill = (sel: HTMLSelectElement, includeLoadedBase: boolean) => {
    sel.innerHTML = "";
    if (includeLoadedBase && loadedBaseFile) {
      const o = document.createElement("option");
      o.value = "__file__";
      o.textContent = `📁 ${loadedBaseFile.name}`;
      sel.appendChild(o);
    }
    for (const d of docs) {
      const o = document.createElement("option");
      o.value = String(d.id);
      o.textContent = d.name;
      sel.appendChild(o);
    }
  };
  fill(selBase, true);
  fill(selOurs, false);
  fill(selTheirs, false);

  // Sensible defaults: if 3+ tabs, Base=0, Ours=1, Theirs=2; if 2 tabs, Base=0, Ours=active, Theirs=other
  if (docs.length >= 3) {
    selBase.value = String(docs[0].id);
    selOurs.value = String(docs[1].id);
    selTheirs.value = String(docs[2].id);
  } else {
    selBase.value = String(docs[0].id);
    selOurs.value = String(active?.id ?? docs[0].id);
    selTheirs.value = String(docs.find(d => d.id !== (active?.id ?? docs[0].id))?.id ?? docs[1].id);
  }

  const getTextFor = (val: string): { name: string; text: string } => {
    if (val === "__file__" && loadedBaseFile) return loadedBaseFile;
    const d = docs.find(x => String(x.id) === val) ?? docs[0];
    return { name: d.name, text: d.getText() };
  };

  const recompute = () => {
    const b = getTextFor(selBase.value);
    const o = getTextFor(selOurs.value);
    const th = getTextFor(selTheirs.value);
    mergeChunks = diff3Merge(b.text, o.text, th.text);
    renderMergeBody();
  };

  const renderMergeBody = () => {
    const body = mergeModal!.querySelector("#m3-body") as HTMLElement;
    const summary = mergeModal!.querySelector("#m3-summary") as HTMLElement;
    const conflicts = mergeChunks.filter(c => c.kind === "conflict");
    const resolved = conflicts.filter(c => c.kind === "conflict" && c.choice !== "unresolved").length;
    summary.textContent = conflicts.length === 0
      ? t("Clean merge — 0 conflicts")
      : tf("{n} conflict(s) · {r} resolved", { n: conflicts.length, r: resolved });
    summary.className = conflicts.length === 0 || resolved === conflicts.length ? "m3-ok" : "m3-warn";

    body.innerHTML = "";
    for (const c of mergeChunks) {
      if (c.kind === "ok") {
        const pre = document.createElement("pre");
        pre.className = "m3-chunk-ok";
        pre.textContent = c.lines.join("\n");
        body.appendChild(pre);
      } else {
        const box = document.createElement("div");
        box.className = "m3-conflict" + (c.choice !== "unresolved" ? " resolved" : "");
        box.dataset.conflictId = String(c.id);

        const head = document.createElement("div");
        head.className = "m3-cf-head";
        const lbl = document.createElement("span");
        lbl.textContent = tf("Conflict #{n}", { n: c.id });
        const btns = document.createElement("span");
        btns.className = "m3-cf-btns";
        const mkBtn = (choice: ConflictChoice, label: string) => {
          const b = document.createElement("button");
          b.type = "button";
          b.className = "m3-choice" + (c.choice === choice ? " active" : "");
          b.dataset.choice = choice;
          b.textContent = label;
          b.addEventListener("click", () => {
            c.choice = choice;
            renderMergeBody();
          });
          btns.appendChild(b);
        };
        mkBtn("ours", t("Use Ours"));
        mkBtn("theirs", t("Use Theirs"));
        mkBtn("both", t("Use Both"));
        head.append(lbl, btns);

        const cols = document.createElement("div");
        cols.className = "m3-cf-cols";
        const mkSide = (cls: string, title: string, lines: string[]) => {
          const s = document.createElement("div");
          s.className = "m3-side " + cls;
          const st = document.createElement("div");
          st.className = "m3-side-title";
          st.textContent = title;
          const pre = document.createElement("pre");
          pre.textContent = lines.length ? lines.join("\n") : t("(empty)");
          s.append(st, pre);
          cols.appendChild(s);
        };
        mkSide("m3-ours", t("Ours"), c.ours);
        mkSide("m3-theirs", t("Theirs"), c.theirs);

        box.append(head, cols);
        body.appendChild(box);
      }
    }
  };

  selBase.addEventListener("change", recompute);
  selOurs.addEventListener("change", recompute);
  selTheirs.addEventListener("change", recompute);

  mergeModal.querySelector("#m3-load-base")!.addEventListener("click", async () => {
    try {
      const fp = await invoke<{ name: string; text: string } | null>("open_file");
      if (fp) {
        loadedBaseFile = { name: fp.name, text: fp.text };
        fill(selBase, true);
        selBase.value = "__file__";
        recompute();
      }
    } catch (e) { console.error(e); }
  });

  mergeModal.querySelector("#m3-all-ours")!.addEventListener("click", () => {
    for (const c of mergeChunks) if (c.kind === "conflict") c.choice = "ours";
    renderMergeBody();
  });
  mergeModal.querySelector("#m3-all-theirs")!.addEventListener("click", () => {
    for (const c of mergeChunks) if (c.kind === "conflict") c.choice = "theirs";
    renderMergeBody();
  });

  const finalize = (mode: "new" | "active") => {
    const o = getTextFor(selOurs.value);
    const th = getTextFor(selTheirs.value);
    const merged = renderMergedText(mergeChunks, o.name, th.name);
    if (mode === "new") ctx!.createMergedDoc(`merged-${o.name}`, merged);
    else ctx!.replaceActiveText(merged);
    mergeModal!.classList.add("hidden");
  };

  mergeModal.querySelector("#m3-apply-new")!.addEventListener("click", () => finalize("new"));
  mergeModal.querySelector("#m3-apply-active")!.addEventListener("click", () => finalize("active"));
  mergeModal.querySelector("#m3-close")!.addEventListener("click", () => mergeModal!.classList.add("hidden"));

  recompute();
}

/* ================= 3. JSON & CSV Structural Diff ================= */

export interface JsonDiffEntry {
  kind: "added" | "removed" | "changed";
  path: string;
  before?: string;
  after?: string;
}

function fmtVal(v: unknown): string {
  const s = JSON.stringify(v);
  return s && s.length > 140 ? s.slice(0, 137) + "…" : String(s);
}

function isPlainObj(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export function diffJsonValues(a: unknown, b: unknown, path = "$", out: JsonDiffEntry[] = []): JsonDiffEntry[] {
  if (Object.is(a, b)) return out;
  if (isPlainObj(a) && isPlainObj(b)) {
    const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort();
    for (const k of keys) {
      const seg = /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k) ? `${path}.${k}` : `${path}[${JSON.stringify(k)}]`;
      const inA = Object.prototype.hasOwnProperty.call(a, k);
      const inB = Object.prototype.hasOwnProperty.call(b, k);
      if (!inA && inB) out.push({ kind: "added", path: seg, after: fmtVal(b[k]) });
      else if (inA && !inB) out.push({ kind: "removed", path: seg, before: fmtVal(a[k]) });
      else diffJsonValues(a[k], b[k], seg, out);
    }
    return out;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    const len = Math.max(a.length, b.length);
    for (let i = 0; i < len; i++) {
      const seg = `${path}[${i}]`;
      if (i >= a.length) out.push({ kind: "added", path: seg, after: fmtVal(b[i]) });
      else if (i >= b.length) out.push({ kind: "removed", path: seg, before: fmtVal(a[i]) });
      else diffJsonValues(a[i], b[i], seg, out);
    }
    return out;
  }
  out.push({ kind: "changed", path, before: fmtVal(a), after: fmtVal(b) });
  return out;
}

export interface CsvCellDiff {
  col: number;
  header: string;
  before: string;
  after: string;
}

export interface CsvRowDiff {
  kind: "added" | "removed" | "changed";
  rowIndex: number; // 1-based data row (0 = header)
  cells?: CsvCellDiff[];
  values?: string[];
}

export interface CsvDiffResult {
  delimA: string;
  delimB: string;
  headersA: string[];
  headersB: string[];
  entries: CsvRowDiff[];
  added: number;
  removed: number;
  changed: number;
}

function detectCsvDelim(text: string): string {
  const first = text.split(/\r?\n/, 1)[0] ?? "";
  const counts = [",", ";", "\t"].map(d => ({ d, n: first.split(d).length - 1 }));
  counts.sort((x, y) => y.n - x.n);
  return counts[0].n > 0 ? counts[0].d : ",";
}

function parseCsvRows(text: string, delim: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQ = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQ) {
      if (ch === '"') {
        if (text[i + 1] === '"') { cell += '"'; i++; }
        else inQ = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQ = true;
    } else if (ch === delim) {
      row.push(cell); cell = "";
    } else if (ch === "\r") {
      if (text[i + 1] === "\n") i++;
      row.push(cell); rows.push(row); row = []; cell = "";
    } else if (ch === "\n") {
      row.push(cell); rows.push(row); row = []; cell = "";
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  // Drop trailing empty line
  if (rows.length && rows[rows.length - 1].length === 1 && rows[rows.length - 1][0] === "") {
    rows.pop();
  }
  return rows;
}

export function diffCsvTexts(aText: string, bText: string): CsvDiffResult {
  const delimA = detectCsvDelim(aText);
  const delimB = detectCsvDelim(bText);
  const rowsA = parseCsvRows(aText, delimA);
  const rowsB = parseCsvRows(bText, delimB);
  const headersA = rowsA[0] ?? [];
  const headersB = rowsB[0] ?? [];
  const entries: CsvRowDiff[] = [];
  let added = 0, removed = 0, changed = 0;

  // Compare header row (index 0)
  const hMax = Math.max(headersA.length, headersB.length);
  const hDiffs: CsvCellDiff[] = [];
  for (let c = 0; c < hMax; c++) {
    const va = headersA[c] ?? "";
    const vb = headersB[c] ?? "";
    if (va !== vb) hDiffs.push({ col: c, header: `Col ${c + 1}`, before: va, after: vb });
  }
  if (hDiffs.length) {
    entries.push({ kind: "changed", rowIndex: 0, cells: hDiffs });
    changed++;
  }

  // Compare data rows using line-hunk alignment on serialized rows so inserted/deleted rows align cleanly
  const dataA = rowsA.slice(1);
  const dataB = rowsB.slice(1);
  const serA = dataA.map(r => r.join("\u001f"));
  const serB = dataB.map(r => r.join("\u001f"));
  const hunks = diffLineHunks(serA, serB);

  for (const h of hunks) {
    const aLen = h.aEnd - h.aStart;
    const bLen = h.bEnd - h.bStart;
    const paired = Math.min(aLen, bLen);
    for (let k = 0; k < paired; k++) {
      const ra = dataA[h.aStart + k];
      const rb = dataB[h.bStart + k];
      const cols = Math.max(ra.length, rb.length, headersB.length, headersA.length);
      const cellDiffs: CsvCellDiff[] = [];
      for (let c = 0; c < cols; c++) {
        const va = ra[c] ?? "";
        const vb = rb[c] ?? "";
        if (va !== vb) {
          cellDiffs.push({ col: c, header: headersB[c] || headersA[c] || `Col ${c + 1}`, before: va, after: vb });
        }
      }
      if (cellDiffs.length) {
        entries.push({ kind: "changed", rowIndex: h.bStart + k + 1, cells: cellDiffs });
        changed++;
      }
    }
    for (let k = paired; k < aLen; k++) {
      entries.push({ kind: "removed", rowIndex: h.aStart + k + 1, values: dataA[h.aStart + k] });
      removed++;
    }
    for (let k = paired; k < bLen; k++) {
      entries.push({ kind: "added", rowIndex: h.bStart + k + 1, values: dataB[h.bStart + k] });
      added++;
    }
  }

  return { delimA, delimB, headersA, headersB, entries, added, removed, changed };
}

let sdiffModal: HTMLElement | null = null;

export function openStructuredDiff(mode: "json" | "csv") {
  if (!ctx) return;
  const docs = ctx.allDocs();
  if (docs.length < 2) {
    ctx.showInfo("HexPad", t("Open at least two tabs to compare."));
    return;
  }
  if (!sdiffModal) {
    sdiffModal = document.createElement("div");
    sdiffModal.className = "modal-backdrop hidden";
    sdiffModal.id = "sdiff-modal";
    document.body.appendChild(sdiffModal);
    sdiffModal.addEventListener("click", e => {
      if (e.target === sdiffModal) sdiffModal!.classList.add("hidden");
    });
  }

  const title = mode === "json" ? t("JSON Structural Diff") : t("CSV Structural Diff");
  sdiffModal.innerHTML = `
    <div class="modal sdiff-modal">
      <h2 id="sd-title">${esc(title)}</h2>
      <div class="sd-pickers">
        <label class="merge-pick"><span>${esc(t("Left (A)"))}</span><select id="sd-a"></select></label>
        <label class="merge-pick"><span>${esc(t("Right (B)"))}</span><select id="sd-b"></select></label>
        <span id="sd-summary" class="sd-summary"></span>
      </div>
      <div id="sd-body" class="sd-body"></div>
      <div class="modal-actions">
        <button type="button" class="primary" id="sd-close">${esc(t("Close"))}</button>
      </div>
    </div>`;

  const selA = sdiffModal.querySelector("#sd-a") as HTMLSelectElement;
  const selB = sdiffModal.querySelector("#sd-b") as HTMLSelectElement;
  for (const sel of [selA, selB]) {
    for (const d of docs) {
      const o = document.createElement("option");
      o.value = String(d.id);
      o.textContent = d.name;
      sel.appendChild(o);
    }
  }

  const active = ctx.activeDoc();
  const preferred = docs.filter(d => d.format === mode);
  if (preferred.length >= 2) {
    selA.value = String(preferred[0].id);
    selB.value = String(preferred[1].id);
  } else {
    selA.value = String(active?.id ?? docs[0].id);
    selB.value = String(docs.find(d => d.id !== (active?.id ?? docs[0].id))?.id ?? docs[1].id);
  }

  const render = () => {
    const da = docs.find(d => String(d.id) === selA.value) ?? docs[0];
    const db = docs.find(d => String(d.id) === selB.value) ?? docs[1];
    const body = sdiffModal!.querySelector("#sd-body") as HTMLElement;
    const sum = sdiffModal!.querySelector("#sd-summary") as HTMLElement;
    body.innerHTML = "";

    if (mode === "json") {
      let va: unknown, vb: unknown;
      try { va = JSON.parse(da.getText()); } catch (e) {
        sum.textContent = t("Invalid JSON");
        body.innerHTML = `<div class="sd-err">${esc(da.name)}: ${esc(String(e))}</div>`;
        return;
      }
      try { vb = JSON.parse(db.getText()); } catch (e) {
        sum.textContent = t("Invalid JSON");
        body.innerHTML = `<div class="sd-err">${esc(db.name)}: ${esc(String(e))}</div>`;
        return;
      }
      const entries = diffJsonValues(va, vb);
      const added = entries.filter(e => e.kind === "added").length;
      const removed = entries.filter(e => e.kind === "removed").length;
      const changed = entries.filter(e => e.kind === "changed").length;
      sum.textContent = entries.length === 0
        ? t("Structurally identical")
        : tf("{a} added · {r} removed · {c} changed", { a: added, r: removed, c: changed });
      if (!entries.length) {
        body.innerHTML = `<div class="sd-empty">${esc(t("No structural differences found."))}</div>`;
        return;
      }
      const tbl = document.createElement("table");
      tbl.className = "sd-table";
      tbl.innerHTML = `<thead><tr><th>${esc(t("Change"))}</th><th>${esc(t("Path"))}</th><th>${esc(t("Before"))}</th><th>${esc(t("After"))}</th></tr></thead><tbody></tbody>`;
      const tb = tbl.querySelector("tbody")!;
      for (const e of entries) {
        const tr = document.createElement("tr");
        tr.className = "sd-" + e.kind;
        tr.innerHTML = `<td><span class="sd-badge ${e.kind}">${esc(t(e.kind))}</span></td><td class="sd-path">${esc(e.path)}</td><td class="sd-val">${esc(e.before ?? "—")}</td><td class="sd-val">${esc(e.after ?? "—")}</td>`;
        tb.appendChild(tr);
      }
      body.appendChild(tbl);
    } else {
      const res = diffCsvTexts(da.getText(), db.getText());
      sum.textContent = res.entries.length === 0
        ? t("Structurally identical")
        : tf("{a} added · {r} removed · {c} changed", { a: res.added, r: res.removed, c: res.changed });
      if (!res.entries.length) {
        body.innerHTML = `<div class="sd-empty">${esc(t("No structural differences found."))}</div>`;
        return;
      }
      const tbl = document.createElement("table");
      tbl.className = "sd-table";
      tbl.innerHTML = `<thead><tr><th>${esc(t("Change"))}</th><th>${esc(t("Row"))}</th><th>${esc(t("Details"))}</th></tr></thead><tbody></tbody>`;
      const tb = tbl.querySelector("tbody")!;
      for (const e of res.entries) {
        const tr = document.createElement("tr");
        tr.className = "sd-" + e.kind;
        const rowLbl = e.rowIndex === 0 ? t("Header") : `#${e.rowIndex}`;
        let detailHtml = "";
        if (e.kind === "changed" && e.cells) {
          detailHtml = e.cells.map(c =>
            `<span class="sd-cell-chip"><b>${esc(c.header)}</b>: <del>${esc(c.before)}</del> → <ins>${esc(c.after)}</ins></span>`
          ).join(" ");
        } else if (e.values) {
          detailHtml = `<span class="sd-val">${esc(e.values.join(" | "))}</span>`;
        }
        tr.innerHTML = `<td><span class="sd-badge ${e.kind}">${esc(t(e.kind))}</span></td><td class="sd-path">${esc(rowLbl)}</td><td>${detailHtml}</td>`;
        tb.appendChild(tr);
      }
      body.appendChild(tbl);
    }
  };

  selA.addEventListener("change", render);
  selB.addEventListener("change", render);
  sdiffModal.querySelector("#sd-close")!.addEventListener("click", () => sdiffModal!.classList.add("hidden"));
  render();
  sdiffModal.classList.remove("hidden");
}

/* ================= 4. Plugin API v1-beta Dock Panels ================= */

interface PluginPanel {
  key: string; // plugin::id
  plugin: string;
  id: string;
  title: string;
  html: string;
}

const pluginPanels = new Map<string, PluginPanel>();
let activePanelKey: string | null = null;
let dockBarEl: HTMLDivElement | null = null;
let dockPaneEl: HTMLDivElement | null = null;

function ensureDockDom() {
  if (dockBarEl && dockPaneEl) return;
  const app = document.getElementById("app");
  const status = document.getElementById("statusbar");
  if (!app || !status) return;

  dockPaneEl = document.createElement("div");
  dockPaneEl.id = "plugin-dock-pane";
  dockPaneEl.className = "plugin-dock-pane hidden";

  dockBarEl = document.createElement("div");
  dockBarEl.id = "plugin-dock-bar";
  dockBarEl.className = "plugin-dock-bar hidden";

  app.insertBefore(dockPaneEl, status);
  app.insertBefore(dockBarEl, status);
}

function renderDock() {
  ensureDockDom();
  if (!dockBarEl || !dockPaneEl) return;

  if (pluginPanels.size === 0) {
    dockBarEl.classList.add("hidden");
    dockPaneEl.classList.add("hidden");
    dockBarEl.innerHTML = "";
    dockPaneEl.innerHTML = "";
    activePanelKey = null;
    return;
  }

  dockBarEl.classList.remove("hidden");
  dockBarEl.innerHTML = "";
  const label = document.createElement("span");
  label.className = "dock-label";
  label.textContent = t("Plugin Panels");
  dockBarEl.appendChild(label);

  for (const p of pluginPanels.values()) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "dock-tab" + (activePanelKey === p.key ? " active" : "");
    b.textContent = p.title;
    b.title = `${p.title} (${p.plugin})`;
    b.addEventListener("click", () => {
      activePanelKey = activePanelKey === p.key ? null : p.key;
      renderDock();
    });
    dockBarEl.appendChild(b);
  }

  const active = activePanelKey ? pluginPanels.get(activePanelKey) : null;
  if (!active) {
    dockPaneEl.classList.add("hidden");
    dockPaneEl.innerHTML = "";
    return;
  }

  dockPaneEl.classList.remove("hidden");
  dockPaneEl.innerHTML = "";
  const head = document.createElement("div");
  head.className = "dock-pane-head";
  const hTitle = document.createElement("span");
  hTitle.className = "dock-pane-title";
  hTitle.textContent = `${active.title} — ${active.plugin}`;
  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "dock-pane-close";
  closeBtn.textContent = "✕";
  closeBtn.title = t("Close");
  closeBtn.addEventListener("click", () => {
    activePanelKey = null;
    renderDock();
  });
  head.append(hTitle, closeBtn);

  const body = document.createElement("div");
  body.className = "dock-pane-body";
  body.innerHTML = DOMPurify.sanitize(active.html);

  dockPaneEl.append(head, body);
}

export function registerPluginPanel(plugin: string, id: string, title: string, html: string) {
  const cleanId = String(id).slice(0, 64);
  const cleanTitle = String(title || id).slice(0, 80);
  const key = `${plugin}::${cleanId}`;
  pluginPanels.set(key, { key, plugin, id: cleanId, title: cleanTitle, html: String(html ?? "") });
  if (!activePanelKey) activePanelKey = key;
  renderDock();
}

export function updatePluginPanel(plugin: string, id: string, html: string) {
  const key = `${plugin}::${String(id).slice(0, 64)}`;
  const existing = pluginPanels.get(key);
  if (!existing) return;
  existing.html = String(html ?? "");
  renderDock();
}

export function removePluginPanel(plugin: string, id: string) {
  const key = `${plugin}::${String(id).slice(0, 64)}`;
  pluginPanels.delete(key);
  if (activePanelKey === key) activePanelKey = pluginPanels.keys().next().value ?? null;
  renderDock();
}

export function clearPluginPanels() {
  pluginPanels.clear();
  activePanelKey = null;
  renderDock();
}

export function refreshPluginDockI18n() {
  if (pluginPanels.size > 0) renderDock();
}

/* ================= helpers & lifecycle ================= */

function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export function closeV14Modals() {
  mergeModal?.classList.add("hidden");
  sdiffModal?.classList.add("hidden");
}

export function initV14(c: V14Ctx) {
  ctx = c;
}
