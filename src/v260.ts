/* ============================================================================
 * HexPad v2.6.2 — Cross-Platform Multi-Monitor RAM-Only Screen Snipping
 * - Zero disk writes: all monitor captures & lossless region crop live 100% in RAM
 * - One frameless overlay window per monitor (supports negative coords & mixed DPI)
 * - Raw binary PNG IPC via tauri::ipc::Response (zero giant Base64 JSON transfers)
 * - Safe lifecycle: closing overlays NEVER triggers main app exit
 * ============================================================================ */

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

/**
 * Main-window entry point: hides HexPad briefly, captures ALL monitors into Rust RAM
 * via local-ocr (xcap), opens one frameless overlay per monitor, and returns the
 * lossless Rust-cropped region as a data:image/png;base64,... string (or null if cancelled).
 */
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

    // Captures all monitors into Rust RAM and opens one overlay per monitor
    await invoke<SnipMonitorMeta[]>("snip_start");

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

function parseMonitorIndexFromHash(): number {
  const m = window.location.hash.match(/^#snip-overlay-(d+)$/);
  return m ? Math.max(0, parseInt(m[1], 10)) : 0;
}

/**
 * Per-monitor #snip-overlay-<index> window mode: fetches raw PNG bytes from Rust RAM
 * via binary IPC, renders frozen monitor capture with crosshair, monitor badge & live
 * W x H px dimensions, and sends only the 4 selection coordinates back to Rust for
 * lossless RAM cropping.
 */
export async function runSnipOverlayMode(): Promise<void> {
  const monitorIndex = parseMonitorIndexFromHash();

  document.documentElement.style.cssText = "margin:0;padding:0;overflow:hidden;background:#000;width:100vw;height:100vh;";
  document.body.style.cssText = "margin:0;padding:0;overflow:hidden;background:#000;width:100vw;height:100vh;cursor:crosshair;user-select:none;";
  document.body.innerHTML = "";

  const canvas = document.createElement("canvas");
  canvas.style.cssText = "position:fixed;inset:0;width:100vw;height:100vh;display:block;cursor:crosshair;";
  document.body.appendChild(canvas);

  const hint = document.createElement("div");
  hint.style.cssText = [
    "position:fixed;top:16px;left:50%;transform:translateX(-50%);z-index:10;",
    "display:flex;align-items:center;gap:10px;",
    "padding:7px 16px;border-radius:999px;background:rgba(18,22,28,0.88);color:#f3f6fa;",
    "font:500 13px/1.3 system-ui,-apple-system,Segoe UI,sans-serif;",
    "border:1px solid rgba(76,194,255,0.55);box-shadow:0 6px 24px rgba(0,0,0,0.45);pointer-events:none;",
  ].join("");
  document.body.appendChild(hint);

  let settled = false;
  let objectUrl: string | null = null;
  const cleanupUrl = () => {
    if (objectUrl) {
      try { URL.revokeObjectURL(objectUrl); } catch { /* ignore */ }
      objectUrl = null;
    }
  };

  const cancelSnip = async () => {
    if (settled) return;
    settled = true;
    cleanupUrl();
    try { await invoke("snip_cancel"); } catch { /* ignore */ }
  };

  const commitCrop = async (selX: number, selY: number, selW: number, selH: number) => {
    if (settled) return;
    settled = true;
    cleanupUrl();
    try {
      await invoke("snip_commit_crop", {
        monitorIndex,
        selX,
        selY,
        selW,
        selH,
        viewW: Math.max(1, window.innerWidth),
        viewH: Math.max(1, window.innerHeight),
      });
    } catch {
      try { await invoke("snip_cancel"); } catch { /* ignore */ }
    }
  };

  // Register cancel shortcuts immediately so Esc/right-click works even while image decodes
  window.addEventListener("keydown", e => {
    if (e.key === "Escape") {
      e.preventDefault();
      void cancelSnip();
    }
  });
  window.addEventListener("contextmenu", e => {
    e.preventDefault();
    void cancelSnip();
  });

  const [meta, rawBytes] = await Promise.all([
    invoke<SnipMonitorMeta>("snip_get_monitor_meta", { index: monitorIndex }).catch(() => null),
    invoke<ArrayBuffer>("snip_get_monitor_image", { index: monitorIndex }).catch(() => null),
  ]);

  if (!meta || !rawBytes || rawBytes.byteLength === 0) {
    await cancelSnip();
    return;
  }

  const badge = document.createElement("span");
  badge.style.cssText = "padding:2px 8px;border-radius:999px;background:rgba(76,194,255,0.2);color:#4cc2ff;font-weight:600;font-size:12px;";
  badge.textContent = `#${meta.index + 1} ${meta.name} · ${meta.width}×${meta.height}`;
  const hintText = document.createElement("span");
  hintText.textContent = pluginT("Drag to select region · Esc or right-click to cancel");
  hint.appendChild(badge);
  hint.appendChild(hintText);

  const blob = new Blob([rawBytes], { type: "image/png" });
  objectUrl = URL.createObjectURL(blob);

  const img = new Image();
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error("Failed to decode captured monitor image"));
    img.src = objectUrl!;
  }).catch(async () => {
    await cancelSnip();
  });
  if (!img.naturalWidth || !img.naturalHeight || settled) return;

  const ctx = canvas.getContext("2d")!;
  let dragging = false;
  let sx = 0, sy = 0, cx = 0, cy = 0;

  const syncSize = () => {
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.max(1, Math.round(window.innerWidth * dpr));
    canvas.height = Math.max(1, Math.round(window.innerHeight * dpr));
    draw();
  };

  const draw = () => {
    const cw = canvas.width;
    const ch = canvas.height;
    ctx.clearRect(0, 0, cw, ch);
    ctx.drawImage(img, 0, 0, cw, ch);
    ctx.fillStyle = "rgba(0, 0, 0, 0.46)";
    ctx.fillRect(0, 0, cw, ch);

    if (dragging) {
      const dpr = window.devicePixelRatio || 1;
      const rx = Math.round(Math.min(sx, cx) * dpr);
      const ry = Math.round(Math.min(sy, cy) * dpr);
      const rw = Math.round(Math.abs(cx - sx) * dpr);
      const rh = Math.round(Math.abs(cy - sy) * dpr);
      if (rw > 2 && rh > 2) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(rx, ry, rw, rh);
        ctx.clip();
        ctx.drawImage(img, 0, 0, cw, ch);
        ctx.restore();

        ctx.strokeStyle = "#4cc2ff";
        ctx.lineWidth = Math.max(2, Math.round(2 * dpr));
        ctx.strokeRect(rx + 1, ry + 1, Math.max(1, rw - 2), Math.max(1, rh - 2));

        // Live real-pixel dimension badge
        const scaleX = img.naturalWidth / cw;
        const scaleY = img.naturalHeight / ch;
        const realW = Math.round(rw * scaleX);
        const realH = Math.round(rh * scaleY);
        const label = `${realW} × ${realH} px`;
        ctx.font = `600 ${Math.round(12 * dpr)}px system-ui,Segoe UI,sans-serif`;
        const tw = ctx.measureText(label).width;
        const padX = Math.round(8 * dpr);
        const bh = Math.round(22 * dpr);
        const bx = rx;
        const by = ry > bh + 8 ? ry - bh - 6 : ry + 6;
        ctx.fillStyle = "rgba(18, 22, 28, 0.9)";
        ctx.fillRect(bx, by, tw + padX * 2, bh);
        ctx.fillStyle = "#4cc2ff";
        ctx.fillText(label, bx + padX, by + Math.round(15 * dpr));
      }
    }
  };

  window.addEventListener("resize", syncSize);
  syncSize();

  canvas.addEventListener("mousedown", e => {
    if (e.button !== 0) {
      void cancelSnip();
      return;
    }
    dragging = true;
    sx = cx = e.clientX;
    sy = cy = e.clientY;
    hint.style.opacity = "0.25";
    draw();
  });

  window.addEventListener("mousemove", e => {
    if (!dragging) return;
    cx = e.clientX;
    cy = e.clientY;
    draw();
  });

  window.addEventListener("mouseup", e => {
    if (!dragging) return;
    dragging = false;
    cx = e.clientX;
    cy = e.clientY;
    const vw = Math.abs(cx - sx);
    const vh = Math.abs(cy - sy);
    if (vw < 6 || vh < 6) {
      hint.style.opacity = "1";
      draw();
      return;
    }
    void commitCrop(Math.min(sx, cx), Math.min(sy, cy), vw, vh);
  });
}
