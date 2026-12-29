// HexPad v2.7.1 — transparent per-monitor selection overlay over the live desktop.
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";

interface Meta { index: number; name: string; width: number; height: number; hint?: string }

export function monitorIndexFrom(label: string, hash: string): number {
  const m = label.match(/^snip-overlay-(\d+)$/) ?? hash.match(/^#snip-overlay-(\d+)$/);
  return m ? Number(m[1]) : 0;
}

const win = getCurrentWindow();
const monitorIndex = monitorIndexFrom(win.label, window.location.hash);
const canvas = document.getElementById("c") as HTMLCanvasElement;
const hint = document.getElementById("hint") as HTMLDivElement;
const ctx = canvas.getContext("2d")!;
let meta: Meta | null = null;
let settled = false, dragging = false;
let sx = 0, sy = 0, cx = 0, cy = 0;

const cancel = async () => {
  if (settled) return;
  settled = true;
  try { await invoke("snip_cancel"); } catch { /* ignore */ }
};

const commit = async (selX: number, selY: number, selW: number, selH: number) => {
  if (settled) return;
  settled = true;
  const viewW = Math.max(1, window.innerWidth), viewH = Math.max(1, window.innerHeight);
  document.body.style.visibility = "hidden";
  try {
    await invoke("snip_commit_crop", { monitorIndex, selX, selY, selW, selH, viewW, viewH });
  } catch {
    try { await invoke("snip_cancel"); } catch { /* ignore */ }
  }
};

window.addEventListener("keydown", e => { if (e.key === "Escape") { e.preventDefault(); void cancel(); } }, true);
window.addEventListener("contextmenu", e => { e.preventDefault(); void cancel(); });

function draw() {
  const dpr = window.devicePixelRatio || 1;
  const cw = canvas.width, ch = canvas.height;
  ctx.clearRect(0, 0, cw, ch);
  ctx.fillStyle = "rgba(0,0,0,0.32)";
  ctx.fillRect(0, 0, cw, ch);
  if (!dragging || !meta) return;
  const rx = Math.round(Math.min(sx, cx) * dpr), ry = Math.round(Math.min(sy, cy) * dpr);
  const rw = Math.round(Math.abs(cx - sx) * dpr), rh = Math.round(Math.abs(cy - sy) * dpr);
  if (rw < 2 || rh < 2) return;
  ctx.clearRect(rx, ry, rw, rh);
  // Keep a non-zero alpha so the window keeps receiving pointer input.
  ctx.fillStyle = "rgba(0,0,0,0.01)";
  ctx.fillRect(rx, ry, rw, rh);
  ctx.strokeStyle = "#4cc2ff";
  ctx.lineWidth = Math.max(2, Math.round(2 * dpr));
  ctx.strokeRect(rx + 1, ry + 1, Math.max(1, rw - 2), Math.max(1, rh - 2));
  const label = Math.round(rw * meta.width / cw) + " × " + Math.round(rh * meta.height / ch) + " px";
  ctx.font = "600 " + Math.round(12 * dpr) + "px system-ui,Segoe UI,sans-serif";
  const tw = ctx.measureText(label).width, padX = Math.round(8 * dpr), bh = Math.round(22 * dpr);
  const by = ry > bh + 8 ? ry - bh - 6 : ry + 6;
  ctx.fillStyle = "rgba(18,22,28,0.9)";
  ctx.fillRect(rx, by, tw + padX * 2, bh);
  ctx.fillStyle = "#4cc2ff";
  ctx.fillText(label, rx + padX, by + Math.round(15 * dpr));
}

function resize() {
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.max(1, Math.round(window.innerWidth * dpr));
  canvas.height = Math.max(1, Math.round(window.innerHeight * dpr));
  draw();
}
window.addEventListener("resize", resize);

const clampX = (x: number) => Math.min(window.innerWidth, Math.max(0, x));
const clampY = (y: number) => Math.min(window.innerHeight, Math.max(0, y));

canvas.addEventListener("pointerenter", () => { if (!dragging && !settled && !document.hasFocus()) void win.setFocus().catch(() => {}); });
canvas.addEventListener("pointerdown", e => {
  if (e.button !== 0) { void cancel(); return; }
  canvas.setPointerCapture(e.pointerId);
  dragging = true;
  sx = cx = clampX(e.clientX); sy = cy = clampY(e.clientY);
  hint.style.opacity = "0.2";
  draw();
});
canvas.addEventListener("pointermove", e => {
  if (!dragging) return;
  cx = clampX(e.clientX); cy = clampY(e.clientY);
  draw();
});
canvas.addEventListener("pointerup", e => {
  if (!dragging) return;
  dragging = false;
  cx = clampX(e.clientX); cy = clampY(e.clientY);
  const w = Math.abs(cx - sx), h = Math.abs(cy - sy);
  if (w < 6 || h < 6) { hint.style.opacity = "1"; draw(); return; }
  void commit(Math.min(sx, cx), Math.min(sy, cy), w, h);
});
canvas.addEventListener("pointercancel", () => { dragging = false; hint.style.opacity = "1"; draw(); });

(async () => {
  try {
    meta = await invoke<Meta>("snip_get_monitor_meta", { index: monitorIndex });
  } catch { await cancel(); return; }
  (document.getElementById("badge") as HTMLElement).textContent = "#" + (meta.index + 1) + " " + meta.name + " · " + meta.width + "×" + meta.height;
  (document.getElementById("text") as HTMLElement).textContent = meta.hint || "Drag to select region · Esc or right-click to cancel";
  resize();
  await invoke("snip_overlay_ready", { index: monitorIndex }).catch(() => cancel());
})();
