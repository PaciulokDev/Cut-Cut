// Obszar roboczy „Wideo”: stan projektu, historia, autozapis, galeria.
//
// Pozostałe moduły (podgląd, oś czasu, panel właściwości, eksport) korzystają ze stanu V
// i rejestrują się przez onChange(fn) – wywoływane po każdej zmianie projektu.

import { tr } from "../i18n.js";
import * as M from "./model.js";
import * as IO from "./io.js";
import { createGallery } from "./gallery.js";
import { createCompositor } from "./gl.js";
import { createPlayer } from "./player.js";
import { createTimeline } from "./timeline.js";
import { createInspector, canvasForFormat } from "./inspector.js";
import { createExportDialog, saveFrame, saveAudio } from "./export.js";
import { createOverlayEditor, overlayPanel, TOOLS } from "./overlays.js";
import { kindDef } from "../photo/inkedit.js";

const KEY = "cutcut.video.project";
const HISTORY_MAX = 100;
const SAVE_DELAY = 500;

const $ = (s) => document.querySelector(s);
const app = () => window.CutCut;
const toast = (msg, kind) => app()?.toast(msg, kind);

/** Stan obszaru. `tool`: "select" albo rodzaj obiektu do rysowania. */
export const V = { p: M.newProject(), sel: null, history: [], future: [], tool: "select", ffmpegError: null };

/** Dane tylko w pamięci (nie trafiają do projektu): mediaId → { thumb, progress, preview }. */
const live = new Map();
const liveOf = (id) => live.get(id) ?? live.set(id, { thumb: null, progress: null, preview: null }).get(id);

/** Ścieżka do odtwarzania w podglądzie (kopia robocza, gdy jest gotowa). */
export const previewOf = (m) => live.get(m.id)?.preview ?? m.previewPath;

const listeners = new Set();
/** Rejestruje fn(reason) wywoływaną po zmianie projektu lub zaznaczenia. */
export function onChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

let saveTimer = 0;
function save() {
  clearTimeout(saveTimer);
  saveTimer = 0;
  try {
    localStorage.setItem(KEY, M.serialize(V.p));
  } catch (e) {
    console.warn("Autozapis projektu wideo nie powiódł się", e);
  }
}
function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(save, SAVE_DELAY);
}
window.addEventListener("beforeunload", () => saveTimer && save());

/** Czy zaznaczenie (id elementu albo „transition:<id klipu>”) nadal istnieje. */
const selExists = (p, sel) => !!M.findItem(p, sel.startsWith("transition:") ? sel.slice(11) : sel);

/** Odświeża wszystko, co zależy od projektu. */
export function changed(reason = "project") {
  if (V.sel && !selExists(V.p, V.sel)) V.sel = null;
  syncGallery();
  updateEmpty();
  updateHistoryButtons();
  timeline?.render();
  inspector?.render();
  overlays?.draw();
  if (reason !== "select") {
    layoutStage();
    player?.refresh();
  }
  updateTransport();
  if (exporter && $("#vd-export-dlg").open) exporter.sync();
  for (const fn of listeners) fn(reason);
}

/**
 * Zapisuje krok historii. `before` – wynik M.serialize(V.p) sprzed zmiany.
 * Wywoływane po każdej zmianie projektu (V.p już zmieniony).
 */
export function commit(before) {
  if (before === M.serialize(V.p)) return changed();
  V.history.push(before);
  if (V.history.length > HISTORY_MAX) V.history.shift();
  V.future = [];
  scheduleSave();
  changed();
}

/** Zmiana projektu z zapisem historii: edit(fn) – fn zmienia V.p. */
export function edit(fn) {
  const before = M.serialize(V.p);
  const res = fn(V.p);
  commit(before);
  return res;
}

function travel(from, to) {
  if (!from.length) return;
  to.push(M.serialize(V.p));
  const missing = new Map(V.p.media.map((m) => [m.id, m.missing]));
  V.p = M.restore(from.pop());
  // Stan „brak pliku” pochodzi z dysku, nie z historii.
  for (const m of V.p.media) if (missing.has(m.id)) m.missing = missing.get(m.id);
  scheduleSave();
  changed();
}
export const undo = () => travel(V.history, V.future);
export const redo = () => travel(V.future, V.history);

