/* HexPad v1.5.1 — Core UX Overhaul:
   1. Encoding & EOL Statusbar Popups
   2. Editable Side-by-Side Diff Studio (word/char inline highlights, synced scroll, hunk transfer, live editing, apply to tabs)
   3. Modern 2-Column Snippets Manager (search, trigger pills, placeholder chips, live preview)
*/
import { t } from "./i18n";

export interface EncodingOption { id: string; label: string; short: string; }
export interface EolOption { id: "CRLF" | "LF" | "CR"; label: string; }

export const ENCODING_OPTIONS: EncodingOption[] = [
  { id: "utf-8", label: "UTF-8", short: "UTF-8" },
  { id: "utf-8-bom", label: "UTF-8 with BOM", short: "UTF-8 BOM" },
  { id: "utf-16le", label: "UTF-16 LE", short: "UTF-16 LE" },
  { id: "utf-16be", label: "UTF-16 BE", short: "UTF-16 BE" },
  { id: "windows-1252", label: "ANSI (Windows-1252)", short: "ANSI (Windows-1252)" },
];

export const EOL_OPTIONS: EolOption[] = [
  { id: "CRLF", label: "CRLF (Windows)" },
  { id: "LF", label: "LF (Unix)" },
  { id: "CR", label: "CR (Classic Mac)" },
];

export interface V151Snippet {
  name: string;
  content: string;
  description?: string;
  language?: string;
}

export interface V151DiffDoc {
  id: number;
  name: string;
  path: string | null;
  dirty: boolean;
  text: string;
}

const esc = (s: string) =>
  s.replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c] as string));

/* ================= 1. Statusbar Encoding & EOL Popups ================= */

let activeStatusPopup: HTMLDivElement | null = null;

export function closeStatusPopup() {
  activeStatusPopup?.remove();
  activeStatusPopup = null;
}

document.addEventListener("pointerdown", e => {
  if (activeStatusPopup && !activeStatusPopup.contains(e.target as Node) &&
      !(e.target as HTMLElement).closest("#st-enc, #st-eol")) {
    closeStatusPopup();
  }
}, true);

function positionPopupAbove(popup: HTMLDivElement, anchor: HTMLElement) {
  document.body.appendChild(popup);
  const ar = anchor.getBoundingClientRect();
  const pr = popup.getBoundingClientRect();
  const left = Math.max(8, Math.min(ar.right - pr.width, window.innerWidth - pr.width - 8));
  const top = Math.max(8, ar.top - pr.height - 6);
  popup.style.left = `${left}px`;
  popup.style.top = `${top}px`;
}

export function openEncodingPopup(
  anchor: HTMLElement,
  currentEnc: string,
  hasDiskPath: boolean,
  onSaveWithEncoding: (enc: string) => void,
  onReopenWithEncoding: (enc: string) => void,
) {
  if (activeStatusPopup?.dataset.kind === "enc") { closeStatusPopup(); return; }
  closeStatusPopup();
  const pop = document.createElement("div");
  pop.className = "status-popup";
  pop.dataset.kind = "enc";

  const addTitle = (txt: string) => {
    const h = document.createElement("div");
    h.className = "sp-title";
    h.textContent = txt;
    pop.appendChild(h);
  };

  addTitle(t("Save with Encoding"));
  for (const opt of ENCODING_OPTIONS) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "sp-item" + (currentEnc === opt.id ? " active" : "");
    b.dataset.enc = opt.id;
    b.dataset.action = "save";
    b.innerHTML = `<span class="sp-chk">${currentEnc === opt.id ? "✓" : ""}</span><span class="sp-lab">${esc(opt.label)}</span>`;
    b.addEventListener("click", () => { closeStatusPopup(); onSaveWithEncoding(opt.id); });
    pop.appendChild(b);
  }

  const sep = document.createElement("div");
  sep.className = "sp-sep";
  pop.appendChild(sep);

  addTitle(t("Reopen with Encoding"));
  for (const opt of ENCODING_OPTIONS) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "sp-item" + (!hasDiskPath ? " disabled" : "");
    b.disabled = !hasDiskPath;
    b.dataset.enc = opt.id;
    b.dataset.action = "reopen";
    b.innerHTML = `<span class="sp-chk">↺</span><span class="sp-lab">${esc(opt.label)}</span>`;
    b.addEventListener("click", () => { if (!hasDiskPath) return; closeStatusPopup(); onReopenWithEncoding(opt.id); });
    pop.appendChild(b);
  }

  positionPopupAbove(pop, anchor);
  activeStatusPopup = pop;
}

