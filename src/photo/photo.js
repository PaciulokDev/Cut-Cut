// Obszar roboczy „Zdjęcia” – kontroler: stan, historia, widok, narzędzia, panele, eksport.

import * as G from "./geometry.js";
import { FILTERS, getFilter } from "./filters.js";
import { Renderer } from "./renderer.js";
import { healStroke, pasteRegion } from "./heal.js";
import * as IO from "./io.js";
import * as Ink from "./ink.js";

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const app = window.CutCut;

/* ============================== Definicje ============================== */

const ADJUSTMENTS = [
  { key: "bright", label: "Jasność", min: -100, max: 100, def: 0 },
  { key: "contrast", label: "Kontrast", min: -100, max: 100, def: 0 },
  { key: "gamma", label: "Gamma", min: 20, max: 300, def: 100, fmt: (v) => (v / 100).toFixed(2) },
  { key: "sat", label: "Nasycenie", min: -100, max: 100, def: 0 },
  { key: "sharp", label: "Ostrość", min: 0, max: 100, def: 0 },
];

const RATIOS = [
  { id: "free", label: "Dowolne" },
  { id: "orig", label: "Oryginalne" },
  ...["1:1", "4:3", "3:4", "3:2", "2:3", "16:9", "9:16", "4:5", "5:4", "21:9"].map((id) => {
    const [a, b] = id.split(":").map(Number);
    return { id, label: id, r: a / b };
  }),
];

const SOCIAL = [
  { id: "ig-square", group: "Instagram", label: "Post kwadratowy", w: 1080, h: 1080 },
  { id: "ig-portrait", group: "Instagram", label: "Post pionowy", w: 1080, h: 1350 },
  { id: "story", group: "Instagram", label: "Relacja / Reels", w: 1080, h: 1920 },
  { id: "fb-post", group: "Facebook", label: "Post", w: 1200, h: 630 },
  { id: "x-post", group: "X", label: "Post", w: 1600, h: 900 },
  { id: "yt-thumb", group: "YouTube", label: "Miniatura", w: 1280, h: 720 },
];

const defaultParams = () => ({
  rot: 0, flipH: false, flipV: false, angle: 0,
  crop: null, ratio: null, ratioId: "free", outSize: null,
  adj: { bright: 0, contrast: 0, gamma: 100, sat: 0, sharp: 0 },
  filter: "none", filterStrength: 100,
  marks: [],             // rysunki i tekst (ink.js), we współrzędnych oryginału
});

const brushFromSlider = (v) => Math.round(2 * Math.pow(250, v / 100));
const sliderFromBrush = (b) => Math.round((Math.log(b / 2) / Math.log(250)) * 100);

/* ============================== Stan ============================== */

const S = {
  img: null,             // { w, h, data: Uint8ClampedArray RGBA }
  file: null,            // { path, name }
  p: defaultParams(),    // parametry niedestrukcyjne
  tool: "move",
  view: { scale: 1, x: 0, y: 0 },
  fitted: true,
  vw: 0, vh: 0,
  brush: 60,             // średnica pędzla w pikselach obrazu
  history: [],
  future: [],
  compare: false,
  space: false,
  busy: false,
  drag: null,
  stroke: null,
  pointer: null,
  textEdit: null,        // { idx, mark, before } – edytowany tekst
  sel: -1,               // zaznaczony obiekt (indeks w p.marks)
  hover: -1,             // obiekt pod kursorem
};

/* ============================== Elementy ============================== */

const el = {
  root: $(".ws-photo"),
  viewport: $("#ph-viewport"),
  gl: $("#ph-gl"),
  ink: $("#ph-ink"),
  overlay: $("#ph-overlay"),
  textEdit: $("#ph-text-edit"),
  empty: $("#ph-empty"),
  drop: $("#ph-drop"),
  busy: $("#ph-busy"),
  busyText: $("#ph-busy-text"),
  info: $("#ph-info"),
  zoom: $("#ph-zoom-val"),
  undo: $("#ph-undo"),
  redo: $("#ph-redo"),
  brush: $("#ph-brush"),
  brushVal: $("#ph-brush-val"),
  dlg: $("#ph-export-dlg"),
  cropActions: $("#ph-crop-actions"),
};
const octx = el.overlay.getContext("2d");
const inkCtx = el.ink.getContext("2d");

let renderer = null;
try {
  renderer = new Renderer(el.gl);
} catch (err) {
  console.error(err);
}

/* ============================== Geometria ============================== */

const dims = () => {
  const [ow, oh] = G.orientedSize(S.img.w, S.img.h, S.p.rot);
  return { ow, oh };
};
const fullRect = () => {
  const { ow, oh } = dims();
  return { x: 0, y: 0, w: ow, h: oh };
};
const cropRect = () => S.p.crop ?? fullRect();
const viewM = () => [S.view.scale, 0, 0, S.view.scale, S.view.x, S.view.y]; // straight → screen
const baseToS = () => G.baseToStraight(S.img.w, S.img.h, S.p);
const screenToS = (x, y) => G.apply(G.inv(viewM()), x, y);
const sToScreen = (x, y) => G.apply(viewM(), x, y);

function looks(filterId = S.p.filter, strength = S.p.filterStrength / 100) {
  const a = S.p.adj, f = getFilter(filterId);
  return {
    bright: a.bright / 100,
    contrast: a.contrast / 100,
    gamma: a.gamma / 100,
    sat: a.sat / 100,
    sharp: (a.sharp / 100) * 2.5,
    fm: f.m, fo: f.o, fstr: strength, vig: f.vignette * strength,
  };
}

/* ============================== Renderowanie ============================== */

let rafPending = false;
function requestRender() {
  if (rafPending) return;
  rafPending = true;
  requestAnimationFrame(render);
}

function render() {
  rafPending = false;
  if (!renderer) return;
  if (!S.img) {
    renderer.draw(null);
    drawInk();
    drawOverlay();
    return;
  }
  const dpr = devicePixelRatio;
  const fragToScreen = [1 / dpr, 0, 0, -1 / dpr, 0, el.gl.height / dpr];
  const fragToS = G.mul(G.inv(viewM()), fragToScreen);
  const fragToBase = G.mul(G.inv(baseToS()), fragToS);
  renderer.draw({
    fragToBase, fragToS, crop: cropRect(), clip: S.tool !== "crop",
    bypass: S.compare, checker: true, premul: true, dpr, ...looks(),
  });
  drawInk();
  drawOverlay();
  el.zoom.textContent = `${Math.round(S.view.scale * 100)}%`;
}

/** Renderuje fragment przestrzeni straight do pikseli w × h (eksport, miniatury) – razem z rysunkami. */
function renderRegion(rect, w, h, look = looks()) {
  const fragToS = [rect.w / w, 0, 0, rect.h / h, rect.x, rect.y];
  const fragToBase = G.mul(G.inv(baseToS()), fragToS);
  const px = renderer.read(w, h, { fragToBase, fragToS, crop: rect, clip: true, bypass: false, ...look });
  const sToPx = [w / rect.w, 0, 0, h / rect.h, (-rect.x * w) / rect.w, (-rect.y * h) / rect.h];
  return Ink.compositeMarks(px, w, h, S.p.marks, G.mul(sToPx, baseToS()));
}

/** Warstwa rysunków nad zdjęciem (osobne płótno 2D). */
function drawInk() {
  const c = inkCtx, dpr = devicePixelRatio;
  c.setTransform(1, 0, 0, 1, 0, 0);
  c.clearRect(0, 0, el.ink.width, el.ink.height);
  placeTextEditor();
  if (!S.img || S.compare) return;
  const marks = S.p.marks, te = S.textEdit;
  if (!marks.length && !te) return;
  c.save();
  if (S.tool !== "crop") {
    const r = cropRect();
    const [x0, y0] = sToScreen(r.x, r.y);
    const [x1, y1] = sToScreen(r.x + r.w, r.y + r.h);
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.beginPath();
    c.rect(x0, y0, x1 - x0, y1 - y0);
    c.clip();
  }
  c.setTransform(...G.mul([dpr, 0, 0, dpr, 0, 0], G.mul(viewM(), baseToS())));
  Ink.drawMarks(c, marks, te?.idx != null ? marks[te.idx] : null);
  if (te) Ink.drawMarks(c, [te.mark]);
  c.restore();
}

/* ============================== Widok ============================== */

function resize() {
  const dpr = devicePixelRatio;
  S.vw = el.viewport.clientWidth;
  S.vh = el.viewport.clientHeight;
  for (const c of [el.gl, el.ink, el.overlay]) {
    c.width = Math.max(1, Math.round(S.vw * dpr));
    c.height = Math.max(1, Math.round(S.vh * dpr));
  }
  if (S.img && S.fitted) fit();
  requestRender();
}
new ResizeObserver(resize).observe(el.viewport);

function fit() {
  if (!S.img || !S.vw) return;
  const crop = S.tool === "crop";
  const r = crop ? fullRect() : cropRect();
  const pad = crop ? 40 : 24;
  const below = crop ? 56 : 0; // miejsce na przyciski „Anuluj / Zastosuj” pod kadrem
  const scale = Math.min((S.vw - 2 * pad) / r.w, (S.vh - 2 * pad - below) / r.h, 1);
  S.view = {
    scale,
    x: S.vw / 2 - (r.x + r.w / 2) * scale,
    y: (S.vh - below) / 2 - (r.y + r.h / 2) * scale,
  };
  S.fitted = true;
  requestRender();
}

function zoomAt(factor, sx = S.vw / 2, sy = S.vh / 2) {
  if (!S.img) return;
  const scale = clamp(S.view.scale * factor, 0.02, 32);
  const k = scale / S.view.scale;
  S.view = { scale, x: sx - (sx - S.view.x) * k, y: sy - (sy - S.view.y) * k };
  S.fitted = false;
  requestRender();
}

/* ============================== Historia ============================== */

const snapshot = () => structuredClone(S.p);

function commit(before) {
  if (JSON.stringify(before) === JSON.stringify(S.p)) return;
  pushHistory({ type: "params", before, after: snapshot() });
}

function pushHistory(entry) {
  S.history.push(entry);
  if (S.history.length > 100) S.history.shift();
  S.future.length = 0;
  updateChrome();
}

function applyEntry(entry, which) {
  if (entry.type === "params") {
    const geometryChanged = ["rot", "flipH", "flipV", "angle", "crop"].some(
      (k) => JSON.stringify(entry[which][k]) !== JSON.stringify(S.p[k]),
    );
    S.p = structuredClone(entry[which]);
    if (geometryChanged) fit();
  } else if (entry.type === "cutout") {
    applyCutoutState(entry, which);
  } else {
    pasteRegion(S.img, entry.x, entry.y, entry.w, entry.h, entry[which]);
    renderer.updateRegion(S.img, entry.x, entry.y, entry.w, entry.h);
  }
  syncControls();
  scheduleThumbs();
  requestRender();
}

function undo() {
  finishTextEdit();
  commitSel();
  S.sel = -1;
  const e = S.history.pop();
  if (!e) return;
  S.future.push(e);
  applyEntry(e, "before");
  updateChrome();
}

function redo() {
  finishTextEdit();
  commitSel();
  S.sel = -1;
  const e = S.future.pop();
  if (!e) return;
  S.history.push(e);
  applyEntry(e, "after");
  updateChrome();
}

/* ============================== Narzędzia ============================== */

const isInkTool = (t) => t === "draw" || t === "text";

function setTool(tool) {
  if (S.stroke) S.stroke = null;
  finishTextEdit();
  commitSel();
  S.hover = -1;
  if (tool !== S.tool) S.sel = -1;
  const prev = S.tool;
  if (tool === "crop" && prev !== "crop") S.cropStart = snapshot();
  S.tool = tool;
  el.cropActions.hidden = tool !== "crop" || !S.img;
  for (const b of $$(".tool", el.root)) b.classList.toggle("active", b.dataset.tool === tool);
  for (const o of $$(".tb-opts", el.root)) o.hidden = o.dataset.for !== tool;
  if (tool === "crop") showTab("crop");
  else if (isInkTool(tool)) showTab("draw");
  else if ((prev === "crop" && activeTab === "crop") || (isInkTool(prev) && activeTab === "draw")) showTab("adjust");
  if ((prev === "crop") !== (tool === "crop")) fit();
  syncControls();
  updateCursor();
  requestRender();
}

