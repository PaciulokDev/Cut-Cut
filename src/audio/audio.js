// Obszar „Dźwięk”: biblioteka nagrań, oś czasu, odtwarzanie, edycja, efekty, nagrywanie, eksport.

import { tr, locale } from "../i18n.js";
import * as IO from "./io.js";
import * as T from "./timeline.js";
import { Player, defaultFx, EQ_BANDS, renderDoc, adoptBuffer, conform } from "./engine.js";
import { Recorder, listInputs, micError } from "./recorder.js";
import { normalizeDb } from "./loudness.js";
import { WaveView, renderThumb, fmtTime } from "./wave.js";
import { createHistory } from "./history.js";

const app = window.CutCut;
const $ = (s, r = document) => r.querySelector(s);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

const root = $(".ws-audio");
const el = {
  view: $("#au-view"),
  wave: $("#au-wave"),
  empty: $("#au-empty"),
  blank: $("#au-blank"),
  drop: $("#au-drop"),
  busy: $("#au-busy"),
  busyText: $("#au-busy-text"),
  info: $("#au-info"),
  undo: $("#au-undo"),
  redo: $("#au-redo"),
  cut: $("#au-cut"),
  trim: $("#au-trim"),
  play: $("#au-play"),
  time: $("#au-time"),
  total: $("#au-total"),
  sel: $("#au-sel"),
  zoomFit: $("#au-zoom-fit"),
  fx: $("#au-fx"),
  exportBtn: $("#au-export"),
  returnBtn: $("#au-return"),
  compare: $("#au-compare"),
  record: $("#au-record"),
};

/* ============================== Stan ============================== */

const lib = { items: [], active: null, seq: 0, projects: 0, rev: 0 };
const S = { busy: false, playStart: 0 };
const player = new Player();

const cur = () => lib.active;
const lengthOf = (it) => T.docLength(it.segments);
const isDirty = (it) => it.rev !== it.savedRev;

const wave = new WaveView(el.wave, {
  seek,
  select,
  fade: dragFade,
  view: updateTransport,
  locked: () => S.busy || rec.active,
});

/* ============================== Elementy biblioteki ============================== */

function addSource(it, chs) {
  it.sources.push(chs);
  it.peaks.push(chs.map(T.buildPeaks));
  return it.sources.length - 1;
}

/** Nowy element biblioteki – z AudioBuffera albo pusty. */
function newItem({ name, path = null, buffer = null, rate = 48000, channels = 1, origin = null }) {
  const thumb = document.createElement("canvas");
  thumb.width = 264;
  thumb.height = 112;
  const it = {
    id: ++lib.seq, name, path, origin, thumb,
    rate: buffer?.sampleRate ?? rate,
    channels: buffer?.numberOfChannels ?? channels,
    sources: [], peaks: [], segments: [],
    fx: defaultFx(),
    history: createHistory(100),
    rev: 0, savedRev: 0,
    cursor: 0, sel: null,
    view: { start: 0, spp: 1, fitted: true },
  };
  if (buffer) {
    const src = addSource(it, adoptBuffer(buffer));
    it.segments = [{ src, start: 0, end: buffer.length, gain: 1 }];
  }
  renderThumb(it, thumb);
  return it;
}

/* ============================== Historia ============================== */

const snap = (it) => ({ segments: it.segments, fx: structuredClone(it.fx), rev: it.rev, sel: it.sel, cursor: it.cursor });

function restore(it, s) {
  Object.assign(it, { segments: s.segments, fx: structuredClone(s.fx), rev: s.rev, sel: s.sel, cursor: s.cursor });
}

/** Wprowadza zmianę jako jeden krok historii. `before` – migawka sprzed zmiany (gdy zmiana trwała, np. suwak). */
function change(mutate, before = null) {
  const it = cur();
  if (!it) return;
  const b = before ?? snap(it);
  mutate?.(it);
  it.history.push(b);
  it.rev = ++lib.rev;
  afterChange(it, b.segments !== it.segments);
}

/** Odświeża wszystko po zmianie stanu elementu. */
function afterChange(it, structural = true) {
  const len = lengthOf(it);
  it.cursor = clamp(it.cursor, 0, len);
  if (it.sel) {
    it.sel = [clamp(it.sel[0], 0, len), clamp(it.sel[1], 0, len)];
    if (it.sel[1] - it.sel[0] < 1) it.sel = null;
  }
  if (structural) {
    if (it.view.fitted) wave.fit(false);
    if (player.playing) stopPlayback(false);
  }
  player.refreshFx();
  wave.draw();
  scheduleThumb(it);
  syncControls();
  updateChrome();
  renderStrip();
}

function undo() {
  const it = cur();
  if (!it || S.busy || rec.active) return;
  const s = it.history.undo(snap(it));
  if (!s) return;
  const structural = s.segments !== it.segments;
  restore(it, s);
  afterChange(it, structural);
}

function redo() {
  const it = cur();
  if (!it || S.busy || rec.active) return;
  const s = it.history.redo(snap(it));
  if (!s) return;
  const structural = s.segments !== it.segments;
  restore(it, s);
  afterChange(it, structural);
}

/* ============================== Biblioteka (pasek na dole) ============================== */

const strip = { root: $("#au-strip"), items: $("#au-strip-items"), add: $("#au-strip-add") };

let thumbTimer = 0;
function scheduleThumb(it) {
  clearTimeout(thumbTimer);
  thumbTimer = setTimeout(() => {
    renderThumb(it, it.thumb);
  }, 250);
}

function renderStrip() {
  strip.root.hidden = lib.items.length === 0;
  strip.items.replaceChildren(
    ...lib.items.map((it) => {
      const b = document.createElement("div");
      b.className = "strip-item" + (it === lib.active ? " active" : "");
      b.title = it.path ?? it.name;
      b.tabIndex = 0;
      const name = document.createElement("span");
      name.className = "au-strip-name";
      name.textContent = it.name;
      const x = document.createElement("button");
      x.className = "strip-close";
      x.title = tr("Zamknij");
      x.innerHTML = '<svg class="ico"><use href="#i-close"/></svg>';
      x.addEventListener("click", (e) => { e.stopPropagation(); closeItem(it); });
      b.append(it.thumb, name, x);
      if (isDirty(it)) {
        const d = document.createElement("span");
        d.className = "au-strip-dirty";
        d.title = tr("Niezapisane zmiany");
        b.append(d);
      }
      if (it.origin?.kind === "video") {
        const v = document.createElement("span");
        v.className = "au-strip-badge";
        v.textContent = tr("z filmu");
        b.append(v);
      }
      b.addEventListener("click", () => activateItem(it));
      b.addEventListener("keydown", (e) => { if (e.key === "Enter") activateItem(it); });
      return b;
    }),
  );
  strip.items.querySelector(".active")?.scrollIntoView({ block: "nearest", inline: "nearest" });
}

