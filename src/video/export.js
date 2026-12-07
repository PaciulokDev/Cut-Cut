// Eksport filmu: presety, opis zadania dla FFmpeg (RenderJob jak w src-tauri/src/render.rs)
// i okno eksportu z postępem.
//
// Ustawienia (Settings): { preset, container, vcodec, hw, res, w, h, fps, quality, kbps, acodec, akbps }
//   res  – procent rozmiaru projektu (50…200) albo "custom" (wtedy w × h),
//   fps  – "project" albo liczba, kbps – null = tryb jakości (suwak quality 0..100).

import { tr, locale, decimal } from "../i18n.js";
import * as M from "./model.js";
import * as IO from "./io.js";
import { cubeText, isIdentity, colorKey } from "./color.js";
import { renderOverlayPng } from "./overlays.js";

const KEY = "cutcut.video.export";
const even = (v) => Math.max(2, Math.floor(v) & ~1);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

export const PRESETS = [
  // Rozmiar i FPS projektu (czyli materiału, gdy projekt jest „jak materiał”), jakość zamiast bitrate.
  { id: "source", label: tr("Jak materiał") },
  { id: "yt1080", label: "YouTube 1080p", w: 1920, h: 1080, fps: "project≤60", container: "mp4", vcodec: "h264", kbps: (fps) => (fps > 30 ? 18000 : 12000), acodec: "aac", akbps: 384 },
  { id: "yt4k", label: "YouTube 4K", w: 3840, h: 2160, fps: "project≤60", container: "mp4", vcodec: "h264", kbps: (fps) => (fps > 30 ? 68000 : 45000), acodec: "aac", akbps: 384 },
  { id: "vertical", label: "TikTok / Reels / Shorts", w: 1080, h: 1920, fps: 30, container: "mp4", vcodec: "h264", kbps: () => 10000, acodec: "aac", akbps: 192 },
  { id: "ig45", label: tr("Instagram – post 4:5"), w: 1080, h: 1350, fps: 30, container: "mp4", vcodec: "h264", kbps: () => 8000, acodec: "aac", akbps: 192 },
  { id: "ig11", label: tr("Instagram – kwadrat"), w: 1080, h: 1080, fps: 30, container: "mp4", vcodec: "h264", kbps: () => 8000, acodec: "aac", akbps: 192 },
  { id: "custom", label: tr("Własne") },
];

/** Kontenery i pasujące kodeki – ta sama tabela co `container_codecs` w render.rs. */
export const CONTAINERS = [
  { id: "mp4", label: "MP4", v: ["h264", "h265", "av1"], a: ["aac", "mp3", "opus"] },
  { id: "mov", label: "MOV", v: ["h264", "h265", "prores"], a: ["aac", "pcm"] },
  { id: "mkv", label: "MKV", v: ["h264", "h265", "av1", "vp9"], a: ["aac", "opus", "mp3", "flac", "pcm"] },
  { id: "webm", label: "WebM", v: ["vp9", "av1"], a: ["opus"] },
  { id: "gif", label: "GIF", v: ["gif"], a: [] },
];
export const VCODECS = { h264: "H.264", h265: "H.265 (HEVC)", av1: "AV1", vp9: "VP9", prores: "ProRes 422", gif: "GIF" };
export const ACODECS = { aac: "AAC", mp3: "MP3", opus: "Opus", pcm: "PCM", flac: "FLAC" };
export const FPS_CHOICES = ["project", 24, 25, 30, 50, 60];
export const RES_CHOICES = [50, 75, 100, 150, 200, "custom"];
const AKBPS = [128, 192, 256, 320, 384];
const HW = ["nvenc", "qsv", "amf"];

/** Formaty eksportu samego dźwięku. */
export const AUDIO_FORMATS = {
  mp3: { label: "MP3", acodec: "mp3", akbps: 320 },
  wav: { label: "WAV", acodec: "pcm", akbps: 0 },
  m4a: { label: "M4A (AAC)", acodec: "aac", akbps: 256 },
  flac: { label: "FLAC", acodec: "flac", akbps: 0 },
  opus: { label: "Opus", acodec: "opus", akbps: 192 },
};

