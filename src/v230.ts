import { startScreenSnip } from "./v260";
import { t, tf, currentLang, onLanguageChanged } from "./i18n";
import { pluginT, registerPluginDict } from "./plugin-i18n";
// HexPad v2.3.0 — Modular Plugin Manager & Dynamic Plugin Runtime
// Core starts with 0 hardcoded plugins; installed plugins load dynamically from plugins/<id>/

import { invoke } from "@tauri-apps/api/core";
import {
  escHtml,
  humanBytes,
  registerDockPanel,
  unregisterDockPanel,
  registerView,
  unregisterView,
  registerFileHandler,
  unregisterFileHandlersFor,
  registerStatusItem,
  removeStatusItem,
  registerContextMenu,
  unregisterContextMenu,
  openDockPanel,
  openNativePlugin,
  getV220Ctx,
  refreshDocksForLanguage,
  type DockPanelDef,
  type PluginViewDef,
  type StatusItemDef,
  type ContextMenuDef,
} from "./v220";

export interface InstalledPluginInfo {
  id: string;
  name: string;
  version: string;
  kind: "js" | "native" | string;
  mode: "dock" | "tab" | string;
  description: string;
  category: string;
  extensions: string[];
  entry: string;
  helper: string | null;
  helper_present: boolean;
  icon: string;
  size_bytes: number;
  enabled: boolean;
  install_path: string;
  source: "user" | "bundled" | string;
}

export interface CatalogPluginEntry {
  id: string;
  name: string;
  version: string;
  kind: "js" | "native" | string;
  mode: "dock" | "tab" | string;
  description: string;
  category: string;
  extensions: string[];
  entry: string;
  helper: string | null;
  icon: string;
  size_kb: number;
  installed: boolean;
  enabled: boolean;
  available_locally: boolean;
}

export type PluginMenuTarget = "file" | "file.openSpecial" | "edit" | "view" | "tools" | "plugins";

export interface PluginMenuItemDef {
  menu: PluginMenuTarget;
  id: string;
  label?: string;
  labelKey?: string;
  shortcut?: string;
  icon?: string;
  order?: number;
  onClick: () => void;
}

export interface PluginToolbarButtonDef {
  id: string;
  title?: string;
  titleKey?: string;
  iconSvg: string;
  order?: number;
  onClick: () => void;
}

export interface PluginWorkspaceModalOpts {
  id?: string;
  title?: string;
  titleKey?: string;
  width?: string;
  height?: string;
  render: (host: HTMLElement, close: () => void) => void;
}

interface LoadedPluginRecord {
  info: InstalledPluginInfo;
  docks: string[];
  views: string[];
  statusItems: string[];
  contextMenus: string[];
  commands: { label: string; run: () => void }[];
  menuItems: PluginMenuItemDef[];
  toolbarButtons: PluginToolbarButtonDef[];
  langHandlers: ((lang: string) => void)[];
  unloadHandlers?: (() => void)[];
}

const isTauri = () => typeof (window as any).__TAURI_INTERNALS__ !== "undefined";
const WEB_STORE_KEY = "hexpad.webPlugins.v230";

interface WebPluginStore {
  installed: Record<string, { info: InstalledPluginInfo; code: string }>;
}

function loadWebStore(): WebPluginStore {
  try {
    const raw = localStorage.getItem(WEB_STORE_KEY);
    if (raw) return JSON.parse(raw);
  } catch { /* ignore */ }
  return { installed: {} };
}

function saveWebStore(st: WebPluginStore) {
  try { localStorage.setItem(WEB_STORE_KEY, JSON.stringify(st)); } catch { /* ignore */ }
}

const loadedPlugins = new Map<string, LoadedPluginRecord>();
let installedCache: InstalledPluginInfo[] = [];
let onPluginsChangedCb: (() => void) | null = null;

export function setOnPluginsChanged(cb: () => void) {
  onPluginsChangedCb = cb;
}

export function getLoadedPluginIds(): string[] {
  return [...loadedPlugins.keys()];
}

export function getInstalledPluginsSnapshot(): InstalledPluginInfo[] {
  return [...installedCache];
}

export function isModularPluginActive(pluginId: string): boolean {
  return loadedPlugins.has(pluginId);
}

export function v230PaletteItems(): { label: string; run: () => void }[] {
  const out: { label: string; run: () => void }[] = [
    { label: t("Plugins: Manage & Install Plugins…"), run: () => void openPluginManager() },
  ];
  for (const rec of loadedPlugins.values()) {
    for (const c of rec.commands) out.push({ label: pluginT(c.label, undefined, rec.info.id), run: c.run });
  }
  return out;
}

