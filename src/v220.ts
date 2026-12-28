// HexPad v2.3.0 — Plugin API v1.2.0 STABLE Host: Native Dock & Tab-View Infrastructure
// Lean Core: zero hardcoded plugins! Plugins register/unregister dynamically via src/v230.ts.

export type DockSide = "right" | "bottom" | "left";

export interface DockPanelDef {
  id: string;
  title: string;
  icon: string;
  side: DockSide;
  defaultSize?: number;
  render: (host: HTMLElement, ctx: V220Ctx) => void;
}

export interface PluginViewDef {
  id: string;
  title: string;
  badge?: string;
  extensions?: string[];
  render: (host: HTMLElement, doc: V220ViewDoc, ctx: V220Ctx) => void;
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

interface DockSideState {
  openIds: string[];
  activeId: string | null;
  size: number;
}

const dockState: Record<"right" | "bottom", DockSideState> = {
  right: { openIds: [], activeId: null, size: 360 },
  bottom: { openIds: [], activeId: null, size: 260 },
};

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
    btn.textContent = item.text;
    if (item.title) btn.title = item.title;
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
    out.push({ label: m.label, action: m.action });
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
      };
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
    });
  }
}

function renderDockSide(side: "right" | "bottom") {
  const st = dockState[side];
  const host = document.getElementById(side === "right" ? "dock-right" : "dock-bottom");
  const resizer = document.getElementById(side === "right" ? "dock-right-resizer" : "dock-bottom-resizer");
  if (!host) return;
  st.openIds = st.openIds.filter(id => dockPanels.has(id));
  if (!st.openIds.length) {
    st.activeId = null;
    host.classList.add("hidden");
    resizer?.classList.add("hidden");
    host.innerHTML = "";
    return;
  }
  if (!st.activeId || !st.openIds.includes(st.activeId)) st.activeId = st.openIds[0];
  host.classList.remove("hidden");
  resizer?.classList.remove("hidden");
  if (side === "right") host.style.width = `${st.size}px`;
  else host.style.height = `${st.size}px`;

  const otherSide = side === "right" ? "bottom" : "right";
  host.innerHTML = `
    <div class="v220-dock-hdr">
      <div class="v220-dock-tabs">
        ${st.openIds.map(id => {
          const p = dockPanels.get(id)!;
          return `<button class="v220-dock-tab ${id === st.activeId ? "active" : ""}" data-tab="${escHtml(id)}" title="${escHtml(p.title)}"><span>${p.icon}</span><span>${escHtml(p.title)}</span><span class="v220-dock-x" data-close="${escHtml(id)}" title="Close panel">×</span></button>`;
        }).join("")}
      </div>
      <div class="v220-dock-actions">
        <button class="v220-dock-act" id="dock-move-${side}" title="Move to ${otherSide} dock">${side === "right" ? "⬇" : "➡"}</button>
        <button class="v220-dock-act" id="dock-close-all-${side}" title="Close dock">✕</button>
      </div>
    </div>
    <div class="v220-dock-body" id="dock-body-${side}"></div>
  `;

  host.querySelectorAll("[data-tab]").forEach(btn => {
    btn.addEventListener("click", e => {
      if ((e.target as HTMLElement).closest("[data-close]")) return;
      const tabId = btn.getAttribute("data-tab");
      // v2.6.3: clicking the already active dock tab closes that panel (toggle)
      if (tabId && tabId === st.activeId) {
        closeDockPanel(tabId);
        return;
      }
      st.activeId = tabId;
      renderDockSide(side);
      notifyDockChanged();
    });
  });
  host.querySelectorAll("[data-close]").forEach(btn => {
    btn.addEventListener("click", e => {
      e.stopPropagation();
      const id = btn.getAttribute("data-close")!;
      closeDockPanel(id);
    });
  });
  host.querySelector(`#dock-move-${side}`)?.addEventListener("click", () => {
    const id = st.activeId;
    if (!id) return;
    closeDockPanel(id);
    openDockPanel(id, otherSide);
  });
  host.querySelector(`#dock-close-all-${side}`)?.addEventListener("click", () => {
    st.openIds = [];
    st.activeId = null;
    renderDockSide(side);
    notifyDockChanged();
  });

  const body = host.querySelector(`#dock-body-${side}`) as HTMLElement | null;
  const activeDef = st.activeId ? dockPanels.get(st.activeId) : null;
  if (body && activeDef && ctx) {
    try {
      activeDef.render(body, ctx);
    } catch (e) {
      body.innerHTML = `<div class="v220-empty-sm">Panel render error: ${escHtml(String(e))}</div>`;
    }
  }
}

export function openDockPanel(id: string, sideOverride?: "right" | "bottom") {
  const def = dockPanels.get(id);
  if (!def) {
    ctx?.toast(`Panel "${id}" is not installed or disabled`, "warn");
    return;
  }
  const side: "right" | "bottom" = sideOverride ?? (def.side === "bottom" ? "bottom" : "right");
  const other: "right" | "bottom" = side === "right" ? "bottom" : "right";
  dockState[other].openIds = dockState[other].openIds.filter(x => x !== id);
  if (!dockState[side].openIds.includes(id)) {
    dockState[side].openIds.push(id);
    if (def.defaultSize) dockState[side].size = def.defaultSize;
  }
  dockState[side].activeId = id;
  renderDockSide(other);
  renderDockSide(side);
  notifyDockChanged();
}

export function closeDockPanel(id: string) {
  for (const side of ["right", "bottom"] as const) {
    if (dockState[side].openIds.includes(id)) {
      dockState[side].openIds = dockState[side].openIds.filter(x => x !== id);
      if (dockState[side].activeId === id) {
        dockState[side].activeId = dockState[side].openIds[0] ?? null;
      }
      renderDockSide(side);
    }
  }
  notifyDockChanged();
}

/** v2.6.3: true if the panel is open and is the currently visible (active) tab of its dock. */
export function isDockPanelActiveVisible(id: string): boolean {
  for (const side of ["right", "bottom"] as const) {
    const st = dockState[side];
    if (st.openIds.includes(id) && st.activeId === id) return true;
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
  const isOpen = dockState.right.openIds.includes(id) || dockState.bottom.openIds.includes(id);
  if (isOpen) closeDockPanel(id);
  else openDockPanel(id);
}

export function notifyDockActiveDocChanged() {
  renderStatusItems();
  for (const side of ["right", "bottom"] as const) {
    if (dockState[side].activeId && dockState[side].openIds.length) {
      renderDockSide(side);
    }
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
    ctx.openPluginViewTab({ viewId: viewMatch.id, name: viewMatch.title, badge: viewMatch.badge });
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
    humanBytes,
  });
}