const containerOf = (id) => CONTAINERS.find((c) => c.id === id) ?? CONTAINERS[0];

export function presetSettings(presetId, project) {
  const c = project.canvas, P = PRESETS.find((x) => x.id === presetId);
  if (P?.id === "source") {
    return { preset: "source", container: "mp4", vcodec: "h264", hw: null, res: 100, w: even(c.w), h: even(c.h), fps: "project", quality: 70, kbps: null, acodec: "aac", akbps: 192 };
  }
  if (!P || P.id === "custom") {
    return { preset: "custom", container: "mp4", vcodec: "h264", hw: null, res: 100, w: even(c.w), h: even(c.h), fps: "project", quality: 70, kbps: null, acodec: "aac", akbps: 192 };
  }
  const fps = P.fps === "project≤60" ? Math.min(c.fps || 30, 60) : P.fps;
  return { preset: P.id, container: P.container, vcodec: P.vcodec, hw: null, res: "custom", w: P.w, h: P.h, fps, quality: 70, kbps: P.kbps(fps), acodec: P.acodec, akbps: P.akbps };
}

/** Rozmiar i liczba klatek wyniku. */
export function outSize(s, p) {
  if (typeof s.res === "number") return { w: even((p.canvas.w * s.res) / 100), h: even((p.canvas.h * s.res) / 100) };
  return { w: even(s.w), h: even(s.h) };
}
export const outFps = (s, p) => (s.fps === "project" || !s.fps ? p.canvas.fps || 30 : s.fps);

export function aspectMismatch(s, p) {
  const { w, h } = outSize(s, p);
  return Math.abs(w / h - p.canvas.w / p.canvas.h) > 0.01;
}

/** Ustawienia poprawione do tabeli kodeków (kodek z innego kontenera → pierwszy pasujący). */
function normalize(s) {
  const c = containerOf(s.container);
  const vcodec = c.v.includes(s.vcodec) ? s.vcodec : c.v[0];
  const acodec = !c.a.length ? null : s.acodec === null ? null : c.a.includes(s.acodec) ? s.acodec : c.a[0];
  const hw = ["h264", "h265", "av1"].includes(vcodec) ? s.hw : null;
  return { ...s, container: c.id, vcodec, acodec, hw };
}

/* ------------------------------ Opis zadania ------------------------------ */

function sourceOf(p, mediaId) {
  const m = M.mediaOf(p, mediaId);
  if (!m) throw new Error(tr("Brak pliku w galerii."));
  if (m.missing) throw new Error(tr`Brak pliku źródłowego: ${IO.fileName(m.path)}`);
  return m;
}

function lutFor(cache, color) {
  if (isIdentity(color)) return null;
  const k = colorKey(color);
  if (!cache.has(k)) cache.set(k, cubeText(color));
  return cache.get(k);
}

function clipJob(p, c, { srcIn = c.in, srcOut = c.out, trans = 0, luts = null } = {}) {
  const m = sourceOf(p, c.media);
  return {
    path: m.path,
    hasAudio: m.hasAudio,
    srcIn,
    srcOut,
    speed: c.speed,
    volume: c.volume,
    fadeIn: c.fadeIn,
    fadeOut: c.fadeOut,
    fit: c.fit,
    lut: luts ? lutFor(luts, c.color) : null,
    audioDetached: c.audioDetached,
    transition: trans > 0 ? { kind: c.transition.type, duration: trans } : null,
  };
}

function audioEntry(p, it, start = it.start) {
  const m = sourceOf(p, it.media);
  return { path: m.path, srcIn: it.in, srcOut: it.out, start, speed: it.speed, volume: it.volume, fadeIn: it.fadeIn, fadeOut: it.fadeOut };
}

const edge = (e) => ({ kind: e.type, duration: e.duration });
const NO_EDGE = { kind: "none", duration: 0 };

function output(s, p, path) {
  const n = normalize(s);
  const { w, h } = outSize(n, p);
  const gif = n.vcodec === "gif";
  return {
    path,
    container: n.container,
    vcodec: n.vcodec,
    hw: n.hw ?? null,
    w,
    h,
    fps: outFps(n, p),
    quality: clamp(Math.round(n.quality ?? 70), 0, 100),
    bitrateKbps: gif || !n.kbps ? null : Math.round(n.kbps),
    acodec: gif ? null : n.acodec,
    abitrateKbps: n.akbps ?? 192,
    seek: null,
  };
}

