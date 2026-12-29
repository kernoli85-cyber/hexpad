// HexPad v2.6.4 — Plugin API v1.2.0 STABLE Host: Modern Multi-Panel Dock & Tab-View Infrastructure
// Side Dock: vertical rows | Bottom Dock: horizontal columns | Drag & Drop | Minimize | Close | Splitters
import { t } from "./i18n";
import { pluginT } from "./plugin-i18n";

export type DockSide = "right" | "bottom" | "left";

export interface DockPanelDef {
  id: string;
  title: string;
  icon: string;
  side: DockSide;
  defaultSize?: number;
  render: (host: HTMLElement, ctx: V220Ctx) => void;
  pluginId?: string;
}

export interface PluginViewDef {
  id: string;
  title: string;
  badge?: string;
  extensions?: string[];
  render: (host: HTMLElement, doc: V220ViewDoc, ctx: V220Ctx) => void;
  pluginId?: string;
}

export interface V220ViewDoc {
  id: number;
  name: string;
  path: string | null;
  viewId?: string;
  badge?: string;
  data?: unknown;
}

export interface StatusItemDef {
  id: string;
  text: string;
  title?: string;
  onClick?: () => void;
  when?: (doc: V220ActiveDoc) => boolean;
}

export interface ContextMenuDef {
  id: string;
  label: string;
  target: "editor" | "tab";
  when?: (doc: { docId?: number; name?: string; format?: string }) => boolean;
  action: () => void;
}

export interface V220ActiveDoc {
  id: number;
  name: string;
  path: string | null;
  format: string;
  viewId?: string;
}

export interface V220Ctx {
  activeDoc: () => V220ActiveDoc | null;
  getText: () => string;
  setText: (text: string) => void;
  getSelection: () => string | { from: number; to: number; text: string } | null;
  replaceSelection?: (text: string) => void;
  insertAtCursor?: (text: string) => void;
  [key: string]: unknown;
  gotoLine?: (line: number) => void;
  scrollToLine?: (line: number) => void;
  openNewTab?: (name: string, content: string, format?: string) => void;
  createDocFromText?: (name: string, text: string, opts?: { openHex?: boolean }) => number;
  openPluginViewTab: (opts: { viewId: string; name: string; path?: string | null; badge?: string; data?: unknown; group?: number }) => number;
  getHexBytes: (maxBytes?: number) => Uint8Array;
  selectHexRange: (offset: number, length: number) => boolean | void;
  openFindWithPattern?: (pattern: string, isRegex: boolean) => void;
  pluginEnabled: (id: string) => boolean;
  toast: (msg: string, level?: "info" | "ok" | "warn" | "error") => void;
}

let ctx: V220Ctx | null = null;
const dockPanels = new Map<string, DockPanelDef>();
const registeredViews = new Map<string, PluginViewDef>();
const fileHandlers: { id: string; extensions: string[]; handler: (path: string, group?: number) => Promise<boolean> }[] = [];
const statusItems = new Map<string, StatusItemDef>();
const contextMenus = new Map<string, ContextMenuDef>();

const DOCK_LAYOUT_KEY = "hexpad.dockLayout.v264";

interface PersistedDockLayout {
  panelSides: Record<string, "right" | "bottom">;
  rightSize: number;
  bottomSize: number;
  weights: Record<string, number>;
}

interface DockSideState {
  openIds: string[];
  minimizedIds: Set<string>;
  weights: Record<string, number>;
  size: number;
}

function loadDockLayout(): PersistedDockLayout {
  try {
    const raw = localStorage.getItem(DOCK_LAYOUT_KEY);
    if (raw) {
      const p = JSON.parse(raw);
      return {
        panelSides: p.panelSides && typeof p.panelSides === "object" ? p.panelSides : {},
        rightSize: typeof p.rightSize === "number" ? Math.max(240, Math.min(720, p.rightSize)) : 360,
        bottomSize: typeof p.bottomSize === "number" ? Math.max(160, Math.min(520, p.bottomSize)) : 250,
        weights: p.weights && typeof p.weights === "object" ? p.weights : {},
      };
    }
  } catch { /* ignore */ }
  return { panelSides: {}, rightSize: 360, bottomSize: 250, weights: {} };
}