export function select(id) {
  V.sel = id;
  changed("select");
}

/* ============================== Galeria ============================== */

let gallery = null, exporter = null;
const view = (m) => ({ ...m, ...liveOf(m.id) });

function syncGallery() {
  if (!gallery) return;
  const ids = new Set(V.p.media.map((m) => m.id));
  for (const id of gallery.ids()) if (!ids.has(id)) gallery.remove(id);
  for (const m of V.p.media) gallery.add(view(m));
}

function refreshTile(id) {
  const m = M.mediaOf(V.p, id);
  if (m) gallery?.update(view(m));
}

const pending = new Set();
const keyOf = (path) => path.replace(/\\/g, "/").toLowerCase();

/** Dodaje pliki do galerii; pomija duplikaty i nieobsługiwane formaty. Zwraca dodane media. */
export async function addPaths(paths) {
  const fresh = [];
  let unsupported = 0;
  for (const path of paths) {
    if (!IO.isMediaPath(path)) {
      unsupported++;
      continue;
    }
    if (pending.has(keyOf(path)) || V.p.media.some((m) => IO.samePath(m.path, path))) continue;
    if (fresh.some((p) => IO.samePath(p, path))) continue;
    pending.add(keyOf(path));
    fresh.push(path);
  }
  if (unsupported && !fresh.length) toast(tr("Tego formatu nie da się otworzyć w obszarze Wideo."), "error");
  if (!fresh.length) return [];

  const infos = await Promise.all(fresh.map((path) =>
    IO.probe(path).then((info) => ({ ...info, path }), (e) => {
      toast(tr`Nie można otworzyć ${IO.fileName(path)}: ${IO.errText(e)}`, "error");
      return null;
    })));
  fresh.forEach((p) => pending.delete(keyOf(p)));

  const before = M.serialize(V.p);
  const added = infos.filter(Boolean).filter((i) => !V.p.media.some((m) => IO.samePath(m.path, i.path)))
    .map((info) => M.addMedia(V.p, info));
  if (!added.length) return [];
  commit(before);
  added.forEach(prepare);
  gallery?.select(added[added.length - 1].id);
  return added;
}

/** W tle: miniatura i kopia robocza do podglądu. */
function prepare(m) {
  const id = m.id, path = m.path, L = liveOf(id);
  if (m.kind === "video" && !L.thumb) {
    IO.thumbs(path, [m.duration * 0.1], 72).then((files) => {
      if (files?.[0]) {
        L.thumb = IO.assetUrl(files[0]);
        refreshTile(id);
      }
    }, () => {});
  }
  if (L.preview) return;
  IO.proxy(path, (p) => {
    L.progress = p;
    refreshTile(id);
  }).then((previewPath) => {
    L.preview = previewPath;
    L.progress = null;
    const cur = M.mediaOf(V.p, id);
    if (cur && cur.previewPath !== previewPath) {
      cur.previewPath = previewPath;
      scheduleSave();
    }
    refreshTile(id);
    for (const fn of listeners) fn("media");
  }, (e) => {
    L.progress = null;
    refreshTile(id);
    toast(tr`Podgląd ${IO.fileName(path)} niedostępny: ${IO.errText(e)}`, "error");
  });
}

const usedBy = (p, id) => [...p.v1, ...p.a1, ...p.a2].filter((x) => x.media === id);

/** Usuwa plik z galerii (i z osi czasu – po potwierdzeniu). */
export async function removeMedia(id) {
  const m = M.mediaOf(V.p, id);
  if (!m) return;
  if (usedBy(V.p, id).length &&
      !(await IO.ask(tr`Plik „${IO.fileName(m.path)}” jest użyty na osi czasu. Usunąć go razem z klipami?`, tr("Usuń z projektu"), tr("Usuń")))) {
    return;
  }
  edit((p) => {
    for (const x of usedBy(p, id)) M.removeItem(p, x.id);
    p.media = p.media.filter((x) => x.id !== id);
  });
}