function activateItem(it) {
  if (S.busy || rec.active) return;
  if (lib.active !== it) {
    stopPlayback(false);
    lib.active = it;
    player.load(it);
  }
  wave.show(it);
  syncControls();
  updateChrome();
  renderStrip();
}

function clearActive() {
  stopPlayback(false);
  lib.active = null;
  player.load(null);
  wave.show(null);
  syncControls();
  updateChrome();
  renderStrip();
}

/** Zamyka element. `force` – bez pytania o niezapisane zmiany. */
async function closeItem(it, force = false) {
  if (S.busy || rec.active) return false;
  if (!force && isDirty(it)) {
    const ok = await IO.ask(
      tr`„${it.name}” ma zmiany, które nie zostały wyeksportowane. Zamknąć mimo to?`,
      tr("Zamknąć nagranie?"), tr("Zamknij"), tr("Anuluj"),
    );
    if (!ok) return false;
  }
  const i = lib.items.indexOf(it);
  if (i < 0) return false;
  lib.items.splice(i, 1);
  // Element przyszedł z edytora filmów i nie wrócił – film dostaje „bez zmian”.
  if (it.origin?.kind === "video") it.origin.resolve(null);
  if (it === lib.active) {
    lib.active = null;
    const next = lib.items[Math.min(i, lib.items.length - 1)];
    if (next) activateItem(next);
    else clearActive();
  } else {
    renderStrip();
  }
  return true;
}

function stepItem(dir) {
  if (!lib.items.length) return;
  const i = lib.items.indexOf(lib.active);
  activateItem(lib.items[(i + dir + lib.items.length) % lib.items.length]);
}

strip.add.addEventListener("click", openDialog);
strip.items.addEventListener("wheel", (e) => {
  if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
    strip.items.scrollLeft += e.deltaY;
    e.preventDefault();
  }
}, { passive: false });

/* ============================== Otwieranie i nowy projekt ============================== */

function setBusy(text) {
  S.busy = !!text;
  el.busy.hidden = !text;
  el.busyText.textContent = text || "";
  updateChrome();
}

async function openDialog() {
  if (!IO.hasNative()) return app.toast(tr("Otwieranie plików działa w aplikacji Cut Cut."), "error");
  if (S.busy || rec.active) return;
  const picked = await IO.pickAudio();
  if (picked?.length) openPaths(picked);
}

/** Otwiera pliki – każdy trafia do biblioteki, ostatni staje się aktywny. */
async function openPaths(paths, { origin = null, title = null } = {}) {
  if (S.busy || rec.active || !paths.length) return null;
  app.activate("audio");
  let last = null;
  const failed = [];
  try {
    for (let i = 0; i < paths.length; i++) {
      const path = paths[i];
      const existing = !origin && lib.items.find((it) => it.path === path);
      if (existing) { last = existing; continue; }
      setBusy(paths.length > 1 ? tr`Wczytywanie ${i + 1} z ${paths.length}…` : tr("Wczytywanie…"));
      try {
        const buffer = await IO.loadAudio(path);
        const it = newItem({ name: title ?? IO.fileName(path), path: origin ? null : path, buffer, origin });
        lib.items.push(it);
        last = it;
      } catch (err) {
        console.error(err);
        failed.push(`${IO.fileName(path)}: ${err?.message ?? err}`);
      }
    }
  } finally {
    setBusy(false);
  }
  if (last) activateItem(last);
  if (failed.length) app.toast(tr`Nie udało się otworzyć: ${failed.join(" · ")}`, "error");
  return last;
}

/** Pusta oś czasu, od zera. */
function newProject() {
  if (S.busy || rec.active) return null;
  return createProject();
}

function createProject() {
  app.activate("audio");
  const it = newItem({ name: tr`Nowy projekt ${++lib.projects}` });
  lib.items.push(it);
  activateItem(it);
  return it;
}

/* ============================== Odtwarzanie ============================== */

let rafId = 0;

function tick() {
  rafId = 0;
  const it = cur();
  if (!it || !player.playing) return;
  // Podgląd odszumiania odtwarza osobny bufor – jego czas liczymy od początku okna.
  const s = Math.round((dn.previewing ? dn.preview.from : 0) + player.time * it.rate);
  wave.playhead = s;
  wave.follow(s);
  wave.draw();
  el.time.textContent = fmtTime(s / it.rate);
  rafId = requestAnimationFrame(tick);
}

player.onstate((state) => {
  const it = cur();
  const playing = state === "play";
  el.play.innerHTML = `<svg class="ico"><use href="#i-au-${playing ? "pause" : "play"}"/></svg>`;
  el.play.title = playing ? tr("Pauza (Spacja)") : tr("Odtwórz (Spacja)");
  if (playing && !rafId) rafId = requestAnimationFrame(tick);
  if (!playing) {
    dn.previewing = false;
    syncControls();
    wave.playhead = null;
    if (state === "ended" && it) it.cursor = S.playStart;
    wave.draw();
    updateTransport();
  }
});

function playRange() {
  const it = cur();
  const len = lengthOf(it);
  if (it.sel) {
    const [a, b] = it.sel;
    const from = it.cursor > a && it.cursor < b ? it.cursor : a;
    return [from, b];
  }
  return [it.cursor >= len ? 0 : it.cursor, len];
}

function togglePlay() {
  const it = cur();
  if (!it || S.busy || rec.active) return;
  if (dn.previewing) return stopPlayback(false);
  if (player.playing) {
    it.cursor = Math.round(player.time * it.rate);
    player.pause();
    return;
  }
  if (!lengthOf(it)) return;
  const [from, to] = playRange();
  it.cursor = from;
  S.playStart = from;
  player.play(from / it.rate, to / it.rate);
}