function normalizeMenuLabel(label: string): string {
  return label.replace(/^[\p{Emoji}\p{Extended_Pictographic}\u200D\uFE0F\s]+/u, "").trim().toLowerCase();
}

export function getPluginMenuItems(menu: PluginMenuTarget): { id: string; label: string; accel?: string; action: () => void; order: number }[] {
  const out: { id: string; label: string; accel?: string; action: () => void; order: number }[] = [];
  const seenIds = new Set<string>();
  const seenLabels = new Set<string>();
  for (const rec of loadedPlugins.values()) {
    for (const item of rec.menuItems) {
      if (item.menu !== menu) continue;
      const id = `plugin.${rec.info.id}.${item.id}`;
      const baseLabel = item.labelKey ? pluginT(item.labelKey, item.label || item.labelKey, rec.info.id) : pluginT(item.label || item.id, undefined, rec.info.id);
      const label = item.icon ? `${item.icon} ${baseLabel}` : baseLabel;
      const norm = normalizeMenuLabel(label);
      if (seenIds.has(id) || (norm && seenLabels.has(norm))) continue;
      seenIds.add(id);
      if (norm) seenLabels.add(norm);
      out.push({
        id,
        label,
        accel: item.shortcut,
        action: item.onClick,
        order: item.order ?? 100,
      });
    }
  }
  out.sort((a, b) => a.order - b.order);
  return out;
}

export function getPluginToolbarButtons(): { id: string; pluginId: string; title: string; iconSvg: string; order: number; onClick: () => void }[] {
  const out: { id: string; pluginId: string; title: string; iconSvg: string; order: number; onClick: () => void }[] = [];
  for (const rec of loadedPlugins.values()) {
    for (const btn of rec.toolbarButtons) {
      const title = btn.titleKey ? pluginT(btn.titleKey, btn.title || btn.titleKey, rec.info.id) : pluginT(btn.title || rec.info.name, undefined, rec.info.id);
      out.push({
        id: btn.id,
        pluginId: rec.info.id,
        title,
        iconSvg: btn.iconSvg,
        order: btn.order ?? 100,
        onClick: btn.onClick,
      });
    }
  }
  out.sort((a, b) => a.order - b.order);
  return out;
}

export function openPluginWorkspaceModal(opts: PluginWorkspaceModalOpts) {
  const existingId = opts.id ? `v250-plugin-modal-${opts.id}` : "v250-plugin-modal-active";
  document.getElementById(existingId)?.remove();
  const backdrop = document.createElement("div");
  backdrop.id = existingId;
  backdrop.className = "modal-backdrop v250-ws-backdrop";
  const close = () => {
    window.removeEventListener("keydown", onKey);
    backdrop.remove();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") close();
  };
  window.addEventListener("keydown", onKey);
  backdrop.addEventListener("click", e => {
    if (e.target === backdrop) close();
  });
  const titleText = opts.titleKey ? pluginT(opts.titleKey, opts.title || opts.titleKey) : pluginT(opts.title || "Plugin");
  backdrop.innerHTML = `
    <div class="modal v250-ws-modal" role="dialog" style="width:${opts.width || "min(92vw, 960px)"};height:${opts.height || "min(86vh, 720px)"}">
      <div class="modal-head v250-ws-head">
        <h3 style="margin:0">${escHtml(titleText)}</h3>
        <button type="button" class="v220-btn" id="v250-ws-close" aria-label="Close">✕</button>
      </div>
      <div class="v250-ws-body"></div>
    </div>
  `;
  backdrop.querySelector("#v250-ws-close")?.addEventListener("click", close);
  const bodyHost = backdrop.querySelector(".v250-ws-body") as HTMLElement;
  document.body.appendChild(backdrop);
  opts.render(bodyHost, close);
  return close;
}

export function getActivePluginMenuEntries(): { label: string; action: () => void }[] {
  const out: { label: string; action: () => void }[] = [];
  for (const rec of loadedPlugins.values()) {
    const p = rec.info;
    const modeTag = p.mode === "tab" ? t("Tab") : t("Docked");
    out.push({
      label: `${p.icon || "🧩"} ${pluginT(p.name, undefined, p.id)} (${modeTag})`,
      action: () => {
        if (rec.docks.length) openDockPanel(rec.docks[0]);
        else void openNativePlugin(p.id);
      },
    });
  }
  return out;
}

/* ---------- Backend / Browser-Preview Bridge ---------- */

export async function listInstalledPlugins(): Promise<InstalledPluginInfo[]> {
  if (isTauri()) {
    installedCache = await invoke<InstalledPluginInfo[]>("plugin_list_installed");
    return installedCache;
  }
  const st = loadWebStore();
  installedCache = Object.values(st.installed).map(x => x.info);
  return installedCache;
}

