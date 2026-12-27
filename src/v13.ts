import { invoke } from "@tauri-apps/api/core";
import { t, tf, applyStaticI18n } from "./i18n";

/* v1.3 feature module: folder sidebar, file switcher, workspaces,
   hex structure overlays, tab-strip overflow markers. */

export interface V13Doc {
  id: number; name: string; path: string | null;
  hexPane: HTMLElement;
  hex: { total: number; pages: Map<number, Uint8Array> };
}

export interface V13Ctx {
  activeGroup(): number | undefined;
  openPathInto(paths: string[], group: number | undefined): Promise<void>;
  fuzzy(q: string, text: string): number;
  gitFileStatus(path: string): string | null;
  hexRead(doc: V13Doc, off: number, len: number): Promise<Uint8Array | null>;
  hexJump(doc: V13Doc, absOffset: number): void;
  getSessionJSON(): string;
  applySessionJSON(json: string): Promise<boolean>;
  refreshTabs(): void;
}

let ctx: V13Ctx | null = null;

/* ================= sidebar ================= */

interface SbDirEntry { name: string; isDir: boolean; size: number }

let sbRoot: string | null = null;
let sbExpanded = new Set<string>();
let sbFilter = "";
let sbOn = false;
const dirCache = new Map<string, SbDirEntry[]>();
const loadingDirs = new Set<string>();

let workspaceCache: string[] | null = null;
let workspacePromise: Promise<string[]> | null = null;
let activeWorkspace = "";

export function sidebarRoot(): string | null { return sbRoot; }
export function sidebarVisible(): boolean { return sbOn; }

export function setSidebarRoot(path: string | null) {
  sbRoot = path;
  sbExpanded = new Set();
  dirCache.clear();
  loadingDirs.clear();
  if (path) sbOn = true;
}

export function setSidebarState(root: string | null | undefined, expanded: string[] | undefined) {
  if (typeof root === "string" && root) { sbRoot = root; sbOn = true; }
  if (Array.isArray(expanded)) sbExpanded = new Set(expanded.filter(x => typeof x === "string"));
  const toLoad: string[] = [];
  if (sbRoot && !dirCache.has(sbRoot)) toLoad.push(sbRoot);
  for (const d of sbExpanded) {
    if (!dirCache.has(d)) toLoad.push(d);
  }
  if (toLoad.length > 0) {
    void Promise.all(toLoad.map(d => loadDir(d))).then(() => {
      if (sbOn) ctx?.refreshTabs();
    });
  }
}

export function toggleSidebar(): boolean {
  sbOn = !sbOn;
  if (sbOn && sbRoot) {
    const missing = [sbRoot, ...sbExpanded].filter(d => !dirCache.has(d));
    if (missing.length > 0) {
      void Promise.all(missing.map(d => loadDir(d))).then(() => {
        if (sbOn) ctx?.refreshTabs();
      });
    }
  }
  return sbOn;
}

async function loadDir(path: string) {
  if (loadingDirs.has(path)) return;
  loadingDirs.add(path);
  try {
    const entries = await invoke<SbDirEntry[]>("fs_list_dir", { path });
    dirCache.set(path, entries);
  } catch {
    dirCache.set(path, []);
  } finally {
    loadingDirs.delete(path);
  }
}

async function getWorkspaces(force = false): Promise<string[]> {
  if (!force && workspaceCache !== null) return workspaceCache;
  if (!force && workspacePromise) return workspacePromise;
  workspacePromise = invoke<{ name: string }[]>("workspace_list")
    .then(list => {
      workspaceCache = list.map(w => w.name);
      if (activeWorkspace && !workspaceCache.includes(activeWorkspace)) activeWorkspace = "";
      return workspaceCache;
    })
    .catch(() => {
      workspaceCache = workspaceCache ?? [];
      return workspaceCache;
    })
    .finally(() => { workspacePromise = null; });
  return workspacePromise;
}

function invalidateWorkspaces() {
  workspaceCache = null;
}

