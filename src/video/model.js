// Model projektu wideo – czyste funkcje bez DOM.
//
// Ścieżki: V1 – klipy jeden za drugim (bez przerw, przejścia nakładają sąsiadów),
// T1 – tekst i obiekty w czasie, A1 – odłączony dźwięk klipów, A2 – dodatkowy dźwięk.
// Czas w sekundach. Funkcje zmieniają projekt w miejscu i zwracają wynik.
import { tr } from "../i18n.js";

export const TRANSITIONS = [
  { id: "none", label: tr("Brak") },
  { id: "fade", label: tr("Przenikanie") },
  { id: "fadeblack", label: tr("Przez czerń") },
  { id: "fadewhite", label: tr("Przez biel") },
  { id: "wipeleft", label: tr("Wycieranie w lewo") },
  { id: "wiperight", label: tr("Wycieranie w prawo") },
  { id: "slideleft", label: tr("Przesunięcie w lewo") },
  { id: "slideright", label: tr("Przesunięcie w prawo") },
  { id: "circleopen", label: tr("Koło") },
];
export const FITS = [
  { id: "fit", label: tr("Dopasuj") },
  { id: "fill", label: tr("Wypełnij") },
  { id: "blur", label: tr("Rozmyte tło") },
];
export const EDGES = ["none", "black", "white"];
export const STD_FPS = [23.976, 24, 25, 29.97, 30, 50, 59.94, 60];
export const DEFAULT_COLOR = { bright: 0, contrast: 0, gamma: 100, sat: 0, temp: 0, tint: 0, filter: "none", filterStrength: 100 };

export const SPEED_MIN = 0.25, SPEED_MAX = 4;
export const VOLUME_MAX = 2;
export const TRANS_MIN = 0.2, TRANS_MAX = 2, TRANS_DEFAULT = 0.5;
export const OVERLAY_DEFAULT = 3;

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const even = (v) => Math.max(2, Math.floor(v) & ~1);

export function newProject() {
  return {
    seq: 0,
    canvas: { w: 1920, h: 1080, fps: 30, auto: true },
    media: [],
    v1: [],
    t1: [],
    a1: [],
    a2: [],
    intro: { type: "none", duration: 0.5 },
    outro: { type: "none", duration: 0.5 },
  };
}

const nextId = (p, prefix) => `${prefix}${++p.seq}`;
export const mediaOf = (p, id) => p.media.find((m) => m.id === id) ?? null;
const frame = (p) => 1 / (p.canvas.fps || 30);

/** Element o danym id na dowolnej ścieżce: { item, track, index } albo null. */
export function findItem(p, id) {
  for (const track of ["v1", "t1", "a1", "a2"]) {
    const index = p[track].findIndex((x) => x.id === id);
    if (index >= 0) return { item: p[track][index], track, index };
  }
  return null;
}

const nearestFps = (fps) => STD_FPS.reduce((best, f) => (Math.abs(f - fps) <= Math.abs(best - fps) ? f : best), STD_FPS[0]);

/** Dodaje plik (opis z `media_probe` + `previewPath`) do galerii. */
export function addMedia(p, info) {
  const v = info.video;
  const m = {
    id: nextId(p, "m"),
    path: info.path,
    previewPath: info.previewPath ?? info.path,
    kind: v ? "video" : "audio",
    duration: info.duration,
    w: v?.w ?? 0,
    h: v?.h ?? 0,
    fps: v?.fps ?? 0,
    hasAudio: !!info.audio,
    missing: false,
  };
  p.media.push(m);
  return m;
}

export const clipLen = (c) => (c.out - c.in) / c.speed;

/** Efektywna długość przejścia do klipu `index` (ograniczona połową sąsiadów). */
export function effTransition(p, index) {
  if (index <= 0) return 0;
  const c = p.v1[index], t = c?.transition;
  if (!t || t.type === "none") return 0;
  return Math.min(t.duration, clipLen(p.v1[index - 1]) / 2, clipLen(c) / 2);
}

/** Położenie klipów V1 na osi: [{ clip, start, end, trans }]. */
export function layout(p) {
  let end = 0;
  return p.v1.map((clip, i) => {
    const trans = effTransition(p, i);
    const start = end - trans;
    end = start + clipLen(clip);
    return { clip, start, end, trans };
  });
}

export function duration(p) {
  const l = layout(p);
  return l.length ? l[l.length - 1].end : 0;
}