function setBrush(size) {
  S.brush = clamp(Math.round(size), 2, 500);
  el.brush.value = sliderFromBrush(S.brush);
  el.brushVal.textContent = `${S.brush} px`;
  paintFill(el.brush, 0);
  drawOverlay();
}

/* ---------- Kadrowanie ---------- */

const GEOMETRY_KEYS = ["rot", "flipH", "flipV", "angle", "crop", "ratio", "ratioId", "outSize"];

function applyCrop() {
  if (S.tool === "crop") setTool("move");
}

/** Przywraca kadr i obrót sprzed wejścia w kadrowanie (jako jeden krok historii). */
function cancelCrop() {
  if (S.tool !== "crop") return;
  if (S.cropStart && S.img) {
    const b = snapshot();
    for (const k of GEOMETRY_KEYS) S.p[k] = structuredClone(S.cropStart[k]);
    commit(b);
    syncControls();
    scheduleThumbs();
  }
  setTool("move");
}

/** Przyciski pod kadrem – podążają za ramką, ale nie wychodzą poza obszar roboczy. */
function placeCropActions(x0, x1, y1) {
  const a = el.cropActions;
  if (a.hidden) return;
  const w = a.offsetWidth || 200, h = a.offsetHeight || 36;
  const left = clamp((x0 + x1) / 2 - w / 2, 8, S.vw - w - 8);
  const top = clamp(y1 + 12, 8, S.vh - h - 8);
  a.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`;
}

const HANDLE_CURSORS = {
  nw: "nwse-resize", se: "nwse-resize", ne: "nesw-resize", sw: "nesw-resize",
  n: "ns-resize", s: "ns-resize", e: "ew-resize", w: "ew-resize", move: "move",
};

function hitCrop(px, py) {
  const r = cropRect();
  const [x0, y0] = sToScreen(r.x, r.y);
  const [x1, y1] = sToScreen(r.x + r.w, r.y + r.h);
  const C = 14, E = 8;
  const nearL = Math.abs(px - x0) < C, nearR = Math.abs(px - x1) < C;
  const nearT = Math.abs(py - y0) < C, nearB = Math.abs(py - y1) < C;
  if (nearL && nearT) return "nw";
  if (nearR && nearT) return "ne";
  if (nearL && nearB) return "sw";
  if (nearR && nearB) return "se";
  const inX = px > x0 && px < x1, inY = py > y0 && py < y1;
  if (inY && Math.abs(px - x0) < E) return "w";
  if (inY && Math.abs(px - x1) < E) return "e";
  if (inX && Math.abs(py - y0) < E) return "n";
  if (inX && Math.abs(py - y1) < E) return "s";
  if (inX && inY) return "move";
  return null;
}

function dragCrop(handle, r0, start, pt) {
  const { ow, oh } = dims();
  const MIN = 8;
  const a = S.p.ratio;
  if (handle === "move") {
    return {
      ...r0,
      x: clamp(r0.x + pt[0] - start[0], 0, ow - r0.w),
      y: clamp(r0.y + pt[1] - start[1], 0, oh - r0.h),
    };
  }
  let x0 = r0.x, y0 = r0.y, x1 = r0.x + r0.w, y1 = r0.y + r0.h;
  const [px, py] = pt;
  const W = handle.includes("w"), E = handle.includes("e");
  const N = handle.includes("n"), Sx = handle.includes("s");

  if (!a) {
    if (W) x0 = clamp(px, 0, x1 - MIN);
    if (E) x1 = clamp(px, x0 + MIN, ow);
    if (N) y0 = clamp(py, 0, y1 - MIN);
    if (Sx) y1 = clamp(py, y0 + MIN, oh);
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  }

  if ((W || E) && (N || Sx)) {
    // Narożnik z zachowaniem proporcji.
    const ax = W ? x1 : x0, ay = N ? y1 : y0;
    const dx = W ? -1 : 1, dy = N ? -1 : 1;
    let w = Math.max(MIN, (px - ax) * dx), h = Math.max(MIN, (py - ay) * dy);
    if (w / h > a) h = w / a; else w = h * a;
    const maxW = dx > 0 ? ow - ax : ax, maxH = dy > 0 ? oh - ay : ay;
    if (w > maxW) { w = maxW; h = w / a; }
    if (h > maxH) { h = maxH; w = h * a; }
    return { x: dx > 0 ? ax : ax - w, y: dy > 0 ? ay : ay - h, w, h };
  }
  if (W || E) {
    const ax = W ? x1 : x0, cy = (y0 + y1) / 2;
    let w = Math.max(MIN, W ? ax - px : px - ax);
    w = Math.min(w, W ? ax : ow - ax, 2 * Math.min(cy, oh - cy) * a);
    const h = w / a;
    return { x: W ? ax - w : ax, y: cy - h / 2, w, h };
  }
  const ay = N ? y1 : y0, cx = (x0 + x1) / 2;
  let h = Math.max(MIN, N ? ay - py : py - ay);
  h = Math.min(h, N ? ay : oh - ay, (2 * Math.min(cx, ow - cx)) / a);
  const w = h * a;
  return { x: cx - w / 2, y: N ? ay - h : ay, w, h };
}

function setRatio(id) {
  if (!S.img) return;
  const before = snapshot();
  const { ow, oh } = dims();
  S.p.ratioId = id;
  S.p.outSize = null;
  if (id === "free") {
    S.p.ratio = null;
  } else {
    S.p.ratio = id === "orig" ? ow / oh : RATIOS.find((r) => r.id === id).r;
    S.p.crop = G.inscribedRect(ow, oh, S.p.angle, S.p.ratio);
  }
  commit(before);
  afterGeometry();
}

function setSocial(preset) {
  if (!S.img) return;
  const before = snapshot();
  const { ow, oh } = dims();
  S.p.ratioId = preset.id;
  S.p.ratio = preset.w / preset.h;
  S.p.outSize = { w: preset.w, h: preset.h };
  S.p.crop = G.inscribedRect(ow, oh, S.p.angle, S.p.ratio);
  commit(before);
  afterGeometry();
}

function rotate90(dir) {
  if (!S.img) return;
  const before = snapshot();
  const { ow, oh } = dims();
  // Przy odbiciu lustrzanym kierunek obrotu oryginału jest odwrócony.
  const eff = S.p.flipH !== S.p.flipV ? -dir : dir;
  S.p.rot = (S.p.rot + eff + 4) % 4;
  const c = S.p.crop;
  if (c) {
    S.p.crop = dir > 0
      ? { x: oh - (c.y + c.h), y: c.x, w: c.h, h: c.w }
      : { x: c.y, y: ow - (c.x + c.w), w: c.h, h: c.w };
  }
  if (S.p.ratio) S.p.ratio = 1 / S.p.ratio;
  if (S.p.outSize) S.p.outSize = { w: S.p.outSize.h, h: S.p.outSize.w };
  if (/^\d+:\d+$/.test(S.p.ratioId)) {
    const swapped = S.p.ratioId.split(":").reverse().join(":");
    S.p.ratioId = RATIOS.some((r) => r.id === swapped) ? swapped : "custom";
  }
  commit(before);
  afterGeometry();
}

function flip(horizontal) {
  if (!S.img) return;
  const before = snapshot();
  const { ow, oh } = dims();
  if (horizontal) S.p.flipH = !S.p.flipH; else S.p.flipV = !S.p.flipV;
  S.p.angle = -S.p.angle;
  const c = S.p.crop;
  if (c) S.p.crop = horizontal ? { ...c, x: ow - (c.x + c.w) } : { ...c, y: oh - (c.y + c.h) };
  commit(before);
  afterGeometry();
}

function setAngle(deg) {
  const { ow, oh } = dims();
  const r = cropRect();
  S.p.angle = deg;
  S.p.crop = G.inscribedRect(ow, oh, deg, S.p.ratio ?? r.w / r.h);
}

function resetGeometry() {
  if (!S.img) return;
  const before = snapshot();
  Object.assign(S.p, { rot: 0, flipH: false, flipV: false, angle: 0, crop: null, ratio: null, ratioId: "free", outSize: null });
  commit(before);
  afterGeometry();
}

function afterGeometry() {
  fit();
  syncControls();
  scheduleThumbs();
}

/* ---------- Korektor punktowy ---------- */

function screenToBase(x, y) {
  const [sx, sy] = screenToS(x, y);
  return G.apply(G.inv(baseToS()), sx, sy);
}

function addDab(x, y) {
  const [bx, by] = screenToBase(x, y);
  const r = S.brush / 2;
  const last = S.stroke.dabs.at(-1);
  if (last && Math.hypot(last.x - bx, last.y - by) < r * 0.25) return;
  S.stroke.dabs.push({ x: bx, y: by, r });
}

async function finishHeal() {
  const dabs = S.stroke.dabs;
  setBusy("Korygowanie…");
  await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
  try {
    const result = healStroke(S.img, dabs);
    if (result) {
      renderer.updateRegion(S.img, result.x, result.y, result.w, result.h);
      pushHistory({ type: "pixels", ...result });
      scheduleThumbs();
    }
  } catch (err) {
    console.error(err);
    app.toast(`Błąd korekty: ${err.message ?? err}`, "error");
  } finally {
    S.stroke = null;
    setBusy(false);
    requestRender();
  }
}

/* ============================== Rysowanie i tekst ============================== */

const INK_KINDS = [
  { id: "pen", label: "Pisak", icon: "i-pen", min: 1, max: 40, def: 6, c: "#ff3b30",
    hint: "Rysuj, przytrzymując lewy przycisk myszy." },
  { id: "marker", label: "Zakreślacz", icon: "i-marker", min: 6, max: 120, def: 28, c: "#ffd60a",
    hint: "Półprzezroczysty – do podkreślania i wyróżniania." },
  { id: "line", label: "Linia", icon: "i-line", min: 1, max: 40, def: 5, c: "#ff3b30",
    hint: "Przeciągnij od początku do końca. Shift – kąt co 45°." },
  { id: "arrow", label: "Strzałka", icon: "i-arrow", min: 1, max: 40, def: 6, c: "#ff3b30",
    hint: "Przeciągnij w stronę, którą ma wskazywać grot. Shift – kąt co 45°." },
  { id: "rect", label: "Prostokąt", icon: "i-rect", min: 1, max: 40, def: 5, c: "#ff3b30",
    hint: "Przeciągnij po przekątnej. Shift – kwadrat." },
  { id: "ellipse", label: "Elipsa", icon: "i-ellipse", min: 1, max: 40, def: 5, c: "#ff3b30",
    hint: "Przeciągnij po przekątnej. Shift – koło." },
  { id: "text", label: "Tekst", icon: "i-text", min: 10, max: 160, def: 40, c: "#ffffff",
    hint: "Kliknij zdjęcie i pisz. Enter – gotowe, Shift+Enter – nowa linia. Przeciągnij tekst, aby go przesunąć; kliknij, aby poprawić." },
  { id: "eraser", label: "Gumka", icon: "i-eraser", min: 8, max: 120, def: 30,
    hint: "Usuwa w całości pociągnięcia, kształty i teksty, których dotknie." },
];
const SWATCHES = ["#ffffff", "#111111", "#ff3b30", "#ff9500", "#ffd60a", "#34c759", "#0a84ff", "#bf5af2"];
const kindDef = (id) => INK_KINDS.find((k) => k.id === id);
const r2 = (v) => Math.round(v * 100) / 100;

const ink = (() => {
  const st = { kind: "pen", styles: {}, };
  for (const k of INK_KINDS) st.styles[k.id] = { c: k.c ?? null, s: k.def };
  Object.assign(st.styles.text, { bold: true, bg: false });
  try {
    const saved = JSON.parse(localStorage.getItem("cutcut.ink") || "{}");
    if (kindDef(saved.kind) && saved.kind !== "text") st.kind = saved.kind;
    for (const [id, v] of Object.entries(saved.styles ?? {})) {
      const k = kindDef(id);
      if (!k || typeof v !== "object") continue;
      const t = st.styles[id];
      if (/^#[0-9a-f]{6}$/i.test(v.c ?? "") && k.c) t.c = v.c;
      if (Number.isFinite(v.s)) t.s = clamp(Math.round(v.s), k.min, k.max);
      if (id === "text") { t.bold = !!v.bold; t.bg = !!v.bg; }
    }
  } catch { /* uszkodzone ustawienia – domyślne */ }
  return st;
})();
const saveInk = () => localStorage.setItem("cutcut.ink", JSON.stringify({ kind: ink.kind, styles: ink.styles }));
const inkKind = () => (S.tool === "text" ? "text" : ink.kind);
const inkStyle = () => ink.styles[inkKind()];

/* Obiekty (linie, strzałki, kształty, tekst) można zaznaczać, przesuwać i skalować w dowolnym momencie. */
const OBJ_TYPES = new Set(["line", "arrow", "rect", "ellipse", "text"]);
const freehand = () => S.tool === "draw" && ["pen", "marker", "eraser"].includes(ink.kind);
const selMark = () => {
  const m = S.sel >= 0 ? S.p.marks?.[S.sel] : null;
  return m && OBJ_TYPES.has(m.t) ? m : null;
};
/** Element, którego dotyczą ustawienia panelu: edytowany tekst, zaznaczony obiekt albo nowy element. */
const panelMark = () => S.textEdit?.mark ?? selMark();
const panelKind = () => panelMark()?.t ?? inkKind();
const panelColor = () => panelMark()?.c ?? inkStyle().c;
function panelSize() {
  const m = panelMark();
  if (!m) return inkStyle().s;
  const k = kindDef(m.t);
  return clamp(Math.round((m.t === "text" ? m.size : m.w) * S.view.scale), k.min, k.max);
}

function setSel(i) {
  if (S.sel === i) return;
  S.sel = i;
  syncControls();
  drawOverlay();
}

/** Zmiana zaznaczonego obiektu jako jeden krok historii (`live` – suwak w trakcie przeciągania). */
let selBefore = null;
function editSel(fn, live = false) {
  const m = selMark();
  if (!m || S.textEdit) return false;
  selBefore ??= snapshot();
  fn(m);
  if (!live) commitSel();
  requestRender();
  drawOverlay();
  return true;
}
function commitSel() {
  if (!selBefore) return;
  commit(selBefore);
  selBefore = null;
  syncControls();
  scheduleThumbs();
}

function deleteSel() {
  if (!selMark()) return;
  const b = snapshot();
  S.p.marks.splice(S.sel, 1);
  S.sel = -1;
  commit(b);
  afterMarks();
}

function setInkKind(id) {
  if (id === "text") return setTool("text");
  ink.kind = id;
  saveInk();
  S.sel = -1;
  if (S.tool !== "draw") setTool("draw");
  else { syncControls(); updateCursor(); drawOverlay(); }
}

function setInkColor(c) {
  const kind = panelKind();
  if (ink.styles[kind]?.c !== undefined && kind !== "eraser") ink.styles[kind].c = c;
  if (S.textEdit) S.textEdit.mark.c = c;
  else editSel((m) => (m.c = c));
  saveInk();
  syncControls();
  requestRender();
  refocusText();
}

function setInkSize(v, live = false) {
  const kind = panelKind(), k = kindDef(kind);
  const s = clamp(Math.round(v), k.min, k.max);
  ink.styles[kind].s = s;
  const base = r2(s / S.view.scale);
  if (S.textEdit) S.textEdit.mark.size = base;
  else editSel((m) => (m.t === "text" ? (m.size = base) : (m.w = base)), live);
  saveInk();
  syncControls();
  requestRender();
}

function setTextOption(key, on) {
  ink.styles.text[key] = on;
  if (S.textEdit) S.textEdit.mark[key] = on;
  else if (selMark()?.t === "text") editSel((m) => (m[key] = on));
  saveInk();
  syncControls();
  requestRender();
  refocusText();
}

function clearMarks() {
  finishTextEdit();
  if (!S.img || !S.p.marks.length) return;
  const b = snapshot();
  S.p.marks = [];
  S.sel = -1;
  commit(b);
  afterMarks();
}

function afterMarks() {
  syncControls();
  scheduleThumbs();
  requestRender();
}

/** Lokalny układ „prosto względem ekranu” zaczepiony w punkcie base (bx, by). */
function localFrame(bx, by) {
  const m = G.inv(baseToS());
  return [m[0], m[1], m[2], m[3], r2(bx), r2(by)];
}

/** Punkt końcowy w przestrzeni straight z przyciąganiem do 45° (Shift). */
function snapEnd(s0, s1, shift) {
  if (!shift) return s1;
  const dx = s1[0] - s0[0], dy = s1[1] - s0[1];
  const a = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
  const len = Math.hypot(dx, dy);
  return [s0[0] + Math.cos(a) * len, s0[1] + Math.sin(a) * len];
}

function startInk(pt) {
  const kind = ink.kind, st = ink.styles[kind];
  const before = snapshot();
  if (kind === "eraser") {
    S.drag = { kind: "erase", before };
    eraseAt(pt);
    return;
  }
  const [bx, by] = screenToBase(...pt).map(r2);
  const w = r2(st.s / S.view.scale);
  let mark;
  if (kind === "pen" || kind === "marker") mark = { t: kind, c: st.c, w, pts: [bx, by] };
  else if (kind === "line" || kind === "arrow") mark = { t: kind, c: st.c, w, a: [bx, by], b: [bx, by] };
  else mark = { t: kind, c: st.c, w, m: localFrame(bx, by), sw: 0, sh: 0 };
  S.p.marks.push(mark);
  S.drag = { kind: "ink", mark, before, s0: screenToS(...pt) };
}

function moveInk(d, e) {
  const m = d.mark;
  if (m.t === "pen" || m.t === "marker") {
    const minStep = 1.2 / S.view.scale;
    for (const ev of coalesced(e)) {
      const [bx, by] = screenToBase(...localPt(ev));
      const n = m.pts.length;
      if (Math.hypot(bx - m.pts[n - 2], by - m.pts[n - 1]) >= minStep) m.pts.push(r2(bx), r2(by));
    }
    return;
  }
  const s1 = snapEnd(d.s0, screenToS(...localPt(e)), e.shiftKey);
  if (m.t === "line" || m.t === "arrow") {
    m.b = G.apply(G.inv(baseToS()), ...s1).map(r2);
  } else {
    let sw = s1[0] - d.s0[0], sh = s1[1] - d.s0[1];
    if (e.shiftKey) {
      const k = Math.max(Math.abs(sw), Math.abs(sh));
      sw = Math.sign(sw || 1) * k;
      sh = Math.sign(sh || 1) * k;
    }
    m.sw = r2(sw);
    m.sh = r2(sh);
  }
}

function endInk(d) {
  const m = d.mark, tiny = 2 / S.view.scale;
  const degenerate =
    ((m.t === "line" || m.t === "arrow") && Math.hypot(m.b[0] - m.a[0], m.b[1] - m.a[1]) < tiny) ||
    ((m.t === "rect" || m.t === "ellipse") && (Math.abs(m.sw) < tiny || Math.abs(m.sh) < tiny));
  if (degenerate) S.p.marks = S.p.marks.filter((x) => x !== m);
  else if (OBJ_TYPES.has(m.t)) S.sel = S.p.marks.indexOf(m);
  commit(d.before);
  afterMarks();
}

function eraseAt(pt) {
  const [bx, by] = screenToBase(...pt);
  const tol = ink.styles.eraser.s / 2 / S.view.scale;
  const kept = S.p.marks.filter((m) => !Ink.hitMark(m, bx, by, tol));
  if (kept.length !== S.p.marks.length) {
    S.p.marks = kept;
    requestRender();
  }
}

/* ---------- Tekst ---------- */

/** Najwyżej położony obiekt pod kursorem (indeks albo -1). */
function objectAt(pt) {
  if (!S.img) return -1;
  const [bx, by] = screenToBase(...pt);
  const tol = 5 / S.view.scale;
  const marks = S.p.marks;
  for (let i = marks.length - 1; i >= 0; i--) {
    if (OBJ_TYPES.has(marks[i].t) && Ink.hitMark(marks[i], bx, by, tol)) return i;
  }
  return -1;
}

/** Lokalny prostokąt obiektu (kształt lub tekst). */
function objBox(m) {
  if (m.t === "text") {
    const b = Ink.textBox(m);
    return { x0: b.x, y0: b.y, x1: b.x + Math.max(b.w, m.size * 0.6), y1: b.y + b.h };
  }
  return { x0: Math.min(0, m.sw), y0: Math.min(0, m.sh), x1: Math.max(0, m.sw), y1: Math.max(0, m.sh) };
}

/** Uchwyty zaznaczonego obiektu w pikselach ekranu: [{ id, x, y }]. */
function objHandles(m) {
  const toScr = G.mul(viewM(), baseToS());
  if (m.t === "line" || m.t === "arrow") {
    return [["a", m.a], ["b", m.b]].map(([id, p]) => {
      const [x, y] = G.apply(toScr, ...p);
      return { id, x, y };
    });
  }
  const M = G.mul(toScr, m.m);
  const b = objBox(m), mx = (b.x0 + b.x1) / 2, my = (b.y0 + b.y1) / 2;
  const pts = { nw: [b.x0, b.y0], ne: [b.x1, b.y0], se: [b.x1, b.y1], sw: [b.x0, b.y1] };
  if (m.t !== "text") Object.assign(pts, { n: [mx, b.y0], e: [b.x1, my], s: [mx, b.y1], w: [b.x0, my] });
  return Object.entries(pts).map(([id, [x, y]]) => {
    const [sx, sy] = G.apply(M, x, y);
    return { id, x: sx, y: sy };
  });
}

const ROTATABLE = new Set(["rect", "ellipse", "text"]);
const normDeg = (a) => ((((a + 180) % 360) + 360) % 360) - 180;

/** Środek obiektu w przestrzeni straight. */
function objCenterS(m) {
  const b = objBox(m);
  return G.apply(G.mul(baseToS(), m.m), (b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2);
}

/** Kąt obiektu względem ekranu (stopnie). */
const objAngle = (m) => {
  const ms = G.mul(baseToS(), m.m);
  return (Math.atan2(ms[1], ms[0]) * 180) / Math.PI;
};

/** Obraca m0 o `deg` wokół jego środka; wynik zapisuje w m.m. */
function rotateMark(m, m0, deg) {
  const B = baseToS();
  const [cx, cy] = objCenterS(m0);
  const R = G.mul(G.translate(cx, cy), G.mul(G.rotate((deg * Math.PI) / 180), G.translate(-cx, -cy)));
  const n = G.mul(G.inv(B), G.mul(R, G.mul(B, m0.m)));
  m.m = n.map((v, i) => (i < 4 ? Math.round(v * 1e6) / 1e6 : r2(v)));
}

/** Uchwyt obrotu: nad środkiem górnej krawędzi (w kierunku „góry” obiektu). */
function rotHandle(m) {
  if (!ROTATABLE.has(m.t)) return null;
  const M = G.mul(G.mul(viewM(), baseToS()), m.m);
  const b = objBox(m), mx = (b.x0 + b.x1) / 2;
  const [tx, ty] = G.apply(M, mx, b.y0);
  const [bx, by] = G.apply(M, mx, b.y1);
  const len = Math.hypot(tx - bx, ty - by) || 1;
  const ux = (tx - bx) / len, uy = (ty - by) / len;
  return { id: "rot", x: tx + ux * 26, y: ty + uy * 26, fx: tx, fy: ty };
}

function handleAt(m, pt) {
  const r = rotHandle(m);
  if (r && Math.hypot(r.x - pt[0], r.y - pt[1]) <= 9) return r;
  for (const h of objHandles(m)) if (Math.hypot(h.x - pt[0], h.y - pt[1]) <= 8) return h;
  return null;
}

const ROT_CURSOR = (() => {
  const arc = "M18.5 12a6.5 6.5 0 1 1-1.9-4.6", head = "M17.5 3.5v4.5H13";
  const path = (d, c, w) => `<path d='${d}' fill='none' stroke='${c}' stroke-width='${w}' stroke-linecap='round' stroke-linejoin='round'/>`;
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='24' height='24' viewBox='0 0 24 24'>${path(arc, "#000", 4)}${path(head, "#000", 4)}${path(arc, "#fff", 2)}${path(head, "#fff", 2)}</svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}") 12 12, grab`;
})();