/** Zatrzymuje odtwarzanie. `rewind` – kursor wraca tam, skąd zaczęło się odtwarzanie. */
function stopPlayback(rewind = true) {
  const it = cur();
  if (!player.playing) return;
  const wasPreview = dn.previewing;
  player.stop();
  dn.previewing = false;
  if (it && rewind && !wasPreview) it.cursor = S.playStart;
  wave.playhead = null;
  wave.draw();
  updateTransport();
}

function seek(sample) {
  const it = cur();
  if (!it) return;
  it.cursor = clamp(Math.round(sample), 0, lengthOf(it));
  if (player.playing) {
    const to = it.sel && it.cursor < it.sel[1] && it.cursor >= it.sel[0] ? it.sel[1] : lengthOf(it);
    S.playStart = it.cursor;
    player.play(it.cursor / it.rate, to / it.rate);
  }
  wave.draw();
  updateTransport();
}

function select(sel) {
  const it = cur();
  if (!it) return;
  it.sel = sel && sel[1] - sel[0] >= 1 ? sel : null;
  wave.draw();
  updateTransport();
  syncControls();
  updateChrome();
}

function home(end = false) {
  const it = cur();
  if (!it) return;
  seek(end ? lengthOf(it) : 0);
  wave.follow(it.cursor);
}

/* ============================== Edycja ============================== */

function cutSelection() {
  const it = cur();
  if (!it?.sel || S.busy || rec.active) return;
  const [a, b] = it.sel;
  change((x) => {
    x.segments = T.cutRange(x.segments, a, b);
    x.cursor = a;
    x.sel = null;
  });
}

function trimSelection() {
  const it = cur();
  if (!it?.sel || S.busy || rec.active) return;
  const [a, b] = it.sel;
  change((x) => {
    x.segments = T.trimTo(x.segments, a, b);
    x.cursor = 0;
    x.sel = null;
  });
}

function selectAll() {
  const it = cur();
  if (!it || !lengthOf(it)) return;
  select([0, lengthOf(it)]);
}

/** Głośniej/ciszej: zaznaczenie (gain segmentów) albo całość (suwak głośności). */
function nudgeGain(db) {
  const it = cur();
  if (!it || !lengthOf(it) || S.busy || rec.active) return;
  if (it.sel) {
    const [a, b] = it.sel;
    change((x) => (x.segments = T.scaleRange(x.segments, a, b, db)));
  } else {
    change((x) => (x.fx.volume = clamp(x.fx.volume + db, -24, 24)));
  }
}

let normMode = "peak";

async function normalize() {
  const it = cur();
  if (!it || !lengthOf(it) || S.busy || rec.active) return;
  setBusy(tr("Mierzenie głośności…"));
  try {
    // Pomiar wyniku z efektami, ale bez obecnego suwaka głośności.
    const probe = { ...it, fx: { ...structuredClone(it.fx), volume: 0 } };
    const buf = await renderDoc(probe);
    const chs = Array.from({ length: buf.numberOfChannels }, (_, i) => buf.getChannelData(i));
    const db = normalizeDb(chs, it.rate, normMode);
    if (db == null) return app.toast(tr("Nagranie jest ciche – nie ma czego normalizować."));
    const v = clamp(Math.round(db * 10) / 10, -24, 24);
    if (v !== Math.round(db * 10) / 10) app.toast(tr`Potrzebne ${db.toFixed(1)} dB – ustawiono granicę suwaka (${v > 0 ? "+" : ""}${v} dB).`);
    change((x) => (x.fx.volume = v));
  } catch (err) {
    console.error(err);
    app.toast(tr`Nie udało się zmierzyć głośności: ${err?.message ?? err}`, "error");
  } finally {
    setBusy(false);
  }
}

/* ---------- Przejścia (uchwyty na fali) ---------- */

let fadeBefore = null;
function dragFade(which, sec, done) {
  const it = cur();
  if (!it) return;
  if (!done) {
    fadeBefore ??= snap(it);
    it.fx[which === "in" ? "fadeIn" : "fadeOut"] = sec;
    player.refreshFx();
    wave.draw();
    syncControls();
    return;
  }
  if (fadeBefore) change(null, fadeBefore);
  fadeBefore = null;
}

/* ============================== Usuwanie szumu ============================== */

const PREVIEW_SECS = 8;
const dn = { strength: 12, learn: false, preview: null, previewing: false, ab: "after" };

/** Klucz stanu, od którego zależy podgląd – zmiana unieważnia gotowy wynik. */
const previewKey = (it) => `${it.id}:${it.rev}:${it.cursor}:${dn.strength}:${dn.learn && it.sel ? it.sel.join("-") : ""}`;

/**
 * Próbki do filtra. Przy nauce z zaznaczenia zaznaczony fragment idzie na początek,
 * a Rust mierzy szum na [0, długość zaznaczenia]; ten przedrostek jest potem odcinany.
 */
function denoiseInput(it, from, to) {
  const body = T.flatten(it.sources, T.trimTo(it.segments, from, to), it.channels);
  if (!(dn.learn && it.sel)) return { chs: body, prefix: 0, noise: null };
  const [a, b] = it.sel;
  const sel = T.flatten(it.sources, T.trimTo(it.segments, a, b), it.channels);
  const chs = body.map((c, i) => {
    const out = new Float32Array(sel[i].length + c.length);
    out.set(sel[i]);
    out.set(c, sel[i].length);
    return out;
  });
  return { chs, prefix: sel[0].length, noise: [0, sel[0].length / it.rate] };
}

async function runDenoise(it, from, to) {
  const { chs, prefix, noise } = denoiseInput(it, from, to);
  const buf = await IO.denoise(chs, it.rate, { strength: dn.strength, noise });
  const out = Array.from({ length: it.channels }, (_, c) => buf.getChannelData(c).subarray(prefix));
  return { before: chs.map((c) => c.subarray(prefix)), after: out, buffer: buf, prefix };
}

function playPreview(offset = 0) {
  const p = dn.preview;
  player.playBuffer(dn.ab === "after" ? p.after : p.before, offset);
  dn.previewing = true;
  syncControls();
}

