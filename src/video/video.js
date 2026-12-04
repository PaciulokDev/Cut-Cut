// Obszar roboczy „Wideo”: stan projektu, historia, autozapis, galeria.
//
// Pozostałe moduły (podgląd, oś czasu, panel właściwości, eksport) korzystają ze stanu V
// i rejestrują się przez onChange(fn) – wywoływane po każdej zmianie projektu.

import * as M from "./model.js";
import * as IO from "./io.js";
import { createGallery } from "./gallery.js";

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

/** Odświeża wszystko, co zależy od projektu. */
export function changed(reason = "project") {
  if (V.sel && !M.findItem(V.p, V.sel)) V.sel = null;
  syncGallery();
  updateEmpty();
  updateHistoryButtons();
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

let gallery = null;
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
  if (unsupported && !fresh.length) toast("Tego formatu nie da się otworzyć w obszarze Wideo.", "error");
  if (!fresh.length) return [];

  const infos = await Promise.all(fresh.map((path) =>
    IO.probe(path).then((info) => ({ ...info, path }), (e) => {
      toast(`Nie można otworzyć ${IO.fileName(path)}: ${IO.errText(e)}`, "error");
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
    toast(`Podgląd ${IO.fileName(path)} niedostępny: ${IO.errText(e)}`, "error");
  });
}

const usedBy = (p, id) => [...p.v1, ...p.a1, ...p.a2].filter((x) => x.media === id);

/** Usuwa plik z galerii (i z osi czasu – po potwierdzeniu). */
export async function removeMedia(id) {
  const m = M.mediaOf(V.p, id);
  if (!m) return;
  if (usedBy(V.p, id).length &&
      !(await IO.ask(`Plik „${IO.fileName(m.path)}” jest użyty na osi czasu. Usunąć go razem z klipami?`, "Usuń z projektu", "Usuń"))) {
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
  if (m.missing) return toast(`Brak pliku: ${m.path}`, "error");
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

/* ============================== Widok ============================== */

function updateEmpty() {
  const box = $("#vd-empty");
  if (!box) return;
  box.hidden = V.p.v1.length > 0 && !V.ffmpegError;
  const title = $("#vd-empty-title"), sub = $("#vd-empty-sub");
  $("#vd-add-big").hidden = !!V.ffmpegError;
  $("#vd-empty-formats").hidden = !!V.ffmpegError;
  if (V.ffmpegError) {
    title.textContent = "Obszar Wideo potrzebuje programu FFmpeg";
    sub.textContent = V.ffmpegError;
  } else if (V.p.media.length) {
    title.textContent = "Dodaj klip na oś czasu";
    sub.textContent = "Kliknij dwukrotnie plik w galerii albo przeciągnij go na oś czasu";
  } else {
    title.textContent = "Dodaj filmy, aby zacząć";
    sub.textContent = "lub przeciągnij pliki w to miejsce – można kilka naraz";
  }
}

function updateHistoryButtons() {
  const u = $("#vd-undo"), r = $("#vd-redo");
  if (u) u.disabled = !V.history.length;
  if (r) r.disabled = !V.future.length;
}

const isTyping = (t) => t.closest?.("input, textarea, select, [contenteditable]");

function bindUi() {
  gallery = createGallery($("#vd-gallery"), {
    onActivate: activateMedia,
    onRemove: removeMedia,
    onAdd: openDialog,
  });
  $("#vd-add").addEventListener("click", openDialog);
  $("#vd-add-big").addEventListener("click", openDialog);
  $("#vd-undo").addEventListener("click", undo);
  $("#vd-redo").addEventListener("click", redo);

  document.addEventListener("keydown", (e) => {
    if (app()?.current !== "video" || isTyping(e.target) || document.querySelector(".ws-video dialog[open]")) return;
    const k = e.key.toLowerCase();
    if (e.ctrlKey && !e.altKey) {
      if (k === "z" && !e.shiftKey) undo();
      else if (k === "y" || (k === "z" && e.shiftKey)) redo();
      else if (k === "o") openDialog();
      else return;
      e.preventDefault();
    }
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
      else if (paths?.length) toast("Tego formatu nie da się otworzyć w obszarze Wideo.", "error");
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
    if (!window.__TAURI__) throw "Obszar Wideo działa tylko w aplikacji Cut Cut.";
    await IO.ffmpegStatus();
  } catch (e) {
    V.ffmpegError = IO.errText(e);
  }
  if (!V.ffmpegError) await restoreSaved();
  changed();
}

/** Gotowość obszaru (testy czekają na nią). */
export const ready = boot();