function setSelAngle(deg, live = false) {
  editSel((m) => rotateMark(m, structuredClone(m), deg - objAngle(m)), live);
  syncControls();
}

/** Kursor zmiany rozmiaru zgodny z kierunkiem uchwytu na ekranie. */
function handleCursor(m, h) {
  if (m.t === "line" || m.t === "arrow") return "move";
  const hs = objHandles(m);
  const cx = hs.reduce((a, p) => a + p.x, 0) / hs.length, cy = hs.reduce((a, p) => a + p.y, 0) / hs.length;
  const a = ((Math.atan2(h.y - cy, h.x - cx) * 180) / Math.PI + 180) % 180;
  return a < 22.5 || a >= 157.5 ? "ew-resize" : a < 67.5 ? "nwse-resize" : a < 112.5 ? "ns-resize" : "nesw-resize";
}

function inkPointerDown(pt, shift) {
  if (S.textEdit) {
    // Kliknięcie obok edytowanego tekstu kończy edycję.
    finishTextEdit();
    return;
  }
  if (!freehand()) {
    const sel = selMark();
    const h = sel && handleAt(sel, pt);
    if (h?.id === "rot") {
      const c = objCenterS(sel), [sx, sy] = screenToS(...pt);
      S.drag = { kind: "rotate", idx: S.sel, before: snapshot(), m0: structuredClone(sel), c, a0: Math.atan2(sy - c[1], sx - c[0]), base: objAngle(sel) };
      return;
    }
    if (h) {
      S.drag = { kind: "resize", idx: S.sel, handle: h.id, before: snapshot(), m0: structuredClone(sel), s0: screenToS(...pt) };
      return;
    }
    const i = objectAt(pt);
    if (i >= 0) {
      const wasSel = S.sel === i;
      setSel(i);
      S.drag = { kind: "objmove", idx: i, before: snapshot(), m0: structuredClone(S.p.marks[i]), start: screenToBase(...pt), startPt: pt, moved: false, wasSel };
      return;
    }
  }
  setSel(-1);
  if (S.tool === "text") newText(pt);
  else startInk(pt, shift);
}

