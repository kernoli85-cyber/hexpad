import { StateEffect, StateField, type Extension } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView } from "@codemirror/view";

/* ============================================================================
 * HexPad v2.4.0 Core Power Module (Zero-Bloat)
 * - Side-by-Side Split Sync-Scroll
 * - Side-by-Side Split Live-Diff Highlight
 * - Quick Line Tools (Sort A-Z / Z-A, Remove Duplicates, Join Lines, Trim Trailing)
 * ============================================================================ */

export type LineToolOp = "sortAsc" | "sortDesc" | "removeDuplicates" | "joinLines" | "trimTrailing";

export function runLineTool(view: EditorView, op: LineToolOp): number {
  const sel = view.state.selection.main;
  const hasSelection = sel.from !== sel.to;
  const fromLine = hasSelection ? view.state.doc.lineAt(sel.from) : view.state.doc.line(1);
  const toLine = hasSelection
    ? view.state.doc.lineAt(sel.to > sel.from && view.state.doc.lineAt(sel.to).from === sel.to ? sel.to - 1 : sel.to)
    : view.state.doc.line(view.state.doc.lines);
  const from = fromLine.from;
  const to = toLine.to;
  const original = view.state.doc.sliceString(from, to);
  const lines = original.split(/\r?\n/);
  let out: string[] = lines;

  switch (op) {
    case "sortAsc":
      out = [...lines].sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" }));
      break;
    case "sortDesc":
      out = [...lines].sort((a, b) => b.localeCompare(a, undefined, { numeric: true, sensitivity: "base" }));
      break;
    case "removeDuplicates": {
      const seen = new Set<string>();
      out = [];
      for (const l of lines) {
        if (!seen.has(l)) {
          seen.add(l);
          out.push(l);
        }
      }
      break;
    }
    case "joinLines":
      out = [lines.map((l) => l.trim()).filter((l) => l.length > 0).join(" ")];
      break;
    case "trimTrailing":
      out = lines.map((l) => l.replace(/[ \t]+$/g, ""));
      break;
  }

  const next = out.join("\n");
  if (next === original) return 0;
  view.dispatch({
    changes: { from, to, insert: next },
    selection: { anchor: from, head: from + next.length },
  });
  return lines.length;
}

/* ---------- Split Live-Diff Highlight (CodeMirror Extension) ---------- */

const setDiffLinesEffect = StateEffect.define<{ changed: number[]; added: number[] }>();

const changedLineDeco = Decoration.line({ class: "cm-split-diff-changed" });
const addedLineDeco = Decoration.line({ class: "cm-split-diff-added" });

export const splitDiffField: Extension = StateField.define<DecorationSet>({
  create() {
    return Decoration.none;
  },
  update(decos, tr) {
    decos = decos.map(tr.changes);
    for (const e of tr.effects) {
      if (e.is(setDiffLinesEffect)) {
        const ranges: any[] = [];
        const doc = tr.state.doc;
        const marks = new Map<number, "changed" | "added">();
        for (const ln of e.value.changed) marks.set(ln, "changed");
        for (const ln of e.value.added) marks.set(ln, "added");
        const sorted = [...marks.keys()].sort((a, b) => a - b);
        for (const ln of sorted) {
          if (ln >= 1 && ln <= doc.lines) {
            const lineObj = doc.line(ln);
            ranges.push((marks.get(ln) === "added" ? addedLineDeco : changedLineDeco).range(lineObj.from));
          }
        }
        return Decoration.set(ranges, true);
      }
    }
    return decos;
  },
  provide: (f) => EditorView.decorations.from(f),
});

let splitSyncScroll = false;
let splitLiveDiff = false;
let syncGuard = false;
let boundLeft: EditorView | null = null;
let boundRight: EditorView | null = null;
let leftHandler: (() => void) | null = null;
let rightHandler: (() => void) | null = null;
let diffTimer: number | null = null;

export function isSplitSyncScroll(): boolean {
  return splitSyncScroll;
}

export function isSplitLiveDiff(): boolean {
  return splitLiveDiff;
}

export function setSplitSyncScroll(enabled: boolean) {
  splitSyncScroll = enabled;
}

export function setSplitLiveDiff(enabled: boolean) {
  splitLiveDiff = enabled;
}

function unbindScroll() {
  if (boundLeft && leftHandler) boundLeft.scrollDOM.removeEventListener("scroll", leftHandler);
  if (boundRight && rightHandler) boundRight.scrollDOM.removeEventListener("scroll", rightHandler);
  boundLeft = null;
  boundRight = null;
  leftHandler = null;
  rightHandler = null;
}

export function clearSplitDiffDecorations(views: EditorView[]) {
  for (const v of views) {
    try {
      v.dispatch({ effects: setDiffLinesEffect.of({ changed: [], added: [] }) });
    } catch {
      /* ignore destroyed view */
    }
  }
}

export function computeAndApplySplitDiff(left: EditorView | null, right: EditorView | null) {
  if (!splitLiveDiff || !left || !right || left === right) {
    clearSplitDiffDecorations([left, right].filter(Boolean) as EditorView[]);
    return;
  }
  const lLines = left.state.doc.toString().split(/\r?\n/);
  const rLines = right.state.doc.toString().split(/\r?\n/);
  const maxCheck = Math.min(Math.max(lLines.length, rLines.length), 4000);
  const lChanged: number[] = [];
  const lAdded: number[] = [];
  const rChanged: number[] = [];
  const rAdded: number[] = [];

  for (let i = 0; i < maxCheck; i++) {
    const a = lLines[i];
    const b = rLines[i];
    if (a === undefined && b !== undefined) {
      rAdded.push(i + 1);
    } else if (b === undefined && a !== undefined) {
      lAdded.push(i + 1);
    } else if (a !== b) {
      lChanged.push(i + 1);
      rChanged.push(i + 1);
    }
  }

  try {
    left.dispatch({ effects: setDiffLinesEffect.of({ changed: lChanged, added: lAdded }) });
    right.dispatch({ effects: setDiffLinesEffect.of({ changed: rChanged, added: rAdded }) });
  } catch {
    /* ignore */
  }
}

export function syncSplitEditors(left: EditorView | null, right: EditorView | null, allViews: EditorView[] = []) {
  unbindScroll();
  if (splitSyncScroll && left && right && left !== right) {
    boundLeft = left;
    boundRight = right;
    const mirror = (src: EditorView, dst: EditorView) => {
      if (syncGuard) return;
      syncGuard = true;
      const srcMax = Math.max(1, src.scrollDOM.scrollHeight - src.scrollDOM.clientHeight);
      const dstMax = Math.max(1, dst.scrollDOM.scrollHeight - dst.scrollDOM.clientHeight);
      const ratio = src.scrollDOM.scrollTop / srcMax;
      dst.scrollDOM.scrollTop = Math.round(ratio * dstMax);
      dst.scrollDOM.scrollLeft = src.scrollDOM.scrollLeft;
      requestAnimationFrame(() => { syncGuard = false; });
    };
    leftHandler = () => mirror(left, right);
    rightHandler = () => mirror(right, left);
    left.scrollDOM.addEventListener("scroll", leftHandler, { passive: true });
    right.scrollDOM.addEventListener("scroll", rightHandler, { passive: true });
  }

  if (diffTimer != null) clearTimeout(diffTimer);
  if (!splitLiveDiff || !left || !right || left === right) {
    clearSplitDiffDecorations(allViews.length ? allViews : ([left, right].filter(Boolean) as EditorView[]));
    return;
  }
  diffTimer = window.setTimeout(() => {
    computeAndApplySplitDiff(left, right);
  }, 60);
}