function sbRow(
  kind: "dir" | "file",
  name: string,
  fullPath: string,
  depth: number,
  gitSt: string | null,
  onDirToggle?: () => void,
): HTMLElement {
  const row = document.createElement(kind === "dir" ? "div" : "button");
  row.className = "sb-row " + kind;
  row.style.paddingLeft = `${6 + depth * 14}px`;
  if (kind === "dir") {
    const open = sbExpanded.has(fullPath);
    const caret = document.createElement("span");
    caret.className = "sb-caret" + (open ? " open" : "");
    caret.textContent = open ? "▾" : "▸";
    const label = document.createElement("span");
    label.className = "sb-name";
    label.textContent = name;
    row.append(caret, label);
    row.addEventListener("click", async () => {
      if (sbExpanded.has(fullPath)) sbExpanded.delete(fullPath);
      else { sbExpanded.add(fullPath); if (!dirCache.has(fullPath)) await loadDir(fullPath); }
      if (onDirToggle) onDirToggle();
      else ctx?.refreshTabs();
    });
  } else {
    const label = document.createElement("span");
    label.className = "sb-name";
    label.textContent = name;
    row.appendChild(label);
    if (gitSt) {
      const badge = document.createElement("span");
      badge.className = "sb-git " + gitLetterClass(gitSt);
      badge.textContent = gitSt.replace(/\s/g, "").charAt(0) || "M";
      row.appendChild(badge);
    }
    row.title = fullPath;
    row.draggable = true;
    row.addEventListener("click", () => { void ctx?.openPathInto([fullPath], ctx.activeGroup()); });
    row.addEventListener("dragstart", e => {
      const dt = (e as DragEvent).dataTransfer;
      if (dt) {
        dt.setData("text/plain", "file:" + fullPath);
        dt.effectAllowed = "copy";
      }
    });
  }
  return row;
}

function gitLetterClass(st: string): string {
  const c = st.replace(/\s/g, "").charAt(0).toUpperCase();
  if (c === "A") return "g-add";
  if (c === "D") return "g-del";
  if (c === "R") return "g-ren";
  if (c === "?") return "g-unk";
  return "g-mod";
}

/* ================= workspace save modal (no window.prompt) ================= */

let wsModal: HTMLElement | null = null;
let wsInput: HTMLInputElement | null = null;

export function openWorkspaceSaveModal() {
  if (!ctx) return;
  if (!wsModal) {
    wsModal = document.createElement("div");
    wsModal.id = "ws-save-modal";
    wsModal.className = "modal-backdrop hidden";
    wsModal.innerHTML = `
      <div class="modal ws-modal">
        <h2 data-i18n="Save Workspace">Save Workspace</h2>
        <input id="ws-name-input" class="ws-input" data-i18n-placeholder="Enter workspace name…" placeholder="Enter workspace name…" />
        <div class="modal-actions">
          <button id="ws-cancel" data-i18n="Cancel">Cancel</button>
          <button id="ws-ok" class="primary" data-i18n="Save">Save</button>
        </div>
      </div>`;
    document.body.appendChild(wsModal);
    wsInput = wsModal.querySelector("#ws-name-input");
    const closeWs = () => wsModal?.classList.add("hidden");
    const submitWs = async () => {
      const name = wsInput?.value.trim() ?? "";
      if (!name) return;
      closeWs();
      try {
        await invoke("workspace_save", { name, json: ctx!.getSessionJSON() });
        activeWorkspace = name;
        invalidateWorkspaces();
        await getWorkspaces(true);
        ctx?.refreshTabs();
      } catch (e) { console.error(e); }
    };
    wsModal.addEventListener("click", e => { if (e.target === wsModal) closeWs(); });
    wsModal.querySelector("#ws-cancel")!.addEventListener("click", closeWs);
    wsModal.querySelector("#ws-ok")!.addEventListener("click", () => { void submitWs(); });
    wsInput!.addEventListener("keydown", e => {
      if (e.key === "Enter") { e.preventDefault(); e.stopPropagation(); void submitWs(); }
      else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeWs(); }
    });
  }
  applyStaticI18n();
  wsInput!.value = activeWorkspace || (sbRoot ? (sbRoot.split(/[\\/]/).pop() ?? "") : "");
  wsModal.classList.remove("hidden");
  wsInput!.focus();
  wsInput!.select();
}