function newText(pt) {
  const st = ink.styles.text;
  const size = r2(st.s / S.view.scale);
  // Kursor tekstu w miejscu kliknięcia: środek pierwszej linii.
  const [sx, sy] = screenToS(...pt);
  const [bx, by] = G.apply(G.inv(baseToS()), sx, sy - (size * Ink.LINE_H) / 2);
  startTextEdit(null, { t: "text", c: st.c, m: localFrame(bx, by), size, bold: st.bold, bg: st.bg, text: "" });
}

function moveObject(d, pt) {
  if (!d.moved && Math.hypot(pt[0] - d.startPt[0], pt[1] - d.startPt[1]) > 3) d.moved = true;
  if (!d.moved) return;
  const [bx, by] = screenToBase(...pt);
  const dx = bx - d.start[0], dy = by - d.start[1];
  const m = S.p.marks[d.idx], m0 = d.m0;
  if (m.a) {
    m.a = [r2(m0.a[0] + dx), r2(m0.a[1] + dy)];
    m.b = [r2(m0.b[0] + dx), r2(m0.b[1] + dy)];
  } else {
    m.m[4] = r2(m0.m[4] + dx);
    m.m[5] = r2(m0.m[5] + dy);
  }
  requestRender();
}

function resizeObject(d, pt, shift) {
  const m = S.p.marks[d.idx], m0 = d.m0, h = d.handle;
  const toBase = G.inv(baseToS());
  if (m.t === "line" || m.t === "arrow") {
    const other = h === "a" ? m0.b : m0.a;
    const s1 = snapEnd(G.apply(baseToS(), ...other), screenToS(...pt), shift);
    m[h] = G.apply(toBase, ...s1).map(r2);
    requestRender();
    return;
  }
  const [lx, ly] = G.apply(G.inv(m0.m), ...screenToBase(...pt));
  const b = objBox(m0);
  if (m.t === "text") {
    // Skalowanie tekstu względem przeciwległego narożnika.
    const ax = h.includes("w") ? b.x1 : b.x0, ay = h.includes("n") ? b.y1 : b.y0;
    const cx = h.includes("w") ? b.x0 : b.x1, cy = h.includes("n") ? b.y0 : b.y1;
    const vx = cx - ax, vy = cy - ay;
    let k = ((lx - ax) * vx + (ly - ay) * vy) / (vx * vx + vy * vy);
    k = Math.max(k, 4 / (m0.size * S.view.scale));
    m.size = r2(m0.size * k);
    const [ox, oy] = G.apply(m0.m, ax - k * ax, ay - k * ay);
    m.m = [m0.m[0], m0.m[1], m0.m[2], m0.m[3], r2(ox), r2(oy)];
  } else {
    let { x0, y0, x1, y1 } = b;
    if (h.includes("w")) x0 = lx;
    if (h.includes("e")) x1 = lx;
    if (h.includes("n")) y0 = ly;
    if (h.includes("s")) y1 = ly;
    if (shift && h.length === 2) {
      // Narożnik z Shift – zachowanie proporcji.
      const r = (b.x1 - b.x0) / (b.y1 - b.y0 || 1);
      const w = x1 - x0, hh = y1 - y0;
      if (Math.abs(w) / r > Math.abs(hh)) {
        const nh = (Math.sign(hh) || 1) * Math.abs(w) / r;
        if (h.includes("n")) y0 = y1 - nh; else y1 = y0 + nh;
      } else {
        const nw = (Math.sign(w) || 1) * Math.abs(hh) * r;
        if (h.includes("w")) x0 = x1 - nw; else x1 = x0 + nw;
      }
    }
    const nx0 = Math.min(x0, x1), ny0 = Math.min(y0, y1);
    const [ox, oy] = G.apply(m0.m, nx0, ny0);
    m.m = [m0.m[0], m0.m[1], m0.m[2], m0.m[3], r2(ox), r2(oy)];
    m.sw = r2(Math.abs(x1 - x0));
    m.sh = r2(Math.abs(y1 - y0));
  }
  requestRender();
}

function startTextEdit(idx, mark) {
  S.textEdit = { idx, mark: structuredClone(mark), before: snapshot() };
  S.sel = -1;
  const ta = el.textEdit;
  ta.value = mark.text;
  ta.hidden = false;
  placeTextEditor();
  ta.focus({ preventScroll: true });
  ta.setSelectionRange(ta.value.length, ta.value.length);
  syncControls();
  requestRender();
}

function finishTextEdit() {
  const te = S.textEdit;
  if (!te) return;
  S.textEdit = null;
  el.textEdit.hidden = true;
  el.textEdit.blur();
  const m = te.mark;
  m.text = m.text.replace(/\s+$/, "");
  const marks = S.p.marks;
  if (te.idx != null) {
    if (m.text.trim()) { marks[te.idx] = m; S.sel = te.idx; }
    else marks.splice(te.idx, 1);
  } else if (m.text.trim()) {
    marks.push(m);
    S.sel = marks.length - 1;
  }
  commit(te.before);
  afterMarks();
}

function refocusText() {
  if (S.textEdit) el.textEdit.focus({ preventScroll: true });
}

/** Pole edycji leży dokładnie nad rysowanym tekstem (ten sam font i układ). */
function placeTextEditor() {
  const te = S.textEdit, ta = el.textEdit;
  if (!te || !S.img) return;
  const m = te.mark;
  const M = G.mul(G.mul(viewM(), baseToS()), m.m);
  const k = Math.sqrt(Math.abs(M[0] * M[3] - M[1] * M[2])); // skala lokalne → ekran
  const lay = Ink.textLayout(m);
  const f = Ink.fontCss(m);
  Object.assign(ta.style, {
    fontFamily: f.fontFamily,
    fontWeight: f.fontWeight,
    fontSize: `${m.size * k}px`,
    lineHeight: String(Ink.LINE_H),
    width: `${(lay.width + m.size * 0.6) * k}px`,
    height: `${lay.height * k}px`,
    caretColor: m.bg ? Ink.contrastOn(m.c) : m.c,
    transform: `matrix(${M[0] / k}, ${M[1] / k}, ${M[2] / k}, ${M[3] / k}, ${M[4]}, ${M[5]})`,
  });
}

el.textEdit.addEventListener("input", () => {
  if (!S.textEdit) return;
  S.textEdit.mark.text = el.textEdit.value;
  requestRender();
});
el.textEdit.addEventListener("keydown", (e) => {
  if ((e.key === "Enter" && !e.shiftKey) || e.key === "Escape") {
    e.preventDefault();
    finishTextEdit();
  }
  e.stopPropagation();
});
el.textEdit.addEventListener("wheel", (e) => {
  e.preventDefault();
  const [x, y] = localPt(e);
  zoomAt(Math.exp(-e.deltaY * 0.0015), x, y);
}, { passive: false });

/* ============================== Usuwanie tła ============================== */

const getAlpha = (img) => {
  const a = new Uint8Array(img.w * img.h);
  for (let i = 0, j = 3; i < a.length; i++, j += 4) a[i] = img.data[j];
  return a;
};
const setAlpha = (img, a) => {
  for (let i = 0, j = 3; i < a.length; i++, j += 4) img.data[j] = a[i];
};
const hasTransparency = (img) => {
  for (let j = 3; j < img.data.length; j += 4) if (img.data[j] < 255) return true;
  return false;
};

const BG_MODES = [
  { id: "people", label: "Ludzie", desc: "Portrety i sylwetki – najlepiej radzi sobie z włosami. Szybki." },
  { id: "objects", label: "Obiekty", desc: "Produkty, logo, grafiki, zwierzęta – ostre, czyste krawędzie. Szybki." },
  { id: "precise", label: "Dokładny", desc: "Najdokładniejszy przy złożonych scenach. Wolniejszy (kilka–kilkanaście sekund) i wymaga dużo pamięci – ok. 5 GB RAM na czas obliczeń." },
];
const bg = {
  mode: BG_MODES.some((m) => m.id === localStorage.getItem("cutcut.bgMode")) ? localStorage.getItem("cutcut.bgMode") : "people",
  models: null, // [{ id, size, ready }] z Rust
};
const mb = (bytes) => Math.round(bytes / 1048576);

async function refreshBgModels() {
  if (!IO.hasNative()) return;
  try {
    bg.models = await IO.bgModels();
  } catch (err) {
    console.error(err);
  }
  syncControls();
}

async function removeBackground() {
  if (!S.img || S.busy) return;
  if (!IO.hasNative()) return app.toast("Usuwanie tła działa w aplikacji Cut Cut.", "error");
  if (S.stroke) return;
  const mode = BG_MODES.find((m) => m.id === bg.mode);
  try {
    bg.models ??= await IO.bgModels();
    const info = bg.models.find((m) => m.id === mode.id);
    if (!info?.ready) {
      const ok = await IO.ask(
        `Tryb „${mode.label}” korzysta z modelu sztucznej inteligencji, który trzeba jednorazowo pobrać (ok. ${mb(info?.size ?? 0)} MB).\n\n` +
          "Model działa na tym komputerze – zdjęcia nigdzie nie są wysyłane.",
        "Pobrać model AI?", "Pobierz", "Anuluj",
      );
      if (!ok) return;
      setBusy("Pobieranie modelu AI…");
      await IO.downloadBgModel(mode.id, ({ done, total }) => {
        const pct = total ? Math.min(100, Math.floor((done / total) * 100)) : 0;
        setBusy(`Pobieranie modelu AI… ${pct}% (${mb(done)} z ${mb(total)} MB)`);
      });
      if (info) info.ready = true;
      syncControls();
      app.toast("Model AI pobrany – kolejne użycia nie wymagają internetu.");
    }
    setBusy("Usuwanie tła…");
    const t0 = performance.now();
    const cut = await IO.removeBackground(S.img, mode.id);
    applyCutout(cut);
    const secs = ((performance.now() - t0) / 1000).toFixed(1);
    app.toast(`Tło usunięte w ${secs} s (${cut.gpu ? "karta graficzna" : "procesor"}). Zapisz jako PNG lub WebP, aby zachować przezroczystość.`);
  } catch (err) {
    console.error(err);
    app.toast(`Nie udało się usunąć tła: ${err.message ?? err}`, "error");
  } finally {
    setBusy(false);
  }
}