export function openEolPopup(
  anchor: HTMLElement,
  currentEol: string,
  onSelectEol: (eol: "CRLF" | "LF" | "CR") => void,
) {
  if (activeStatusPopup?.dataset.kind === "eol") { closeStatusPopup(); return; }
  closeStatusPopup();
  const pop = document.createElement("div");
  pop.className = "status-popup";
  pop.dataset.kind = "eol";

  const h = document.createElement("div");
  h.className = "sp-title";
  h.textContent = t("Line Endings (EOL)");
  pop.appendChild(h);

  for (const opt of EOL_OPTIONS) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "sp-item" + (currentEol === opt.id ? " active" : "");
    b.dataset.eol = opt.id;
    b.innerHTML = `<span class="sp-chk">${currentEol === opt.id ? "✓" : ""}</span><span class="sp-lab">${esc(opt.label)}</span>`;
    b.addEventListener("click", () => { closeStatusPopup(); onSelectEol(opt.id); });
    pop.appendChild(b);
  }

  positionPopupAbove(pop, anchor);
  activeStatusPopup = pop;
}

/* ================= 2. Editable Side-by-Side Diff Studio ================= */

type LineOp = { op: "eq" | "del" | "ins"; a: number; b: number };

function computeLineDiff(a: string[], b: string[]): LineOp[] {
  const n = a.length, m = b.length;
  // Trim common prefix & suffix for fast diffs
  let p = 0;
  while (p < n && p < m && a[p] === b[p]) p++;
  let s = 0;
  while (s < n - p && s < m - p && a[n - 1 - s] === b[m - 1 - s]) s++;

  const aMid = a.slice(p, n - s);
  const bMid = b.slice(p, m - s);
  const out: LineOp[] = [];
  for (let i = 0; i < p; i++) out.push({ op: "eq", a: i, b: i });

  const na = aMid.length, nb = bMid.length;
  if (na * nb <= 400_000) {
    const dp = new Int32Array((na + 1) * (nb + 1));
    const stride = nb + 1;
    for (let i = na - 1; i >= 0; i--) {
      for (let j = nb - 1; j >= 0; j--) {
        dp[i * stride + j] = aMid[i] === bMid[j]
          ? dp[(i + 1) * stride + (j + 1)] + 1
          : Math.max(dp[(i + 1) * stride + j], dp[i * stride + (j + 1)]);
      }
    }
    let i = 0, j = 0;
    while (i < na && j < nb) {
      if (aMid[i] === bMid[j]) { out.push({ op: "eq", a: p + i, b: p + j }); i++; j++; }
      else if (dp[(i + 1) * stride + j] >= dp[i * stride + (j + 1)]) { out.push({ op: "del", a: p + i, b: -1 }); i++; }
      else { out.push({ op: "ins", a: -1, b: p + j }); j++; }
    }
    while (i < na) { out.push({ op: "del", a: p + i, b: -1 }); i++; }
    while (j < nb) { out.push({ op: "ins", a: -1, b: p + j }); j++; }
  } else {
    for (let i = 0; i < na; i++) out.push({ op: "del", a: p + i, b: -1 });
    for (let j = 0; j < nb; j++) out.push({ op: "ins", a: -1, b: p + j });
  }

  for (let i = 0; i < s; i++) out.push({ op: "eq", a: n - s + i, b: m - s + i });
  return out;
}