/** Dwuklik/Enter na kafelku: film na koniec V1, dźwięk na koniec A2. */
export function activateMedia(id) {
  const m = M.mediaOf(V.p, id);
  if (!m) return;
  if (m.missing) return toast(tr`Brak pliku: ${m.path}`, "error");
  const item = edit((p) => {
    if (m.kind === "video") return M.insertClip(p, id);
    const end = p.a2.reduce((t, a) => Math.max(t, a.start + (a.out - a.in) / a.speed), 0);
    return M.addAudio(p, "a2", id, end);
  });
  if (item) select(item.id);
}

export async function openDialog() {
  if (V.ffmpegError) return toast(V.ffmpegError, "error");
  const paths = await IO.pickMedia();
  if (paths) await addPaths(paths);
}

/* ============================== Oś czasu i odtwarzanie ============================== */

export let player = null, timeline = null, compositor = null, inspector = null, overlays = null;
/** Płótno projektu → piksele CSS podglądu (płótno edycji obiektów leży na całym podglądzie). */
const stageView = { toScreen: [1, 0, 0, 1, 0, 0], scale: 1 };

/** Akcje z panelu właściwości obsługiwane przez późniejsze moduły (eksport / wysyłka dźwięku). */
export const actions = {};

let liveBefore = null;
/** Zmiana z panelu: live – podgląd bez wpisu historii; inaczej jeden krok historii. */
function inspEdit(fn, live = false) {
  if (live) {
    liveBefore ??= M.serialize(V.p);
    fn(V.p);
    timeline?.render();
    inspector?.render();
    player?.refresh();
    updateTransport();
    return;
  }
  const before = liveBefore ?? M.serialize(V.p);
  liveBefore = null;
  fn(V.p);
  commit(before);
}

function onAction(name, id) {
  if (name === "detach") {
    edit((p) => M.detachAudio(p, id));
  } else if (name === "copyColorAll") {
    const src = M.findItem(V.p, id)?.item;
    if (src) edit((p) => p.v1.forEach((c) => (c.color = { ...src.color })));
    toast(tr("Kolory skopiowane na wszystkie klipy."));
  } else if (name === "compare") {
    player.bypassColor = id;
  } else if (name === "remove") {
    edit((p) => M.removeItem(p, id));
  } else if (actions[name]) {
    actions[name](id);
  }
}
let glCanvas = null, inkCanvas = null;

/** Dopasowuje płótno podglądu do miejsca (proporcje projektu, rozdzielczość ≤ projektu). */
function layoutStage() {
  const box = $("#vd-stage");
  if (!box || !compositor) return;
  const bw = box.clientWidth, bh = box.clientHeight;
  if (!bw || !bh) return;
  const { w, h } = V.p.canvas;
  const k = Math.min(bw / w, bh / h);
  const cw = Math.max(2, Math.floor(w * k)), ch = Math.max(2, Math.floor(h * k));
  for (const cv of [glCanvas, inkCanvas]) {
    Object.assign(cv.style, { width: `${cw}px`, height: `${ch}px`, left: `${(bw - cw) / 2}px`, top: `${(bh - ch) / 2}px` });
  }
  const s = cw / w;
  stageView.toScreen = [s, 0, 0, s, (bw - cw) / 2, (bh - ch) / 2];
  stageView.scale = s;
  const iw = Math.max(2, Math.min(w, Math.round(cw * devicePixelRatio))), ih = Math.max(2, Math.round((iw * h) / w));
  if (compositor.w !== iw || compositor.h !== ih) {
    compositor.resize(iw, ih);
    inkCanvas.width = iw;
    inkCanvas.height = ih;
  }
}

/** Warstwy nad obrazem: obiekty T1 (płótno edycji) i komunikat o brakującym pliku. */
function drawOverlays(t, state = {}) {
  overlays?.draw(t);
  const g = inkCanvas.getContext("2d");
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.clearRect(0, 0, inkCanvas.width, inkCanvas.height);
  if (state.missing) {
    g.fillStyle = "rgba(255,180,180,.9)";
    g.font = `600 ${Math.max(12, inkCanvas.height / 22)}px "Segoe UI", sans-serif`;
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillText(tr("Brak pliku źródłowego"), inkCanvas.width / 2, inkCanvas.height / 2);
  }
}