export function buildSidebar(): HTMLElement | null {
  if (!sbOn || !sbRoot) return null;
  const el = document.createElement("div");
  el.className = "sidebar";
  const head = document.createElement("div");
  head.className = "sb-head";
  const title = document.createElement("span");
  title.className = "sb-title";
  title.textContent = "📁 " + (sbRoot.split(/[\\/]/).pop() || sbRoot);
  title.title = sbRoot;
  const close = document.createElement("button");
  close.className = "sb-close";
  close.textContent = "✕";
  close.title = t("Close");
  close.addEventListener("click", () => { sbOn = false; ctx?.refreshTabs(); });
  head.append(title, close);

  const filter = document.createElement("input");
  filter.className = "sb-filter";
  filter.placeholder = t("Filter");
  filter.value = sbFilter;

  const tree = document.createElement("div");
  tree.className = "sb-tree";

  const descendantMatches = (dir: string, name: string, fl: string): boolean => {
    const sub = joinPath(dir, name);
    const entries = dirCache.get(sub) ?? [];
    return entries.some(e => e.name.toLowerCase().includes(fl) || (e.isDir && descendantMatches(sub, e.name, fl)));
  };

  const renderTree = () => {
    tree.innerHTML = "";
    const renderDir = (dir: string, depth: number) => {
      const entries = dirCache.get(dir) ?? [];
      const fl = sbFilter.toLowerCase();
      for (const e of entries) {
        if (e.isDir) {
          if (fl && !e.name.toLowerCase().includes(fl) && !descendantMatches(dir, e.name, fl)) continue;
          const full = joinPath(dir, e.name);
          tree.appendChild(sbRow("dir", e.name, full, depth, null, renderTree));
          if (sbExpanded.has(full)) {
            if (!dirCache.has(full) && !loadingDirs.has(full)) {
              void loadDir(full).then(() => renderTree());
            } else {
              renderDir(full, depth + 1);
            }
          }
        } else {
          if (fl && !e.name.toLowerCase().includes(fl)) continue;
          const full = joinPath(dir, e.name);
          tree.appendChild(sbRow("file", e.name, full, depth, ctx?.gitFileStatus(full) ?? null));
        }
      }
    };
    if (sbRoot) renderDir(sbRoot, 0);
  };

  filter.addEventListener("input", () => {
    sbFilter = filter.value;
    renderTree();
  });

  renderTree();

  const foot = document.createElement("div");
  foot.className = "sb-foot";
  const sel = document.createElement("select");
  sel.className = "sb-ws";
  const opt = document.createElement("option");
  opt.value = "";
  opt.textContent = t("Workspace") + "…";
  sel.appendChild(opt);

  const save = document.createElement("button");
  save.className = "sb-btn";
  save.textContent = "💾";
  save.title = t("Save current workspace…");
  save.addEventListener("click", () => openWorkspaceSaveModal());

  const del = document.createElement("button");
  del.className = "sb-btn";
  del.textContent = "🗑";
  del.title = t("Delete workspace");
  del.disabled = !activeWorkspace;

  const populateWsSelect = (list: string[]) => {
    while (sel.options.length > 1) sel.remove(1);
    for (const w of list) {
      const o = document.createElement("option");
      o.value = w;
      o.textContent = w;
      sel.appendChild(o);
    }
    if (activeWorkspace && list.includes(activeWorkspace)) sel.value = activeWorkspace;
    else sel.value = "";
    del.disabled = !(sel.value || activeWorkspace);
  };

  if (workspaceCache !== null) {
    populateWsSelect(workspaceCache);
  } else {
    void getWorkspaces().then(populateWsSelect);
  }

  del.addEventListener("click", async () => {
    const name = sel.value || activeWorkspace;
    if (!name) return;
    try {
      await invoke("workspace_delete", { name });
      if (activeWorkspace === name) activeWorkspace = "";
      invalidateWorkspaces();
      const list = await getWorkspaces(true);
      populateWsSelect(list);
      ctx?.refreshTabs();
    } catch (e) { console.error(e); }
  });

  sel.addEventListener("change", async () => {
    const name = sel.value;
    activeWorkspace = name;
    del.disabled = !name;
    if (!name) return;
    try {
      const json = await invoke<string | null>("workspace_load", { name });
      if (json) await ctx!.applySessionJSON(json);
    } catch (e) { console.error(e); }
  });
  foot.append(sel, save, del);

  el.append(head, filter, tree, foot);
  const missingDirs = [sbRoot, ...sbExpanded].filter(d => !dirCache.has(d) && !loadingDirs.has(d));
  if (missingDirs.length > 0) {
    void Promise.all(missingDirs.map(d => loadDir(d))).then(() => renderTree());
  }
  return el;
}