/** Nakłada wynik: nowa alfa + oczyszczone kolory krawędzi. Historia trzyma tylko zmienione kolory. */
function applyCutout({ alpha, rgb }) {
  const img = S.img;
  const n = img.w * img.h;
  const before = getAlpha(img);
  const after = new Uint8Array(n);
  const changed = [];
  for (let i = 0; i < n; i++) {
    after[i] = Math.min(before[i], alpha[i]);
    const j = i * 4, k = i * 3;
    if (img.data[j] !== rgb[k] || img.data[j + 1] !== rgb[k + 1] || img.data[j + 2] !== rgb[k + 2]) changed.push(i);
  }
  const idx = Uint32Array.from(changed);
  const rgbBefore = new Uint8Array(idx.length * 3);
  const rgbAfter = new Uint8Array(idx.length * 3);
  for (let t = 0; t < idx.length; t++) {
    const j = idx[t] * 4, k = idx[t] * 3;
    rgbBefore.set(img.data.subarray(j, j + 3), t * 3);
    rgbAfter.set(rgb.subarray(k, k + 3), t * 3);
  }
  const entry = { type: "cutout", before: { alpha: before, rgb: rgbBefore }, after: { alpha: after, rgb: rgbAfter }, idx };
  applyCutoutState(entry, "after");
  pushHistory(entry);
}

function applyCutoutState(entry, which) {
  const { alpha, rgb } = entry[which];
  setAlpha(S.img, alpha);
  for (let t = 0; t < entry.idx.length; t++) S.img.data.set(rgb.subarray(t * 3, t * 3 + 3), entry.idx[t] * 4);
  renderer.updateRegion(S.img, 0, 0, S.img.w, S.img.h);
  scheduleThumbs();
  requestRender();
}

/* ============================== Nakładka ============================== */

function drawOverlay() {
  const dpr = devicePixelRatio;
  octx.setTransform(dpr, 0, 0, dpr, 0, 0);
  octx.clearRect(0, 0, S.vw, S.vh);
  if (!S.img) return;
  if (S.tool === "crop") drawCropOverlay();
  if (S.tool === "heal") drawHealOverlay();
  if (isInkTool(S.tool)) drawObjectOverlay();
  if (S.tool === "draw") drawInkCursor();
}

function brushCircle(x, y, r, dashed = false) {
  const c = octx;
  c.lineWidth = 1.5;
  c.setLineDash(dashed ? [4, 3] : []);
  c.strokeStyle = "rgba(0,0,0,0.6)";
  c.beginPath();
  c.arc(x, y, r + 1, 0, Math.PI * 2);
  c.stroke();
  c.strokeStyle = "rgba(255,255,255,0.95)";
  c.beginPath();
  c.arc(x, y, Math.max(1, r), 0, Math.PI * 2);
  c.stroke();
  c.setLineDash([]);
}

function drawInkCursor() {
  const k = ink.kind;
  if (!S.pointer || S.busy || !["pen", "marker", "eraser"].includes(k)) return;
  brushCircle(...S.pointer, ink.styles[k].s / 2, k === "eraser");
}

function objOutline(m) {
  const toScr = G.mul(viewM(), baseToS());
  if (m.t === "line" || m.t === "arrow") return [m.a, m.b].map((p) => G.apply(toScr, ...p));
  const M = G.mul(toScr, m.m);
  const pad = 4 / Math.sqrt(Math.abs(M[0] * M[3] - M[1] * M[2]));
  const b = objBox(m);
  return [[b.x0 - pad, b.y0 - pad], [b.x1 + pad, b.y0 - pad], [b.x1 + pad, b.y1 + pad], [b.x0 - pad, b.y1 + pad]]
    .map(([x, y]) => G.apply(M, x, y));
}

function strokePoly(pts, closed, dashed, alpha) {
  const c = octx;
  c.beginPath();
  pts.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y)));
  if (closed) c.closePath();
  c.lineWidth = 1;
  c.setLineDash([]);
  c.strokeStyle = "rgba(0,0,0,0.5)";
  c.stroke();
  c.setLineDash(dashed ? [5, 4] : []);
  c.strokeStyle = `rgba(255,255,255,${alpha})`;
  c.stroke();
  c.setLineDash([]);
}

/** Edytowany tekst (ramka przerywana), zaznaczony obiekt (ramka i uchwyty), obiekt pod kursorem. */
function drawObjectOverlay() {
  const c = octx;
  if (S.textEdit) return strokePoly(objOutline(S.textEdit.mark), true, true, 0.95);
  const hover = S.p.marks[S.hover];
  if (hover && S.hover !== S.sel && OBJ_TYPES.has(hover.t) && !S.drag) {
    const o = objOutline(hover);
    strokePoly(o, o.length > 2, false, 0.55);
  }
  const m = selMark();
  if (!m) return;
  const o = objOutline(m);
  if (o.length > 2) strokePoly(o, true, false, 0.95);
  const accent = getComputedStyle(el.root).getPropertyValue("--accent").trim() || "#2ec5a5";
  const rh = rotHandle(m);
  if (rh) {
    strokePoly([[rh.fx, rh.fy], [rh.x, rh.y]], false, false, 0.95);
    c.beginPath();
    c.arc(rh.x, rh.y, 6, 0, Math.PI * 2);
    c.fillStyle = accent;
    c.fill();
    c.lineWidth = 1.5;
    c.strokeStyle = "#fff";
    c.stroke();
    if (S.drag?.kind === "rotate") {
      const label = `${Math.round(S.drag.angle ?? objAngle(m))}°`;
      c.font = "600 11.5px 'Segoe UI', system-ui, sans-serif";
      const tw = c.measureText(label).width + 14;
      c.fillStyle = "rgba(15,17,21,0.88)";
      c.beginPath();
      c.roundRect(rh.x + 12, rh.y - 11, tw, 22, 6);
      c.fill();
      c.fillStyle = "#e7eaf0";
      c.textBaseline = "middle";
      c.fillText(label, rh.x + 19, rh.y + 0.5);
    }
  }
  for (const h of objHandles(m)) {
    c.beginPath();
    if (m.a) c.arc(h.x, h.y, 5.5, 0, Math.PI * 2);
    else c.rect(h.x - 4.5, h.y - 4.5, 9, 9);
    c.fillStyle = "#fff";
    c.fill();
    c.lineWidth = 1.5;
    c.strokeStyle = accent;
    c.stroke();
  }
}

function drawCropOverlay() {
  const r = cropRect();
  const [x0, y0] = sToScreen(r.x, r.y);
  const [x1, y1] = sToScreen(r.x + r.w, r.y + r.h);
  const w = x1 - x0, h = y1 - y0;
  const c = octx;
  placeCropActions(x0, x1, y1);

  c.fillStyle = "rgba(8, 9, 12, 0.62)";
  c.beginPath();
  c.rect(0, 0, S.vw, S.vh);
  c.rect(x0, y0, w, h);
  c.fill("evenodd");

  // Siatka trójpodziału.
  c.strokeStyle = "rgba(255,255,255,0.28)";
  c.lineWidth = 1;
  c.beginPath();
  for (const k of [1 / 3, 2 / 3]) {
    c.moveTo(Math.round(x0 + w * k) + 0.5, y0);
    c.lineTo(Math.round(x0 + w * k) + 0.5, y1);
    c.moveTo(x0, Math.round(y0 + h * k) + 0.5);
    c.lineTo(x1, Math.round(y0 + h * k) + 0.5);
  }
  c.stroke();

  c.strokeStyle = "rgba(255,255,255,0.9)";
  c.strokeRect(Math.round(x0) + 0.5, Math.round(y0) + 0.5, Math.round(w), Math.round(h));

  // Uchwyty narożne i krawędziowe.
  c.strokeStyle = "#fff";
  c.lineWidth = 3;
  c.lineCap = "round";
  const L = Math.min(18, w / 3, h / 3);
  c.beginPath();
  for (const [cx, cy, dx, dy] of [[x0, y0, 1, 1], [x1, y0, -1, 1], [x0, y1, 1, -1], [x1, y1, -1, -1]]) {
    c.moveTo(cx, cy + dy * L);
    c.lineTo(cx, cy);
    c.lineTo(cx + dx * L, cy);
  }
  const mx = (x0 + x1) / 2, my = (y0 + y1) / 2, M = Math.min(10, w / 6, h / 6);
  c.moveTo(mx - M, y0); c.lineTo(mx + M, y0);
  c.moveTo(mx - M, y1); c.lineTo(mx + M, y1);
  c.moveTo(x0, my - M); c.lineTo(x0, my + M);
  c.moveTo(x1, my - M); c.lineTo(x1, my + M);
  c.stroke();

  // Etykieta z wymiarami.
  const out = S.p.outSize;
  const label = `${Math.round(r.w)} × ${Math.round(r.h)}` + (out ? `  →  ${out.w} × ${out.h}` : "");
  c.font = "600 11.5px 'Segoe UI', system-ui, sans-serif";
  const tw = c.measureText(label).width + 16;
  const lx = mx - tw / 2, ly = Math.min(y1 + 10, S.vh - 28);
  c.fillStyle = "rgba(15,17,21,0.85)";
  c.beginPath();
  c.roundRect(lx, ly, tw, 22, 6);
  c.fill();
  c.fillStyle = "#e7eaf0";
  c.textBaseline = "middle";
  c.fillText(label, lx + 8, ly + 11.5);
}

function drawHealOverlay() {
  const c = octx;
  const m = G.mul(viewM(), baseToS());
  if (S.stroke) {
    c.fillStyle = "rgba(46, 197, 165, 0.38)";
    c.beginPath();
    for (const d of S.stroke.dabs) {
      const [x, y] = G.apply(m, d.x, d.y);
      const r = d.r * S.view.scale;
      c.moveTo(x + r, y);
      c.arc(x, y, r, 0, Math.PI * 2);
    }
    c.fill();
  }
  if (S.pointer && !S.busy) brushCircle(...S.pointer, (S.brush / 2) * S.view.scale);
}

/* ============================== Wskaźnik ============================== */

/** Zdarzenia scalone przez przeglądarkę (płynne linie); syntetyczne zdarzenia mają pustą listę. */
const coalesced = (e) => {
  const list = e.getCoalescedEvents?.();
  return list?.length ? list : [e];
};

const localPt = (e) => {
  const b = el.overlay.getBoundingClientRect();
  return [e.clientX - b.left, e.clientY - b.top];
};

function inkCursor(pt) {
  const d = S.drag;
  if (freehand()) return "none";
  if (d?.kind === "rotate") return ROT_CURSOR;
  if (d?.kind === "resize") return handleCursor(S.p.marks[d.idx], objHandles(S.p.marks[d.idx]).find((h) => h.id === d.handle) ?? { x: 0, y: 0 });
  if (d?.kind === "objmove") return "move";
  if (d) return S.tool === "text" ? "text" : "crosshair";
  const sel = selMark();
  const h = pt && sel && !S.textEdit && handleAt(sel, pt);
  if (h) return h.id === "rot" ? ROT_CURSOR : handleCursor(sel, h);
  if (S.hover >= 0 && !S.textEdit) return "move";
  return S.tool === "text" ? "text" : "crosshair";
}

function updateCursor(pt = S.pointer) {
  let cur = "default";
  if (!S.img) cur = "default";
  else if (S.drag?.kind === "pan" || S.space) cur = S.drag ? "grabbing" : "grab";
  else if (S.tool === "move") cur = "grab";
  else if (S.tool === "heal") cur = S.busy ? "progress" : "none";
  else if (isInkTool(S.tool)) cur = inkCursor(pt);
  else if (S.tool === "crop") {
    const h = S.drag?.kind === "crop" ? S.drag.handle : pt && hitCrop(...pt);
    cur = h ? HANDLE_CURSORS[h] : "default";
  }
  el.overlay.style.cursor = cur;
}

el.overlay.addEventListener("pointerdown", (e) => {
  if (!S.img || S.busy) return;
  const pt = localPt(e);
  try {
    el.overlay.setPointerCapture(e.pointerId);
  } catch {
    /* wskaźnik syntetyczny – bez przechwytywania */
  }
  const wantsPan = e.button === 1 || S.space || (S.tool === "move" && e.button === 0);
  if (wantsPan) {
    S.drag = { kind: "pan", start: pt, view: { ...S.view } };
  } else if (e.button !== 0) {
    return;
  } else if (S.tool === "crop") {
    const handle = hitCrop(...pt);
    if (handle) {
      S.drag = { kind: "crop", handle, r0: { ...cropRect() }, start: screenToS(...pt), before: snapshot() };
    } else {
      S.drag = { kind: "pan", start: pt, view: { ...S.view } };
    }
  } else if (S.tool === "heal") {
    S.stroke = { dabs: [] };
    addDab(...pt);
    S.drag = { kind: "heal" };
  } else if (isInkTool(S.tool)) {
    inkPointerDown(pt, e.shiftKey);
  }
  updateCursor(pt);
  requestRender();
});