async function readPluginCode(pluginId: string): Promise<string> {
  if (isTauri()) {
    return await invoke<string>("plugin_read_entry", { pluginId });
  }
  const st = loadWebStore();
  const item = st.installed[pluginId];
  if (!item) throw new Error(`Plugin '${pluginId}' not installed`);
  return item.code;
}

export async function listPluginCatalog(): Promise<CatalogPluginEntry[]> {
  if (isTauri()) {
    return await invoke<CatalogPluginEntry[]>("plugin_list_catalog");
  }
  const st = loadWebStore();
  try {
    const res = await fetch("/official-plugins/catalog.json");
    if (!res.ok) return [];
    const arr = (await res.json()) as CatalogPluginEntry[];
    return arr.map(c => ({
      ...c,
      installed: Boolean(st.installed[c.id]),
      enabled: Boolean(st.installed[c.id]?.info.enabled),
      available_locally: true,
    }));
  } catch {
    return [];
  }
}

export async function installPluginFromCatalog(pluginId: string): Promise<InstalledPluginInfo> {
  if (isTauri()) {
    const info = await invoke<InstalledPluginInfo>("plugin_install_from_catalog", { pluginId });
    await reloadSinglePlugin(pluginId);
    return info;
  }
  const cat = await listPluginCatalog();
  const item = cat.find(c => c.id === pluginId);
  if (!item) throw new Error(`Plugin '${pluginId}' not found in catalog`);
  const codeRes = await fetch(`/official-plugins/${pluginId}/${item.entry || "plugin.js"}`);
  if (!codeRes.ok) throw new Error(`Failed to fetch plugin script for '${pluginId}'`);
  const code = await codeRes.text();
  const info: InstalledPluginInfo = {
    id: item.id,
    name: item.name,
    version: item.version,
    kind: item.kind,
    mode: item.mode,
    description: item.description,
    category: item.category,
    extensions: item.extensions || [],
    entry: item.entry || "plugin.js",
    helper: item.helper || null,
    helper_present: false,
    icon: item.icon || "🧩",
    size_bytes: code.length,
    enabled: true,
    install_path: `browser://plugins/${item.id}`,
    source: "user",
  };
  const st = loadWebStore();
  st.installed[pluginId] = { info, code };
  saveWebStore(st);
  await reloadAllInstalledPlugins();
  return info;
}

export async function setPluginEnabled(pluginId: string, enabled: boolean): Promise<void> {
  if (isTauri()) {
    await invoke<boolean>("plugin_set_enabled", { pluginId, enabled });
  } else {
    const st = loadWebStore();
    if (st.installed[pluginId]) {
      st.installed[pluginId].info.enabled = enabled;
      saveWebStore(st);
    }
  }
  await reloadAllInstalledPlugins();
}

export async function uninstallPlugin(pluginId: string): Promise<void> {
  unloadPlugin(pluginId);
  if (isTauri()) {
    await invoke<boolean>("plugin_uninstall", { pluginId });
  } else {
    const st = loadWebStore();
    delete st.installed[pluginId];
    saveWebStore(st);
  }
  await reloadAllInstalledPlugins();
}

/* ---------- Dynamic Plugin Loader / Unloader ---------- */

export function unloadPlugin(pluginId: string) {
  const rec = loadedPlugins.get(pluginId);
  if (!rec) return;
  for (const fn of rec.unloadHandlers ?? []) { try { fn(); } catch (e) { console.error(e); } }
  for (const d of rec.docks) unregisterDockPanel(d);
  for (const v of rec.views) unregisterView(v);
  for (const s of rec.statusItems) removeStatusItem(s);
  for (const cm of rec.contextMenus) unregisterContextMenu(cm);
  unregisterFileHandlersFor(pluginId);
  loadedPlugins.delete(pluginId);
}