/** Cały film. Obiekty T1 jako PNG w rozdzielczości wyjściowej. */
export async function buildJob(p, s, outPath) {
  const out = output(s, p, outPath);
  const luts = new Map();
  const clips = M.layout(p).map((e, i) => clipJob(p, e.clip, { trans: i ? e.trans : 0, luts }));
  const audio = [...p.a1, ...p.a2].map((it) => audioEntry(p, it));
  const D = M.duration(p);
  const overlays = [];
  for (const o of p.t1) {
    if (o.start >= D) continue;
    overlays.push({ png: await renderOverlayPng(o.mark, p.canvas.w, p.canvas.h, out.w, out.h), start: o.start, end: o.start + o.duration, fade: o.fade });
  }
  return { clips, overlays, audio, intro: edge(p.intro), outro: edge(p.outro), output: out };
}

/**
 * Jedna klatka w chwili t: tylko potrzebny kawałek osi. Zaczyna się od początku przejścia
 * obejmującego t (albo od 0 w trakcie „Początku filmu”), a gdy t wypada w „Końcu filmu” –
 * sięga do końca, żeby zanikanie liczyło się tak samo jak w całym filmie.
 */
export async function sliceJob(p, s, t) {
  const D = M.duration(p), fps = p.canvas.fps || 30, f = 1 / fps;
  // Podgląd pokazuje klatkę, która zaczęła się przed t; -ss w FFmpeg wziąłby następną.
  t = clamp(Math.floor(t * fps + 1e-6) / fps, 0, Math.max(0, D - f));
  const lay = M.layout(p);
  const introOn = p.intro.type !== "none" && p.intro.duration > 0 && t < p.intro.duration;
  const outroOn = p.outro.type !== "none" && p.outro.duration > 0 && t >= D - p.outro.duration;
  let t0 = introOn ? 0 : t, t1 = outroOn ? D : Math.min(D, t + f);
  for (const e of lay) {
    if (e.trans > 0 && t >= e.start && t < e.start + e.trans) {
      t0 = Math.min(t0, e.start);
      t1 = Math.max(t1, e.start + e.trans);
    }
  }
  const eps = 1e-9, luts = new Map(), clips = [];
  for (const e of lay) {
    if (e.end <= t0 + eps || e.start >= t1 - eps) continue;
    if (!outroOn && e.start > t + eps) continue; // klip zaczyna się po klatce
    const a = Math.max(e.start, t0), b = Math.min(e.end, t1);
    const srcIn = e.clip.in + (a - e.start) * e.clip.speed;
    const srcOut = e.clip.in + (b - e.start) * e.clip.speed;
    const trans = clips.length && e.trans > 0 ? Math.min(e.trans, b - a) : 0;
    clips.push(clipJob(p, e.clip, { srcIn, srcOut, trans, luts }));
  }
  const container = s.container === "jpg" ? "jpg" : "png";
  const overlays = [];
  for (const { overlay: o, alpha } of M.overlaysAt(p, t)) {
    overlays.push({ png: await renderOverlayPng(o.mark, p.canvas.w, p.canvas.h, p.canvas.w, p.canvas.h, alpha), start: 0, end: t1 - t0, fade: 0 });
  }
  return {
    clips,
    overlays,
    audio: [],
    intro: introOn ? edge(p.intro) : NO_EDGE,
    outro: outroOn ? edge(p.outro) : NO_EDGE,
    output: {
      path: s.path ?? "",
      container,
      vcodec: container === "jpg" ? "mjpeg" : "png",
      hw: null,
      w: even(p.canvas.w),
      h: even(p.canvas.h),
      fps,
      quality: 90,
      bitrateKbps: null,
      acodec: null,
      abitrateKbps: 0,
      seek: t - t0,
    },
  };
}