el.overlay.addEventListener("pointermove", (e) => {
  const pt = localPt(e);
  S.pointer = pt;
  const d = S.drag;
  if (d?.kind === "pan") {
    S.view = { ...d.view, x: d.view.x + pt[0] - d.start[0], y: d.view.y + pt[1] - d.start[1] };
    S.fitted = false;
    requestRender();
  } else if (d?.kind === "crop") {
    const r = dragCrop(d.handle, d.r0, d.start, screenToS(...pt));
    S.p.crop = r;
    if (d.handle !== "move" && !S.p.ratio) S.p.ratioId = "free";
    requestRender();
  } else if (d?.kind === "heal") {
    for (const ev of coalesced(e)) addDab(...localPt(ev));
    requestRender();
  } else if (d?.kind === "ink") {
    moveInk(d, e);
    requestRender();
  } else if (d?.kind === "erase") {
    for (const ev of coalesced(e)) eraseAt(localPt(ev));
    drawOverlay();
  } else if (d?.kind === "objmove") {
    moveObject(d, pt);
  } else if (d?.kind === "resize") {
    resizeObject(d, pt, e.shiftKey);
  } else if (d?.kind === "rotate") {
    const [sx, sy] = screenToS(...pt);
    let deg = ((Math.atan2(sy - d.c[1], sx - d.c[0]) - d.a0) * 180) / Math.PI;
    // Shift – co 15°; bez Shift lekkie przyciąganie do pełnych 90°.
    const target = d.base + deg, snap = e.shiftKey ? 15 : 90;
    const near = Math.round(target / snap) * snap;
    if (e.shiftKey || Math.abs(target - near) < 3) deg = near - d.base;
    rotateMark(S.p.marks[d.idx], d.m0, deg);
    d.angle = normDeg(d.base + deg);
    syncControls();
    requestRender();
  } else {
    if (isInkTool(S.tool)) {
      const h = freehand() || S.textEdit ? -1 : objectAt(pt);
      if (h !== S.hover) { S.hover = h; drawOverlay(); }
    }
    updateCursor(pt);
    if (S.tool === "heal" || S.tool === "draw") drawOverlay();
  }
});

function endDrag() {
  const d = S.drag;
  S.drag = null;
  if (!d) return;
  if (d.kind === "crop") {
    commit(d.before);
    syncControls();
    scheduleThumbs();
  } else if (d.kind === "heal" && S.stroke) {
    finishHeal();
  } else if (d.kind === "ink") {
    endInk(d);
  } else if (d.kind === "erase") {
    commit(d.before);
    afterMarks();
  } else if (d.kind === "objmove") {
    const m = S.p.marks[d.idx];
    if (d.moved) {
      commit(d.before);
      afterMarks();
    } else if (m.t === "text" && (S.tool === "text" || d.wasSel)) {
      // Kliknięcie tekstu narzędziem „Tekst” (albo ponowne kliknięcie zaznaczonego) – edycja.
      startTextEdit(d.idx, m);
    }
  } else if (d.kind === "resize" || d.kind === "rotate") {
    commit(d.before);
    afterMarks();
  }
  updateCursor();
}
el.overlay.addEventListener("pointerup", endDrag);
el.overlay.addEventListener("pointercancel", endDrag);
el.overlay.addEventListener("pointerleave", () => {
  S.pointer = null;
  S.hover = -1;
  if (S.tool === "heal" || S.tool === "draw") drawOverlay();
});

el.overlay.addEventListener("wheel", (e) => {
  if (!S.img) return;
  e.preventDefault();
  const [x, y] = localPt(e);
  zoomAt(Math.exp(-e.deltaY * 0.0015), x, y);
}, { passive: false });

el.overlay.addEventListener("dblclick", (e) => {
  if (S.tool === "move") fit();
  else if (isInkTool(S.tool) && !S.textEdit) {
    const i = objectAt(localPt(e));
    if (i >= 0 && S.p.marks[i].t === "text") startTextEdit(i, S.p.marks[i]);
  }
});

/* ============================== Panele ============================== */

const controls = []; // funkcje synchronizujące kontrolki ze stanem

function paintFill(input, origin) {
  const min = +input.min, max = +input.max, v = +input.value;
  const p = ((v - min) / (max - min)) * 100, o = ((origin - min) / (max - min)) * 100;
  input.style.setProperty("--a", `${Math.min(p, o)}%`);
  input.style.setProperty("--b", `${Math.max(p, o)}%`);
}

function sliderRow({ label, min, max, step = 1, def, get, set, fmt }) {
  const row = document.createElement("div");
  row.className = "srow";
  row.title = "Dwuklik – przywróć domyślne";
  row.innerHTML = `<div class="srow-top"><span>${label}</span><span class="srow-val"></span></div>
    <input type="range" min="${min}" max="${max}" step="${step}">`;
  const input = row.querySelector("input");
  const val = row.querySelector(".srow-val");
  let before = null;
  const show = () => {
    val.textContent = fmt ? fmt(+input.value) : String(+input.value);
    paintFill(input, def);
  };
  input.addEventListener("input", () => {
    if (!S.img) return;
    before ??= snapshot();
    set(+input.value);
    show();
    requestRender();
  });
  input.addEventListener("change", () => {
    if (before) commit(before);
    before = null;
    scheduleThumbs();
    drawOverlay();
  });
  row.addEventListener("dblclick", () => {
    if (!S.img) return;
    const b = snapshot();
    set(def);
    input.value = def;
    show();
    commit(b);
    scheduleThumbs();
    requestRender();
  });
  controls.push(() => {
    input.value = get();
    input.disabled = !S.img;
    show();
  });
  return row;
}

function section(title, ...children) {
  const s = document.createElement("div");
  s.className = "psec";
  if (title) {
    const h = document.createElement("div");
    h.className = "psec-title";
    h.textContent = title;
    s.appendChild(h);
  }
  s.append(...children);
  return s;
}

function button(label, icon, onClick, cls = "pbtn") {
  const b = document.createElement("button");
  b.className = cls;
  b.innerHTML = (icon ? `<svg class="ico"><use href="#${icon}"/></svg>` : "") + `<span>${label}</span>`;
  b.addEventListener("click", onClick);
  controls.push(() => (b.disabled = !S.img));
  return b;
}

/* ---------- Dostosuj ---------- */
function buildAdjustPane() {
  const pane = $('[data-pane="adjust"]', el.root);
  const rows = ADJUSTMENTS.map((a) =>
    sliderRow({ ...a, get: () => S.p.adj[a.key], set: (v) => (S.p.adj[a.key] = v) }),
  );
  const reset = button("Przywróć korekty", "i-reset", () => {
    const b = snapshot();
    S.p.adj = defaultParams().adj;
    commit(b);
    syncControls();
    scheduleThumbs();
    requestRender();
  }, "pbtn ghost");
  const modes = document.createElement("div");
  modes.className = "chips seg";
  for (const m of BG_MODES) {
    const c = document.createElement("button");
    c.className = "chip";
    c.textContent = m.label;
    c.addEventListener("click", () => {
      bg.mode = m.id;
      localStorage.setItem("cutcut.bgMode", m.id);
      syncControls();
    });
    controls.push(() => c.classList.toggle("active", bg.mode === m.id));
    modes.appendChild(c);
  }
  const cutout = button("Usuń tło", "i-cutout", removeBackground, "pbtn primary wide");
  const hint = document.createElement("p");
  hint.className = "psec-hint";
  controls.push(() => {
    const m = BG_MODES.find((x) => x.id === bg.mode);
    const info = bg.models?.find((x) => x.id === bg.mode);
    const dl = info && !info.ready ? ` Przy pierwszym użyciu pobierze się model (${mb(info.size)} MB).` : "";
    hint.textContent = `${m.desc}${dl} Działa lokalnie – zdjęcie nie opuszcza komputera.`;
  });
  pane.append(
    section("Usuń tło", modes, cutout, hint),
    section("Światło i kolor", ...rows),
    section(null, reset),
  );
}

/* ---------- Filtry ---------- */
const thumbs = new Map();
function buildFilterPane() {
  const pane = $('[data-pane="filters"]', el.root);
  const grid = document.createElement("div");
  grid.className = "fgrid";
  for (const f of FILTERS) {
    const tile = document.createElement("button");
    tile.className = "ftile";
    tile.innerHTML = `<canvas width="132" height="100"></canvas><span>${f.label}</span>`;
    tile.addEventListener("click", () => {
      if (!S.img) return;
      const b = snapshot();
      S.p.filter = f.id;
      commit(b);
      syncControls();
      requestRender();
    });
    thumbs.set(f.id, tile.querySelector("canvas"));
    controls.push(() => {
      tile.classList.toggle("active", S.p.filter === f.id);
      tile.disabled = !S.img;
    });
    grid.appendChild(tile);
  }
  const strength = sliderRow({
    label: "Siła filtra", min: 0, max: 100, def: 100,
    get: () => S.p.filterStrength,
    set: (v) => (S.p.filterStrength = v),
    fmt: (v) => `${v}%`,
  });
  pane.append(section(null, grid), section(null, strength));
}

let thumbTimer = 0;
function scheduleThumbs() {
  clearTimeout(thumbTimer);
  thumbTimer = setTimeout(renderThumbs, 150);
}
function renderThumbs() {
  updateActiveThumb();
  for (const cv of thumbs.values()) {
    const ctx = cv.getContext("2d");
    ctx.clearRect(0, 0, cv.width, cv.height);
  }
  if (!S.img || !renderer) return;
  const r = cropRect();
  // Miniatura wypełnia kafelek (przycięcie do proporcji 132:100).
  const box = G.fitRatio(r.w, r.h, 132 / 100);
  const rect = { x: r.x + box.x, y: r.y + box.y, w: box.w, h: box.h };
  for (const f of FILTERS) {
    const cv = thumbs.get(f.id);
    const px = renderRegion(rect, cv.width, cv.height, looks(f.id, 1));
    cv.getContext("2d").putImageData(new ImageData(new Uint8ClampedArray(px.buffer), cv.width, cv.height), 0, 0);
  }
}

/* ---------- Kadr ---------- */
function buildCropPane() {
  const pane = $('[data-pane="crop"]', el.root);

  const chips = document.createElement("div");
  chips.className = "chips";
  for (const r of RATIOS) {
    const c = document.createElement("button");
    c.className = "chip";
    c.textContent = r.label;
    c.addEventListener("click", () => setRatio(r.id));
    controls.push(() => {
      c.classList.toggle("active", S.p.ratioId === r.id);
      c.disabled = !S.img;
    });
    chips.appendChild(c);
  }

  const list = document.createElement("div");
  list.className = "plist";
  for (const p of SOCIAL) {
    const b = document.createElement("button");
    b.className = "pitem";
    b.innerHTML = `<span class="pitem-main"><span class="pitem-group">${p.group}</span>${p.label}</span>
      <span class="pitem-size">${p.w} × ${p.h}</span>`;
    b.addEventListener("click", () => setSocial(p));
    controls.push(() => {
      b.classList.toggle("active", S.p.ratioId === p.id);
      b.disabled = !S.img;
    });
    list.appendChild(b);
  }

  const rot = document.createElement("div");
  rot.className = "btn-grid";
  rot.append(
    button("W lewo", "i-rot-l", () => rotate90(-1)),
    button("W prawo", "i-rot-r", () => rotate90(1)),
    button("Poziomo", "i-flip-h", () => flip(true)),
    button("Pionowo", "i-flip-v", () => flip(false)),
  );

  const straighten = sliderRow({
    label: "Prostowanie", min: -45, max: 45, step: 0.1, def: 0,
    get: () => S.p.angle,
    set: (v) => {
      setAngle(v);
      S.fitted && fit();
    },
    fmt: (v) => `${v.toFixed(1)}°`,
  });

  const info = document.createElement("div");
  info.className = "crop-info";
  controls.push(() => {
    if (!S.img) return (info.textContent = "");
    const r = cropRect();
    info.textContent = `Kadr: ${Math.round(r.w)} × ${Math.round(r.h)} px` +
      (S.p.outSize ? ` · eksport ${S.p.outSize.w} × ${S.p.outSize.h} px` : "");
  });

  const actions = document.createElement("div");
  actions.className = "btn-row";
  actions.append(
    button("Resetuj kadr i obrót", "i-reset", resetGeometry, "pbtn ghost"),
  );

  pane.append(
    section("Proporcje", chips),
    section("Media społecznościowe", list),
    section("Obrót i odbicie", rot, straighten),
    section(null, info, actions),
  );
}