const pad2 = (n) => String(n).padStart(2, "0");
/** Czas „mm:ss.ff” (ff – klatka w sekundzie). */
export function fmtTime(t, fps) {
  t = Math.max(0, t + 1e-6);
  const s = Math.floor(t);
  return `${pad2(Math.floor(s / 60))}:${pad2(s % 60)}.${pad2(Math.floor((t - s) * fps))}`;
}

function updateTransport() {
  if (!player) return;
  const fps = V.p.canvas.fps || 30;
  $("#vd-time-cur").textContent = fmtTime(player.time, fps);
  $("#vd-time-dur").textContent = fmtTime(M.duration(V.p), fps);
  const btn = $("#vd-play");
  btn.querySelector("use").setAttribute("href", player.playing ? "#i-pause" : "#i-play");
  btn.classList.toggle("on", player.playing);
  const empty = !V.p.v1.length;
  for (const id of ["vd-play", "vd-start", "vd-end", "vd-prev", "vd-next", "vd-split"]) $(`#${id}`).disabled = empty;
  $("#vd-delete").disabled = !V.sel;
  $("#vd-export").disabled = empty;
  $("#vd-frame").disabled = empty;
}

export async function seekTo(t) {
  const done = player.seek(t);
  timeline?.updatePlayhead();
  updateTransport();
  await done;
  timeline?.updatePlayhead();
  updateTransport();
}

/** Cięcie pod głowicą: zaznaczony element (jeśli głowica na nim), w przeciwnym razie klip V1. */
export function splitAtPlayhead() {
  const t = player.time;
  const f = V.sel && M.findItem(V.p, V.sel);
  let id = null;
  if (f && f.track !== "v1") {
    const len = f.track === "t1" ? f.item.duration : (f.item.out - f.item.in) / f.item.speed;
    if (t > f.item.start && t < f.item.start + len) id = f.item.id;
  }
  const before = M.serialize(V.p);
  const r = M.splitAt(V.p, t, id);
  if (!r) return toast(tr("Tu nie da się ciąć – głowica musi być wewnątrz klipu."));
  V.sel = r[1].id;
  commit(before);
}

export function removeSelected() {
  if (!V.sel) return;
  const sel = V.sel;
  edit((p) => {
    if (sel.startsWith("transition:")) M.setTransition(p, sel.slice(11), "none");
    else M.removeItem(p, sel);
  });
}

/** Upuszczenie kafelka galerii na oś: film → V1 w miejscu, dźwięk → A2 (lub A1) w czasie t. */
export function dropMedia(mediaId, track, t, index) {
  const m = M.mediaOf(V.p, mediaId);
  if (!m) return;
  if (m.missing) return toast(tr`Brak pliku: ${m.path}`, "error");
  const audioTrack = track === "a1" ? "a1" : "a2";
  const toAudio = m.kind === "audio" || ((track === "a1" || track === "a2") && m.hasAudio);
  const item = edit((p) => (toAudio ? M.addAudio(p, audioTrack, mediaId, t) : M.insertClip(p, mediaId, index ?? p.v1.length)));
  if (item) select(item.id);
}