function joinPath(dir: string, name: string): string {
  return dir.replace(/[\\/]+$/, "") + (dir.includes("\\") && !dir.includes("/") ? "\\" : "/") + name;
}

/* ================= workspace menu entries ================= */

export function workspaceMenuEntries(): { label: string; action: () => void; sep?: boolean }[] {
  const items: { label: string; action: () => void; sep?: boolean }[] = [];
  if (workspaceCache === null) void getWorkspaces();
  for (const name of workspaceCache ?? []) {
    items.push({
      label: tf("Load “{n}”", { n: name }),
      action: async () => {
        try {
          activeWorkspace = name;
          const json = await invoke<string | null>("workspace_load", { name });
          if (json) await ctx!.applySessionJSON(json);
        } catch (e) { console.error(e); }
      },
    });
  }
  return items;
}

/* ================= file switcher (Ctrl+P) ================= */

let fsModal: HTMLElement | null = null;
let fsInput: HTMLInputElement | null = null;
let fsListEl: HTMLElement | null = null;
let fsItems: { label: string; hint: string; run: () => void }[] = [];
let fsVisible: typeof fsItems = [];
let fsSel = 0;

export function closeV13Modals() {
  fsModal?.classList.add("hidden");
  wsModal?.classList.add("hidden");
}

export async function openFileSwitcher() {
  if (!ctx) return;
  if (!fsModal) {
    fsModal = document.createElement("div");
    fsModal.id = "fs-modal";
    fsModal.className = "modal-backdrop hidden";
    fsModal.innerHTML = `
      <div class="palette">
        <input id="fs-input" data-i18n-placeholder="Go to file…" placeholder="Go to file…" />
        <div id="fs-list"></div>
        <div class="palette-foot" data-i18n="↑↓ navigate · Enter open · Esc close">↑↓ navigate · Enter open · Esc close</div>
      </div>`;
    document.body.appendChild(fsModal);
    fsModal.addEventListener("click", e => { if (e.target === fsModal) fsModal!.classList.add("hidden"); });
    fsInput = fsModal.querySelector("#fs-input");
    fsListEl = fsModal.querySelector("#fs-list");
    fsInput!.addEventListener("input", () => renderFsList());
    fsInput!.addEventListener("keydown", e => {
      if (e.key === "ArrowDown") { e.preventDefault(); e.stopPropagation(); fsSel = Math.min(fsSel + 1, fsVisible.length - 1); paintFs(); }
      else if (e.key === "ArrowUp") { e.preventDefault(); e.stopPropagation(); fsSel = Math.max(fsSel - 1, 0); paintFs(); }
      else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); fsModal!.classList.add("hidden"); }
      else if (e.key === "Enter") {
        e.preventDefault(); e.stopPropagation();
        const it = fsVisible[fsSel];
        if (it) { fsModal!.classList.add("hidden"); it.run(); }
      }
    });
  }
  applyStaticI18n();

  fsItems = [];
  for (const w of recentForSwitcher) fsItems.push({ label: w.split(/[\\/]/).pop() ?? w, hint: w, run: () => void ctx!.openPathInto([w], ctx!.activeGroup()) });
  if (sbRoot) {
    try {
      const paths = await invoke<string[]>("fs_walk_files", { root: sbRoot, cap: 2000 });
      for (const p of paths) fsItems.push({ label: p.slice(sbRoot.length + 1), hint: p, run: () => void ctx!.openPathInto([p], ctx!.activeGroup()) });
    } catch { /* unreadable */ }
  }
  if (fsItems.length === 0) {
    fsItems.push({ label: t("No workspace folder — use File → Open Folder as Workspace…"), hint: "", run: () => {} });
  }
  fsInput!.value = "";
  renderFsList();
  fsModal.classList.remove("hidden");
  fsInput!.focus();
}

