// HexPad v2.7.0 — choice dialogs, per-mode theme defaults, portable mode switching
import { invoke } from "@tauri-apps/api/core";
import { t, tf } from "./i18n";
import { getBuiltinTheme, parseAndValidateThemeJson, type HexPadTheme } from "./v15";

function esc(s: string): string {
  return String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
}

export interface ChoiceButton { id: string; label: string; primary?: boolean }

/** Small modal with arbitrary buttons. Resolves with the chosen id or null when dismissed. */
export function choiceDialog(title: string, message: string, buttons: ChoiceButton[], id = "v270-choice"): Promise<string | null> {
  document.getElementById(id)?.remove();
  return new Promise(resolve => {
    const host = document.createElement("div");
    host.id = id;
    host.className = "modal-backdrop v270-choice-backdrop";
    host.innerHTML = `<div class="modal v270-choice" role="dialog" aria-modal="true">
      <h3>${esc(title)}</h3>
      <p class="v270-choice-msg">${esc(message)}</p>
      <div class="modal-actions">${buttons.map(b => `<button type="button" data-choice="${esc(b.id)}" class="${b.primary ? "primary" : ""}">${esc(b.label)}</button>`).join("")}</div>
    </div>`;
    const done = (v: string | null) => {
      window.removeEventListener("keydown", onKey, true);
      host.remove();
      resolve(v);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); done(null); }
    };
    window.addEventListener("keydown", onKey, true);
    host.addEventListener("click", e => { if (e.target === host) done(null); });
    host.querySelectorAll<HTMLButtonElement>("[data-choice]").forEach(b => b.addEventListener("click", () => done(b.dataset.choice!)));
    document.body.appendChild(host);
    host.querySelector<HTMLButtonElement>(".primary, [data-choice]")?.focus();
  });
}

/* ---------- Per-mode theme defaults ---------- */

export type ThemeMode = "dark" | "light";
export interface ThemeDefaults { dark: string; light: string }

/** Stored value: a built-in id ("dark", "nord", …) or a custom theme JSON. Empty = factory default. */
export function encodeThemeDefault(theme: HexPadTheme, isCustom: boolean): string {
  return isCustom ? JSON.stringify(theme) : theme.id;
}

export function resolveThemeDefault(stored: string, mode: ThemeMode): { themeId: string; customJson: string | null; key: string } {
  const v = (stored || "").trim();
  if (v.startsWith("{")) {
    const r = parseAndValidateThemeJson(v);
    if (r.ok && r.theme.base === mode) return { themeId: "custom", customJson: JSON.stringify(r.theme), key: "custom:" + r.theme.id };
  } else if (v) {
    const b = getBuiltinTheme(v);
    if (b && b.base === mode) return { themeId: b.id, customJson: null, key: b.id };
  }
  return { themeId: mode, customJson: null, key: mode };
}

export function themeKey(theme: HexPadTheme, isCustom: boolean): string {
  return isCustom ? "custom:" + theme.id : theme.id;
}

export function modeLabel(mode: ThemeMode): string {
  return mode === "dark" ? t("Dark") : t("Light");
}

/* ---------- Portable mode ---------- */

export interface PortableInfo { portable: boolean; reason: string | null; appDir: string; exeDir: string; writable?: boolean }

export async function togglePortableMode(beforeSwitch?: () => Promise<void>): Promise<PortableInfo | null> {
  const cur = await invoke<PortableInfo>("portable_status");
  await beforeSwitch?.();
  try {
    return await invoke<PortableInfo>("portable_toggle", { enable: !cur.portable });
  } catch (e) {
    if (String(e) !== "READONLY_EXE_DIR") throw e;
  }
  if (cur.portable) {
    await choiceDialog(t("Portable Mode"), tf("The HexPad folder is read-only: {dir}", { dir: cur.exeDir }), [{ id: "ok", label: t("OK"), primary: true }]);
    return null;
  }
  const pick = await choiceDialog(
    t("Portable Mode"),
    tf("HexPad is installed in a read-only folder ({dir}). Portable mode needs a writable folder next to the program. Create a portable copy in a folder of your choice?", { dir: cur.exeDir }),
    [{ id: "cancel", label: t("Cancel") }, { id: "copy", label: t("Create portable copy…"), primary: true }],
    "v270-portable-dialog",
  );
  if (pick !== "copy") return null;
  const copy = await invoke<{ dir: string; exe: string } | null>("portable_create_copy", { title: t("Choose a folder for the portable copy") });
  if (!copy) return null;
  const act = await choiceDialog(
    t("Portable copy created"),
    tf("The portable copy is ready in {dir}. Start HexPad from there to use portable mode.", { dir: copy.dir }),
    [{ id: "ok", label: t("OK") }, { id: "open", label: t("Open folder"), primary: true }],
    "v270-portable-dialog",
  );
  if (act === "open") await invoke("portable_open_folder", { dir: copy.dir });
  return null;
}