/** Sam dźwięk: cały film, dźwięk jednego klipu V1 albo element A1/A2 (od zera). */
export function audioJob(p, scope, format, outPath) {
  const F = AUDIO_FORMATS[format] ?? AUDIO_FORMATS.mp3;
  let clips = [], audio = [], intro = NO_EDGE, outro = NO_EDGE;
  if (scope.kind === "all") {
    clips = M.layout(p).map((e, i) => clipJob(p, e.clip, { trans: i ? e.trans : 0 }));
    audio = [...p.a1, ...p.a2].map((it) => audioEntry(p, it));
    intro = edge(p.intro);
    outro = edge(p.outro);
  } else {
    const f = M.findItem(p, scope.id);
    if (!f || f.track === "t1") throw new Error(tr("Brak elementu z dźwiękiem."));
    audio = [audioEntry(p, f.item, 0)];
  }
  return {
    clips,
    overlays: [],
    audio,
    intro,
    outro,
    output: {
      path: outPath,
      container: AUDIO_FORMATS[format] ? format : "mp3",
      vcodec: null,
      hw: null,
      w: even(p.canvas.w),
      h: even(p.canvas.h),
      fps: p.canvas.fps || 30,
      quality: 70,
      bitrateKbps: null,
      acodec: F.acodec,
      abitrateKbps: F.akbps,
      seek: null,
    },
  };
}

/* ------------------------------ Okno eksportu ------------------------------ */

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};
const fmtMb = (kbps) => `${(kbps / 1000).toLocaleString(locale, { maximumFractionDigits: 1 })} Mb/s`;
const fmtFps = (f) => decimal(f);

function loadSettings(p) {
  let saved = null;
  try {
    saved = JSON.parse(localStorage.getItem(KEY));
  } catch {}
  if (!saved?.preset || !PRESETS.some((x) => x.id === saved.preset)) return presetSettings("source", p);
  const s = saved.preset === "custom" ? normalize({ ...presetSettings("custom", p), ...saved }) : presetSettings(saved.preset, p);
  // Zapamiętany preset o innych proporcjach niż projekt (np. TikTok po filmie 16:9) – jak materiał.
  return aspectMismatch(s, p) ? presetSettings("source", p) : s;
}

/**
 * createExportDialog({ dialog, getProject, edit, toast }) -> { open(), busy }
 * `edit(fn)` – zmiana projektu z historią (przycisk „Zmień format projektu”).
 */