function inlineDiffHtml(a: string, b: string): { leftHtml: string; rightHtml: string } {
  if (a === b) return { leftHtml: esc(a), rightHtml: esc(b) };
  // Tokenize by words + punctuation for crisp inline highlighting
  const tok = (s: string) => s.match(/[\p{L}\p{N}_]+|\s+|./gu) ?? [];
  const ta = tok(a), tb = tok(b);
  if (ta.length * tb.length > 25_000) {
    return {
      leftHtml: a ? `<mark class="dw-del">${esc(a)}</mark>` : "",
      rightHtml: b ? `<mark class="dw-ins">${esc(b)}</mark>` : "",
    };
  }
  const na = ta.length, nb = tb.length;
  const dp = new Int32Array((na + 1) * (nb + 1));
  const stride = nb + 1;
  for (let i = na - 1; i >= 0; i--) {
    for (let j = nb - 1; j >= 0; j--) {
      dp[i * stride + j] = ta[i] === tb[j]
        ? dp[(i + 1) * stride + (j + 1)] + 1
        : Math.max(dp[(i + 1) * stride + j], dp[i * stride + (j + 1)]);
    }
  }
  let lOut = "", rOut = "";
  let i = 0, j = 0;
  while (i < na && j < nb) {
    if (ta[i] === tb[j]) {
      const e = esc(ta[i]);
      lOut += e; rOut += e; i++; j++;
    } else if (dp[(i + 1) * stride + j] >= dp[i * stride + (j + 1)]) {
      lOut += `<mark class="dw-del">${esc(ta[i])}</mark>`; i++;
    } else {
      rOut += `<mark class="dw-ins">${esc(tb[j])}</mark>`; j++;
    }
  }
  while (i < na) { lOut += `<mark class="dw-del">${esc(ta[i++])}</mark>`; }
  while (j < nb) { rOut += `<mark class="dw-ins">${esc(tb[j++])}</mark>`; }
  return { leftHtml: lOut, rightHtml: rOut };
}

interface DiffHunk {
  id: number;
  aStart: number; aCount: number;
  bStart: number; bCount: number;
  rows: { kind: "eq" | "del" | "ins" | "chg"; aIdx: number; bIdx: number; }[];
}

function buildHunks(aLines: string[], bLines: string[]): { hunks: DiffHunk[]; added: number; removed: number; changed: number } {
  const ops = computeLineDiff(aLines, bLines);
  const hunks: DiffHunk[] = [];
  let added = 0, removed = 0, changed = 0;
  let i = 0, hid = 0;
  while (i < ops.length) {
    if (ops[i].op === "eq") {
      hunks.push({ id: -1, aStart: ops[i].a, aCount: 1, bStart: ops[i].b, bCount: 1, rows: [{ kind: "eq", aIdx: ops[i].a, bIdx: ops[i].b }] });
      i++;
      continue;
    }
    const dels: number[] = [];
    const inss: number[] = [];
    while (i < ops.length && ops[i].op !== "eq") {
      if (ops[i].op === "del") dels.push(ops[i].a);
      else inss.push(ops[i].b);
      i++;
    }
    const aStart = dels.length ? dels[0] : (hunks.length ? hunks[hunks.length - 1].aStart + hunks[hunks.length - 1].aCount : 0);
    const bStart = inss.length ? inss[0] : (hunks.length ? hunks[hunks.length - 1].bStart + hunks[hunks.length - 1].bCount : 0);
    const rows: DiffHunk["rows"] = [];
    const pairs = Math.min(dels.length, inss.length);
    for (let k = 0; k < pairs; k++) { rows.push({ kind: "chg", aIdx: dels[k], bIdx: inss[k] }); changed++; }
    for (let k = pairs; k < dels.length; k++) { rows.push({ kind: "del", aIdx: dels[k], bIdx: -1 }); removed++; }
    for (let k = pairs; k < inss.length; k++) { rows.push({ kind: "ins", aIdx: -1, bIdx: inss[k] }); added++; }
    hunks.push({ id: hid++, aStart, aCount: dels.length, bStart, bCount: inss.length, rows });
  }
  return { hunks, added, removed, changed };
}