const persistedLayout: PersistedDockLayout = loadDockLayout();

function saveDockLayout() {
  try {
    persistedLayout.rightSize = dockState.right.size;
    persistedLayout.bottomSize = dockState.bottom.size;
    Object.assign(persistedLayout.weights, dockState.right.weights, dockState.bottom.weights);
    localStorage.setItem(DOCK_LAYOUT_KEY, JSON.stringify(persistedLayout));
  } catch { /* ignore */ }
}

const dockState: Record<"right" | "bottom", DockSideState> = {
  right: { openIds: [], minimizedIds: new Set(), weights: { ...persistedLayout.weights }, size: persistedLayout.rightSize },
  bottom: { openIds: [], minimizedIds: new Set(), weights: { ...persistedLayout.weights }, size: persistedLayout.bottomSize },
};

let draggedPanelId: string | null = null;

export function escHtml(s: string): string {
  return String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
}

export function humanBytes(n: number): string {
  if (!Number.isFinite(n) || n < 0) return "0 B";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

export function registerDockPanel(def: DockPanelDef) {
  dockPanels.set(def.id, def);
}

export function unregisterDockPanel(id: string) {
  closeDockPanel(id);
  dockPanels.delete(id);
}

export function getRegisteredDockPanels(): DockPanelDef[] {
  return [...dockPanels.values()];
}

export function registerView(def: PluginViewDef) {
  registeredViews.set(def.id, def);
}

export function unregisterView(id: string) {
  registeredViews.delete(id);
}

export function getRegisteredView(viewId: string): PluginViewDef | undefined {
  return registeredViews.get(viewId);
}

export function getRegisteredViews(): PluginViewDef[] {
  return [...registeredViews.values()];
}

export function registerFileHandler(
  extensions: string[],
  handler: (path: string, group?: number) => Promise<boolean>,
  ownerId = "anonymous"
) {
  const norm = extensions.map(e => e.toLowerCase().replace(/^\./, ""));
  fileHandlers.push({ id: ownerId, extensions: norm, handler });
}

export function unregisterFileHandlersFor(ownerId: string) {
  for (let i = fileHandlers.length - 1; i >= 0; i--) {
    if (fileHandlers[i].id === ownerId) fileHandlers.splice(i, 1);
  }
}

export async function tryHandlePluginFile(path: string, group?: number): Promise<boolean> {
  const lower = path.toLowerCase();
  for (const fh of fileHandlers) {
    if (fh.extensions.some(ext => lower.endsWith("." + ext))) {
      try {
        if (await fh.handler(path, group)) return true;
      } catch (e) {
        ctx?.toast(`Plugin file handler error: ${e}`, "error");
        return false;
      }
    }
  }
  return false;
}

export function registerStatusItem(def: StatusItemDef) {
  statusItems.set(def.id, def);
  renderStatusItems();
}

export function removeStatusItem(id: string) {
  statusItems.delete(id);
  const el = document.getElementById(`v220-st-${id}`);
  el?.remove();
}

function renderStatusItems() {
  const bar = document.getElementById("statusbar");
  if (!bar) return;
  const doc = ctx?.activeDoc() ?? null;
  for (const item of statusItems.values()) {
    const elId = `v220-st-${item.id}`;
    let btn = document.getElementById(elId) as HTMLButtonElement | null;
    const show = !item.when || (doc ? item.when(doc) : false);
    if (!show) {
      btn?.remove();
      continue;
    }
    if (!btn) {
      btn = document.createElement("button");
      btn.id = elId;
      btn.type = "button";
      btn.className = "v220-status-pill";
      btn.addEventListener("click", () => item.onClick?.());
      bar.appendChild(btn);
    }
    btn.textContent = pluginT(item.text);
    if (item.title) btn.title = pluginT(item.title);
  }
}

export function registerContextMenu(def: ContextMenuDef) {
  contextMenus.set(def.id, def);
}

export function unregisterContextMenu(id: string) {
  contextMenus.delete(id);
}

export function getPluginContextMenuItems(
  target: "editor" | "tab",
  doc: { docId?: number; name?: string; format?: string }
): { label: string; action: () => void }[] {
  const out: { label: string; action: () => void }[] = [];
  for (const m of contextMenus.values()) {
    if (m.target !== target) continue;
    if (m.when && !m.when(doc)) continue;
    out.push({ label: pluginT(m.label), action: m.action });
  }
  return out;
}

function wireDockResizers() {
  const rRes = document.getElementById("dock-right-resizer");
  const bRes = document.getElementById("dock-bottom-resizer");
  if (rRes) {
    rRes.addEventListener("mousedown", e => {
      e.preventDefault();
      const startX = e.clientX;
      const startW = dockState.right.size;
      const onMove = (ev: MouseEvent) => {
        dockState.right.size = Math.max(240, Math.min(720, startW + (startX - ev.clientX)));
        const el = document.getElementById("dock-right");
        if (el) el.style.width = `${dockState.right.size}px`;
      };
      const onUp = () => {
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
        saveDockLayout();
      };
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
    });
  }
  if (bRes) {
    bRes.addEventListener("mousedown", e => {
      e.preventDefault();
      const startY = e.clientY;
      const startH = dockState.bottom.size;
      const onMove = (ev: MouseEvent) => {
        dockState.bottom.size = Math.max(160, Math.min(520, startH + (startY - ev.clientY)));
        const el = document.getElementById("dock-bottom");
        if (el) el.style.height = `${dockState.bottom.size}px`;
      };
      const onUp = () => {
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
        saveDockLayout();
      };
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
    });
  }

  // Wire dock-level drag & drop targets (allows dropping into an empty or occupied dock)
  for (const side of ["right", "bottom"] as const) {
    const host = document.getElementById(side === "right" ? "dock-right" : "dock-bottom");
    if (!host) continue;
    host.addEventListener("dragover", e => {
      if (!draggedPanelId) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
      host.classList.add("v220-drop-active");
    });
    host.addEventListener("dragleave", e => {
      if (!host.contains(e.relatedTarget as Node)) {
        host.classList.remove("v220-drop-active");
      }
    });
    host.addEventListener("drop", e => {
      if (!draggedPanelId) return;
      e.preventDefault();
      host.classList.remove("v220-drop-active");
      const pid = draggedPanelId;
      endPanelDrag();
      moveDockPanelTo(pid, side);
    });
  }
}

function beginPanelDrag(id: string) {
  draggedPanelId = id;
  document.body.classList.add("v220-dock-dragging");
  for (const side of ["right", "bottom"] as const) {
    const host = document.getElementById(side === "right" ? "dock-right" : "dock-bottom");
    if (!host) continue;
    if (!dockState[side].openIds.length) {
      host.classList.remove("hidden");
      host.classList.add("v220-drop-empty");
      if (side === "right") host.style.width = "160px";
      else host.style.height = "84px";
      const lbl = side === "right" ? t("Drop panel here (Side / Rows)") : t("Drop panel here (Bottom / Columns)");
      host.innerHTML = `<div class="v220-drop-placeholder"><span>${escHtml(lbl)}</span></div>`;
    }
  }
}

function endPanelDrag() {
  draggedPanelId = null;
  document.body.classList.remove("v220-dock-dragging");
  for (const side of ["right", "bottom"] as const) {
    const host = document.getElementById(side === "right" ? "dock-right" : "dock-bottom");
    if (!host) continue;
    host.classList.remove("v220-drop-active", "v220-drop-empty");
    host.querySelectorAll(".drop-before, .drop-after").forEach(el => el.classList.remove("drop-before", "drop-after"));
    if (!dockState[side].openIds.length) {
      host.classList.add("hidden");
      host.innerHTML = "";
    }
  }
}

export function moveDockPanelTo(id: string, targetSide: "right" | "bottom", insertBeforeId?: string, insertAfter?: boolean) {
  if (!dockPanels.has(id)) return;
  const other: "right" | "bottom" = targetSide === "right" ? "bottom" : "right";
  const wasMinimized = dockState.right.minimizedIds.has(id) || dockState.bottom.minimizedIds.has(id);
  dockState[other].openIds = dockState[other].openIds.filter(x => x !== id);
  dockState[other].minimizedIds.delete(id);

  const list = dockState[targetSide].openIds.filter(x => x !== id);
  if (insertBeforeId && list.includes(insertBeforeId)) {
    const idx = list.indexOf(insertBeforeId);
    list.splice(insertAfter ? idx + 1 : idx, 0, id);
  } else {
    list.push(id);
  }
  dockState[targetSide].openIds = list;
  if (wasMinimized) dockState[targetSide].minimizedIds.add(id);
  else dockState[targetSide].minimizedIds.delete(id);

  persistedLayout.panelSides[id] = targetSide;
  saveDockLayout();
  renderDockSide(other);
  renderDockSide(targetSide);
  notifyDockChanged();
}

export function toggleMinimizeDockPanel(id: string) {
  for (const side of ["right", "bottom"] as const) {
    if (dockState[side].openIds.includes(id)) {
      if (dockState[side].minimizedIds.has(id)) dockState[side].minimizedIds.delete(id);
      else dockState[side].minimizedIds.add(id);
      renderDockSide(side);
      notifyDockChanged();
      return;
    }
  }
}

function renderDockSide(side: "right" | "bottom") {
  const st = dockState[side];
  const host = document.getElementById(side === "right" ? "dock-right" : "dock-bottom");
  const resizer = document.getElementById(side === "right" ? "dock-right-resizer" : "dock-bottom-resizer");
  if (!host) return;
  st.openIds = st.openIds.filter(id => dockPanels.has(id));
  if (!st.openIds.length) {
    if (!draggedPanelId) {
      host.classList.add("hidden");
      resizer?.classList.add("hidden");
      host.innerHTML = "";
    }
    return;
  }

  host.classList.remove("hidden", "v220-drop-empty");
  resizer?.classList.remove("hidden");
  if (side === "right") host.style.width = `${st.size}px`;
  else host.style.height = `${st.size}px`;

  host.innerHTML = "";
  const container = document.createElement("div");
  container.className = side === "right" ? "v220-panels-rows" : "v220-panels-cols";
  host.appendChild(container);

  const otherSide: "right" | "bottom" = side === "right" ? "bottom" : "right";
  const moveLabel = side === "right" ? t("Move to bottom dock") : t("Move to side dock");
  const moveGlyph = side === "right" ? "⬇" : "➡";

  const cards: { id: string; el: HTMLElement; minimized: boolean }[] = [];

  for (let i = 0; i < st.openIds.length; i++) {
    const id = st.openIds[i];
    const p = dockPanels.get(id)!;
    const isMin = st.minimizedIds.has(id);
    const weight = st.weights[id] ?? 1;

    // Inter-panel splitter between adjacent panels
    if (i > 0) {
      const prevId = st.openIds[i - 1];
      const prevMin = st.minimizedIds.has(prevId);
      if (!prevMin && !isMin) {
        const split = document.createElement("div");
        split.className = side === "right" ? "v220-panel-splitter v220-panel-splitter-h" : "v220-panel-splitter v220-panel-splitter-v";
        split.title = t("Drag to resize panels");
        split.addEventListener("mousedown", e => {
          e.preventDefault();
          const cardA = cards[i - 1]?.el;
          const cardB = cards[i]?.el;
          if (!cardA || !cardB) return;
          const startPos = side === "right" ? e.clientY : e.clientX;
          const rectA = cardA.getBoundingClientRect();
          const rectB = cardB.getBoundingClientRect();
          const sizeA = side === "right" ? rectA.height : rectA.width;
          const sizeB = side === "right" ? rectB.height : rectB.width;
          const total = Math.max(120, sizeA + sizeB);
          const wA0 = st.weights[prevId] ?? 1;
          const wB0 = st.weights[id] ?? 1;
          const sumW = wA0 + wB0;
          const onMove = (ev: MouseEvent) => {
            const delta = (side === "right" ? ev.clientY : ev.clientX) - startPos;
            const minPx = side === "right" ? 72 : 130;
            const newA = Math.max(minPx, Math.min(total - minPx, sizeA + delta));
            const fracA = newA / total;
            st.weights[prevId] = Math.max(0.15, sumW * fracA);
            st.weights[id] = Math.max(0.15, sumW * (1 - fracA));
            cardA.style.flex = `${st.weights[prevId]} 1 0px`;
            cardB.style.flex = `${st.weights[id]} 1 0px`;
          };
          const onUp = () => {
            window.removeEventListener("mousemove", onMove);
            window.removeEventListener("mouseup", onUp);
            saveDockLayout();
          };
          window.addEventListener("mousemove", onMove);
          window.addEventListener("mouseup", onUp);
        });
        container.appendChild(split);
      }
    }

    const card = document.createElement("section");
    card.className = "v220-panel-card" + (isMin ? " minimized" : "");
    card.dataset.panelId = id;
    card.style.flex = isMin ? "0 0 auto" : `${weight} 1 0px`;

    const hdr = document.createElement("div");
    hdr.className = "v220-panel-hdr";
    hdr.draggable = true;
    hdr.title = t("Drag panel titlebar to reorder or move between Side and Bottom dock");
    hdr.innerHTML = `
      <span class="v220-panel-grip" aria-hidden="true">⋮⋮</span>
      <span class="v220-panel-icon">${p.icon}</span>
      <span class="v220-panel-title">${escHtml(pluginT(p.title, undefined, p.pluginId))}</span>
      <div class="v220-panel-acts">
        <button type="button" class="v220-panel-act" data-act="move" title="${escHtml(moveLabel)}">${moveGlyph}</button>
        <button type="button" class="v220-panel-act" data-act="min" title="${escHtml(isMin ? t("Expand panel") : t("Minimize panel"))}">${isMin ? "▸" : "▾"}</button>
        <button type="button" class="v220-panel-act v220-panel-close" data-act="close" title="${escHtml(t("Close panel"))}">×</button>
      </div>
    `;

    hdr.addEventListener("dblclick", e => {
      if ((e.target as HTMLElement).closest("button")) return;
      toggleMinimizeDockPanel(id);
    });
    hdr.querySelector('[data-act="move"]')?.addEventListener("click", e => {
      e.stopPropagation();
      moveDockPanelTo(id, otherSide);
    });
    hdr.querySelector('[data-act="min"]')?.addEventListener("click", e => {
      e.stopPropagation();
      toggleMinimizeDockPanel(id);
    });
    hdr.querySelector('[data-act="close"]')?.addEventListener("click", e => {
      e.stopPropagation();
      closeDockPanel(id);
    });

    // Drag & drop events on panel header + card
    hdr.addEventListener("dragstart", e => {
      if ((e.target as HTMLElement).closest("button")) { e.preventDefault(); return; }
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", "hexpad-panel:" + id);
      }
      card.classList.add("dragging");
      // Defer showing empty drop-zone so drag image captures cleanly first
      setTimeout(() => beginPanelDrag(id), 0);
    });
    hdr.addEventListener("dragend", () => {
      card.classList.remove("dragging");
      endPanelDrag();
    });

    card.addEventListener("dragover", e => {
      if (!draggedPanelId || draggedPanelId === id) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
      const rect = card.getBoundingClientRect();
      const after = side === "right"
        ? (e.clientY - rect.top) > rect.height / 2
        : (e.clientX - rect.left) > rect.width / 2;
      card.classList.toggle("drop-before", !after);
      card.classList.toggle("drop-after", after);
    });
    card.addEventListener("dragleave", () => {
      card.classList.remove("drop-before", "drop-after");
    });
    card.addEventListener("drop", e => {
      if (!draggedPanelId || draggedPanelId === id) return;
      e.preventDefault();
      e.stopPropagation();
      const rect = card.getBoundingClientRect();
      const after = side === "right"
        ? (e.clientY - rect.top) > rect.height / 2
        : (e.clientX - rect.left) > rect.width / 2;
      const pid = draggedPanelId;
      endPanelDrag();
      moveDockPanelTo(pid, side, id, after);
    });

    card.appendChild(hdr);

    if (!isMin) {
      const body = document.createElement("div");
      body.className = "v220-panel-body";
      card.appendChild(body);
      if (ctx) {
        try {
          p.render(body, ctx);
        } catch (e) {
          body.innerHTML = `<div class="v220-empty-sm">Panel render error: ${escHtml(String(e))}</div>`;
        }
      }
    }

    container.appendChild(card);
    cards.push({ id, el: card, minimized: isMin });
  }
}