const localTime = (e, t) => e.clip.in + (t - e.start) * e.clip.speed;

/** Co widać w chwili t: klip a (i klip b w przejściu), postęp przejścia 0 = a, 1 = b. */
export function activeAt(p, t) {
  const l = layout(p);
  if (!l.length) return null;
  const tt = clamp(t, 0, l[l.length - 1].end - 1e-9);
  for (let k = 1; k < l.length; k++) {
    const e = l[k];
    if (e.trans > 0 && tt >= e.start && tt < e.start + e.trans) {
      const prev = l[k - 1];
      return {
        a: { clip: prev.clip, local: localTime(prev, tt) },
        b: { clip: e.clip, local: localTime(e, tt) },
        transition: e.clip.transition.type,
        progress: (tt - e.start) / e.trans,
      };
    }
  }
  let e = l[0];
  for (const x of l) if (x.start <= tt) e = x;
  return { a: { clip: e.clip, local: localTime(e, tt) }, b: null, transition: null, progress: 0 };
}

/* ------------------------------ V1 ------------------------------ */

/**
 * Kanwa „jak materiał” (canvas.auto): rozmiar i FPS pierwszego klipu V1. Wybór formatu,
 * rozdzielczości albo FPS w panelu Projekt wyłącza tryb; pusta oś włącza go z powrotem,
 * więc nowy montaż zawsze zaczyna od proporcji materiału.
 */
export function fitCanvas(p) {
  if (!p.v1.length) {
    p.canvas.auto = true;
    return;
  }
  if (!p.canvas.auto) return;
  const m = mediaOf(p, p.v1[0].media);
  if (m?.kind === "video" && m.w > 0 && m.h > 0) {
    p.canvas = { w: even(m.w), h: even(m.h), fps: nearestFps(m.fps || 30), auto: true };
  }
}

export function insertClip(p, mediaId, index = p.v1.length) {
  const m = mediaOf(p, mediaId);
  if (!m) return null;
  const c = {
    id: nextId(p, "c"),
    media: mediaId,
    in: 0,
    out: m.duration,
    speed: 1,
    volume: 1,
    fadeIn: 0,
    fadeOut: 0,
    fit: "fit",
    color: { ...DEFAULT_COLOR },
    audioDetached: false,
    transition: { type: "none", duration: TRANS_DEFAULT },
  };
  p.v1.splice(clamp(index, 0, p.v1.length), 0, c);
  fitCanvas(p);
  return c;
}

export function moveClip(p, id, toIndex) {
  const i = p.v1.findIndex((c) => c.id === id);
  if (i < 0) return;
  const [c] = p.v1.splice(i, 1);
  p.v1.splice(clamp(toIndex, 0, p.v1.length), 0, c);
  fitCanvas(p);
}

/** Tnie element w chwili t (id albo klip V1 pod t). Kawałki ≥ 1 klatka. */
export function splitAt(p, t, id = null) {
  const eps = 1e-9, min = frame(p);
  let found = id ? findItem(p, id) : null;
  if (!id) {
    const l = layout(p);
    const e = [...l].reverse().find((x) => x.start <= t && t < x.end);
    if (!e) return null;
    found = findItem(p, e.clip.id);
  }
  if (!found) return null;
  const { item, track, index } = found;
  let start, len;
  if (track === "v1") {
    const e = layout(p)[index];
    start = e.start;
    len = e.end - e.start;
  } else {
    start = item.start;
    len = track === "t1" ? item.duration : clipLen(item);
  }
  const off = t - start;
  if (off < min - eps || len - off < min - eps) return null;
  const second = structuredClone(item);
  second.id = nextId(p, track === "t1" ? "o" : track === "v1" ? "c" : "x");
  if (track === "t1") {
    item.duration = off;
    second.start = t;
    second.duration = len - off;
  } else {
    const local = item.in + off * item.speed;
    item.out = local;
    second.in = local;
    if (track === "v1") second.transition = { type: "none", duration: TRANS_DEFAULT };
    else second.start = t;
  }
  p[track].splice(index + 1, 0, second);
  return [item, second];
}