export function createExportDialog({ dialog, getProject, edit, toast, canvasForFormat }) {
  let s = null, encoders = null, running = null;
  const body = el("div", "modal-body");
  dialog.replaceChildren(body);

  /* Widok ustawień */
  const settings = el("div");
  settings.id = "vx-settings";
  const title = el("h2", null, tr("Eksportuj film"));
  const sub = el("div", "vx-sub");
  const presets = el("div", "vx-presets");
  for (const P of PRESETS) {
    const b = el("button", "vx-preset");
    b.type = "button";
    b.dataset.preset = P.id;
    b.append(el("span", "vx-preset-name", P.label), el("span", "vx-preset-spec", P.w ? `${P.w}×${P.h}` : tr("format, kodek, FPS…")));
    b.addEventListener("click", () => setPreset(P.id));
    presets.append(b);
  }
  const warn = el("div", "vx-warn");
  const warnText = el("span");
  const warnBtn = el("button", "tb-btn", tr("Zmień format projektu"));
  warnBtn.type = "button";
  warn.append(warnText, warnBtn);
  warnBtn.addEventListener("click", () => {
    const { w, h } = outSize(s, getProject());
    edit((p) => {
      p.canvas = { ...canvasForFormat(p.canvas, { w, h }), fps: p.canvas.fps, auto: false };
    });
    sync();
  });
  const summary = el("div", "vx-summary");

  const custom = el("div", "vx-custom");
  custom.id = "vx-custom";
  const field = (label, ...kids) => {
    const f = el("div", "field");
    const l = el("div", "field-label");
    l.append(el("span", null, label));
    f.append(l, ...kids);
    return f;
  };
  const chipRow = (id, cls = "chips small") => {
    const c = el("div", cls);
    c.id = id;
    return c;
  };
  const container = chipRow("vx-container");
  const vcodec = chipRow("vx-vcodec");
  const hwBtn = el("button", "chip vx-hw", tr("Karta graficzna"));
  hwBtn.type = "button";
  hwBtn.id = "vx-hw";
  hwBtn.title = tr("Kodowanie sprzętowe – szybciej, plik zwykle nieco większy");
  const res = chipRow("vx-res");
  const sizeRow = el("div", "size-row vx-size");
  const wIn = el("input"), hIn = el("input");
  for (const i of [wIn, hIn]) {
    i.type = "number";
    i.min = 16;
    i.max = 8192;
    i.step = 2;
  }
  sizeRow.append(wIn, el("span", null, "×"), hIn);
  const fpsRow = chipRow("vx-fps");
  const rateMode = chipRow("vx-rate", "chips seg small");
  const qIn = el("input");
  qIn.type = "range";
  qIn.min = 0;
  qIn.max = 100;
  qIn.id = "vx-quality";
  const qVal = el("span", "field-val");
  const kIn = el("input");
  kIn.type = "number";
  kIn.min = 0.5;
  kIn.max = 200;
  kIn.step = 0.5;
  kIn.id = "vx-kbps";
  const kRow = el("div", "size-row vx-kbps");
  kRow.append(kIn, el("span", null, "Mb/s"));
  const acodec = chipRow("vx-acodec");
  const akbps = chipRow("vx-akbps");
  const rateField = field(tr("Jakość"), rateMode, qIn, kRow);
  rateField.querySelector(".field-label").append(qVal);
  const audioField = field(tr("Dźwięk"), acodec, akbps);
  const vField = field(tr("Kodek obrazu"), vcodec);
  vcodec.after(hwBtn);
  custom.append(
    field(tr("Format pliku"), container),
    vField,
    field(tr("Rozdzielczość"), res, sizeRow),
    field(tr("Klatki na sekundę"), fpsRow),
    rateField,
    audioField,
  );

  const actions = el("div", "modal-actions");
  const close = el("button", "tb-btn", tr("Anuluj"));
  const go = el("button", "tb-btn primary", tr("Eksportuj…"));
  close.type = go.type = "button";
  close.id = "vx-close";
  go.id = "vx-go";
  actions.append(close, go);
  settings.append(title, sub, presets, warn, summary, custom, actions);

  /* Postęp i wynik */
  const progress = el("div", "vx-progress");
  const progFile = el("div", "vx-file");
  const bar = el("div", "vx-bar");
  const barFill = el("div");
  bar.append(barFill);
  const progText = el("div", "vx-progress-text");
  const stop = el("button", "tb-btn", tr("Anuluj"));
  stop.type = "button";
  stop.id = "vx-stop";
  const progActions = el("div", "modal-actions");
  progActions.append(stop);
  progress.append(el("h2", null, tr("Eksportowanie filmu")), progFile, bar, progText, progActions);

  const done = el("div", "vx-done");
  const doneFile = el("div", "vx-file");
  const reveal = el("button", "tb-btn", tr("Pokaż w folderze"));
  const ok = el("button", "tb-btn primary", tr("Zamknij"));
  reveal.type = ok.type = "button";
  reveal.id = "vx-reveal";
  ok.id = "vx-ok";
  const doneActions = el("div", "modal-actions");
  doneActions.append(reveal, ok);
  done.append(el("h2", null, tr("Film zapisany")), doneFile, doneActions);
  body.append(settings, progress, done);

  const view = (v) => {
    settings.hidden = v !== "settings";
    progress.hidden = v !== "progress";
    done.hidden = v !== "done";
  };

  /* Ustawienia → kontrolki */
  const chips = (row, items, active, onPick) => {
    row.replaceChildren(
      ...items.map(([v, label]) => {
        const b = el("button", "chip", label);
        b.type = "button";
        b.dataset.v = String(v);
        b.classList.toggle("active", v === active);
        b.addEventListener("click", () => onPick(v));
        return b;
      }),
    );
  };
  const hwFor = (vc) => HW.find((h) => encoders?.includes(`${vc === "h265" ? "hevc" : vc}_${h}`)) ?? null;
  const set = (patch) => {
    s = normalize({ ...s, ...patch });
    sync();
  };

  function setPreset(id) {
    if (id === "custom") s = normalize({ ...s, preset: "custom" });
    else s = presetSettings(id, getProject());
    sync();
  }

  function sync() {
    if (!s) return;
    const p = getProject();
    const { w, h } = outSize(s, p), fps = outFps(s, p), D = M.duration(p);
    const isCustom = s.preset === "custom";
    sub.textContent = `${IO.fmtDur(D)} · ${p.v1.length} ${tr(p.v1.length === 1 ? "klip" : p.v1.length < 5 ? "klipy" : "klipów")} · ${tr("projekt")} ${p.canvas.w}×${p.canvas.h}`;
    for (const b of presets.children) b.classList.toggle("active", b.dataset.preset === s.preset);
    presets.querySelector('[data-preset="source"] .vx-preset-spec').textContent = `${even(p.canvas.w)}×${even(p.canvas.h)} · ${tr`${fmtFps(p.canvas.fps)} kl./s`}`;
    warn.hidden = !aspectMismatch(s, p);
    warnText.textContent = tr`Proporcje wyniku (${w}×${h}) różnią się od projektu (${p.canvas.w}×${p.canvas.h}) – obraz zostanie dopasowany wg ustawień klipów.`;

    const gif = s.vcodec === "gif";
    const parts = [`${VCODECS[s.vcodec]}${s.hw ? tr(" (karta graficzna)") : ""}`, `${w}×${h}`, tr`${fmtFps(gif ? Math.min(fps, 25) : fps)} kl./s`];
    if (!gif) parts.push(s.kbps ? fmtMb(s.kbps) : tr`jakość ${s.quality}`);
    parts.push(s.acodec ? `${ACODECS[s.acodec]}${["pcm", "flac"].includes(s.acodec) ? "" : ` ${s.akbps} kb/s`}` : tr("bez dźwięku"));
    let line = parts.join(" · ");
    if (s.kbps && !gif) {
      const mb = (((s.kbps + (s.acodec ? s.akbps : 0)) * D) / 8 / 1000);
      line += tr` · ok. ${mb < 10 ? decimal(mb.toFixed(1)) : Math.round(mb)} MB`;
    }
    summary.textContent = line;

    custom.hidden = !isCustom;
    if (!isCustom) return;
    const c = containerOf(s.container);
    chips(container, CONTAINERS.map((x) => [x.id, x.label]), s.container, (v) => set({ container: v, acodec: s.acodec ?? containerOf(v).a[0] ?? null }));
    chips(vcodec, c.v.map((v) => [v, VCODECS[v]]), s.vcodec, (v) => set({ vcodec: v, hw: s.hw && hwFor(v) }));
    const hw = hwFor(s.vcodec);
    hwBtn.hidden = !hw;
    hwBtn.classList.toggle("active", !!s.hw);
    chips(res, RES_CHOICES.map((r) => [r, r === "custom" ? tr("Własna") : r === 100 ? tr("Projekt") : `${r} %`]), s.res, (v) =>
      set(v === "custom" ? { res: v, w, h } : { res: v }));
    sizeRow.hidden = s.res !== "custom";
    if (document.activeElement !== wIn) wIn.value = w;
    if (document.activeElement !== hIn) hIn.value = h;
    chips(fpsRow, FPS_CHOICES.map((f) => [f, f === "project" ? tr`Projekt (${fmtFps(p.canvas.fps)})` : String(f)]), s.fps, (v) => set({ fps: v }));
    rateField.hidden = gif;
    chips(rateMode, [["q", tr("Jakość")], ["b", "Bitrate"]], s.kbps ? "b" : "q", (v) =>
      set({ kbps: v === "b" ? s.kbps || (w * h >= 3840 * 2160 ? 45000 : 10000) : null }));
    qIn.hidden = !!s.kbps;
    kRow.hidden = !s.kbps;
    qIn.value = s.quality;
    qVal.textContent = s.kbps ? "" : `${s.quality}`;
    if (s.kbps && document.activeElement !== kIn) kIn.value = s.kbps / 1000;
    audioField.hidden = !c.a.length;
    chips(acodec, [...c.a.map((a) => [a, ACODECS[a]]), [null, tr("Bez dźwięku")]], s.acodec, (v) => set({ acodec: v }));
    akbps.hidden = !s.acodec || ["pcm", "flac"].includes(s.acodec);
    chips(akbps, AKBPS.map((k) => [k, `${k} kb/s`]), s.akbps, (v) => set({ akbps: v }));
  }

  hwBtn.addEventListener("click", () => set({ hw: s.hw ? null : hwFor(s.vcodec) }));
  const sizeInput = () => set({ w: clamp(Number(wIn.value) || 2, 16, 8192), h: clamp(Number(hIn.value) || 2, 16, 8192) });
  wIn.addEventListener("change", sizeInput);
  hIn.addEventListener("change", sizeInput);
  qIn.addEventListener("input", () => set({ quality: Number(qIn.value) }));
  kIn.addEventListener("change", () => set({ kbps: clamp(Math.round(Number(kIn.value) * 1000) || 500, 500, 200000) }));

  /* Eksport */
  async function start() {
    const p = getProject();
    const first = p.v1[0] && M.mediaOf(p, p.v1[0].media);
    const name = `${first ? IO.stemOf(first.path) : "film"}.${s.container}`;
    let dir = "";
    try {
      dir = await IO.desktopDir();
    } catch {}
    const label = containerOf(s.container).label;
    const path = await IO.pickSave(dir ? `${dir.replace(/[\\/]$/, "")}\\${name}` : name, [{ name: tr`Film ${label}`, extensions: [s.container] }]);
    if (!path) return;
    localStorage.setItem(KEY, JSON.stringify(s));
    let job;
    try {
      job = await buildJob(p, s, path);
    } catch (e) {
      toast(IO.errText(e), "error");
      return;
    }
    const id = `export-${Date.now()}`;
    running = { id, cancelled: false, t0: performance.now() };
    progFile.textContent = IO.fileName(path);
    doneFile.textContent = path;
    onProgress(0);
    view("progress");
    try {
      await IO.exportVideo(job, id, onProgress);
      running = null;
      view("done");
      reveal.onclick = () => IO.reveal(path).catch((e) => toast(IO.errText(e), "error"));
      toast(tr`Zapisano film: ${IO.fileName(path)}`);
    } catch (e) {
      const cancelled = running?.cancelled || IO.errText(e) === "Anulowano";
      running = null;
      view("settings");
      if (!cancelled) toast(IO.errText(e), "error");
    }
  }

  function onProgress(v) {
    const f = clamp(Number(v) || 0, 0, 1);
    barFill.style.width = `${(f * 100).toFixed(1)}%`;
    let text = `${Math.round(f * 100)} %`;
    if (running && f > 0.02 && f < 1) {
      const elapsed = (performance.now() - running.t0) / 1000;
      text += tr` · zostało ok. ${IO.fmtDur(((1 - f) * elapsed) / f)}`;
    }
    progText.textContent = text;
  }

  go.addEventListener("click", start);
  close.addEventListener("click", () => dialog.close());
  ok.addEventListener("click", () => dialog.close());
  stop.addEventListener("click", () => {
    if (!running) return;
    running.cancelled = true;
    IO.cancel(running.id).catch(() => {});
  });
  // Esc w trakcie eksportu nie zamyka okna (najpierw „Anuluj”).
  dialog.addEventListener("cancel", (e) => {
    if (running) e.preventDefault();
  });

  return {
    open() {
      if (dialog.open) return;
      if (!running) {
        s = loadSettings(getProject());
        view("settings");
      }
      sync();
      dialog.showModal();
      (running ? stop : go).focus();
      if (!encoders) {
        IO.encoders().then((list) => {
          encoders = Array.isArray(list) ? list : [];
          sync();
        }, () => (encoders = []));
      }
    },
    sync,
    get busy() {
      return !!running;
    },
  };
}