export function openDockPanel(id: string, sideOverride?: "right" | "bottom", forceSide = false) {
  const def = dockPanels.get(id);
  if (!def) {
    ctx?.toast(`Panel "${id}" is not installed or disabled`, "warn");
    return;
  }
  const remembered = persistedLayout.panelSides[id];
  const side: "right" | "bottom" = forceSide && sideOverride
    ? sideOverride
    : (remembered ?? sideOverride ?? (def.side === "bottom" ? "bottom" : "right"));
  const other: "right" | "bottom" = side === "right" ? "bottom" : "right";

  dockState[other].openIds = dockState[other].openIds.filter(x => x !== id);
  dockState[other].minimizedIds.delete(id);
  if (!dockState[side].openIds.includes(id)) {
    dockState[side].openIds.push(id);
    if (def.defaultSize && !persistedLayout.rightSize && side === "right") dockState[side].size = def.defaultSize;
  }
  // Opening an existing minimized panel expands it
  dockState[side].minimizedIds.delete(id);
  persistedLayout.panelSides[id] = side;
  saveDockLayout();
  renderDockSide(other);
  renderDockSide(side);
  notifyDockChanged();
}

export function closeDockPanel(id: string) {
  for (const side of ["right", "bottom"] as const) {
    if (dockState[side].openIds.includes(id)) {
      dockState[side].openIds = dockState[side].openIds.filter(x => x !== id);
      dockState[side].minimizedIds.delete(id);
      renderDockSide(side);
    }
  }
  notifyDockChanged();
}