function setupPlayback() {
  const stage = $("#vd-stage");
  glCanvas = document.createElement("canvas");
  glCanvas.className = "vd-gl";
  inkCanvas = document.createElement("canvas");
  inkCanvas.className = "vd-ink";
  const editCanvas = document.createElement("canvas");
  editCanvas.className = "vd-edit";
  stage.prepend(glCanvas, inkCanvas, editCanvas);
  compositor = createCompositor(glCanvas);
  player = createPlayer({
    compositor,
    getProject: () => V.p,
    srcOf: (m) => IO.assetUrl(previewOf(m)),
    drawOverlays,
    onTime: (t) => {
      timeline?.updatePlayhead();
      if (player?.playing) timeline?.scrollToTime(t);
      updateTransport();
    },
    onEnded: updateTransport,
  });
  new ResizeObserver(() => {
    layoutStage();
    if (!player.playing) player.refresh();
  }).observe(stage);

  overlays = createOverlayEditor({
    canvas: editCanvas,
    textarea: $("#vd-text-edit"),
    getProject: () => V.p,
    getTime: () => player.time,
    view: () => stageView,
    edit: inspEdit,
    onSelect: (id) => {
      if (id !== V.sel) select(id);
    },
    getSelected: () => V.sel,
  });
  buildTools();

  inspector = createInspector($("#vd-insp-body"), {
    getProject: () => V.p,
    getSelection: () => V.sel,
    edit: inspEdit,
    onAction,
    getFrame: (clipId) => player.decks.find((d) => d.clipId === clipId && d.el.readyState >= 2)?.el ?? null,
    head: $("#vd-inspector .panel-head"),
  });
  inspector.extra.t1 = (id) => overlayPanel(inspector.ui, id, { getProject: () => V.p, edit: inspEdit, onAction, editor: overlays });

  let dragBefore = null;
  timeline = createTimeline($("#vd-timeline"), {
    getProject: () => V.p,
    getTime: () => player.time,
    getSelected: () => V.sel,
    onSeek: (t) => seekTo(t),
    onSelect: (id) => select(id),
    onBegin: () => (dragBefore = M.serialize(V.p)),
    onLive: () => player.refresh(),
    onCommit: () => {
      if (dragBefore != null) commit(dragBefore);
      dragBefore = null;
    },
    onDropMedia: dropMedia,
  });

  const click = (id, fn) => $(`#${id}`).addEventListener("click", fn);
  click("vd-play", async () => {
    await player.toggle();
    updateTransport();
  });
  click("vd-start", () => seekTo(0));
  click("vd-end", () => seekTo(M.duration(V.p)));
  click("vd-prev", () => player.step(-1).then(updateTransport));
  click("vd-next", () => player.step(1).then(updateTransport));
  click("vd-split", splitAtPlayhead);
  click("vd-delete", removeSelected);
  click("vd-zoom-in", () => timeline.setZoom(timeline.zoom * 1.25));
  click("vd-zoom-out", () => timeline.setZoom(timeline.zoom / 1.25));
  $("#vd-vol").addEventListener("input", (e) => player.setMasterVolume(e.target.value / 100));

  // Zmiana zakładki zatrzymuje odtwarzanie.
  document.addEventListener("workspacechange", (e) => {
    if (e.detail !== "video") {
      player.pause();
      updateTransport();
      closeMenu();
      // Okno modalne w ukrytym obszarze blokowałoby całą stronę (Ctrl+1/2/3 działa mimo okna).
      const dlg = $("#vd-export-dlg");
      if (dlg.open) {
        if (exporter?.busy) {
          toast(tr("Trwa eksport filmu – poczekaj albo anuluj."));
          app()?.activate("video");
        } else dlg.close();
      }
    } else requestAnimationFrame(() => changed());
  });
}

/** Narzędzia rysowania nad podglądem: zaznaczanie + rodzaje obiektów. */
function buildTools() {
  const box = $("#vd-tools");
  const items = [{ id: null, label: tr("Zaznaczanie (V)"), icon: "i-pointer" },
    ...TOOLS.map((id) => ({ id, label: `${kindDef(id).label}${id === "text" ? " (T)" : ""}`, icon: kindDef(id).icon }))];
  for (const it of items) {
    const b = document.createElement("button");
    b.className = "tb-icon";
    b.dataset.tool = it.id ?? "";
    b.title = tr`${it.label} – nowy obiekt pojawia się w bieżącej chwili na 3 s`;
    if (!it.id) b.title = it.label;
    b.innerHTML = `<svg class="ico"><use href="#${it.icon}"/></svg>`;
    b.addEventListener("click", () => setTool(it.id));
    box.appendChild(b);
  }
  setTool(null);
}

export function setTool(kind) {
  overlays.setTool(kind);
  V.tool = kind ?? "select";
  for (const b of $("#vd-tools").children) b.classList.toggle("active", (b.dataset.tool || null) === (kind ?? null));
}

async function togglePlay() {
  await player.toggle();
  updateTransport();
}

/* ============================== Widok ============================== */