let recentForSwitcher: string[] = [];
export function setSwitcherRecents(paths: string[]) { recentForSwitcher = paths.slice(0, 10); }

function renderFsList() {
  const q = fsInput!.value.trim();
  if (!q) fsVisible = fsItems.slice(0, 50);
  else {
    fsVisible = fsItems
      .map(it => ({ it, s: ctx!.fuzzy(q, it.label) }))
      .filter(x => x.s >= 0)
      .sort((a, b) => b.s - a.s)
      .slice(0, 50)
      .map(x => x.it);
  }
  fsSel = 0;
  paintFs();
}

function paintFs() {
  const list = fsListEl!;
  list.innerHTML = "";
  fsVisible.forEach((it, i) => {
    const b = document.createElement("button");
    b.className = "pal-item" + (i === fsSel ? " sel" : "");
    const lab = document.createElement("span");
    lab.className = "pal-label";
    lab.textContent = it.label;
    b.appendChild(lab);
    if (it.hint) b.title = it.hint;
    b.addEventListener("click", () => { fsModal!.classList.add("hidden"); it.run(); });
    b.addEventListener("mouseenter", () => { fsSel = i; paintFs(); });
    list.appendChild(b);
  });
  (list.querySelector(".pal-item.sel") as HTMLElement | null)?.scrollIntoView({ block: "nearest" });
}

/* ================= hex structure overlays ================= */

export interface StructField { name: string; offset: number; size: number; value: string }

const COLORTYPES: Record<number, string> = { 0: "grayscale", 2: "RGB", 3: "palette", 4: "gray+alpha", 6: "RGBA" };
const ZIP_METHODS: Record<number, string> = { 0: "stored", 8: "deflate", 12: "bzip2", 14: "lzma", 93: "zstd" };
const ELF_MACHINES: Record<number, string> = { 3: "x86", 0x3E: "x86-64", 0x28: "ARM", 0xB7: "AArch64", 0xF3: "RISC-V" };
const PE_MACHINES: Record<number, string> = { 0x14C: "i386", 0x8664: "x86-64", 0xAA64: "ARM64", 0x1C0: "ARM" };
const PE_SUBSYS: Record<number, string> = { 2: "GUI", 3: "console", 5: "OS/2", 7: "POSIX", 9: "Windows CE", 10: "EFI", 14: "EFI boot" };