async function loadSinglePlugin(info: InstalledPluginInfo): Promise<void> {
  unloadPlugin(info.id);
  const code = await readPluginCode(info.id);
  const rec: LoadedPluginRecord = {
    info,
    docks: [],
    views: [],
    statusItems: [],
    contextMenus: [],
    commands: [],
    menuItems: [],
    toolbarButtons: [],
    langHandlers: [],
  };
  await loadPluginDict(info.id);
  const pt = (key: string, fallback?: string) => pluginT(key, fallback, info.id);
  const storeKey = "hexpad.pluginData." + info.id;
  const hostCtx = getV220Ctx();
  const scopedApi = {
    apiVersion: PLUGIN_API_V270,
    pluginVersion: info.version,
    getLang: () => currentLang(),
    t: pt,
    tf: (key: string, vars: Record<string, string | number> = {}) => {
      let out = pt(key);
      for (const [k, v] of Object.entries(vars)) out = out.split("{" + k + "}").join(String(v));
      return out;
    },
    onLanguageChanged: (fn: (lang: string) => void) => {
      if (typeof fn !== "function") return () => {};
      rec.langHandlers.push(fn);
      return () => { rec.langHandlers = rec.langHandlers.filter(f => f !== fn); };
    },
    onUnload: (fn: () => void) => { if (typeof fn === "function") (rec.unloadHandlers ??= []).push(fn); },
    ctx: () => getV220Ctx(),
    storage: {
      get: async <T>(key: string, fallback: T): Promise<T> => {
        try {
          const raw = isTauri() ? await invoke<string | null>("plugin_storage_load", { pluginId: info.id }) : localStorage.getItem(storeKey);
          const obj = raw ? JSON.parse(raw) : {};
          return key in obj ? obj[key] as T : fallback;
        } catch { return fallback; }
      },
      set: (key: string, value: unknown) => {
        const run = async () => {
          const raw = isTauri() ? await invoke<string | null>("plugin_storage_load", { pluginId: info.id }) : localStorage.getItem(storeKey);
          let obj: Record<string, unknown> = {};
          try { obj = raw ? JSON.parse(raw) : {}; } catch { obj = {}; }
          obj[key] = value;
          const data = JSON.stringify(obj);
          if (isTauri()) await invoke("plugin_storage_save", { pluginId: info.id, data });
          else localStorage.setItem(storeKey, data);
        };
        const next = (storageQueues.get(info.id) ?? Promise.resolve()).then(run, run);
        storageQueues.set(info.id, next.catch(() => undefined));
        return next;
      },
    },
    importText: async (title: string, filters: [string, string[]][] = []) => {
      if (isTauri()) return await invoke<{ path: string; name: string; text: string } | null>("plugin_import_text", { title, filters });
      return await new Promise(resolve => {
        const inp = document.createElement("input");
        inp.type = "file";
        inp.onchange = async () => { const f = inp.files?.[0]; resolve(f ? { path: f.name, name: f.name, text: await f.text() } : null); };
        inp.click();
      });
    },
    exportText: async (title: string, defaultName: string, text: string, filters: [string, string[]][] = []) => {
      if (isTauri()) return await invoke<string | null>("plugin_export_text", { title, filters, defaultName, text });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
      a.download = defaultName;
      a.click();
      return defaultName;
    },
    pickFolder: async () => isTauri() ? await invoke<string | null>("pick_folder", { start: null }) : null,
    pluginId: info.id,
    esc: escHtml,
    escapeHtml: escHtml,
    humanBytes,
    toast: (msg: string, level: "info" | "ok" | "warn" | "error" = "info") => hostCtx?.toast(msg, level),
    openDockPanel,
    openPluginViewTab: (opts: any) => hostCtx?.openPluginViewTab(opts),
    registerDockPanel: (def: DockPanelDef) => {
      rec.docks.push(def.id);
      registerDockPanel({ ...def, pluginId: info.id });
    },
    registerView: (def: PluginViewDef) => {
      rec.views.push(def.id);
      registerView({ ...def, pluginId: info.id });
    },
    registerFileHandler: (
      extsOrDef: string[] | { extensions: string[]; label?: string; labelKey?: string; onOpen: (path: string, group?: number) => Promise<boolean> | boolean },
      handler?: (path: string, group?: number) => Promise<boolean>
    ) => {
      if (Array.isArray(extsOrDef) && handler) {
        registerFileHandler(extsOrDef, handler, info.id);
      } else if (extsOrDef && !Array.isArray(extsOrDef) && Array.isArray(extsOrDef.extensions)) {
        registerFileHandler(extsOrDef.extensions, async (p, g) => Boolean(await extsOrDef.onOpen(p, g)), info.id);
      }
    },
    registerMenuItem: (def: PluginMenuItemDef) => {
      if (!def || !def.id || !def.menu || typeof def.onClick !== "function") return;
      const existingIdx = rec.menuItems.findIndex(m => m.menu === def.menu && m.id === def.id);
      if (existingIdx >= 0) rec.menuItems[existingIdx] = def;
      else rec.menuItems.push(def);
    },
    registerToolbarButton: (def: PluginToolbarButtonDef) => {
      if (!def || !def.id || typeof def.onClick !== "function") return;
      rec.toolbarButtons.push(def);
    },
    openWorkspaceModal: (opts: PluginWorkspaceModalOpts) => openPluginWorkspaceModal(opts),
    mountPluginView: (host: HTMLElement, renderFn: (inner: HTMLElement) => void) => {
      host.innerHTML = "";
      const wrap = document.createElement("div");
      wrap.className = "v220-tab-view";
      host.appendChild(wrap);
      renderFn(wrap);
      return wrap;
    },
    registerStatusItem: (def: StatusItemDef) => {
      rec.statusItems.push(def.id);
      registerStatusItem(def);
    },
    registerContextMenu: (def: ContextMenuDef) => {
      rec.contextMenus.push(def.id);
      registerContextMenu(def);
    },
    registerCommand: (label: string, run: () => void) => {
      rec.commands.push({ label, run });
    },
    invokeHelper: async (action: string, payload: unknown = {}) => {
      if (!isTauri()) {
        throw new Error("Native plugin helpers require the desktop HexPad app");
      }
      return await invoke("plugin_invoke_helper_async", { pluginId: info.id, action, payload });
    },
    readPluginAsset: async (filename: string): Promise<string> => {
      if (isTauri()) {
        return await invoke<string>("plugin_read_asset", { pluginId: info.id, filename });
      }
      const resp = await fetch(`/official-plugins/${info.id}/${filename}`);
      if (!resp.ok) throw new Error(`Asset not found: ${filename}`);
      return await resp.text();
    },
    captureScreenRegion: () => startScreenSnip(),
    pickFile: async (title: string, filters: [string, string[]][], save = false, defaultName?: string) => {
      if (!isTauri()) return null;
      return await invoke<string | null>("plugin_file_dialog", {
        title,
        filters,
        save,
        defaultName: defaultName ?? null,
      });
    },
  };

  const fn = new Function("api", code);
  fn(scopedApi);
  loadedPlugins.set(info.id, rec);
}