async function previewDenoise() {
  const it = cur();
  if (!enabled()) return;
  if (dn.previewing) return stopPlayback(false);
  const len = lengthOf(it), win = Math.round(PREVIEW_SECS * it.rate);
  const from = clamp(it.cursor - Math.round(win / 2), 0, Math.max(0, len - win));
  const to = Math.min(len, from + win);
  if (dn.preview?.key !== previewKey(it)) {
    setBusy(tr("Odszumianie fragmentu…"));
    try {
      const r = await runDenoise(it, from, to);
      dn.preview = { key: previewKey(it), from, before: r.before, after: r.after };
      dn.ab = "after";
    } catch (err) {
      console.error(err);
      return app.toast(tr`Nie udało się odszumić: ${err?.message ?? err}`, "error");
    } finally {
      setBusy(false);
    }
  }
  stopPlayback(false);
  playPreview(0);
}

function setAB(which) {
  if (!dn.preview) return;
  dn.ab = which;
  if (dn.previewing) playPreview(player.time);
  syncControls();
}

async function applyDenoise() {
  const it = cur();
  if (!enabled()) return;
  stopPlayback(false);
  setBusy(tr("Usuwanie szumu z całego nagrania…"));
  try {
    const len = lengthOf(it);
    const r = await runDenoise(it, 0, len);
    // Wynik bez przedrostka nauki jako nowe źródło (próbki z AudioBuffera bez kopiowania, gdy się da).
    const chs = r.prefix ? r.after.map((c) => c.slice()) : adoptBuffer(r.buffer);
    change((x) => {
      const src = addSource(x, chs);
      x.segments = [{ src, start: 0, end: chs[0].length, gain: 1 }];
    });
    dn.preview = null;
    app.toast(tr("Szum usunięty. Ctrl+Z cofa zmianę."));
  } catch (err) {
    console.error(err);
    app.toast(tr`Nie udało się odszumić: ${err?.message ?? err}`, "error");
  } finally {
    setBusy(false);
  }
}

function buildDenoiseSection() {
  const row = document.createElement("div");
  row.className = "srow";
  row.innerHTML = `<div class="srow-top"><span>${tr("Siła")}</span><span class="srow-val"></span></div>
    <input type="range" id="au-dn-strength" min="6" max="30" step="1">`;
  const input = row.querySelector("input");
  const val = row.querySelector(".srow-val");
  input.value = dn.strength;
  input.addEventListener("input", () => {
    dn.strength = +input.value;
    syncControls();
  });
  row.addEventListener("dblclick", () => {
    dn.strength = 12;
    syncControls();
  });

  const learn = document.createElement("label");
  learn.className = "au-check";
  learn.innerHTML = `<input type="checkbox" id="au-dn-learn"><span>${tr("Naucz się szumu z zaznaczenia")}</span>`;
  const box = learn.querySelector("input");
  box.addEventListener("change", () => {
    dn.learn = box.checked;
    syncControls();
  });

  const previewBtn = pbtn(tr("Odsłuchaj"), previewDenoise, "pbtn");
  previewBtn.id = "au-dn-preview";
  const applyBtn = pbtn(tr("Zastosuj"), applyDenoise, "pbtn primary");
  applyBtn.id = "au-dn-apply";
  const actions = document.createElement("div");
  actions.className = "btn-row";
  actions.append(previewBtn, applyBtn);

  const ab = document.createElement("div");
  ab.className = "chips au-ab";
  const mk = (id, label, which) => {
    const c = document.createElement("button");
    c.className = "chip";
    c.id = id;
    c.textContent = label;
    c.title = which === "after" ? tr("Odsłuch po usunięciu szumu") : tr("Odsłuch oryginału");
    c.addEventListener("click", () => setAB(which));
    return c;
  };
  const before = mk("au-dn-before", tr("Przed"), "before");
  const after = mk("au-dn-after", tr("Po"), "after");
  ab.append(before, after);

  const tip = hint("");
  controls.push(() => {
    const it = cur(), on = enabled();
    input.value = dn.strength;
    val.textContent = `${dn.strength} dB`;
    paintFill(input, 6);
    input.disabled = !on;
    const canLearn = on && !!it?.sel;
    box.disabled = !canLearn;
    box.checked = dn.learn && canLearn;
    learn.classList.toggle("disabled", !canLearn);
    previewBtn.disabled = applyBtn.disabled = !on;
    previewBtn.querySelector("span").textContent = dn.previewing ? tr("Zatrzymaj odsłuch") : tr("Odsłuchaj");
    previewBtn.classList.toggle("au-active", dn.previewing);
    const ready = !!dn.preview && it && dn.preview.key === previewKey(it);
    before.disabled = after.disabled = !ready;
    before.classList.toggle("active", ready && dn.ab === "before");
    after.classList.toggle("active", ready && dn.ab === "after");
    tip.textContent = canLearn
      ? tr("Najlepiej zaznacz kawałek samej ciszy (sam szum) i włącz naukę z zaznaczenia.")
      : tr("Bez zaznaczenia poziom szumu jest mierzony w przerwach między słowami. Odsłuch obejmuje 8 s wokół kursora.");
  });
  return section(tr("Usuwanie szumu"), row, learn, actions, ab, tip);
}

/* ============================== Panel efektów ============================== */

const controls = [];
const syncControls = () => controls.forEach((fn) => fn());

function paintFill(input, origin) {
  const min = +input.min, max = +input.max, v = +input.value;
  const p = ((v - min) / (max - min)) * 100, o = ((origin - min) / (max - min)) * 100;
  input.style.setProperty("--a", `${Math.min(p, o)}%`);
  input.style.setProperty("--b", `${Math.max(p, o)}%`);
}

function section(title, ...children) {
  const s = document.createElement("div");
  s.className = "psec";
  const h = document.createElement("div");
  h.className = "psec-title";
  h.textContent = title;
  s.append(h, ...children);
  return s;
}

function hint(text) {
  const p = document.createElement("p");
  p.className = "psec-hint";
  p.textContent = text;
  return p;
}

const enabled = () => !!cur() && lengthOf(cur()) > 0 && !S.busy && !rec.active;