async function parseStructure(
  read: (off: number, len: number) => Promise<Uint8Array | null>,
  total: number,
): Promise<{ kind: string; fields: StructField[] } | null> {
  const head = await read(0, 64);
  if (!head || head.length < 32) return null;
  const u16 = (b: Uint8Array, o: number) => b[o] | (b[o + 1] << 8);
  const u32 = (b: Uint8Array, o: number) => ((b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0);
  const u32be = (b: Uint8Array, o: number) => (((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0);
  const hx = (n: number) => "0x" + n.toString(16).toUpperCase();

  /* PNG */
  if (head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4E && head[3] === 0x47) {
    const fields: StructField[] = [
      { name: "signature", offset: 0, size: 8, value: "PNG" },
      { name: "width", offset: 16, size: 4, value: String(u32be(head, 16)) },
      { name: "height", offset: 20, size: 4, value: String(u32be(head, 20)) },
      { name: "bit depth", offset: 24, size: 1, value: String(head[24]) },
      { name: "color type", offset: 25, size: 1, value: `${head[25]} (${COLORTYPES[head[25]] ?? "?"})` },
      { name: "compression", offset: 26, size: 1, value: head[26] === 0 ? "0 (zlib)" : String(head[26]) },
      { name: "interlace", offset: 28, size: 1, value: String(head[28]) },
    ];
    let pos = 8;
    for (let i = 0; i < 14 && pos + 8 <= total; i++) {
      const ch = await read(pos, 8);
      if (!ch || ch.length < 8) break;
      const len = u32be(ch, 0);
      const type = String.fromCharCode(ch[4], ch[5], ch[6], ch[7]);
      fields.push({ name: `chunk ${type}`, offset: pos, size: len, value: `${len} B` });
      if (type === "IEND" || len > total || len > 0x7FFFFFFF) break;
      pos += 12 + len;
    }
    return { kind: "PNG", fields };
  }

  /* ZIP */
  if (head[0] === 0x50 && head[1] === 0x4B && (head[2] === 3 || head[2] === 5 || head[2] === 7)) {
    const fields: StructField[] = [];
    let pos = 0;
    for (let i = 0; i < 24 && pos + 30 <= total; i++) {
      const lh = await read(pos, 30);
      if (!lh || lh.length < 30 || u32(lh, 0) !== 0x04034B50) break;
      const flags = u16(lh, 6);
      const method = u16(lh, 8);
      const csize = u32(lh, 18);
      const usize = u32(lh, 22);
      const nlen = u16(lh, 26);
      const elen = u16(lh, 28);
      const nameBuf = await read(pos + 30, nlen);
      const name = nameBuf ? Array.from(nameBuf).map(c => (c >= 32 && c < 127) ? String.fromCharCode(c) : "?").join("") : "?";
      fields.push({ name: name.slice(0, 48), offset: pos, size: 30, value: `${ZIP_METHODS[method] ?? method} · ${usize} B${usize !== csize ? ` (${csize} B packed)` : ""}` });
      if (flags & 0x08) {
        fields.push({ name: "…", offset: pos + 30 + nlen + elen, size: 0, value: "data descriptor — sizes unknown in local header" });
        break;
      }
      const adv = 30 + nlen + elen + csize;
      if (adv <= 0 || adv > total) break;
      pos += adv;
    }
    return fields.length ? { kind: "ZIP", fields } : null;
  }

  /* ELF */
  if (head[0] === 0x7F && head[1] === 0x45 && head[2] === 0x4C && head[3] === 0x46) {
    const is64 = head[4] === 2;
    const be = head[5] === 2;
    const r16 = (b: Uint8Array, o: number) => be ? ((b[o] << 8) | b[o + 1]) : (b[o] | (b[o + 1] << 8));
    const r32 = (b: Uint8Array, o: number) => be ? u32be(b, o) : u32(b, o);
    const r64 = (b: Uint8Array, o: number) => be
      ? (r32(b, o) * 0x100000000 + r32(b, o + 4))
      : (r32(b, o) + r32(b, o + 4) * 0x100000000);
    const eType = r16(head, 0x10);
    const fields: StructField[] = [
      { name: "class", offset: 4, size: 1, value: head[4] === 1 ? "ELF32" : head[4] === 2 ? "ELF64" : String(head[4]) },
      { name: "endianness", offset: 5, size: 1, value: be ? "big" : "little" },
      { name: "ABI", offset: 7, size: 1, value: String(head[7]) },
      { name: "type", offset: 0x10, size: 2, value: eType === 2 ? "2 (EXEC)" : eType === 3 ? "3 (DYN)" : String(eType) },
      { name: "machine", offset: 0x12, size: 2, value: `${r16(head, 0x12)} (${ELF_MACHINES[r16(head, 0x12)] ?? "?"})` },
      { name: "entry point", offset: 0x18, size: is64 ? 8 : 4, value: hx(is64 ? r64(head, 0x18) : r32(head, 0x18)) },
      { name: "program headers @", offset: is64 ? 0x20 : 0x1C, size: is64 ? 8 : 4, value: hx(is64 ? r64(head, 0x20) : r32(head, 0x1C)) },
      { name: "section headers @", offset: is64 ? 0x28 : 0x20, size: is64 ? 8 : 4, value: hx(is64 ? r64(head, 0x28) : r32(head, 0x20)) },
      { name: "section count", offset: is64 ? 0x3C : 0x30, size: 2, value: String(r16(head, is64 ? 0x3C : 0x30)) },
    ];
    return { kind: `ELF${is64 ? "64" : "32"}`, fields };
  }

  /* PE */
  if (head[0] === 0x4D && head[1] === 0x5A) {
    const peOff = u32(head, 0x3C);
    if (peOff < 0x40 || peOff + 96 > total) return null;
    const pe = await read(peOff, 96);
    if (!pe || pe.length < 96 || pe[0] !== 0x50 || pe[1] !== 0x45) return null;
    const machine = u16(pe, 4);
    const magic = u16(pe, 24);
    const fields: StructField[] = [
      { name: "DOS signature", offset: 0, size: 2, value: "MZ" },
      { name: "PE header @", offset: 0x3C, size: 4, value: hx(peOff) },
      { name: "PE signature", offset: peOff, size: 4, value: "PE\\0\\0" },
      { name: "machine", offset: peOff + 4, size: 2, value: `${machine} (${PE_MACHINES[machine] ?? "?"})` },
      { name: "sections", offset: peOff + 6, size: 2, value: String(u16(pe, 6)) },
      { name: "timestamp", offset: peOff + 8, size: 4, value: hx(u32(pe, 8)) },
      { name: "optional magic", offset: peOff + 24, size: 2, value: magic === 0x10B ? "0x10B (PE32)" : magic === 0x20B ? "0x20B (PE32+)" : hx(magic) },
      { name: "entry point RVA", offset: peOff + 40, size: 4, value: hx(u32(pe, 40)) },
      { name: "subsystem", offset: peOff + 92, size: 2, value: `${u16(pe, 92)} (${PE_SUBSYS[u16(pe, 92)] ?? "?"})` },
    ];
    return { kind: "PE", fields };
  }

  return null;
}

export async function renderHexStructure(doc: V13Doc) {
  if (!ctx) return;
  const panel = doc.hexPane.querySelector(".hex-struct") as HTMLElement | null;
  if (!panel) return;
  if (!doc.path || !doc.hex.total) { panel.classList.add("hidden"); return; }
  const result = await parseStructure((off, len) => ctx!.hexRead(doc, off, len), doc.hex.total);
  if (!result) { panel.classList.add("hidden"); return; }
  panel.classList.remove("hidden");
  panel.innerHTML = "";
  const title = document.createElement("div");
  title.className = "hex-struct-kind";
  title.textContent = result.kind;
  panel.appendChild(title);
  const grid = document.createElement("div");
  grid.className = "hex-struct-grid";
  for (const f of result.fields) {
    const row = document.createElement("button");
    row.className = "hs-row";
    const sName = document.createElement("span");
    sName.className = "hs-name";
    sName.textContent = f.name;
    const sOff = document.createElement("span");
    sOff.className = "hs-off";
    sOff.textContent = f.offset >= 0 ? "0x" + f.offset.toString(16).toUpperCase().padStart(4, "0") : "—";
    const sVal = document.createElement("span");
    sVal.className = "hs-val";
    sVal.textContent = f.value;
    row.append(sName, sOff, sVal);
    row.title = `0x${f.offset.toString(16).toUpperCase()} · ${f.size} B`;
    row.addEventListener("click", () => ctx!.hexJump(doc, f.offset));
    grid.appendChild(row);
  }
  panel.appendChild(grid);
}

/* ================= tab-strip overflow markers ================= */

const stripObservers = new Set<ResizeObserver>();

export function clearStripObservers() {
  for (const ro of stripObservers) ro.disconnect();
  stripObservers.clear();
}

export function wireStripScroll(el: HTMLElement) {
  const upd = () => {
    el.classList.toggle("has-left", el.scrollLeft > 2);
    el.classList.toggle("has-right", el.scrollLeft + el.clientWidth < el.scrollWidth - 2);
  };
  el.addEventListener("scroll", upd, { passive: true });
  requestAnimationFrame(upd);
  const ro = new ResizeObserver(upd);
  ro.observe(el);
  stripObservers.add(ro);
}

export function sidebarExpandedSnapshot(): string[] { return [...sbExpanded]; }

/* ================= init ================= */

export function initV13(c: V13Ctx) {
  ctx = c;
}