/* ------------------------------ Klatka i dźwięk ------------------------------ */

const toast = (msg, kind) => window.CutCut?.toast(msg, kind);
const pad2 = (n) => String(n).padStart(2, "0");
const joinPath = (dir, name) => `${String(dir).replace(/[\\/]+$/, "")}\\${name}`;

/** Znacznik czasu do nazwy pliku: „mm-ss-ff” (ff – klatka w sekundzie). */
export function frameStamp(t, fps) {
  t = Math.max(0, t + 1e-6);
  const s = Math.floor(t);
  return `${pad2(Math.floor(s / 60))}-${pad2(s % 60)}-${pad2(Math.floor((t - s) * (fps || 30)))}`;
}

/** Katalog plików przekazywanych między obszarami (%LOCALAPPDATA%\app.cutcut.editor\handoff). */
async function handoffDir() {
  return joinPath(await window.__TAURI__.path.appLocalDataDir(), "handoff");
}

/** Plik docelowy: wolna nazwa na pulpicie / w handoff albo okno „Zapisz jako”. */
async function target(where, stem, ext, filter) {
  if (where === "saveAs") return IO.pickSave(joinPath(await IO.desktopDir(), `${stem}.${ext}`), [filter]);
  const dir = where === "desktop" ? await IO.desktopDir() : await handoffDir();
  return IO.uniquePath(dir, stem, ext);
}