/** True if the panel is open and expanded (not minimized) in either dock. */
export function isDockPanelActiveVisible(id: string): boolean {
  for (const side of ["right", "bottom"] as const) {
    const st = dockState[side];
    if (st.openIds.includes(id) && !st.minimizedIds.has(id)) return true;
  }
  return false;
}

export function isDockPanelOpen(id: string): boolean {
  return dockState.right.openIds.includes(id) || dockState.bottom.openIds.includes(id);
}

function notifyDockChanged() {
  try { window.dispatchEvent(new CustomEvent("hexpad-dock-changed")); } catch { /* ignore */ }
}

export function toggleDockPanel(id: string) {
  if (isDockPanelActiveVisible(id)) closeDockPanel(id);
  else openDockPanel(id);
}

export function notifyDockActiveDocChanged() {
  renderStatusItems();
  for (const side of ["right", "bottom"] as const) {
    if (dockState[side].openIds.length) {
      renderDockSide(side);
    }
  }
}

/** Re-render open dock panels in the new language, keeping user input. */
export function refreshDocksForLanguage() {
  renderStatusItems();
  for (const side of ["right", "bottom"] as const) {
    const host = document.getElementById(side === "right" ? "dock-right" : "dock-bottom");
    if (!host || !dockState[side].openIds.length) continue;
    const saved = new Map<string, { v: string; c?: boolean }>();
    const scrolls = new Map<string, number>();
    host.querySelectorAll<HTMLElement>(".v220-panel-card").forEach(card => {
      const pid = card.dataset.panelId || "";
      const body = card.querySelector<HTMLElement>(".v220-panel-body");
      if (body) scrolls.set(pid, body.scrollTop);
      card.querySelectorAll<HTMLInputElement>("input[id], textarea[id], select[id]").forEach(el => {
        if (el.type === "file") return;
        saved.set(pid + "#" + el.id, { v: el.value, c: el.type === "checkbox" || el.type === "radio" ? el.checked : undefined });
      });
    });
    renderDockSide(side);
    host.querySelectorAll<HTMLElement>(".v220-panel-card").forEach(card => {
      const pid = card.dataset.panelId || "";
      card.querySelectorAll<HTMLInputElement>("input[id], textarea[id], select[id]").forEach(el => {
        const s = saved.get(pid + "#" + el.id);
        if (!s) return;
        if (s.c !== undefined) el.checked = s.c;
        else if (el.value !== s.v) el.value = s.v;
      });
      const body = card.querySelector<HTMLElement>(".v220-panel-body");
      if (body) body.scrollTop = scrolls.get(pid) ?? 0;
    });
  }
}