export function openDiffStudio(
  allDocs: V151DiffDoc[],
  initialLeftId: number,
  onApply: (docId: number, newText: string) => void,
  initialRightId?: number,
) {
  const modal = document.getElementById("diff-modal") as HTMLDivElement;
  const host = modal.querySelector(".diff-modal") as HTMLDivElement;
  if (allDocs.length < 2) return;

  let leftDoc = allDocs.find(d => d.id === initialLeftId) ?? allDocs[0];
  let rightDoc = (initialRightId != null ? allDocs.find(d => d.id === initialRightId && d.id !== leftDoc.id) : undefined)
    ?? allDocs.find(d => d.id !== leftDoc.id)
    ?? allDocs[1];
  let leftLines = leftDoc.text.split("\n");
  let rightLines = rightDoc.text.split("\n");
  let leftDirty = false;
  let rightDirty = false;
  let syncScroll = true;
  let currentHunkIdx = 0;
  let changeHunks: DiffHunk[] = [];

  host.innerHTML = `
    <div class="ds-head">
      <h2 id="diff-title">${esc(t("Compare"))}</h2>
      <div class="ds-stats" id="ds-stats"></div>
      <div class="ds-nav">
        <button type="button" id="ds-prev" class="ds-btn" title="${esc(t("Previous difference"))}">↑ ${esc(t("Prev"))}</button>
        <button type="button" id="ds-next" class="ds-btn" title="${esc(t("Next difference"))}">↓ ${esc(t("Next"))}</button>
        <label class="ds-sync"><input type="checkbox" id="ds-sync" checked /> ${esc(t("Sync scroll"))}</label>
      </div>
    </div>
    <div class="ds-selectors">
      <div class="ds-sel-side">
        <span class="ds-badge ds-badge-l">L</span>
        <select id="diff-sel-left"></select>
        <span id="ds-dirty-l" class="ds-dirty hidden">● ${esc(t("edited"))}</span>
      </div>
      <div class="ds-sel-mid">⇄</div>
      <div class="ds-sel-side">
        <span class="ds-badge ds-badge-r">R</span>
        <select id="diff-sel-right"></select>
        <span id="ds-dirty-r" class="ds-dirty hidden">● ${esc(t("edited"))}</span>
      </div>
    </div>
    <div class="ds-panes">
      <div class="ds-col" id="ds-col-left"></div>
      <div class="ds-col" id="ds-col-right"></div>
    </div>
    <div class="modal-actions ds-foot">
      <span class="ds-hint">${esc(t("Click any line to edit directly, or use → / ← to copy changes between sides."))}</span>
      <div class="ds-foot-btns">
        <button type="button" id="ds-apply-left" disabled>${esc(t("Apply Left"))}</button>
        <button type="button" id="ds-apply-right" disabled>${esc(t("Apply Right"))}</button>
        <button type="button" id="ds-apply-both" class="primary" disabled>${esc(t("Apply Both"))}</button>
        <button type="button" id="diff-ok">${esc(t("Close"))}</button>
      </div>
    </div>
  `;

  const selLeft = host.querySelector("#diff-sel-left") as HTMLSelectElement;
  const selRight = host.querySelector("#diff-sel-right") as HTMLSelectElement;
  const colLeft = host.querySelector("#ds-col-left") as HTMLDivElement;
  const colRight = host.querySelector("#ds-col-right") as HTMLDivElement;
  const statsEl = host.querySelector("#ds-stats") as HTMLDivElement;
  const dirtyLEl = host.querySelector("#ds-dirty-l") as HTMLSpanElement;
  const dirtyREl = host.querySelector("#ds-dirty-r") as HTMLSpanElement;
  const btnApplyL = host.querySelector("#ds-apply-left") as HTMLButtonElement;
  const btnApplyR = host.querySelector("#ds-apply-right") as HTMLButtonElement;
  const btnApplyB = host.querySelector("#ds-apply-both") as HTMLButtonElement;

  const populateSelect = (sel: HTMLSelectElement, selectedId: number) => {
    sel.innerHTML = "";
    for (const d of allDocs) {
      const o = document.createElement("option");
      o.value = String(d.id);
      o.textContent = (d.dirty ? "● " : "") + d.name;
      o.selected = d.id === selectedId;
      sel.appendChild(o);
    }
  };
  populateSelect(selLeft, leftDoc.id);
  populateSelect(selRight, rightDoc.id);

  const updateDirtyUI = () => {
    dirtyLEl.classList.toggle("hidden", !leftDirty);
    dirtyREl.classList.toggle("hidden", !rightDirty);
    btnApplyL.disabled = !leftDirty;
    btnApplyR.disabled = !rightDirty;
    btnApplyB.disabled = !(leftDirty || rightDirty);
  };

  let syncing = false;
  colLeft.addEventListener("scroll", () => {
    if (!syncScroll || syncing) return;
    syncing = true;
    colRight.scrollTop = colLeft.scrollTop;
    syncing = false;
  });
  colRight.addEventListener("scroll", () => {
    if (!syncScroll || syncing) return;
    syncing = true;
    colLeft.scrollTop = colRight.scrollTop;
    syncing = false;
  });

  const render = () => {
    const prevScroll = colLeft.scrollTop;
    const { hunks, added, removed, changed } = buildHunks(leftLines, rightLines);
    changeHunks = hunks.filter(h => h.id >= 0);
    statsEl.innerHTML =
      `<span class="ds-stat-add">+${added}</span>` +
      `<span class="ds-stat-del">-${removed}</span>` +
      `<span class="ds-stat-chg">~${changed}</span>` +
      `<span class="ds-stat-hunks">${changeHunks.length} ${esc(t("diffs"))}</span>`;

    const lParts: string[] = [];
    const rParts: string[] = [];

    for (const hunk of hunks) {
      const isDiff = hunk.id >= 0;
      const hunkAttr = isDiff ? ` data-hunk="${hunk.id}"` : "";
      hunk.rows.forEach((row, rIdx) => {
        const isFirst = isDiff && rIdx === 0;
        const clsL = row.kind === "del" ? "del" : row.kind === "chg" ? "chg" : row.kind === "ins" ? "pad" : "eq";
        const clsR = row.kind === "ins" ? "ins" : row.kind === "chg" ? "chg" : row.kind === "del" ? "pad" : "eq";

        let lHtml = "";
        let rHtml = "";
        if (row.kind === "chg") {
          const idiff = inlineDiffHtml(leftLines[row.aIdx] ?? "", rightLines[row.bIdx] ?? "");
          lHtml = idiff.leftHtml;
          rHtml = idiff.rightHtml;
        } else if (row.kind === "eq") {
          lHtml = esc(leftLines[row.aIdx] ?? "");
          rHtml = esc(rightLines[row.bIdx] ?? "");
        } else if (row.kind === "del") {
          lHtml = esc(leftLines[row.aIdx] ?? "");
        } else if (row.kind === "ins") {
          rHtml = esc(rightLines[row.bIdx] ?? "");
        }

        const btnL2R = isFirst ? `<button type="button" class="ds-xfer" data-dir="l2r" data-hunk="${hunk.id}" title="${esc(t("Copy to Right"))}">→</button>` : "";
        const btnR2L = isFirst ? `<button type="button" class="ds-xfer" data-dir="r2l" data-hunk="${hunk.id}" title="${esc(t("Copy to Left"))}">←</button>` : "";

        lParts.push(
          `<div class="ds-row ${clsL}"${hunkAttr}>` +
          `<span class="ds-ln">${row.aIdx >= 0 ? row.aIdx + 1 : ""}</span>` +
          (row.aIdx >= 0
            ? `<div class="ds-code" contenteditable="true" spellcheck="false" data-side="left" data-line="${row.aIdx}">${lHtml}</div>`
            : `<div class="ds-code ds-empty"></div>`) +
          `<span class="ds-act">${btnL2R}</span></div>`
        );
        rParts.push(
          `<div class="ds-row ${clsR}"${hunkAttr}>` +
          `<span class="ds-act">${btnR2L}</span>` +
          `<span class="ds-ln">${row.bIdx >= 0 ? row.bIdx + 1 : ""}</span>` +
          (row.bIdx >= 0
            ? `<div class="ds-code" contenteditable="true" spellcheck="false" data-side="right" data-line="${row.bIdx}">${rHtml}</div>`
            : `<div class="ds-code ds-empty"></div>`) +
          `</div>`
        );
      });
    }

    colLeft.innerHTML = lParts.join("");
    colRight.innerHTML = rParts.join("");
    colLeft.scrollTop = prevScroll;
    if (syncScroll) colRight.scrollTop = prevScroll;
    updateDirtyUI();
  };

  const applyHunkTransfer = (dir: "l2r" | "r2l", hunkId: number) => {
    const h = changeHunks.find(x => x.id === hunkId);
    if (!h) return;
    if (dir === "l2r") {
      const src = leftLines.slice(h.aStart, h.aStart + h.aCount);
      rightLines.splice(h.bStart, h.bCount, ...src);
      rightDirty = true;
    } else {
      const src = rightLines.slice(h.bStart, h.bStart + h.bCount);
      leftLines.splice(h.aStart, h.aCount, ...src);
      leftDirty = true;
    }
    render();
  };

  const wireColEvents = (col: HTMLDivElement) => {
    col.addEventListener("click", e => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>(".ds-xfer");
      if (!btn) return;
      const dir = btn.dataset.dir as "l2r" | "r2l";
      const hid = parseInt(btn.dataset.hunk ?? "-1", 10);
      if (hid >= 0) applyHunkTransfer(dir, hid);
    });
    col.addEventListener("input", e => {
      const cell = (e.target as HTMLElement).closest<HTMLElement>(".ds-code[data-line]");
      if (!cell) return;
      const side = cell.dataset.side;
      const idx = parseInt(cell.dataset.line ?? "-1", 10);
      if (idx < 0) return;
      const text = (cell.textContent ?? "").replace(/\r?\n/g, "");
      if (side === "left") { leftLines[idx] = text; leftDirty = true; }
      else { rightLines[idx] = text; rightDirty = true; }
      updateDirtyUI();
    });
    col.addEventListener("keydown", e => {
      if (e.key === "Enter") {
        e.preventDefault();
        (e.target as HTMLElement).blur();
      }
    });
    col.addEventListener("focusout", e => {
      const cell = (e.target as HTMLElement).closest<HTMLElement>(".ds-code[data-line]");
      if (!cell) return;
      render();
    });
  };
  wireColEvents(colLeft);
  wireColEvents(colRight);

  const jumpHunk = (delta: number) => {
    if (!changeHunks.length) return;
    currentHunkIdx = (currentHunkIdx + delta + changeHunks.length) % changeHunks.length;
    const hid = changeHunks[currentHunkIdx].id;
    host.querySelectorAll(".ds-row.cur-hunk").forEach(el => el.classList.remove("cur-hunk"));
    const targets = host.querySelectorAll(`.ds-row[data-hunk="${hid}"]`);
    targets.forEach(el => el.classList.add("cur-hunk"));
    const firstL = colLeft.querySelector(`.ds-row[data-hunk="${hid}"]`) as HTMLElement | null;
    if (firstL) firstL.scrollIntoView({ block: "center" });
  };

  selLeft.addEventListener("change", () => {
    const d = allDocs.find(x => x.id === parseInt(selLeft.value, 10));
    if (!d) return;
    leftDoc = d;
    leftLines = d.text.split("\n");
    leftDirty = false;
    currentHunkIdx = 0;
    render();
  });
  selRight.addEventListener("change", () => {
    const d = allDocs.find(x => x.id === parseInt(selRight.value, 10));
    if (!d) return;
    rightDoc = d;
    rightLines = d.text.split("\n");
    rightDirty = false;
    currentHunkIdx = 0;
    render();
  });
  (host.querySelector("#ds-prev") as HTMLButtonElement).addEventListener("click", () => jumpHunk(-1));
  (host.querySelector("#ds-next") as HTMLButtonElement).addEventListener("click", () => jumpHunk(1));
  (host.querySelector("#ds-sync") as HTMLInputElement).addEventListener("change", e => {
    syncScroll = (e.target as HTMLInputElement).checked;
  });

  btnApplyL.addEventListener("click", () => {
    if (!leftDirty) return;
    onApply(leftDoc.id, leftLines.join("\n"));
    leftDoc.text = leftLines.join("\n");
    leftDoc.dirty = true;
    leftDirty = false;
    updateDirtyUI();
  });
  btnApplyR.addEventListener("click", () => {
    if (!rightDirty) return;
    onApply(rightDoc.id, rightLines.join("\n"));
    rightDoc.text = rightLines.join("\n");
    rightDoc.dirty = true;
    rightDirty = false;
    updateDirtyUI();
  });
  btnApplyB.addEventListener("click", () => {
    if (leftDirty) {
      onApply(leftDoc.id, leftLines.join("\n"));
      leftDoc.text = leftLines.join("\n");
      leftDoc.dirty = true;
      leftDirty = false;
    }
    if (rightDirty) {
      onApply(rightDoc.id, rightLines.join("\n"));
      rightDoc.text = rightLines.join("\n");
      rightDoc.dirty = true;
      rightDirty = false;
    }
    updateDirtyUI();
  });
  (host.querySelector("#diff-ok") as HTMLButtonElement).addEventListener("click", () => {
    modal.classList.add("hidden");
  });

  render();
  modal.classList.remove("hidden");
}