/**
 * Bieżąca klatka (w rozdzielczości projektu, z kolorami, przejściami i obiektami).
 * where: "desktop" | "saveAs" | "photo" (otwiera w obszarze Zdjęcia). Zwraca ścieżkę albo null.
 */
export async function saveFrame(p, t, where) {
  if (!p.v1.length) throw new Error(tr("Oś czasu jest pusta."));
  const first = M.mediaOf(p, p.v1[0].media);
  const stem = `${IO.stemOf(first.path)}_${frameStamp(t, p.canvas.fps)}`;
  const path = await target(where, stem, "png", { name: tr("Obraz PNG / JPG"), extensions: ["png", "jpg"] });
  if (!path) return null;
  const container = /\.jpe?g$/i.test(path) ? "jpg" : "png";
  await IO.exportFrame(await sliceJob(p, { container, path }, t));
  if (where === "photo") {
    if (window.CutCut?.openInPhoto) await window.CutCut.openInPhoto(path);
    else toast(tr`Obszar Zdjęcia niedostępny. Klatkę zapisano w ${path}`, "error");
  } else toast(where === "desktop" ? tr`Zapisano na pulpicie: ${IO.fileName(path)}` : tr`Zapisano klatkę: ${IO.fileName(path)}`);
  return path;
}