/** Przycinanie: nowa krawędź w czasie źródła, w granicach pliku, ≥ 1 klatka na osi. */
export function setClipEdge(p, id, edge, srcTime) {
  const f = findItem(p, id);
  if (!f || !("in" in f.item)) return;
  const c = f.item, dur = mediaOf(p, c.media)?.duration ?? c.out;
  const minLen = frame(p) * c.speed;
  if (edge === "in") c.in = clamp(srcTime, 0, c.out - minLen);
  else c.out = clamp(srcTime, c.in + minLen, Math.max(dur, c.in + minLen));
}

function edit(p, id, fn) {
  const f = findItem(p, id);
  if (f) fn(f.item);
}
export const setSpeed = (p, id, v) => edit(p, id, (x) => (x.speed = clamp(v, SPEED_MIN, SPEED_MAX)));
export const setVolume = (p, id, v) => edit(p, id, (x) => (x.volume = clamp(v, 0, VOLUME_MAX)));
export function setTransition(p, id, type, dur) {
  edit(p, id, (c) => {
    c.transition = { type, duration: clamp(dur ?? c.transition?.duration ?? TRANS_DEFAULT, TRANS_MIN, TRANS_MAX) };
  });
}

export function removeItem(p, id) {
  const f = findItem(p, id);
  if (!f) return;
  p[f.track].splice(f.index, 1);
  if (f.track === "v1") fitCanvas(p);
}

/* ------------------------------ A1 / A2 ------------------------------ */

function audioItem(p, mediaId, start, from = null) {
  const m = mediaOf(p, mediaId);
  return {
    id: nextId(p, "x"),
    media: mediaId,
    in: from ? from.in : 0,
    out: from ? from.out : m?.duration ?? 0,
    start: Math.max(0, start),
    speed: from ? from.speed : 1,
    volume: from ? from.volume : 1,
    fadeIn: from ? from.fadeIn : 0,
    fadeOut: from ? from.fadeOut : 0,
    fromClip: from ? from.id : null,
  };
}

/** Odłącza dźwięk klipu: nowy element A1 w tym samym miejscu, klip milknie. */
export function detachAudio(p, clipId) {
  const i = p.v1.findIndex((c) => c.id === clipId);
  const c = p.v1[i];
  if (!c || c.audioDetached || !mediaOf(p, c.media)?.hasAudio) return null;
  const item = audioItem(p, c.media, layout(p)[i].start, c);
  c.audioDetached = true;
  p.a1.push(item);
  return item;
}

export function addAudio(p, track, mediaId, start) {
  const item = audioItem(p, mediaId, start);
  p[track === "a1" ? "a1" : "a2"].push(item);
  return item;
}

/** Podmienia źródło elementu dźwięku (np. wynik z obszaru Dźwięk) – w tym samym miejscu osi. */
export function replaceAudio(p, itemId, mediaId) {
  const f = findItem(p, itemId), m = mediaOf(p, mediaId);
  if (!f || !m) return;
  Object.assign(f.item, { media: mediaId, in: 0, out: m.duration, speed: 1, volume: 1, fadeIn: 0, fadeOut: 0 });
}

export function moveItem(p, id, start) {
  edit(p, id, (x) => {
    if ("start" in x) x.start = Math.max(0, start);
  });
}

/* ------------------------------ T1 ------------------------------ */

export function addOverlay(p, mark, start, dur = OVERLAY_DEFAULT) {
  const o = { id: nextId(p, "o"), start: Math.max(0, start), duration: dur, fade: 0, mark };
  p.t1.push(o);
  return o;
}

/** Elementy widoczne w chwili t z przezroczystością (pojawianie/znikanie). */
export function overlaysAt(p, t) {
  const out = [];
  for (const o of p.t1) {
    const end = o.start + o.duration;
    if (t < o.start || t >= end) continue;
    const alpha = o.fade > 0 ? Math.min(1, (t - o.start) / o.fade, (end - t) / o.fade) : 1;
    out.push({ overlay: o, alpha });
  }
  return out;
}

/** Podścieżki T1: każdy element na najniższej wolnej. */
export function overlayLanes(p) {
  const lanes = [], map = new Map();
  for (const o of [...p.t1].sort((a, b) => a.start - b.start)) {
    let k = lanes.findIndex((end) => end <= o.start + 1e-9);
    if (k < 0) k = lanes.push(0) - 1;
    lanes[k] = o.start + o.duration;
    map.set(o.id, k);
  }
  return map;
}

/* ------------------------------ Zapis ------------------------------ */

export const serialize = (p) => JSON.stringify(p);