export const PLUGIN_API_V270 = "2.7.1";

async function loadPluginDict(pluginId: string) {
  try {
    let raw: string;
    if (isTauri()) raw = await invoke<string>("plugin_read_asset", { pluginId, filename: "i18n.json" });
    else {
      const r = await fetch(`/official-plugins/${pluginId}/i18n.json`);
      if (!r.ok) return;
      raw = await r.text();
    }
    registerPluginDict(pluginId, JSON.parse(raw));
  } catch { /* plugin ships no dictionary */ }
}

/** Reload just one plugin without touching the others. */
export async function reloadSinglePlugin(pluginId: string) {
  const installed = await listInstalledPlugins();
  unloadPlugin(pluginId);
  const info = installed.find(p => p.id === pluginId);
  if (info?.enabled) await loadSinglePlugin(info);
  onPluginsChangedCb?.();
}

function semverGt(a: string, b: string): boolean {
  const p = (v: string) => v.replace(/^v/, "").split("-")[0].split(".").map(n => parseInt(n, 10) || 0);
  const x = p(a), y = p(b);
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return false;
}

onLanguageChanged(lang => {
  refreshDocksForLanguage();
  for (const rec of loadedPlugins.values()) {
    for (const fn of [...rec.langHandlers]) {
      try { fn(lang); } catch (e) { console.error(e); }
    }
  }
  if (pmModal && !pmModal.classList.contains("hidden")) void renderPluginManager();
});

export async function reloadAllInstalledPlugins(): Promise<InstalledPluginInfo[]> {
  for (const id of [...loadedPlugins.keys()]) unloadPlugin(id);
  const installed = await listInstalledPlugins();
  for (const info of installed) {
    if (!info.enabled) continue;
    try {
      await loadSinglePlugin(info);
    } catch (e) {
      getV220Ctx()?.toast(tf("Failed to load plugin '{name}': {err}", { name: info.name, err: String(e) }), "error");
    }
  }
  onPluginsChangedCb?.();
  return installed;
}

/* ---------- In-App Plugin Manager UI ---------- */

let pmModal: HTMLDivElement | null = null;
let pmActiveTab: "installed" | "catalog" = "installed";
let pmSearch = "";

export function closePluginManager() {
  if (pmModal) {
    pmModal.classList.add("hidden");
  }
}

export async function openPluginManager(initialTab?: "installed" | "catalog") {
  if (initialTab) pmActiveTab = initialTab;
  if (!pmModal) {
    pmModal = document.createElement("div");
    pmModal.id = "v230-plugin-manager";
    pmModal.className = "modal-backdrop hidden";
    pmModal.addEventListener("click", e => {
      if (e.target === pmModal) closePluginManager();
    });
    document.body.appendChild(pmModal);
  }
  pmModal.classList.remove("hidden");
  await renderPluginManager();
}

