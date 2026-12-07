// Komunikacja obszaru Wideo z częścią Rust (FFmpeg, okna plików, protokół zasobów).
import { tr } from "../i18n.js";


const tauri = () => window.__TAURI__;
const invoke = (cmd, args) => tauri().core.invoke(cmd, args);

export const VIDEO_EXTS = ["mp4", "mov", "mkv", "avi", "webm", "m4v", "wmv", "flv", "mts", "m2ts", "ts", "3gp", "mpg", "mpeg", "ogv"];
export const AUDIO_EXTS = ["mp3", "wav", "aac", "m4a", "flac", "ogg", "oga", "opus", "wma"];

export const extOf = (path) => (path.match(/\.([^.\\/]+)$/)?.[1] ?? "").toLowerCase();
export const fileName = (path) => path.split(/[\\/]/).pop();
export const stemOf = (path) => fileName(path).replace(/\.[^.]+$/, "");
export const isMediaPath = (p) => VIDEO_EXTS.includes(extOf(p)) || AUDIO_EXTS.includes(extOf(p));
/** Ścieżki w Windows nie rozróżniają wielkości liter ani ukośników. */
export const samePath = (a, b) => a.replace(/\\/g, "/").toLowerCase() === b.replace(/\\/g, "/").toLowerCase();

/** Błąd z Rust (string) albo z JS (Error) → tekst dla użytkownika. */
export const errText = (e) => String(e?.message ?? e);

/** Okno wyboru filmów i nagrań (wiele naraz). */
export async function pickMedia() {
  const res = await tauri().dialog.open({
    multiple: true,
    directory: false,
    filters: [
      { name: tr("Filmy i dźwięk"), extensions: [...VIDEO_EXTS, ...AUDIO_EXTS] },
      { name: tr("Wszystkie pliki"), extensions: ["*"] },
    ],
  });
  if (!res) return null;
  return Array.isArray(res) ? res : [res];
}

/** Wersja FFmpeg albo wyjątek z opisem, czego brakuje. */
export const ffmpegStatus = () => invoke("ffmpeg_status");
export const probe = (path) => invoke("media_probe", { path });
export const thumbs = (path, times, height) => invoke("media_thumbs", { path, times, height });
export const waveform = (path, points) => invoke("media_waveform", { path, points });

function channel(onProgress) {
  const ch = new (tauri().core.Channel)();
  ch.onmessage = (v) => onProgress?.(v);
  return ch;
}

const hevcOk = () => {
  try {
    return !!window.MediaSource?.isTypeSupported('video/mp4; codecs="hvc1.1.6.L93.B0"');
  } catch {
    return false;
  }
};

/** Ścieżka do odtwarzania w podglądzie: oryginał albo kopia robocza (H.264 720p). */
export const proxy = (path, onProgress) => invoke("media_proxy", { path, hevcOk: hevcOk(), onProgress: channel(onProgress) });

/** Adres pliku dla <video>/<img> (protokół zasobów Tauri). */
export const assetUrl = (path) => tauri().core.convertFileSrc(path);

export const exportVideo = (job, id, onProgress) => invoke("video_export", { job, id, onProgress: channel(onProgress) });
export const exportFrame = (job) => invoke("video_frame", { job });
export const exportAudio = (job, id, onProgress) => invoke("audio_export", { job, id, onProgress: channel(onProgress) });
export const cancel = (id) => invoke("ffmpeg_cancel", { id });
/** Kodery sprzętowe działające na tym komputerze. */
export const encoders = () => invoke("video_encoders");
/** Wolna nazwa pliku w katalogu: „stem.ext”, „stem (2).ext”… */
export const uniquePath = (dir, stem, ext) => invoke("unique_path", { dir, stem, ext });
export const reveal = (path) => invoke("reveal_in_folder", { path });
export const desktopDir = () => tauri().path.desktopDir();

/** Okno „Zapisz jako”; dopisuje rozszerzenie, jeśli użytkownik je pominął. */
export async function pickSave(defaultPath, filters) {
  let path = await tauri().dialog.save({ defaultPath, filters });
  if (!path) return null;
  const exts = filters?.[0]?.extensions ?? [];
  if (exts.length && !exts.includes(extOf(path))) path += "." + exts[0];
  return path;
}

export async function ask(message, title, okLabel = tr("Tak"), cancelLabel = tr("Anuluj")) {
  const dialog = tauri()?.dialog;
  if (!dialog) return confirm(message);
  return dialog.ask(message, { title, kind: "info", okLabel, cancelLabel });
}

/** Czas w sekundach → „m:ss” (albo „h:mm:ss”). */
export function fmtDur(s) {
  s = Math.max(0, Math.round(s || 0));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  const ss = String(sec).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}