/** Suwak efektu: zmiana na żywo, jeden krok historii po puszczeniu, dwuklik – domyślna wartość. */
function sliderRow({ label, min, max, step, def, get, set, fmt }) {
  const row = document.createElement("div");
  row.className = "srow";
  row.title = tr("Dwuklik – przywróć domyślne");
  row.innerHTML = `<div class="srow-top"><span>${label}</span><span class="srow-val"></span></div>
    <input type="range" min="${min}" max="${max}" step="${step}">`;
  const input = row.querySelector("input");
  const val = row.querySelector(".srow-val");
  let before = null;
  const show = () => {
    val.textContent = fmt(+input.value);
    paintFill(input, def);
  };
  const live = (v) => {
    const it = cur();
    set(it, v);
    player.refreshFx();
    wave.draw();
  };
  input.addEventListener("input", () => {
    if (!enabled()) return;
    before ??= snap(cur());
    live(+input.value);
    show();
  });
  input.addEventListener("change", () => {
    if (before) change(null, before);
    before = null;
  });
  row.addEventListener("dblclick", () => {
    if (!enabled()) return;
    const b = snap(cur());
    live(def);
    change(null, b);
  });
  controls.push(() => {
    const it = cur();
    input.value = it ? get(it) : def;
    input.disabled = !enabled();
    show();
  });
  return row;
}

function pbtn(label, onClick, cls = "pbtn") {
  const b = document.createElement("button");
  b.className = cls;
  b.innerHTML = `<span>${label}</span>`;
  b.addEventListener("click", onClick);
  return b;
}

const fmtDb = (v) => `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v).toFixed(1)} dB`;
const fmtSec = (v) => `${v.toFixed(1)} s`;

function buildPanel() {
  // Głośność
  const vol = sliderRow({
    label: tr("Całość"), min: -24, max: 24, step: 0.1, def: 0, fmt: fmtDb,
    get: (it) => it.fx.volume, set: (it, v) => (it.fx.volume = v),
  });
  const modes = document.createElement("div");
  modes.className = "chips seg";
  for (const [id, label, title] of [
    ["peak", tr("Szczyt −1 dB"), tr("Najgłośniejsze miejsce na −1 dBFS")],
    ["lufs", tr("Mowa −16 LUFS"), tr("Średnia głośność jak w podcastach (szczyt nie przekroczy −1 dBFS)")],
  ]) {
    const c = document.createElement("button");
    c.className = "chip";
    c.textContent = label;
    c.title = title;
    c.addEventListener("click", () => { normMode = id; syncControls(); });
    controls.push(() => c.classList.toggle("active", normMode === id));
    modes.append(c);
  }
  const normBtn = pbtn(tr("Normalizuj"), normalize, "pbtn wide");
  const quieter = pbtn(tr("Ciszej −3 dB"), () => nudgeGain(-3));
  const louder = pbtn(tr("Głośniej +3 dB"), () => nudgeGain(3));
  const nudgeRow = document.createElement("div");
  nudgeRow.className = "btn-row";
  nudgeRow.append(quieter, louder);
  const nudgeHint = hint("");
  controls.push(() => {
    const on = enabled();
    [normBtn, quieter, louder].forEach((b) => (b.disabled = !on));
    nudgeHint.textContent = cur()?.sel
      ? tr("Zmienia głośność tylko zaznaczonego fragmentu.")
      : tr("Zaznacz fragment na fali, aby zmienić tylko jego głośność.");
  });

  // Korektor
  const eqRows = EQ_BANDS.map((b) =>
    sliderRow({
      label: `${b.label} <span class="au-freq">${b.freq >= 1000 ? b.freq / 1000 + " kHz" : b.freq + " Hz"}</span>`,
      min: -12, max: 12, step: 0.5, def: 0, fmt: fmtDb,
      get: (it) => it.fx.eq[b.key], set: (it, v) => (it.fx.eq[b.key] = v),
    }),
  );
  const eqReset = pbtn(tr("Wyzeruj korektor"), () => {
    if (!enabled()) return;
    change((x) => (x.fx.eq = { bass: 0, mid: 0, treble: 0 }));
  }, "pbtn ghost wide");
  controls.push(() => (eqReset.disabled = !enabled()));

  // Przejścia
  const fadeIn = sliderRow({
    label: tr("Pojawianie się (fade in)"), min: 0, max: 10, step: 0.1, def: 0, fmt: fmtSec,
    get: (it) => it.fx.fadeIn, set: (it, v) => (it.fx.fadeIn = v),
  });
  const fadeOut = sliderRow({
    label: tr("Wyciszanie (fade out)"), min: 0, max: 10, step: 0.1, def: 0, fmt: fmtSec,
    get: (it) => it.fx.fadeOut, set: (it, v) => (it.fx.fadeOut = v),
  });

  el.fx.append(
    section(tr("Głośność"), vol, modes, normBtn, nudgeRow, nudgeHint),
    section(tr("Korektor"), ...eqRows, eqReset,
      hint(tr("Zmiany słychać od razu podczas odtwarzania. Przytrzymaj \\ albo przycisk porównania, aby usłyszeć oryginał."))),
    section(tr("Przejścia"), fadeIn, fadeOut, hint(tr("Możesz też przeciągać białe uchwyty w górnych rogach fali."))),
    buildDenoiseSection(),
  );
}

/* ============================== Pasek, transport, stan przycisków ============================== */

function updateTransport() {
  const it = cur();
  if (!it) {
    el.time.textContent = fmtTime(0);
    el.total.textContent = fmtTime(0);
    el.sel.textContent = "";
    return;
  }
  if (!player.playing) el.time.textContent = fmtTime(it.cursor / it.rate);
  el.total.textContent = fmtTime(lengthOf(it) / it.rate);
  el.sel.textContent = it.sel ? tr`Zaznaczenie: ${fmtTime((it.sel[1] - it.sel[0]) / it.rate)}` : "";
  el.zoomFit.classList.toggle("active", it.view.fitted);
}

