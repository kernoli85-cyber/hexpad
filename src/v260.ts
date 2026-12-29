/* HexPad v2.7.1 — live multi-monitor screen snipping. The overlay lives in snip.html. */

import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { listen } from "@tauri-apps/api/event";
import { pluginT } from "./plugin-i18n";

export interface SnipMonitorMeta {
  index: number;
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  scale_factor: number;
  is_primary: boolean;
}

/** Opens transparent overlays on all monitors and returns the live-captured region (or null). */
export async function startScreenSnip(): Promise<string | null> {
  const isTauri = typeof (window as any).__TAURI_INTERNALS__ !== "undefined";
  if (!isTauri) {
    throw new Error("Screen snipping requires the desktop HexPad app");
  }

  const mainWin = getCurrentWindow();
  let unlisten: (() => void) | null = null;
  let safetyTimer: ReturnType<typeof setTimeout> | null = null;

  try {
    let resolveDone!: () => void;
    const donePromise = new Promise<void>(resolve => {
      resolveDone = resolve;
    });

    unlisten = await listen("hexpad-snip-done", () => {
      resolveDone();
    });

    safetyTimer = setTimeout(() => {
      void invoke("snip_cancel").catch(() => {});
      resolveDone();
    }, 120_000);

    // Opens one transparent live overlay per monitor; nothing is captured yet
    await invoke<SnipMonitorMeta[]>("snip_start", { hint: pluginT("Drag to select region · Esc or right-click to cancel") });

    await donePromise;
    const cropped = await invoke<string | null>("snip_take_result").catch(() => null);
    return cropped;
  } finally {
    if (safetyTimer) clearTimeout(safetyTimer);
    if (unlisten) {
      try { unlisten(); } catch { /* ignore */ }
    }
    // Guarantee main window is always visible & focused even on error
    try { await mainWin.show(); } catch { /* ignore */ }
    try { await mainWin.unminimize(); } catch { /* ignore */ }
    try { await mainWin.setFocus(); } catch { /* ignore */ }
  }
}