async function renderPluginManager() {
  if (!pmModal) return;
  const [installed, catalog] = await Promise.all([listInstalledPlugins(), listPluginCatalog()]);
  const q = pmSearch.trim().toLowerCase();
  const filtInstalled = installed.filter(p => !q || p.name.toLowerCase().includes(q) || p.description.toLowerCase().includes(q) || p.id.includes(q));
  const filtCatalog = catalog.filter(p => !q || p.name.toLowerCase().includes(q) || p.description.toLowerCase().includes(q) || p.id.includes(q));

  pmModal.innerHTML = `
    <div class="modal v230-pm-modal" role="dialog" aria-label="HexPad Plugin Manager">
      <div class="modal-head">
        <div>
          <h3 style="margin:0">${t("Plugins & Extensions")}</h3>
          <div class="v220-muted" style="font-size:11.5px;margin-top:2px">${t("Modular Plugin Ecosystem")} · API v${PLUGIN_API_V270} · ${t("Lean Core")} (${installed.length} ${t("Installed").toLowerCase()})</div>
        </div>
        <div class="v220-row">
          <button type="button" class="v220-btn" id="pm-import-file">${t("Install from file (.hexpad-plugin)…")}</button>
          <button type="button" class="v220-btn" id="pm-close">✕</button>
        </div>
      </div>
      <div class="v230-pm-toolbar">
        <div class="v230-pm-tabs">
          <button type="button" class="v230-pm-tab ${pmActiveTab === "installed" ? "active" : ""}" data-pm-tab="installed">${t("Installed")} (${installed.length})</button>
          <button type="button" class="v230-pm-tab ${pmActiveTab === "catalog" ? "active" : ""}" data-pm-tab="catalog">${t("Catalog / Install")} (${catalog.length})</button>
        </div>
        <input id="pm-search" class="v220-inp" style="max-width:240px" placeholder="${t("Search plugins…")}" value="${escHtml(pmSearch)}" />
      </div>
      <div class="v230-pm-body">
        ${pmActiveTab === "installed" ? renderInstalledList(filtInstalled, catalog) : renderCatalogList(filtCatalog, installed)}
      </div>
    </div>
  `;

  pmModal.querySelector("#pm-close")?.addEventListener("click", closePluginManager);
  pmModal.querySelectorAll("[data-pm-tab]").forEach(btn => {
    btn.addEventListener("click", () => {
      pmActiveTab = btn.getAttribute("data-pm-tab") as "installed" | "catalog";
      void renderPluginManager();
    });
  });
  const searchEl = pmModal.querySelector("#pm-search") as HTMLInputElement | null;
  searchEl?.addEventListener("input", () => {
    pmSearch = searchEl.value;
    void renderPluginManager();
  });

  pmModal.querySelector("#pm-import-file")?.addEventListener("click", async () => {
    try {
      if (isTauri()) {
        const picked = await invoke<string | null>("plugin_pick_package");
        if (!picked) return;
        const info = await invoke<InstalledPluginInfo>("plugin_install_from_folder_or_file", { path: picked });
        await reloadAllInstalledPlugins();
        getV220Ctx()?.toast(tf("Installed plugin: {name}", { name: info.name }), "ok");
        pmActiveTab = "installed";
        await renderPluginManager();
      } else {
        const inp = document.createElement("input");
        inp.type = "file";
        inp.accept = ".hexpad-plugin,.json";
        inp.onchange = async () => {
          const f = inp.files?.[0];
          if (!f) return;
          const pkg = JSON.parse(await f.text());
          const m = pkg.manifest;
          const info: InstalledPluginInfo = {
            id: m.id, name: m.name, version: m.version || "1.0.0",
            kind: m.kind || "js", mode: m.mode || "dock",
            description: m.description || "", category: m.category || "Community",
            extensions: m.extensions || [], entry: m.entry || "plugin.js",
            helper: m.helper || null, helper_present: false, icon: m.icon || "🧩",
            size_bytes: (pkg.code || "").length, enabled: true,
            install_path: `browser://plugins/${m.id}`, source: "user",
          };
          const st = loadWebStore();
          st.installed[m.id] = { info, code: pkg.code || "" };
          saveWebStore(st);
          await reloadAllInstalledPlugins();
          getV220Ctx()?.toast(tf("Installed plugin: {name}", { name: info.name }), "ok");
          pmActiveTab = "installed";
          await renderPluginManager();
        };
        inp.click();
      }
    } catch (e) {
      getV220Ctx()?.toast(tf("Import failed: {err}", { err: String(e) }), "error");
    }
  });

  // Wire Install buttons
  pmModal.querySelectorAll("[data-pm-install]").forEach(btn => {
    btn.addEventListener("click", async () => {
      const id = btn.getAttribute("data-pm-install")!;
      try {
        const info = await installPluginFromCatalog(id);
        getV220Ctx()?.toast(tf("Installed & activated \"{name}\"", { name: pluginT(info.name) }), "ok");
        await renderPluginManager();
      } catch (e) {
        getV220Ctx()?.toast(tf("Install failed: {err}", { err: String(e) }), "error");
      }
    });
  });

  pmModal.querySelectorAll("[data-pm-update]").forEach(btn => {
    btn.addEventListener("click", async () => {
      const id = btn.getAttribute("data-pm-update")!;
      try {
        if (!isTauri()) return;
        const picked = await invoke<string | null>("plugin_pick_package");
        if (!picked) return;
        const info = await invoke<InstalledPluginInfo>("plugin_update_single", { pluginId: id, path: picked });
        await reloadSinglePlugin(id);
        getV220Ctx()?.toast(tf("Updated {name} to v{ver}", { name: pluginT(info.name), ver: info.version }), "ok");
        await renderPluginManager();
      } catch (e) {
        getV220Ctx()?.toast(tf("Update failed: {err}", { err: String(e) }), "error");
      }
    });
  });
  pmModal.querySelectorAll("[data-pm-changelog]").forEach(btn => {
    btn.addEventListener("click", async () => {
      const id = btn.getAttribute("data-pm-changelog")!;
      let text = t("No changelog available.");
      try {
        text = isTauri() ? await invoke<string>("plugin_read_asset", { pluginId: id, filename: "CHANGELOG.md" })
          : await (await fetch(`/official-plugins/${id}/CHANGELOG.md`)).text();
      } catch { /* none */ }
      const p = installed.find(x => x.id === id);
      openPluginWorkspaceModal({
        id: "changelog", title: `${pluginT(p?.name ?? id)} v${p?.version ?? ""} — ${t("Changelog")}`,
        width: "min(90vw, 640px)", height: "min(80vh, 520px)",
        render: host => { host.innerHTML = `<pre class="v270-changelog">${escHtml(text)}</pre>`; },
      });
    });
  });

  // Wire Open buttons
  pmModal.querySelectorAll("[data-pm-open]").forEach(btn => {
    btn.addEventListener("click", () => {
      const id = btn.getAttribute("data-pm-open")!;
      closePluginManager();
      void openNativePlugin(id);
    });
  });

  // Wire Enable / Disable buttons
  pmModal.querySelectorAll("[data-pm-toggle]").forEach(btn => {
    btn.addEventListener("click", async () => {
      const id = btn.getAttribute("data-pm-toggle")!;
      const next = btn.getAttribute("data-pm-next") === "1";
      try {
        await setPluginEnabled(id, next);
        getV220Ctx()?.toast(next ? tf("Plugin enabled: {id}", { id }) : tf("Plugin disabled: {id}", { id }), "info");
        await renderPluginManager();
      } catch (e) {
        getV220Ctx()?.toast(String(e), "error");
      }
    });
  });

  // Wire Uninstall buttons
  pmModal.querySelectorAll("[data-pm-uninstall]").forEach(btn => {
    btn.addEventListener("click", async () => {
      const id = btn.getAttribute("data-pm-uninstall")!;
      try {
        await uninstallPlugin(id);
        getV220Ctx()?.toast(tf("Uninstalled plugin: {id}", { id }), "ok");
        await renderPluginManager();
      } catch (e) {
        getV220Ctx()?.toast(tf("Uninstall failed: {err}", { err: String(e) }), "error");
      }
    });
  });

  // Wire "Browse Catalog" shortcut in empty Installed state
  pmModal.querySelector("#pm-go-catalog")?.addEventListener("click", () => {
    pmActiveTab = "catalog";
    void renderPluginManager();
  });
}