function updateEmpty() {
  const box = $("#vd-empty");
  if (!box) return;
  box.hidden = V.p.v1.length > 0 && !V.ffmpegError;
  const title = $("#vd-empty-title"), sub = $("#vd-empty-sub");
  $("#vd-add-big").hidden = !!V.ffmpegError;
  $("#vd-empty-formats").hidden = !!V.ffmpegError;
  if (V.ffmpegError) {
    title.textContent = tr("Obszar Wideo potrzebuje programu FFmpeg");
    sub.textContent = V.ffmpegError;
  } else if (V.p.media.length) {
    title.textContent = tr("Dodaj klip na oś czasu");
    sub.textContent = tr("Kliknij dwukrotnie plik w galerii albo przeciągnij go na oś czasu");
  } else {
    title.textContent = tr("Dodaj filmy, aby zacząć");
    sub.textContent = tr("lub przeciągnij pliki w to miejsce – można kilka naraz");
  }
}

function updateHistoryButtons() {
  const u = $("#vd-undo"), r = $("#vd-redo");
  if (u) u.disabled = !V.history.length;
  if (r) r.disabled = !V.future.length;
}

const isTyping = (t) => t.closest?.("input, textarea, select, [contenteditable]");

/** Skróty obsługiwane przez późniejsze moduły (np. eksport – Ctrl+E). */
export const shortcuts = {};

/* ============================== Menu, klatka, dźwięk ============================== */

let menuEl = null;
function closeMenu() {
  menuEl?.remove();
  menuEl = null;
}
/** Menu pod przyciskiem: items [{ act, icon, label, run }]. */
function popMenu(anchor, items) {
  const again = menuEl?.dataset.for === anchor.id;
  closeMenu();
  if (again && anchor.id) return;
  const m = document.createElement("div");
  m.className = "vd-menu";
  m.setAttribute("role", "menu");
  m.dataset.for = anchor.id ?? "";
  for (const it of items) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "vd-menu-item";
    b.dataset.act = it.act;
    b.setAttribute("role", "menuitem");
    b.innerHTML = `<svg class="ico"><use href="#${it.icon}"/></svg>`;
    b.append(it.label);
    b.addEventListener("click", () => {
      closeMenu();
      it.run();
    });
    m.append(b);
  }
  document.body.append(m);
  const r = anchor.getBoundingClientRect(), w = m.offsetWidth, h = m.offsetHeight;
  m.style.left = `${Math.max(8, Math.min(r.right - w, innerWidth - w - 8))}px`;
  m.style.top = `${r.bottom + 6 + h > innerHeight - 8 ? r.top - h - 6 : r.bottom + 6}px`;
  menuEl = m;
  m.querySelector("button")?.focus();
}
document.addEventListener("pointerdown", (e) => {
  if (menuEl && !menuEl.contains(e.target) && !e.target.closest?.(`#${menuEl.dataset.for || "-"}`)) closeMenu();
}, true);
document.addEventListener("keydown", (e) => {
  if (menuEl && e.key === "Escape") {
    e.stopPropagation();
    closeMenu();
  }
}, true);

/** Zasłona „trwa…” nad podglądem na czas fn. */
async function busy(text, fn) {
  $("#vd-busy-text").textContent = text;
  $("#vd-busy").hidden = false;
  try {
    return await fn();
  } finally {
    $("#vd-busy").hidden = true;
  }
}
const ffmpegOk = () => (V.ffmpegError ? (toast(V.ffmpegError, "error"), false) : true);

/** Bieżąca klatka: na pulpit, „Zapisz jako…” albo do obszaru Zdjęcia. */
export async function exportFrame(where) {
  if (!ffmpegOk() || !V.p.v1.length) return null;
  player?.pause();
  const t = player ? player.time : 0;
  try {
    return await busy(tr("Zapisywanie klatki…"), () => saveFrame(V.p, t, where));
  } catch (e) {
    toast(IO.errText(e), "error");
    return null;
  }
}

const audioScope = (id) => (M.findItem(V.p, id)?.track === "v1" ? { kind: "clip", id } : { kind: "item", id });