export async function openNativePlugin(pluginId: string): Promise<void> {
  if (!ctx) return;
  if (dockPanels.has(pluginId)) {
    openDockPanel(pluginId);
    return;
  }
  const viewMatch = [...registeredViews.values()].find(v =>
    v.id === pluginId ||
    (pluginId === "office-studio" && v.id === "office-xlsx") ||
    (pluginId === "pdf-studio" && v.id === "pdf-viewer")
  );
  if (viewMatch) {
    ctx.openPluginViewTab({ viewId: viewMatch.id, name: pluginT(viewMatch.title, undefined, viewMatch.pluginId), badge: viewMatch.badge });
    return;
  }
  ctx.toast(`Plugin "${pluginId}" is not installed or disabled. Open Plugins & Extensions to install it.`, "warn");
}

export function getV220Ctx(): V220Ctx | null {
  return ctx;
}

export function initV220(c: V220Ctx) {
  if (!c.gotoLine && c.scrollToLine) c.gotoLine = c.scrollToLine;
  if (!c.openNewTab && c.createDocFromText) c.openNewTab = (n, txt) => { c.createDocFromText!(n, txt); };
  ctx = c;
  (window as any).__hexpadV220Ctx = c;
  wireDockResizers();

  const api = ((window as any).__hexpadPluginApi ??= {});
  Object.assign(api, {
    apiVersion: "1.2.0",
    registerDockPanel,
    unregisterDockPanel,
    openDockPanel,
    closeDockPanel,
    toggleDockPanel,
    moveDockPanelTo,
    toggleMinimizeDockPanel,
    registerView,
    unregisterView,
    registerFileHandler,
    registerStatusItem,
    removeStatusItem,
    registerContextMenu,
    openPluginViewTab: c.openPluginViewTab,
    getHexBytes: c.getHexBytes,
    selectHexRange: c.selectHexRange,
    toast: c.toast,
    esc: escHtml,
    escapeHtml: escHtml,
    humanBytes,
  });
}