function renderInstalledList(items: InstalledPluginInfo[], catalog: CatalogPluginEntry[]): string {
  if (!items.length) {
    return `
      <div class="v230-pm-empty">
        <div style="font-size:28px;margin-bottom:6px">🧩</div>
        <strong>${t("No plugins installed yet — HexPad is running in Lean Core mode.")}</strong>
        <p class="v220-muted" style="margin:6px 0 12px">${t("Install only the plugins you actually need from the Catalog or import a .hexpad-plugin file.")}</p>
        <button type="button" class="v220-btn v220-btn-primary" id="pm-go-catalog">${t("Browse Official Catalog")}</button>
      </div>
    `;
  }
  return `<div class="v230-pm-grid">${items.map(p => `
    <div class="v230-pm-card" data-plugin-id="${escHtml(p.id)}">
      <div class="v230-pm-card-head">
        <div class="v230-pm-title"><span>${p.icon || "🧩"}</span> <strong>${escHtml(pluginT(p.name, undefined, p.id))}</strong> <span class="v230-badge v270-ver">v${escHtml(p.version)}</span></div>
        <div class="v230-pm-badges">
          <span class="v230-badge ${p.enabled ? "ok" : "muted"}">${p.enabled ? t("Active") : t("Disabled")}</span>
          <span class="v230-badge">${p.mode === "tab" ? t("Native Tab") : t("Docked Panel")}</span>
          <span class="v230-badge">${p.kind === "native" ? "Native" : "JS"} · ${humanBytes(p.size_bytes)}</span>
        </div>
      </div>
      <div class="v230-pm-desc">${escHtml(pluginT(p.description, undefined, p.id))}</div>
      <div class="v230-pm-actions">
        ${p.enabled ? `<button type="button" class="v220-btn v220-btn-primary" data-pm-open="${escHtml(p.id)}">${t("Open")}</button>` : ""}
        <button type="button" class="v220-btn" data-pm-toggle="${escHtml(p.id)}" data-pm-next="${p.enabled ? "0" : "1"}">${p.enabled ? t("Disable") : t("Enable")}</button>
                ${(() => { const c = catalog.find(x => x.id === p.id); return c && c.available_locally && semverGt(c.version, p.version) ? `<button type="button" class="v220-btn v220-btn-primary" data-pm-install="${escHtml(p.id)}">${escHtml(tf("Update to v{ver}", { ver: c.version }))}</button>` : `<button type="button" class="v220-btn" data-pm-update="${escHtml(p.id)}" title="${escHtml(t("Update this plugin from a package"))}">${t("Update…")}</button>`; })()}
        <button type="button" class="v220-btn" data-pm-changelog="${escHtml(p.id)}">${t("Changelog")}</button>
        <button type="button" class="v220-btn v230-btn-danger" data-pm-uninstall="${escHtml(p.id)}">${t("Uninstall")}</button>
      </div>
    </div>
  `).join("")}</div>`;
}