function exportAudioMenu(id) {
  const anchor = document.activeElement?.closest?.("button") ?? $("#vd-insp-body");
  const run = (where, format) => async () => {
    if (!ffmpegOk()) return;
    try {
      await saveAudio(V.p, audioScope(id), where, format, (fn) => busy(tr("Zapisywanie dźwięku…"), fn));
    } catch (e) {
      toast(IO.errText(e), "error");
    }
  };
  popMenu(anchor, [
    { act: "desktop-wav", icon: "i-desktop", label: tr("Na pulpit – WAV"), run: run("desktop", "wav") },
    { act: "desktop-mp3", icon: "i-desktop", label: tr("Na pulpit – MP3"), run: run("desktop", "mp3") },
    { act: "saveAs", icon: "i-folder", label: tr("Zapisz jako…"), run: run("saveAs", "wav") },
  ]);
}

/**
 * Dźwięk klipu / elementu do obszaru Dźwięk i z powrotem. Klip z dźwiękiem w filmie najpierw
 * traci go na rzecz elementu A1; wynik z Dźwięku podmienia źródło tego elementu. Całość to
 * jeden krok historii; rezygnacja w Dźwięku nie zmienia projektu.
 */
export async function sendAudio(id) {
  if (!ffmpegOk()) return;
  const f = M.findItem(V.p, id);
  if (!f || f.track === "t1") return;
  const before = M.serialize(V.p);
  let itemId = id, detachedNow = null;
  if (f.track === "v1") {
    const linked = f.item.audioDetached ? V.p.a1.find((x) => x.fromClip === id) : null;
    if (linked) itemId = linked.id;
    else {
      const seq = V.p.seq;
      const it = M.detachAudio(V.p, id);
      if (!it) return toast(tr("Ten klip nie ma dźwięku."), "error");
      itemId = it.id;
      detachedNow = { clip: id, item: it.id, seq, seqAfter: V.p.seq };
      changed();
    }
  }
  const undoDetach = () => {
    if (!detachedNow) return;
    const c = M.findItem(V.p, detachedNow.clip)?.item;
    if (c) c.audioDetached = false;
    M.removeItem(V.p, detachedNow.item);
    if (V.p.seq === detachedNow.seqAfter) V.p.seq = detachedNow.seq;
    changed();
  };
  let back = null;
  try {
    const r = await saveAudio(V.p, { kind: "item", id: itemId }, "audio", "wav", (fn) => busy(tr("Przygotowywanie dźwięku…"), fn));
    back = r?.result ?? null;
  } catch (e) {
    toast(IO.errText(e), "error");
  }
  if (!back?.path) return undoDetach();
  let info;
  try {
    info = { ...(await IO.probe(back.path)), path: back.path };
  } catch (e) {
    toast(tr`Nie można otworzyć ${IO.fileName(back.path)}: ${IO.errText(e)}`, "error");
    return undoDetach();
  }
  if (!M.findItem(V.p, itemId)) return toast(tr("Element dźwięku został usunięty z osi czasu."), "error");
  const m = V.p.media.find((x) => IO.samePath(x.path, back.path)) ?? M.addMedia(V.p, info);
  M.replaceAudio(V.p, itemId, m.id);
  commit(before);
  prepare(m);
  app()?.activate("video");
}

/** Okno eksportu filmu (Ctrl+E). */
export function openExport() {
  if (V.ffmpegError) return toast(V.ffmpegError, "error");
  if (!V.p.v1.length) return toast(tr("Dodaj klip na oś czasu, aby wyeksportować film."), "error");
  player?.pause();
  exporter.open();
}