function updateChrome() {
  const it = cur();
  const has = !!it, len = has ? lengthOf(it) : 0;
  const idle = !S.busy && !rec.active;
  el.empty.hidden = has;
  el.blank.hidden = !has || len > 0 || rec.active;
  el.undo.disabled = !has || !it.history.canUndo || !idle;
  el.redo.disabled = !has || !it.history.canRedo || !idle;
  el.cut.disabled = el.trim.disabled = !it?.sel || !idle;
  for (const b of [el.play, $("#au-stop"), $("#au-home"), el.compare, el.exportBtn, el.returnBtn]) {
    b.disabled = !len || !idle;
  }
  for (const id of ["#au-zoom-in", "#au-zoom-out", "#au-zoom-fit"]) $(id).disabled = !len;
  for (const id of ["#au-new", "#au-open", "#au-open-big", "#au-new-big", "#au-record-big"]) $(id).disabled = !idle;
  el.record.disabled = S.busy || rec.active;
  el.record.classList.toggle("active", rec.active);
  el.returnBtn.hidden = it?.origin?.kind !== "video";
  // Z filmu głównym przyciskiem jest „Wróć do filmu”, zwykły eksport schodzi na drugi plan.
  el.exportBtn.classList.toggle("primary", el.returnBtn.hidden);
  el.info.textContent = has ? `${it.name} · ${(it.rate / 1000).toLocaleString(locale)} kHz · ${it.channels === 1 ? "mono" : "stereo"}` : "";
  el.info.title = it?.path ?? "";
  updateTransport();
}

/* ============================== Eksport ============================== */

const ex = {
  dlg: $("#au-export-dlg"),
  formats: $("#au-ex-formats"),
  qField: $("#au-ex-q-field"),
  qLabel: $("#au-ex-q-label"),
  quality: $("#au-ex-quality"),
  channels: $("#au-ex-channels"),
  rates: $("#au-ex-rates"),
  note: $("#au-ex-note"),
};
const CHANNEL_OPTS = [{ v: 0, label: tr("Bez zmian") }, { v: 1, label: "Mono" }];
const RATE_OPTS = [{ v: 0, label: tr("Bez zmian") }, { v: 44100, label: tr("44,1 kHz") }, { v: 48000, label: "48 kHz" }];
// Ustawienia okna – pamiętane do końca sesji. `q` – jakość wybrana osobno dla każdego formatu.
const exState = { fmt: "wav", q: {}, channels: 0, rate: 0 };

const fmtById = (id) => IO.EXPORT_FORMATS.find((f) => f.id === id);
const qualityOf = (f) => exState.q[f.id] ?? f.def ?? 0;

function fillChips(box, options, active, onPick) {
  box.replaceChildren(...options.map((o) => {
    const c = document.createElement("button");
    c.type = "button";
    c.className = "chip";
    c.textContent = o.label;
    c.classList.toggle("active", o.v === active);
    c.addEventListener("click", () => { onPick(o.v); renderExport(); });
    return c;
  }));
}

function renderExport() {
  const f = fmtById(exState.fmt);
  fillChips(ex.formats, IO.EXPORT_FORMATS.map((x) => ({ v: x.id, label: x.label })), f.id, (v) => (exState.fmt = v));
  const opts = f.depths?.map((d) => ({ v: d, label: `${d} bit` })) ?? f.rates?.map((r) => ({ v: r, label: `${r} kb/s` }));
  ex.qField.hidden = !opts;
  if (opts) {
    ex.qLabel.textContent = f.depths ? tr("Głębia bitowa") : tr("Jakość");
    fillChips(ex.quality, opts, qualityOf(f), (v) => (exState.q[f.id] = v));
  }
  fillChips(ex.channels, CHANNEL_OPTS, exState.channels, (v) => (exState.channels = v));
  // Opus koduje zawsze w 48 kHz – wybór częstotliwości nie ma tam znaczenia.
  ex.rates.closest(".field").hidden = f.id === "opus";
  fillChips(ex.rates, RATE_OPTS, exState.rate, (v) => (exState.rate = v));
  ex.note.textContent = f.note ?? (f.lossless ? tr("Bez utraty jakości.") : "");
}

/** Identyfikator formatu dla Rust (WAV rozróżnia głębię bitową). */
const formatId = (f) => (f.id === "wav" ? `wav${qualityOf(f)}` : f.id);

function openExport() {
  const it = cur();
  if (!it || !lengthOf(it) || S.busy || rec.active) return;
  if (!IO.hasNative()) return app.toast(tr("Eksport działa w aplikacji Cut Cut."), "error");
  if (player.playing) stopPlayback(false);
  renderExport();
  ex.dlg.showModal();
}

/** Renderuje oś czasu z efektami i zapisuje do pliku. Zwraca true po udanym zapisie. */
async function writeItem(it, path, opts) {
  setBusy(tr("Eksportowanie…"));
  try {
    const buf = await renderDoc(it);
    const chs = Array.from({ length: buf.numberOfChannels }, (_, i) => buf.getChannelData(i));
    await IO.saveAudio(path, chs, it.rate, opts);
    it.savedRev = it.rev;
    renderStrip();
    return true;
  } catch (err) {
    console.error(err);
    app.toast(tr`Nie udało się zapisać: ${err?.message ?? err}`, "error");
    return false;
  } finally {
    setBusy(false);
  }
}

async function submitExport() {
  const it = cur();
  const f = fmtById(exState.fmt);
  ex.dlg.close();
  if (!it) return;
  const stem = IO.baseName(it.path ? IO.fileName(it.path) : it.name);
  const path = await IO.pickSavePath(`${stem}.${f.ext}`, f);
  if (!path) return;
  const ok = await writeItem(it, path, {
    format: formatId(f),
    bitrate: f.rates ? qualityOf(f) : 0,
    outRate: f.id === "opus" ? 0 : exState.rate,
    outChannels: exState.channels,
  });
  if (ok) app.toast(tr`Zapisano: ${IO.fileName(path)}`);
}

/** „Wróć do filmu”: wynik jako WAV 24 bit (ta sama częstotliwość i kanały) w pliku tymczasowym. */
async function returnToVideo() {
  const it = cur();
  if (!it || it.origin?.kind !== "video" || !lengthOf(it) || S.busy || rec.active) return;
  if (player.playing) stopPlayback(false);
  let path;
  try {
    path = await IO.tempPath(`dzwiek-${Date.now()}-${it.id}.wav`);
  } catch (err) {
    return app.toast(tr`Nie udało się przygotować pliku: ${err?.message ?? err}`, "error");
  }
  if (!(await writeItem(it, path, { format: "wav24" }))) return;
  const { resolve } = it.origin;
  // Film przejął wynik – element zostaje w bibliotece jako zwykłe nagranie (do dalszego eksportu).
  it.origin = null;
  renderStrip();
  updateChrome();
  resolve({ path });
  app.activate("video");
}

