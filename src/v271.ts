// HexPad v2.7.1 — transient editor highlights for plugins (e.g. text reader)
import { StateEffect, StateField } from "@codemirror/state";
import { Decoration, EditorView, type DecorationSet } from "@codemirror/view";

export interface PluginHighlight { from: number; to: number; kind?: "primary" | "secondary" }

const setHl = StateEffect.define<DecorationSet>();
const field = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(v, tr) {
    v = v.map(tr.changes);
    for (const e of tr.effects) if (e.is(setHl)) v = e.value;
    return v;
  },
  provide: f => EditorView.decorations.from(f),
});
const theme = EditorView.baseTheme({
  ".hx-plugin-hl-secondary": { backgroundColor: "rgba(76, 194, 255, 0.18)", borderRadius: "2px" },
  ".hx-plugin-hl-primary": { backgroundColor: "rgba(255, 190, 60, 0.45)", borderRadius: "2px", outline: "1px solid rgba(255, 170, 40, 0.7)" },
});
const sec = Decoration.mark({ class: "hx-plugin-hl-secondary" });
const pri = Decoration.mark({ class: "hx-plugin-hl-primary" });

export function highlightInView(view: EditorView, ranges: PluginHighlight[], scroll: boolean) {
  const len = view.state.doc.length;
  const marks = ranges
    .map(r => ({ from: Math.max(0, Math.min(len, r.from)), to: Math.max(0, Math.min(len, r.to)), kind: r.kind }))
    .filter(r => r.to > r.from)
    .sort((a, b) => a.from - b.from || b.to - a.to)
    .map(r => (r.kind === "primary" ? pri : sec).range(r.from, r.to));
  if (view.state.field(field, false) === undefined) {
    if (!marks.length) return;
    view.dispatch({ effects: StateEffect.appendConfig.of([field, theme]) });
  }
  const effects: StateEffect<unknown>[] = [setHl.of(Decoration.set(marks, true))];
  if (scroll && marks.length) {
    const pos = marks[marks.length - 1].from;
    const c = view.coordsAtPos(pos);
    const box = view.scrollDOM.getBoundingClientRect();
    if (!c || c.top < box.top + 20 || c.bottom > box.bottom - 40) effects.push(EditorView.scrollIntoView(pos, { y: "center" }));
  }
  view.dispatch({ effects });
}