function bindUi() {
  setupPlayback();
  gallery = createGallery($("#vd-gallery"), {
    onActivate: activateMedia,
    onDragMedia: (phase, id, x, y) => timeline?.mediaDrag(phase, id, x, y),
    onRemove: removeMedia,
    onAdd: openDialog,
  });
  $("#vd-add").addEventListener("click", openDialog);
  $("#vd-add-big").addEventListener("click", openDialog);
  $("#vd-undo").addEventListener("click", undo);
  $("#vd-redo").addEventListener("click", redo);

  exporter = createExportDialog({
    dialog: $("#vd-export-dlg"),
    getProject: () => V.p,
    edit: (fn) => edit(fn),
    toast,
    canvasForFormat,
  });
  shortcuts.export = openExport;
  $("#vd-export").addEventListener("click", openExport);
  $("#vd-frame").addEventListener("click", (e) => popMenu(e.currentTarget, [
    { act: "desktop", icon: "i-desktop", label: tr("Zapisz na pulpicie"), run: () => exportFrame("desktop") },
    { act: "saveAs", icon: "i-folder", label: tr("Zapisz jako…"), run: () => exportFrame("saveAs") },
    { act: "photo", icon: "i-photo", label: tr("Otwórz w Zdjęciach"), run: () => exportFrame("photo") },
  ]));
  actions.exportAudio = exportAudioMenu;
  actions.sendAudio = sendAudio;

  document.addEventListener("keydown", (e) => {
    if (app()?.current !== "video" || isTyping(e.target) || document.querySelector(".ws-video dialog[open]")) return;
    const k = e.key.toLowerCase();
    if (e.ctrlKey && !e.altKey) {
      if (k === "z" && !e.shiftKey) undo();
      else if (k === "y" || (k === "z" && e.shiftKey)) redo();
      else if (k === "o") openDialog();
      else if (k === "e") shortcuts.export?.();
      else return;
      e.preventDefault();
      return;
    }
    if (e.altKey || e.metaKey || !player) return;
    if (e.key === " ") togglePlay();
    else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      const dir = e.key === "ArrowLeft" ? -1 : 1;
      if (e.shiftKey) {
        player.pause();
        seekTo(player.time + dir);
      } else player.step(dir).then(updateTransport);
    } else if (e.key === "Home") seekTo(0);
    else if (e.key === "End") seekTo(M.duration(V.p));
    else if (k === "s") splitAtPlayhead();
    else if (e.key === "Delete" || e.key === "Backspace") removeSelected();
    else if (e.key === "+" || e.key === "=") timeline.setZoom(timeline.zoom * 1.25);
    else if (e.key === "-") timeline.setZoom(timeline.zoom / 1.25);
    else if (e.key === "\\" && !e.repeat) player.bypassColor = true;
    else if (e.key === "Escape" && overlays.keyDown(e)) setTool(null);
    else if (k === "v") setTool(null);
    else if (k === "t") setTool("text");
    else return;
    e.preventDefault();
  });
  document.addEventListener("keyup", (e) => {
    if (e.key === "\\" && player?.bypassColor) player.bypassColor = false;
  });

  // Przeciąganie plików na okno – tylko gdy aktywny jest obszar Wideo.
  const drop = $("#vd-drop");
  window.__TAURI__?.webview?.getCurrentWebview?.().onDragDropEvent((ev) => {
    const { type, paths } = ev.payload;
    if (app()?.current !== "video") return;
    if (type === "enter") drop.hidden = !paths?.some(IO.isMediaPath) || !!V.ffmpegError;
    else if (type === "leave") drop.hidden = true;
    else if (type === "drop") {
      drop.hidden = true;
      if (V.ffmpegError) return toast(V.ffmpegError, "error");
      const media = paths?.filter(IO.isMediaPath) ?? [];
      if (media.length) addPaths(media);
      else if (paths?.length) toast(tr("Tego formatu nie da się otworzyć w obszarze Wideo."), "error");
    }
  });
}

/** Wczytuje zapisany projekt; pliki, których już nie ma, są oznaczone. */
async function restoreSaved() {
  const json = localStorage.getItem(KEY);
  if (!json) return;
  V.p = M.restore(json);
  await Promise.all(V.p.media.map((m) =>
    IO.probe(m.path).then(() => (m.missing = false), () => (m.missing = true))));
  changed();
  V.p.media.filter((m) => !m.missing).forEach(prepare);
}

async function boot() {
  bindUi();
  try {
    if (!window.__TAURI__) throw tr("Obszar Wideo działa tylko w aplikacji Cut Cut.");
    await IO.ffmpegStatus();
  } catch (e) {
    V.ffmpegError = IO.errText(e);
  }
  if (!V.ffmpegError) await restoreSaved();
  changed();
}

/** Gotowość obszaru (testy czekają na nią). */
export const ready = boot();