ex.dlg.addEventListener("submit", (e) => {
  e.preventDefault();
  submitExport();
});
$("#au-ex-cancel").addEventListener("click", () => ex.dlg.close());
el.exportBtn.addEventListener("click", openExport);
el.returnBtn.addEventListener("click", returnToVideo);

/* ============================== Porównanie z oryginałem ============================== */

function setCompare(on) {
  if (!cur()) return;
  el.compare.classList.toggle("active", on);
  player.setBypass(on);
}
el.compare.addEventListener("pointerdown", () => setCompare(true));
for (const ev of ["pointerup", "pointerleave", "pointercancel"]) el.compare.addEventListener(ev, () => setCompare(false));

/* ============================== Nagrywanie ============================== */

const rec = { active: false, recorder: null, item: null, at: 0, deviceId: "", timer: 0 };
const recEl = {
  bar: $("#au-recbar"),
  state: $("#au-rec-state"),
  time: $("#au-rec-time"),
  meter: $("#au-meter"),
  mic: $("#au-mic"),
  pause: $("#au-rec-pause"),
};

/** state: "connecting" | "recording" | "paused" */
function showRecBar(state) {
  const paused = state === "paused";
  recEl.bar.hidden = false;
  recEl.bar.classList.toggle("paused", state !== "recording");
  recEl.state.textContent =
    state === "connecting" ? tr("Łączenie z mikrofonem…") : paused ? tr("Pauza") : tr("Nagrywanie");
  recEl.pause.querySelector("span").textContent = paused ? tr("Wznów") : tr("Pauza");
  recEl.pause.querySelector("use").setAttribute("href", paused ? "#i-au-record" : "#i-au-pause");
  recEl.pause.disabled = !rec.recorder;
  $("#au-rec-stop").disabled = !rec.recorder;
}

async function fillMics(r) {
  try {
    const inputs = await listInputs();
    const current = r?.stream?.getAudioTracks()[0]?.getSettings().deviceId ?? rec.deviceId;
    recEl.mic.replaceChildren(...inputs.map((d) => new Option(d.label, d.deviceId, false, d.deviceId === current)));
    recEl.mic.hidden = inputs.length < 2;
  } catch {
    recEl.mic.hidden = true;
  }
}

/** Nagrywanie do bieżącego elementu (bez elementu – do nowego projektu), wstawiane w miejscu kursora. */
async function startRecording() {
  if (S.busy || rec.active) return;
  stopPlayback(false);
  rec.active = true;
  showRecBar("connecting");
  updateChrome();
  const r = new Recorder();
  try {
    await r.start(rec.deviceId);
  } catch (err) {
    console.error(err);
    rec.active = false;
    recEl.bar.hidden = true;
    updateChrome();
    app.toast(micError(err), "error");
    return;
  }
  let it = cur();
  if (!it) {
    // Projekt musi powstać i zostać aktywowany, zanim zablokujemy interfejs na czas nagrania.
    rec.active = false;
    it = createProject();
    rec.active = true;
  }
  Object.assign(rec, { recorder: r, item: it, at: it.cursor });
  const live = { at: it.cursor, block: 0, peaks: [] };
  wave.live = live;
  r.onchunk = (data, peak) => {
    live.block = data.length * (it.rate / r.rate);
    live.peaks.push(peak);
    if (it.view.fitted) wave.fit(false);
    else wave.follow(live.at + live.peaks.length * live.block);
    wave.draw();
  };
  r.onlevel = (peak) => {
    const db = 20 * Math.log10(Math.max(peak, 1e-5));
    recEl.meter.style.width = `${clamp(((db + 60) / 60) * 100, 0, 100)}%`;
  };
  rec.timer = setInterval(() => {
    const t = r.seconds;
    recEl.time.textContent = `${String(Math.floor(t / 60)).padStart(2, "0")}:${(t % 60).toFixed(1).padStart(4, "0")}`;
  }, 100);
  recEl.time.textContent = "00:00.0";
  showRecBar("recording");
  fillMics(r);
  updateChrome();
}

function toggleRecPause() {
  const r = rec.recorder;
  if (!r) return;
  if (r.state === "recording") r.pause();
  else r.resume();
  showRecBar(r.state === "paused" ? "paused" : "recording");
}

/** Kończy nagrywanie. keep = false – ujęcie jest odrzucane. */
async function finishRecording(keep = true) {
  const r = rec.recorder;
  if (!r) return;
  clearInterval(rec.timer);
  const it = rec.item, at = rec.at;
  const res = keep ? r.stop() : (r.cancel(), null);
  Object.assign(rec, { active: false, recorder: null, item: null });
  wave.live = null;
  recEl.bar.hidden = true;
  recEl.meter.style.width = "0%";
  if (!res?.data.length) {
    wave.fit(false);
    afterChange(it, false);
    return;
  }
  setBusy(tr("Wstawianie nagrania…"));
  try {
    let chs;
    if (!it.sources.length) {
      // Pusty projekt przejmuje częstotliwość mikrofonu (bez przeliczania).
      it.rate = res.rate;
      it.channels = 1;
      chs = [res.data];
      player.load(it);
    } else {
      chs = await conform([res.data], res.rate, it.rate, it.channels);
    }
    change((x) => {
      const src = addSource(x, chs);
      x.segments = T.insertAt(x.segments, at, { src, start: 0, end: chs[0].length, gain: 1 });
      x.cursor = at + chs[0].length;
      x.sel = null;
    });
  } catch (err) {
    console.error(err);
    app.toast(tr`Nie udało się wstawić nagrania: ${err?.message ?? err}`, "error");
  } finally {
    setBusy(false);
  }
}