/** Plik źródłowy zakresu dźwięku (do nazwy wyniku). */
function scopeSource(p, scope) {
  const id = scope.kind === "all" ? p.v1[0]?.id : scope.id;
  const f = id && M.findItem(p, id);
  return f ? M.mediaOf(p, f.item.media) : null;
}

/**
 * Dźwięk zakresu (`audioJob`) do pliku. where: "desktop" | "saveAs" | "audio".
 * „audio” – WAV do handoff i edycja w obszarze Dźwięk; wynik `{ path, result }`, gdzie
 * result to odpowiedź `CutCut.audio.edit` ({ path } albo null). Rezygnacja z okna zapisu → null.
 */
// `wrap(fn)` obejmuje samo zapisywanie pliku (np. zasłona „trwa…”) – nie czekanie na obszar Dźwięk.
export async function saveAudio(p, scope, where, format = "wav", wrap = (fn) => fn()) {
  if (where === "audio") format = "wav";
  const F = AUDIO_FORMATS[format] ?? AUDIO_FORMATS.wav;
  const src = scopeSource(p, scope);
  if (!src) throw new Error(tr("Brak dźwięku do eksportu."));
  const stem = `${IO.stemOf(src.path)}_dzwiek`;
  const path = await target(where, stem, format, { name: tr`Dźwięk ${F.label}`, extensions: [format] });
  if (!path) return null;
  await wrap(() => IO.exportAudio(audioJob(p, scope, format, path), `audio-${Date.now()}`, null));
  if (where !== "audio") {
    toast(where === "desktop" ? tr`Zapisano na pulpicie: ${IO.fileName(path)}` : tr`Zapisano dźwięk: ${IO.fileName(path)}`);
    return { path, result: null };
  }
  const api = window.CutCut?.audio;
  if (!api?.edit) {
    toast(tr`Zakładka Dźwięk nie jest jeszcze gotowa. Dźwięk zapisano w ${path}`, "error");
    return { path, result: null };
  }
  return { path, result: await api.edit({ path, title: IO.fileName(src.path) }) };
}