/* ---------- Rysuj ---------- */
function buildDrawPane() {
  const pane = $('[data-pane="draw"]', el.root);

  const kinds = document.createElement("div");
  kinds.className = "ink-kinds";
  for (const k of INK_KINDS) {
    const b = document.createElement("button");
    b.className = "ink-kind";
    b.title = k.label;
    b.innerHTML = `<svg class="ico"><use href="#${k.icon}"/></svg><span>${k.label}</span>`;
    b.addEventListener("click", () => setInkKind(k.id));
    controls.push(() => b.classList.toggle("active", isInkTool(S.tool) && inkKind() === k.id));
    kinds.appendChild(b);
  }

  const swatches = document.createElement("div");
  swatches.className = "swatches";
  for (const c of SWATCHES) {
    const b = document.createElement("button");
    b.className = "swatch";
    b.style.setProperty("--c", c);
    b.title = c;
    b.addEventListener("click", () => setInkColor(c));
    controls.push(() => b.classList.toggle("active", panelColor() === c));
    swatches.appendChild(b);
  }
  const custom = document.createElement("label");
  custom.className = "swatch custom";
  custom.title = "Własny kolor";
  custom.innerHTML = '<input type="color">';
  const picker = custom.querySelector("input");
  picker.addEventListener("input", () => setInkColor(picker.value));
  controls.push(() => {
    const c = panelColor() ?? "#ffffff";
    const own = !SWATCHES.includes(c);
    custom.classList.toggle("active", own);
    custom.style.setProperty("--c", own ? c : "transparent");
    picker.value = c;
  });
  swatches.appendChild(custom);
  const colorSec = section("Kolor", swatches);
  controls.push(() => (colorSec.hidden = panelKind() === "eraser"));

  const size = document.createElement("div");
  size.className = "srow";
  size.innerHTML = `<div class="srow-top"><span></span><span class="srow-val"></span></div><input type="range" step="1">`;
  const [sizeLabel, sizeVal] = size.querySelectorAll("span");
  const sizeIn = size.querySelector("input");
  sizeIn.addEventListener("input", () => setInkSize(+sizeIn.value, true));
  sizeIn.addEventListener("change", () => { commitSel(); refocusText(); });
  controls.push(() => {
    const k = kindDef(panelKind());
    sizeIn.min = k.min;
    sizeIn.max = k.max;
    sizeIn.value = panelSize();
    sizeLabel.textContent = k.id === "text" ? "Wielkość tekstu" : k.id === "eraser" ? "Rozmiar gumki" : "Grubość";
    sizeVal.textContent = String(panelSize());
    paintFill(sizeIn, k.min);
  });

  const textOpts = document.createElement("div");
  textOpts.className = "chips seg";
  for (const [key, label] of [["bold", "Pogrubienie"], ["bg", "Tło pod tekstem"]]) {
    const c = document.createElement("button");
    c.className = "chip";
    c.textContent = label;
    c.addEventListener("click", () => setTextOption(key, !(panelMark()?.t === "text" ? panelMark() : ink.styles.text)[key]));
    controls.push(() => c.classList.toggle("active", !!(panelMark()?.t === "text" ? panelMark() : ink.styles.text)[key]));
    textOpts.appendChild(c);
  }
  controls.push(() => (textOpts.hidden = panelKind() !== "text"));

  const rot = document.createElement("div");
  rot.className = "srow";
  rot.title = "Dwuklik – bez obrotu";
  rot.innerHTML = `<div class="srow-top"><span>Obrót</span><span class="srow-val"></span></div><input type="range" min="-180" max="180" step="1">`;
  const rotVal = rot.querySelector(".srow-val"), rotIn = rot.querySelector("input");
  rotIn.addEventListener("input", () => setSelAngle(+rotIn.value, true));
  rotIn.addEventListener("change", commitSel);
  rot.addEventListener("dblclick", () => setSelAngle(0));
  const rotBtns = document.createElement("div");
  rotBtns.className = "btn-grid";
  rotBtns.append(
    button("−90°", "i-rot-l", () => setSelAngle(Math.round(objAngle(selMark())) - 90)),
    button("+90°", "i-rot-r", () => setSelAngle(Math.round(objAngle(selMark())) + 90)),
  );
  const rotSec = section("Obrót", rot, rotBtns);
  controls.push(() => {
    const m = S.textEdit ? null : selMark();
    rotSec.hidden = !m || !ROTATABLE.has(m.t);
    if (rotSec.hidden) return;
    const a = Math.round(normDeg(objAngle(m)));
    rotIn.value = a;
    rotVal.textContent = `${a}°`;
    paintFill(rotIn, 0);
  });

  const hint = document.createElement("p");
  hint.className = "psec-hint";
  controls.push(() => (hint.textContent = selMark()
    ? "Zaznaczony obiekt: przeciągnij, aby przesunąć, uchwyty – zmiana rozmiaru (Shift – proporcje), okrągły uchwyt u góry – obrót (Shift – co 15°). Kolor i grubość zmieniasz w panelu. Delete – usuń, Esc – odznacz."
    : kindDef(inkKind()).hint + (freehand() ? "" : " Kliknij istniejący obiekt, aby go zaznaczyć i edytować.")));

  const clear = button("Usuń wszystkie rysunki", "i-trash", clearMarks, "pbtn ghost wide");
  controls.push(() => (clear.disabled = !S.img || !S.p.marks.length));
  const note = document.createElement("p");
  note.className = "psec-hint";
  note.textContent = "Grubość i wielkość odnoszą się do tego, co widzisz na ekranie. Rysunki trafiają do eksportu, a korekty i filtry ich nie zmieniają. [ ] – zmiana rozmiaru.";

  pane.append(
    section("Narzędzie", kinds, hint),
    colorSec,
    section("Rozmiar", size, textOpts),
    rotSec,
    section(null, clear, note),
  );
}

/* ---------- Zakładki ---------- */
let activeTab = "adjust";
function showTab(id) {
  activeTab = id;
  for (const t of $$(".ph-tab", el.root)) t.classList.toggle("active", t.dataset.tab === id);
  for (const p of $$(".ph-pane", el.root)) p.hidden = p.dataset.pane !== id;
}
for (const t of $$(".ph-tab", el.root)) {
  t.addEventListener("click", () => {
    showTab(t.dataset.tab);
    if (t.dataset.tab === "crop" && S.tool !== "crop") setTool("crop");
    else if (t.dataset.tab === "draw" && !isInkTool(S.tool)) setTool("draw");
    else if (t.dataset.tab !== "crop" && S.tool === "crop") setTool("move");
  });
}

refreshBgModels();

function syncControls() {
  for (const fn of controls) fn();
}

function updateChrome() {
  const has = !!S.img;
  el.empty.hidden = has;
  el.undo.disabled = !S.history.length;
  el.redo.disabled = !S.future.length;
  for (const id of ["#ph-export", "#ph-compare", "#ph-zoom-in", "#ph-zoom-out", "#ph-zoom-val"]) {
    $(id).disabled = !has;
  }
  el.info.textContent = has ? `${S.file.name} · ${S.img.w} × ${S.img.h}` : "";
  el.info.title = has ? S.file.path : "";
}

function setBusy(text) {
  S.busy = !!text;
  el.busy.hidden = !text;
  el.busyText.textContent = text || "";
  updateCursor();
}

/* ============================== Otwieranie ============================== */

async function openDialog() {
  if (!IO.hasNative()) return app.toast("Otwieranie plików działa w aplikacji Cut Cut.", "error");
  const picked = await IO.pickImages();
  if (picked?.length) openPaths(picked);
}

/** Otwiera jedno lub wiele zdjęć – każde trafia na pasek biblioteki, ostatnie staje się aktywne. */
async function openPaths(paths) {
  if (S.busy || !paths.length) return;
  if (!renderer) return app.toast("Ten komputer nie obsługuje WebGL2 – edycja zdjęć niedostępna.", "error");
  app.activate("photo");
  let last = null;
  const failed = [];
  try {
    for (let i = 0; i < paths.length; i++) {
      const path = paths[i];
      const existing = lib.items.find((it) => it.file.path === path);
      if (existing) { last = existing; continue; }
      setBusy(paths.length > 1 ? `Wczytywanie ${i + 1} z ${paths.length}…` : "Wczytywanie…");
      try {
        const img = await IO.loadImage(path, renderer.maxSize);
        const it = newItem(path, img);
        lib.items.push(it);
        last = it;
        makeBaseThumb(it);
        if (img.downscaled) app.toast(`${it.file.name}: zmniejszono do ${img.w} × ${img.h} (limit karty graficznej).`);
      } catch (err) {
        console.error(err);
        failed.push(`${IO.fileName(path)}: ${err.message ?? err}`);
      }
    }
  } finally {
    setBusy(false);
  }
  if (last) activateItem(last);
  if (failed.length) app.toast(`Nie udało się otworzyć: ${failed.join(" · ")}`, "error");
}

/* ============================== Biblioteka (pasek zdjęć) ============================== */

const lib = { items: [], active: null, seq: 0 };
const strip = { root: $("#ph-strip"), items: $("#ph-strip-items"), add: $("#ph-strip-add") };
const THUMB_H = 112; // px bufora (wyświetlane w 56 px)

function newItem(path, img) {
  const thumb = document.createElement("canvas");
  thumb.height = THUMB_H;
  thumb.width = Math.round(THUMB_H * clamp(img.w / img.h, 0.5, 2.2));
  return {
    id: ++lib.seq, img, thumb,
    file: { path, name: IO.fileName(path) },
    p: defaultParams(), history: [], future: [], savedLen: 0,
    view: { scale: 1, x: 0, y: 0 }, fitted: true,
  };
}

/** Miniatura z oryginału – zanim zdjęcie zostanie otwarte w edytorze. */
async function makeBaseThumb(it) {
  try {
    const bmp = await createImageBitmap(new ImageData(it.img.data, it.img.w, it.img.h), {
      resizeWidth: it.thumb.width, resizeHeight: it.thumb.height, resizeQuality: "medium",
    });
    it.thumb.getContext("2d").drawImage(bmp, 0, 0);
    bmp.close();
  } catch (err) {
    console.error(err);
  }
}

/** Miniatura aktywnego zdjęcia z bieżącymi edycjami (kadr, korekty, filtr). */
function updateActiveThumb() {
  const it = lib.active;
  if (!it || !S.img || !renderer) return;
  const r = cropRect();
  const h = THUMB_H;
  const w = Math.round(h * clamp(r.w / r.h, 0.5, 2.2));
  const box = G.fitRatio(r.w, r.h, w / h);
  const px = renderRegion({ x: r.x + box.x, y: r.y + box.y, w: box.w, h: box.h }, w, h);
  it.thumb.width = w;
  it.thumb.height = h;
  it.thumb.getContext("2d").putImageData(new ImageData(new Uint8ClampedArray(px.buffer), w, h), 0, 0);
}

function stashActive() {
  finishTextEdit();
  commitSel();
  S.sel = -1;
  S.hover = -1;
  const it = lib.active;
  if (!it) return;
  Object.assign(it, { p: S.p, history: S.history, future: S.future, view: { ...S.view }, fitted: S.fitted });
}

function activateItem(it) {
  if (S.busy || S.stroke) return;
  if (lib.active !== it) {
    stashActive();
    if (S.tool === "crop") setTool("move");
    lib.active = it;
    Object.assign(S, { img: it.img, file: it.file, p: it.p, history: it.history, future: it.future, drag: null });
    renderer.setImage(it.img);
    if (it.fitted) fit();
    else { S.view = { ...it.view }; S.fitted = false; }
  }
  syncControls();
  updateChrome();
  scheduleThumbs();
  requestRender();
  renderStrip();
}

function clearActive() {
  finishTextEdit();
  S.sel = -1;
  lib.active = null;
  if (S.tool !== "move") setTool("move");
  Object.assign(S, { img: null, file: null, p: defaultParams(), history: [], future: [], drag: null });
  syncControls();
  updateChrome();
  scheduleThumbs();
  requestRender();
  renderStrip();
}