for (const id of ["#au-record", "#au-record-big", "#au-record-blank"]) $(id).addEventListener("click", startRecording);
recEl.pause.addEventListener("click", toggleRecPause);
$("#au-rec-stop").addEventListener("click", () => finishRecording(true));
$("#au-rec-cancel").addEventListener("click", () => finishRecording(false));
recEl.mic.addEventListener("change", () => {
  rec.deviceId = recEl.mic.value;
  if (rec.recorder) app.toast(tr("Wybrany mikrofon zadziała od następnego nagrania."));
});

/* ============================== Zdarzenia ============================== */

$("#au-new").addEventListener("click", newProject);
$("#au-new-big").addEventListener("click", newProject);
$("#au-open").addEventListener("click", openDialog);
$("#au-open-big").addEventListener("click", openDialog);
el.undo.addEventListener("click", undo);
el.redo.addEventListener("click", redo);
el.cut.addEventListener("click", cutSelection);
el.trim.addEventListener("click", trimSelection);
el.play.addEventListener("click", togglePlay);
$("#au-stop").addEventListener("click", () => stopPlayback(true));
$("#au-home").addEventListener("click", () => home(false));
$("#au-zoom-in").addEventListener("click", () => wave.zoomAt(0.5));
$("#au-zoom-out").addEventListener("click", () => wave.zoomAt(2));
el.zoomFit.addEventListener("click", () => wave.fit());

const isTyping = (t) => t.matches?.("input[type=number], input[type=text], textarea, select");

document.addEventListener("keydown", (e) => {
  if (app.current !== "audio" || root.querySelector("dialog[open]") || isTyping(e.target)) return;
  const k = e.key.toLowerCase();
  if (rec.active) {
    if (e.ctrlKey || e.altKey) return;
    if (k === " ") { e.preventDefault(); if (!e.repeat) toggleRecPause(); }
    else if (k === "enter") { e.preventDefault(); finishRecording(true); }
    else if (k === "escape") { e.preventDefault(); finishRecording(false); }
    return;
  }
  if (e.ctrlKey && !e.altKey) {
    if (k === "z" && !e.shiftKey) { e.preventDefault(); undo(); }
    else if (k === "y" || (k === "z" && e.shiftKey)) { e.preventDefault(); redo(); }
    else if (k === "o") { e.preventDefault(); openDialog(); }
    else if (k === "s") { e.preventDefault(); openExport(); }
    else if (k === "n") { e.preventDefault(); newProject(); }
    else if (k === "w") { e.preventDefault(); if (cur()) closeItem(cur()); }
    else if (k === "a") { e.preventDefault(); selectAll(); }
    else if (k === "x") { e.preventDefault(); cutSelection(); }
    else if (k === "0") { e.preventDefault(); wave.fit(); }
    else if (k === "=" || k === "+") { e.preventDefault(); wave.zoomAt(0.5); }
    else if (k === "-") { e.preventDefault(); wave.zoomAt(2); }
    return;
  }
  if (e.altKey || e.metaKey) return;
  if (k === " ") { e.preventDefault(); if (!e.repeat) togglePlay(); }
  else if (k === "home") { e.preventDefault(); home(false); }
  else if (k === "end") { e.preventDefault(); home(true); }
  else if (k === "delete" || k === "backspace") { e.preventDefault(); cutSelection(); }
  else if (k === "escape") { if (player.playing) stopPlayback(true); else select(null); }
  else if (k === "\\") setCompare(true);
  else if (k === "r") startRecording();
  else if (k === "pageup") { e.preventDefault(); stepItem(-1); }
  else if (k === "pagedown") { e.preventDefault(); stepItem(1); }
});

document.addEventListener("keyup", (e) => {
  if (e.key === "\\") setCompare(false);
});

// Przeciąganie plików: dźwięk otwieramy zawsze, filmy tylko w obszarze Dźwięk (inaczej należą do Wideo).
const VIDEO_EXTS = ["mp4", "m4v", "mkv", "mov", "webm", "avi", "wmv", "3gp"];
const accepts = (p) => IO.isAudioPath(p) && (app.current === "audio" || !VIDEO_EXTS.includes(IO.extOf(p)));
window.__TAURI__?.webview?.getCurrentWebview?.().onDragDropEvent((ev) => {
  const { type, paths } = ev.payload;
  if (type === "enter") {
    el.drop.hidden = !(app.current === "audio" && paths?.some(accepts));
  } else if (type === "leave") {
    el.drop.hidden = true;
  } else if (type === "drop") {
    el.drop.hidden = true;
    const files = paths?.filter(accepts) ?? [];
    if (files.length) openPaths(files);
  }
});

document.addEventListener("workspacechange", (e) => {
  if (e.detail !== "audio" && player.playing) stopPlayback(false);
  if (e.detail === "audio") wave.resize();
});

// Zamknięcie okna: nagrania z mikrofonu istnieją tylko w pamięci, więc pytamy o każde niewyeksportowane.
// reason "reload" – zmiana języka wczytuje okno ponownie, więc nagrania też by przepadły.
app.onBeforeClose?.(async (reason) => {
  const dirty = lib.items.filter(isDirty);
  if (!rec.active && !dirty.length) return true;
  const names = dirty.slice(0, 3).map((it) => tr`„${it.name}”`).join(", ") + (dirty.length > 3 ? tr` i ${dirty.length - 3} inne` : "");
  const what = rec.active
    ? tr("Trwa nagrywanie – zamknięcie je przerwie i nagranie przepadnie.")
    : tr`Niewyeksportowane zmiany: ${names}. Po zamknięciu przepadną.`;
  if (reason === "reload") {
    return IO.ask(tr`${what} Zmienić język mimo to?`, tr("Zmiana języka"), tr("Zmień"), tr("Anuluj"));
  }
  return IO.ask(tr`${what} Zamknąć Cut Cut?`, tr("Zamknąć Cut Cut?"), tr("Zamknij"), tr("Anuluj"));
});

/* ============================== API dla innych obszarów ============================== */

app.audio = {
  /** Otwiera plik do edycji i rozwiązuje się po „Wróć do filmu” ({ path }) albo zamknięciu (null). */
  edit({ path, title }) {
    return new Promise((resolve) => {
      openPaths([path], { origin: { kind: "video", resolve }, title: title ?? IO.fileName(path) }).then((it) => {
        if (!it) resolve(null);
      });
    });
  },
};

/* ============================== Start ============================== */

buildPanel();
syncControls();
updateChrome();
renderStrip();
