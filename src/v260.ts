/* ============================================================================
 * HexPad v2.6.0 — Cross-Platform RAM-Only Screen Snipping Overlay
 * - Zero disk writes: full monitor capture & region crop live 100% in RAM
 * - Frameless fullscreen WebviewWindow with crosshair, live WxH badge & Esc cancel
 * ============================================================================ */

import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { WebviewWindow } from "@tauri-apps/api/webviewWindow";
import { emit, listen } from "@tauri-apps/api/event";
import { pluginT } from "./plugin-i18n";

export interface ScreenCapturePayload {
  width: number;
  height: number;
  monitor_name: string;
  base64_png: string;
}

/**
 * Main-window entry point: hides HexPad briefly, captures monitor into RAM via
 * the local-ocr helper (xcap), opens the fullscreen selection overlay, and returns
 * the cropped region as a data:image/png;base64,... string (or null if cancelled).
 */
export async function startScreenSnip(): Promise<string | null> {
  const isTauri = typeof (window as any).__TAURI_INTERNALS__ !== "undefined";
  if (!isTauri) {
    throw new Error("Screen snipping requires the desktop HexPad app");
  }

  const mainWin = getCurrentWindow();
  await invoke("snip_set_result", { base64Png: null }).catch(() => {});

  // Hide HexPad so the user can capture whatever is behind it
  let wasHidden = false;
  try {
    await mainWin.hide();
    wasHidden = true;
    await new Promise(r => setTimeout(r, 260));

    const cap = await invoke<ScreenCapturePayload>("plugin_invoke_helper", {
      pluginId: "local-ocr",
      action: "capture_screen",
      payload: {},
    });
    if (!cap || !cap.base64_png) {
      throw new Error("Empty screen capture response");
    }

    await invoke("snip_set_buffer", { base64Png: cap.base64_png });

    // Close any stale overlay window
    const existing = await WebviewWindow.getByLabel("snip-overlay").catch(() => null);
    if (existing) {
      await existing.close().catch(() => {});
      await new Promise(r => setTimeout(r, 80));
    }

    const donePromise = new Promise<void>(resolve => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        unlistenPromise.then(u => u()).catch(() => {});
        clearTimeout(safetyTimer);
        resolve();
      };
      const unlistenPromise = listen("hexpad-snip-done", () => finish());
      const safetyTimer = setTimeout(finish, 120_000);

      const overlay = new WebviewWindow("snip-overlay", {
        url: "index.html#snip-overlay",
        title: "HexPad Screen Snip",
        fullscreen: true,
        decorations: false,
        alwaysOnTop: true,
        skipTaskbar: true,
        resizable: false,
        focus: true,
      });
      overlay.once("tauri://destroyed", () => finish()).catch(() => {});
      overlay.once("tauri://error", () => finish()).catch(() => {});
    });

    await donePromise;
    const cropped = await invoke<string | null>("snip_take_result").catch(() => null);
    return cropped;
  } finally {
    if (wasHidden) {
      try { await mainWin.show(); } catch { /* ignore */ }
      try { await mainWin.unminimize(); } catch { /* ignore */ }
      try { await mainWin.setFocus(); } catch { /* ignore */ }
    }
  }
}

/**
 * Fullscreen #snip-overlay window mode: renders frozen RAM screenshot, lets the
 * user drag a selection rectangle, crops purely in RAM, and returns to main window.
 */
export async function runSnipOverlayMode(): Promise<void> {
  document.documentElement.style.cssText = "margin:0;padding:0;overflow:hidden;background:#000;width:100vw;height:100vh;";
  document.body.style.cssText = "margin:0;padding:0;overflow:hidden;background:#000;width:100vw;height:100vh;cursor:crosshair;user-select:none;";
  document.body.innerHTML = "";

  const canvas = document.createElement("canvas");
  canvas.style.cssText = "position:fixed;inset:0;width:100vw;height:100vh;display:block;cursor:crosshair;";
  document.body.appendChild(canvas);

  const hint = document.createElement("div");
  hint.style.cssText = [
    "position:fixed;top:16px;left:50%;transform:translateX(-50%);z-index:10;",
    "padding:7px 16px;border-radius:999px;background:rgba(18,22,28,0.86);color:#f3f6fa;",
    "font:500 13px/1.3 system-ui,-apple-system,Segoe UI,sans-serif;",
    "border:1px solid rgba(76,194,255,0.55);box-shadow:0 6px 24px rgba(0,0,0,0.45);pointer-events:none;",
  ].join("");
  hint.textContent = pluginT("Drag to select region · Esc or right-click to cancel");
  document.body.appendChild(hint);

  const finishAndClose = async (base64Png: string | null) => {
    try { await invoke("snip_set_result", { base64Png }); } catch { /* ignore */ }
    try { await emit("hexpad-snip-done", { ok: Boolean(base64Png) }); } catch { /* ignore */ }
    try { await getCurrentWindow().close(); } catch { /* ignore */ }
  };

  const b64 = await invoke<string | null>("snip_take_buffer").catch(() => null);
  if (!b64) {
    await finishAndClose(null);
    return;
  }

  const img = new Image();
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error("Failed to decode captured screen"));
    img.src = b64.startsWith("data:") ? b64 : "data:image/png;base64," + b64;
  }).catch(async () => {
    await finishAndClose(null);
  });
  if (!img.naturalWidth || !img.naturalHeight) return;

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

  window.addEventListener("keydown", e => {
    if (e.key === "Escape") {
      e.preventDefault();
      void finishAndClose(null);
    }
  });
  window.addEventListener("contextmenu", e => {
    e.preventDefault();
    void finishAndClose(null);
  });

  canvas.addEventListener("mousedown", e => {
    if (e.button !== 0) {
      void finishAndClose(null);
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
    // Crop directly from full-resolution in-memory Image -> offscreen Canvas -> Base64 PNG (0 disk writes!)
    const scaleX = img.naturalWidth / Math.max(1, window.innerWidth);
    const scaleY = img.naturalHeight / Math.max(1, window.innerHeight);
    const ix = Math.max(0, Math.round(Math.min(sx, cx) * scaleX));
    const iy = Math.max(0, Math.round(Math.min(sy, cy) * scaleY));
    const iw = Math.min(img.naturalWidth - ix, Math.max(4, Math.round(vw * scaleX)));
    const ih = Math.min(img.naturalHeight - iy, Math.max(4, Math.round(vh * scaleY)));

    const off = document.createElement("canvas");
    off.width = iw;
    off.height = ih;
    const octx = off.getContext("2d")!;
    octx.drawImage(img, ix, iy, iw, ih, 0, 0, iw, ih);
    const dataUrl = off.toDataURL("image/png");
    void finishAndClose(dataUrl);
  });
}