const num = (v, d) => (typeof v === "number" && Number.isFinite(v) ? v : d);
const str = (v, d) => (typeof v === "string" ? v : d);
const pick = (v, list, d) => (list.includes(v) ? v : d);

function cleanMedia(m) {
  return {
    id: str(m.id, ""), path: str(m.path, ""), previewPath: str(m.previewPath, str(m.path, "")),
    kind: pick(m.kind, ["video", "audio"], "video"), duration: num(m.duration, 0),
    w: num(m.w, 0), h: num(m.h, 0), fps: num(m.fps, 0), hasAudio: !!m.hasAudio, missing: !!m.missing,
  };
}

function cleanClip(c) {
  const col = c.color ?? {};
  return {
    id: str(c.id, ""), media: str(c.media, ""), in: num(c.in, 0), out: num(c.out, 0),
    speed: clamp(num(c.speed, 1), SPEED_MIN, SPEED_MAX), volume: clamp(num(c.volume, 1), 0, VOLUME_MAX),
    fadeIn: num(c.fadeIn, 0), fadeOut: num(c.fadeOut, 0), fit: pick(c.fit, FITS.map((f) => f.id), "fit"),
    color: {
      bright: num(col.bright, 0), contrast: num(col.contrast, 0), gamma: num(col.gamma, 100), sat: num(col.sat, 0),
      temp: num(col.temp, 0), tint: num(col.tint, 0), filter: str(col.filter, "none"), filterStrength: num(col.filterStrength, 100),
    },
    audioDetached: !!c.audioDetached,
    transition: {
      type: pick(c.transition?.type, TRANSITIONS.map((t) => t.id), "none"),
      duration: clamp(num(c.transition?.duration, TRANS_DEFAULT), TRANS_MIN, TRANS_MAX),
    },
  };
}

function cleanAudio(a) {
  return {
    id: str(a.id, ""), media: str(a.media, ""), in: num(a.in, 0), out: num(a.out, 0), start: Math.max(0, num(a.start, 0)),
    speed: clamp(num(a.speed, 1), SPEED_MIN, SPEED_MAX), volume: clamp(num(a.volume, 1), 0, VOLUME_MAX),
    fadeIn: num(a.fadeIn, 0), fadeOut: num(a.fadeOut, 0), fromClip: typeof a.fromClip === "string" ? a.fromClip : null,
  };
}

const cleanOverlay = (o) => ({ id: str(o.id, ""), start: num(o.start, 0), duration: num(o.duration, OVERLAY_DEFAULT), fade: num(o.fade, 0), mark: o.mark });
const cleanEdge = (e) => ({ type: pick(e?.type, EDGES, "none"), duration: num(e?.duration, 0.5) });

/** Odtwarza projekt z JSON; uszkodzony zapis → pusty projekt. */
export function restore(json) {
  let d;
  try {
    d = JSON.parse(json);
  } catch {
    return newProject();
  }
  const arrays = ["media", "v1", "t1", "a1", "a2"];
  if (!d || typeof d !== "object" || !arrays.every((k) => Array.isArray(d[k])) || typeof d.canvas !== "object" || !d.canvas) {
    return newProject();
  }
  const p = {
    seq: num(d.seq, 0),
    canvas: { w: even(num(d.canvas.w, 1920)), h: even(num(d.canvas.h, 1080)), fps: num(d.canvas.fps, 30), auto: !!d.canvas.auto },
    media: d.media.filter((x) => x && typeof x === "object").map(cleanMedia),
    v1: d.v1.filter((x) => x && typeof x === "object").map(cleanClip),
    t1: d.t1.filter((x) => x && typeof x.mark === "object" && typeof x.mark?.t === "string").map(cleanOverlay),
    a1: d.a1.filter((x) => x && typeof x === "object").map(cleanAudio),
    a2: d.a2.filter((x) => x && typeof x === "object").map(cleanAudio),
    intro: cleanEdge(d.intro),
    outro: cleanEdge(d.outro),
  };
  // Licznik id nie może cofnąć się poniżej istniejących.
  for (const k of arrays) for (const x of p[k]) p.seq = Math.max(p.seq, Number(String(x.id).replace(/\D/g, "")) || 0);
  // Pusta oś: nowy montaż dopasuje się do materiału (także w projektach z wcześniejszych wersji).
  if (!p.v1.length) p.canvas.auto = true;
  return p;
}