async function closeItem(it) {
  if (S.busy || S.stroke) return;
  if (it === lib.active) finishTextEdit();
  const history = it === lib.active ? S.history : it.history;
  if (history.length !== it.savedLen) {
    const ok = await IO.ask(
      `„${it.file.name}” ma zmiany, które nie zostały wyeksportowane. Zamknąć mimo to?`,
      "Zamknąć zdjęcie?", "Zamknij", "Anuluj",
    );
    if (!ok) return;
  }
  const i = lib.items.indexOf(it);
  if (i < 0) return;
  lib.items.splice(i, 1);
  if (it === lib.active) {
    lib.active = null;
    const next = lib.items[Math.min(i, lib.items.length - 1)];
    if (next) activateItem(next);
    else clearActive();
  } else {
    renderStrip();
  }
}

function stepItem(dir) {
  if (!lib.items.length) return;
  const i = lib.items.indexOf(lib.active);
  activateItem(lib.items[(i + dir + lib.items.length) % lib.items.length]);
}

function renderStrip() {
  strip.root.hidden = lib.items.length === 0;
  strip.items.replaceChildren(
    ...lib.items.map((it) => {
      const b = document.createElement("div");
      b.className = "strip-item" + (it === lib.active ? " active" : "");
      b.title = it.file.path;
      b.tabIndex = 0;
      const x = document.createElement("button");
      x.className = "strip-close";
      x.title = "Zamknij zdjęcie";
      x.innerHTML = '<svg class="ico"><use href="#i-close"/></svg>';
      x.addEventListener("click", (e) => { e.stopPropagation(); closeItem(it); });
      b.append(it.thumb, x);
      b.addEventListener("click", () => activateItem(it));
      b.addEventListener("keydown", (e) => { if (e.key === "Enter") activateItem(it); });
      return b;
    }),
  );
  strip.items.querySelector(".active")?.scrollIntoView({ block: "nearest", inline: "nearest" });
}

strip.add.addEventListener("click", openDialog);
// Kółko myszy przewija pasek w poziomie.
strip.items.addEventListener("wheel", (e) => {
  if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
    strip.items.scrollLeft += e.deltaY;
    e.preventDefault();
  }
}, { passive: false });

/* ============================== Eksport ============================== */

const ex = {
  format: IO.EXPORT_FORMATS[0],
  quality: 90,
  w: 0, h: 0,
  ratio: 1,
  formats: $("#ex-formats"),
  qField: $("#ex-quality-field"),
  q: $("#ex-quality"),
  qVal: $("#ex-quality-val"),
  wIn: $("#ex-w"),
  hIn: $("#ex-h"),
  scales: $("#ex-scales"),
  note: $("#ex-note"),
};

function exportLimit() {
  return Math.min(ex.format.maxSize ?? Infinity, renderer?.maxSize ?? 4096);
}

function setExportSize(w, from = "w") {
  const limit = exportLimit();
  let W, H;
  if (from === "w") { W = Math.max(1, Math.round(w)); H = Math.max(1, Math.round(W / ex.ratio)); }
  else { H = Math.max(1, Math.round(w)); W = Math.max(1, Math.round(H * ex.ratio)); }
  if (W > limit || H > limit) {
    const k = limit / Math.max(W, H);
    W = Math.max(1, Math.round(W * k));
    H = Math.max(1, Math.round(H * k));
  }
  ex.w = W;
  ex.h = H;
  ex.wIn.value = W;
  ex.hIn.value = H;
  const notes = [];
  if (!ex.format.alpha) notes.push("Przezroczystość zostanie zastąpiona białym tłem.");
  if (ex.format.maxSize) notes.push(`Ikony mają maksymalnie ${ex.format.maxSize} px.`);
  ex.note.textContent = notes.join(" ");
}

function buildExportDialog() {
  for (const f of IO.EXPORT_FORMATS) {
    const c = document.createElement("button");
    c.type = "button";
    c.className = "chip";
    c.textContent = f.label;
    c.dataset.id = f.id;
    c.addEventListener("click", () => {
      ex.format = f;
      syncExportDialog();
      setExportSize(ex.w);
    });
    ex.formats.appendChild(c);
  }
  for (const k of [0.25, 0.5, 1, 2]) {
    const c = document.createElement("button");
    c.type = "button";
    c.className = "chip";
    c.textContent = `${k * 100}%`;
    c.addEventListener("click", () => setExportSize(baseExportSize().w * k));
    ex.scales.appendChild(c);
  }
  ex.q.addEventListener("input", () => {
    ex.quality = +ex.q.value;
    ex.qVal.textContent = `${ex.quality}%`;
    paintFill(ex.q, 10);
  });
  ex.wIn.addEventListener("change", () => setExportSize(+ex.wIn.value, "w"));
  ex.hIn.addEventListener("change", () => setExportSize(+ex.hIn.value, "h"));
  $("#ex-form").addEventListener("submit", (e) => {
    e.preventDefault();
    doExport();
  });
  $("#ex-cancel").addEventListener("click", () => el.dlg.close());
}

function syncExportDialog() {
  for (const c of ex.formats.children) c.classList.toggle("active", c.dataset.id === ex.format.id);
  ex.qField.hidden = !ex.format.quality;
  ex.q.value = ex.quality;
  ex.qVal.textContent = `${ex.quality}%`;
  paintFill(ex.q, 10);
}

function baseExportSize() {
  if (S.p.outSize) return { ...S.p.outSize };
  const r = cropRect();
  return { w: Math.round(r.w), h: Math.round(r.h) };
}

function openExport() {
  if (!S.img || S.busy) return;
  finishTextEdit();
  if (S.tool === "crop") setTool("move");
  if (!ex.format.alpha && hasTransparency(S.img)) {
    ex.format = IO.EXPORT_FORMATS.find((f) => f.id === "png");
  }
  const size = baseExportSize();
  ex.ratio = size.w / size.h;
  syncExportDialog();
  setExportSize(size.w);
  el.dlg.showModal();
}

async function doExport() {
  if (!IO.hasNative()) return app.toast("Zapisywanie działa w aplikacji Cut Cut.", "error");
  const fmt = ex.format;
  const base = S.file.name.replace(/\.[^.]+$/, "");
  const path = await IO.pickSavePath(`${base}.${fmt.ext}`, fmt);
  if (!path) return;
  el.dlg.close();
  setBusy("Zapisywanie…");
  await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
  try {
    const { w, h } = ex;
    const px = renderRegion(cropRect(), w, h);
    if (!fmt.alpha) {
      // Spłaszczenie na białe tło.
      for (let i = 0; i < px.length; i += 4) {
        const a = px[i + 3] / 255;
        if (a === 1) continue;
        px[i] = px[i] * a + 255 * (1 - a);
        px[i + 1] = px[i + 1] * a + 255 * (1 - a);
        px[i + 2] = px[i + 2] * a + 255 * (1 - a);
        px[i + 3] = 255;
      }
    }
    if (fmt.mime) {
      const bytes = await IO.encodeInBrowser(px, w, h, fmt.mime, ex.quality / 100);
      await IO.saveImage(path, "encoded", w, h, bytes);
    } else {
      await IO.saveImage(path, fmt.id, w, h, px);
    }
    if (lib.active) lib.active.savedLen = S.history.length;
    app.toast(`Zapisano: ${IO.fileName(path)}`);
  } catch (err) {
    console.error(err);
    app.toast(`Nie udało się zapisać: ${err.message ?? err}`, "error");
  } finally {
    setBusy(false);
  }
}

/* ============================== Zdarzenia ============================== */

$("#ph-open").addEventListener("click", openDialog);
$("#ph-open-big").addEventListener("click", openDialog);
$("#ph-export").addEventListener("click", openExport);
el.undo.addEventListener("click", undo);
el.redo.addEventListener("click", redo);
$("#ph-zoom-in").addEventListener("click", () => zoomAt(1.25));
$("#ph-zoom-out").addEventListener("click", () => zoomAt(0.8));
el.zoom.addEventListener("click", fit);
for (const b of $$(".tool", el.root)) b.addEventListener("click", () => setTool(b.dataset.tool));
el.brush.addEventListener("input", () => setBrush(brushFromSlider(+el.brush.value)));

const compareBtn = $("#ph-compare");
const setCompare = (on) => {
  if (S.compare === on) return;
  S.compare = on;
  compareBtn.classList.toggle("active", on);
  requestRender();
};
compareBtn.addEventListener("pointerdown", () => setCompare(true));
for (const ev of ["pointerup", "pointerleave", "pointercancel"]) {
  compareBtn.addEventListener(ev, () => setCompare(false));
}

const isTyping = (t) => t.matches?.("input[type=number], input[type=text], textarea, select");

document.addEventListener("keydown", (e) => {
  if (app.current !== "photo" || el.dlg.open || isTyping(e.target)) return;
  const k = e.key.toLowerCase();
  if (e.ctrlKey && !e.altKey) {
    if (k === "z" && !e.shiftKey) { e.preventDefault(); undo(); }
    else if (k === "y" || (k === "z" && e.shiftKey)) { e.preventDefault(); redo(); }
    else if (k === "o") { e.preventDefault(); openDialog(); }
    else if (k === "w") { e.preventDefault(); if (lib.active) closeItem(lib.active); }
    else if (k === "s") { e.preventDefault(); openExport(); }
    else if (k === "0") { e.preventDefault(); fit(); }
    else if (k === "=" || k === "+") { e.preventDefault(); zoomAt(1.25); }
    else if (k === "-") { e.preventDefault(); zoomAt(0.8); }
    return;
  }
  if (e.altKey || e.metaKey) return;
  if (k === " ") {
    e.preventDefault();
    if (!S.space) { S.space = true; updateCursor(); }
  } else if (k === "v") setTool("move");
  else if (k === "c") setTool("crop");
  else if (k === "j") setTool("heal");
  else if (k === "b") setTool("draw");
  else if (k === "t") setTool("text");
  else if (k === "[") isInkTool(S.tool) ? setInkSize(Math.min(panelSize() - 1, panelSize() / 1.2)) : setBrush(S.brush / 1.2);
  else if (k === "]") isInkTool(S.tool) ? setInkSize(Math.max(panelSize() + 1, panelSize() * 1.2)) : setBrush(S.brush * 1.2);
  else if (k === "\\") setCompare(true);
  else if (k === "pageup") { e.preventDefault(); stepItem(-1); }
  else if (k === "pagedown") { e.preventDefault(); stepItem(1); }
  else if (k === "enter" && S.tool === "crop") applyCrop();
  else if (k === "escape" && S.tool === "crop") cancelCrop();
  else if ((k === "delete" || k === "backspace") && isInkTool(S.tool) && selMark()) { e.preventDefault(); deleteSel(); }
  else if (k === "escape" && isInkTool(S.tool) && selMark() && !S.drag) setSel(-1);
  else if (k === "escape" && S.stroke) { S.stroke = null; S.drag = null; requestRender(); }
  else if (k === "escape" && (S.drag?.kind === "ink" || S.drag?.kind === "erase")) {
    S.p.marks = structuredClone(S.drag.before.marks);
    S.drag = null;
    afterMarks();
  }
});

document.addEventListener("keyup", (e) => {
  if (e.key === " ") { S.space = false; updateCursor(); }
  if (e.key === "\\") setCompare(false);
});

// Przeciąganie plików na okno (dowolny obszar roboczy).
window.__TAURI__?.webview?.getCurrentWebview?.().onDragDropEvent((ev) => {
  const { type, paths } = ev.payload;
  if (type === "enter") {
    el.drop.hidden = !paths?.some(IO.isImagePath);
  } else if (type === "leave") {
    el.drop.hidden = true;
  } else if (type === "drop") {
    el.drop.hidden = true;
    const images = paths?.filter(IO.isImagePath) ?? [];
    if (images.length) openPaths(images);
  }
});

/* ============================== Start ============================== */

buildAdjustPane();
buildFilterPane();
buildCropPane();
buildDrawPane();
buildExportDialog();
$("#ph-crop-apply").addEventListener("click", applyCrop);
$("#ph-crop-cancel").addEventListener("click", cancelCrop);
setBrush(S.brush);
setTool("move");
syncControls();
updateChrome();
