// HexPad v2.7.0 — live language switching for already rendered UI
import { currentLang, notifyLanguageChanged, setLang, takeEmittedTranslations, type Lang } from "./i18n";
import { pluginT } from "./plugin-i18n";

const SKIP = ".cm-editor, textarea, pre, code, [contenteditable], [contenteditable=''], [data-no-i18n], .v220-grid td, table td, .hex-scroll-area, .tab-name, .rich-view, .tree-view, .grid-body, .sidebar, #sidebar, svg, canvas, .v220-list-item strong";

function swap(text: string, map: Map<string, string>): string | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const key = map.get(trimmed);
  if (key !== undefined) {
    const next = pluginT(key);
    return next === trimmed ? null : text.replace(trimmed, next);
  }
  // Leading icon/glyph followed by a known label, e.g. "▶ Send"
  const m = /^([^\p{L}\p{N}]+)(.+)$/u.exec(trimmed);
  if (m) {
    const k2 = map.get(m[2]);
    if (k2 !== undefined) {
      const next = pluginT(k2);
      return next === m[2] ? null : text.replace(trimmed, m[1] + next);
    }
  }
  return null;
}

export function retranslateDom(root: HTMLElement, map: Map<string, string>) {
  if (!map.size) return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  while (walker.nextNode()) nodes.push(walker.currentNode as Text);
  for (const n of nodes) {
    const p = n.parentElement;
    if (!p || p.closest(SKIP) || p.hasAttribute("data-i18n")) continue;
    const next = swap(n.data, map);
    if (next !== null) n.data = next;
  }
  root.querySelectorAll<HTMLElement>("[title], [placeholder], [aria-label]").forEach(el => {
    if (el.closest(".cm-editor, [data-no-i18n]")) return;
    for (const attr of ["title", "placeholder", "aria-label"]) {
      const v = el.getAttribute(attr);
      if (!v) continue;
      const next = swap(v, map);
      if (next !== null) el.setAttribute(attr, next);
    }
  });
}

/** Switch language and update everything that is currently on screen. */
export function switchLanguageLive(next: Lang, rebuild: () => void) {
  if (next === currentLang()) { rebuild(); return; }
  const map = takeEmittedTranslations();
  setLang(next);
  retranslateDom(document.body, map);
  rebuild();
  notifyLanguageChanged();
}