function renderCatalogList(items: CatalogPluginEntry[], installed: InstalledPluginInfo[]): string {
  if (!items.length) {
    return `<div class="v230-pm-empty"><strong>${t("Catalog not found alongside HexPad.")}</strong><p class="v220-muted">${escHtml(t("Use \"Install from file (.hexpad-plugin)…\" to install any plugin package."))}</p></div>`;
  }
  return `<div class="v230-pm-grid">${items.map(p => `
    <div class="v230-pm-card" data-catalog-id="${escHtml(p.id)}">
      <div class="v230-pm-card-head">
        <div class="v230-pm-title"><span>${p.icon || "🧩"}</span> <strong>${escHtml(pluginT(p.name, undefined, p.id))}</strong> <span class="v230-badge v270-ver">v${escHtml(p.version)}</span></div>
        <div class="v230-pm-badges">
          <span class="v230-badge ${p.installed ? (p.enabled ? "ok" : "muted") : "avail"}">${p.installed ? (p.enabled ? t("Installed") : t("Disabled")) : t("Available")}</span>
          <span class="v230-badge">${p.mode === "tab" ? t("Native Tab") : t("Docked Panel")}</span>
          <span class="v230-badge">${p.kind === "native" ? "Native" : "JS"} · ~${p.size_kb >= 1024 ? (p.size_kb / 1024).toFixed(1) + " MB" : p.size_kb + " KB"}</span>
        </div>
      </div>
      <div class="v230-pm-desc">${escHtml(pluginT(p.description, undefined, p.id))}</div>
      <div class="v230-pm-actions">
        ${p.installed
          ? `${(() => { const i = installed.find(x => x.id === p.id); return i && p.available_locally && semverGt(p.version, i.version) ? `<button type="button" class="v220-btn v220-btn-primary" data-pm-install="${escHtml(p.id)}">${escHtml(tf("Update to v{ver}", { ver: p.version }))}</button>` : ""; })()}<button type="button" class="v220-btn" data-pm-open="${escHtml(p.id)}">${t("Open")}</button>
             <button type="button" class="v220-btn v230-btn-danger" data-pm-uninstall="${escHtml(p.id)}">${t("Uninstall")}</button>`
          : `<button type="button" class="v220-btn v220-btn-primary" data-pm-install="${escHtml(p.id)}">${t("Install")}</button>`
        }
      </div>
    </div>
  `).join("")}</div>`;
}

export async function initV230(): Promise<void> {
  try {
    const raw = isTauri() ? await invoke<string | null>("plugin_catalog_i18n") : await (await fetch("/official-plugins/catalog-i18n.json")).text();
    if (raw) registerPluginDict("__catalog", JSON.parse(raw));
  } catch { /* optional */ }
  await reloadAllInstalledPlugins();
}

const storageQueues = new Map<string, Promise<void>>();