/* ================= 3. Modern 2-Column Snippets Manager ================= */

export const SNIPPET_LANGS = [
  { id: "all", label: "All languages" },
  { id: "javascript", label: "JavaScript / TS" },
  { id: "markdown", label: "Markdown" },
  { id: "json", label: "JSON" },
  { id: "html", label: "HTML / CSS" },
  { id: "python", label: "Python" },
  { id: "rust", label: "Rust" },
  { id: "text", label: "Plain Text" },
];

export function renderSnippetPreviewText(body: string): string {
  const S = String.fromCharCode(1);
  return body
    .replace(/\$\$/g, S)
    .replace(/\$\{\d+:([^}]*)\}/g, "$1")
    .replace(/\$\{\d+\|([^,|}]*)[^}]*\|\}/g, "$1")
    .replace(/\$0/g, "▏")
    .replace(/\$\d+/g, "")
    .replace(new RegExp(S, "g"), "$");
}

export function initSnippetsManager(opts: {
  getSnippets: () => V151Snippet[];
  setSnippets: (next: V151Snippet[]) => void;
  onInsert: (content: string) => void;
  onClose: () => void;
}) {
  const modal = document.getElementById("snippets-modal") as HTMLDivElement;
  const searchEl = document.getElementById("snip-search") as HTMLInputElement;
  const listEl = document.getElementById("snip-items") as HTMLDivElement;
  const newBtn = document.getElementById("snip-new") as HTMLButtonElement;
  const nameEl = document.getElementById("snip-name") as HTMLInputElement;
  const descEl = document.getElementById("snip-desc") as HTMLInputElement;
  const langEl = document.getElementById("snip-lang") as HTMLSelectElement;
  const bodyEl = document.getElementById("snip-content") as HTMLTextAreaElement;
  const previewEl = document.getElementById("snip-preview") as HTMLPreElement;
  const saveBtn = document.getElementById("snip-save") as HTMLButtonElement;
  const insertBtn = document.getElementById("snip-insert") as HTMLButtonElement;
  const dupBtn = document.getElementById("snip-dup") as HTMLButtonElement;
  const delBtn = document.getElementById("snip-delete") as HTMLButtonElement;
  const closeBtn = document.getElementById("snip-close") as HTMLButtonElement;

  let selectedName: string | null = null;

  const updatePreview = () => {
    const val = bodyEl.value;
    previewEl.textContent = val ? renderSnippetPreviewText(val) : t("(preview appears here)");
  };

  const loadIntoForm = (s: V151Snippet | null) => {
    selectedName = s?.name ?? null;
    nameEl.value = s?.name ?? "";
    descEl.value = s?.description ?? "";
    langEl.value = s?.language ?? "all";
    bodyEl.value = s?.content ?? "";
    updatePreview();
    renderList();
  };

  const renderList = () => {
    const q = searchEl.value.trim().toLowerCase();
    const all = opts.getSnippets();
    const filtered = all.filter(s =>
      !q ||
      s.name.toLowerCase().includes(q) ||
      (s.description ?? "").toLowerCase().includes(q) ||
      (s.language ?? "all").toLowerCase().includes(q) ||
      s.content.toLowerCase().includes(q)
    );
    listEl.innerHTML = "";
    if (!filtered.length) {
      listEl.innerHTML = `<div class="snip-empty">${esc(all.length ? t("No matching snippets") : t("No snippets yet — click + New Snippet"))}</div>`;
      return;
    }
    for (const s of filtered) {
      const row = document.createElement("button");
      row.type = "button";
      row.className = "snip-row" + (s.name === selectedName ? " active" : "");
      row.dataset.name = s.name;
      const langLabel = SNIPPET_LANGS.find(l => l.id === (s.language ?? "all"))?.label ?? (s.language ?? "All");
      row.innerHTML =
        `<span class="snip-pill">${esc(s.name)}</span>` +
        `<span class="snip-meta"><span class="snip-title">${esc(s.description || s.content.split("\n")[0].slice(0, 36))}</span>` +
        `<span class="snip-lang-badge">${esc(langLabel)}</span></span>`;
      row.addEventListener("click", () => loadIntoForm(s));
      listEl.appendChild(row);
    }
  };

  modal.querySelectorAll<HTMLButtonElement>(".snip-chip").forEach(chip => {
    chip.addEventListener("click", () => {
      const tok = chip.dataset.token ?? "";
      if (!tok) return;
      const start = bodyEl.selectionStart ?? bodyEl.value.length;
      const end = bodyEl.selectionEnd ?? bodyEl.value.length;
      bodyEl.value = bodyEl.value.slice(0, start) + tok + bodyEl.value.slice(end);
      bodyEl.focus();
      bodyEl.selectionStart = bodyEl.selectionEnd = start + tok.length;
      updatePreview();
    });
  });

  searchEl.addEventListener("input", renderList);
  bodyEl.addEventListener("input", updatePreview);

  newBtn.addEventListener("click", () => {
    loadIntoForm(null);
    nameEl.focus();
  });

  saveBtn.addEventListener("click", () => {
    const name = nameEl.value.trim();
    if (!name) { nameEl.focus(); return; }
    const next: V151Snippet = {
      name,
      description: descEl.value.trim(),
      language: langEl.value || "all",
      content: bodyEl.value,
    };
    const arr = [...opts.getSnippets()];
    const existingIdx = arr.findIndex(s => s.name === (selectedName ?? name));
    const clashIdx = arr.findIndex(s => s.name === name);
    if (clashIdx >= 0 && clashIdx !== existingIdx) arr[clashIdx] = next;
    else if (existingIdx >= 0) arr[existingIdx] = next;
    else arr.push(next);
    opts.setSnippets(arr);
    selectedName = name;
    renderList();
  });

  dupBtn.addEventListener("click", () => {
    const base = nameEl.value.trim();
    if (!base) return;
    const arr = [...opts.getSnippets()];
    let copyName = base + "_copy";
    let n = 2;
    while (arr.some(s => s.name === copyName)) copyName = `${base}_copy${n++}`;
    const next: V151Snippet = {
      name: copyName,
      description: descEl.value.trim(),
      language: langEl.value || "all",
      content: bodyEl.value,
    };
    arr.push(next);
    opts.setSnippets(arr);
    loadIntoForm(next);
  });

  delBtn.addEventListener("click", () => {
    const target = selectedName ?? nameEl.value.trim();
    if (!target) return;
    const arr = opts.getSnippets().filter(s => s.name !== target);
    opts.setSnippets(arr);
    loadIntoForm(arr[0] ?? null);
  });

  insertBtn.addEventListener("click", () => {
    const content = bodyEl.value;
    if (!content) return;
    opts.onInsert(content);
    opts.onClose();
  });

  closeBtn.addEventListener("click", opts.onClose);

  return {
    open() {
      searchEl.value = "";
      const all = opts.getSnippets();
      const pick = all.find(s => s.name === selectedName) ?? all[0] ?? null;
      loadIntoForm(pick);
      modal.classList.remove("hidden");
    },
  };
}
