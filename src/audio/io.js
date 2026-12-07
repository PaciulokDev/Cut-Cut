// Komunikacja obszaru Dźwięk z częścią Rust (FFmpeg) i okna plików.
import { tr } from "../i18n.js";


const tauri = () => window.__TAURI__;
export const hasNative = () => !!window.__TAURI__;

/** Rozszerzenia otwierane w obszarze Dźwięk (wszystko dekoduje FFmpeg, z filmów bierze ścieżkę dźwięku). */
export const AUDIO_EXTS = [
  "wav", "mp3", "m4a", "aac", "flac", "ogg", "oga", "opus", "wma", "aif", "aiff", "aifc", "amr", "ac3", "mka",
  "mp4", "m4v", "mkv", "mov", "webm", "avi", "wmv", "3gp",
];

export const extOf = (path) => (path.match(/\.([^.\\/]+)$/)?.[1] ?? "").toLowerCase();
export const fileName = (path) => path.split(/[\\/]/).pop();
export const baseName = (name) => name.replace(/\.[^.]+$/, "");
export const isAudioPath = (path) => AUDIO_EXTS.includes(extOf(path));

/** Formaty eksportu. `rates` – dostępne jakości (kb/s), `def` – domyślna. */
export const EXPORT_FORMATS = [
  { id: "wav", label: "WAV", ext: "wav", depths: [16, 24], def: 16, lossless: true },
  { id: "flac", label: "FLAC", ext: "flac", lossless: true },
  { id: "mp3", label: "MP3", ext: "mp3", rates: [128, 192, 320], def: 192 },
  { id: "m4a", label: "M4A (AAC)", ext: "m4a", rates: [128, 192, 256], def: 192 },
  { id: "ogg", label: "OGG", ext: "ogg", rates: [160, 224, 320], def: 224 },
  { id: "opus", label: "Opus", ext: "opus", rates: [64, 96, 128], def: 96, note: tr("Opus zapisuje zawsze w 48 kHz – świetny do mowy.") },
];

/** Okno wyboru nagrań (wiele naraz). Zwraca tablicę ścieżek lub null. */
export async function pickAudio() {
  const res = await tauri().dialog.open({
    multiple: true,
    directory: false,
    filters: [
      { name: tr("Dźwięk i filmy"), extensions: AUDIO_EXTS },
      { name: tr("Wszystkie pliki"), extensions: ["*"] },
    ],
  });
  if (!res) return null;
  return Array.isArray(res) ? res : [res];
}

export async function pickSavePath(defaultName, fmt) {
  let path = await tauri().dialog.save({
    defaultPath: defaultName,
    filters: [{ name: fmt.label, extensions: [fmt.ext] }],
  });
  if (!path) return null;
  if (extOf(path) !== fmt.ext) path += "." + fmt.ext;
  return path;
}

/** Rozplata próbki z odpowiedzi Rust do AudioBuffera (bez dodatkowych kopii w JS). */
function toAudioBuffer(samples, rate, channels) {
  const frames = Math.floor(samples.length / channels);
  if (!frames) throw new Error(tr("Plik nie zawiera próbek dźwięku"));
  const buf = new AudioBuffer({ numberOfChannels: channels, length: frames, sampleRate: rate });
  for (let c = 0; c < channels; c++) {
    const dst = buf.getChannelData(c);
    if (channels === 1) dst.set(samples.subarray(0, frames));
    else for (let i = 0, j = c; i < frames; i++, j += channels) dst[i] = samples[j];
  }
  return buf;
}

/** Wczytuje nagranie → AudioBuffer. */
export async function loadAudio(path) {
  const res = await tauri().core.invoke("audio_load", { path });
  const dv = new DataView(res, 0, 8);
  const rate = dv.getUint32(0, true), channels = dv.getUint32(4, true);
  // Nagłówek ma 8 bajtów, więc próbki są wyrównane do 4 bajtów – bez kopiowania.
  return toAudioBuffer(new Float32Array(res, 8, (res.byteLength - 8) >> 2), rate, channels);
}

/** Przeplata kanały w jeden bufor f32 (do wysyłki do Rust). */
export function interleave(chs) {
  const n = chs[0]?.length ?? 0, c = chs.length;
  if (c === 1) return new Uint8Array(chs[0].buffer, chs[0].byteOffset, chs[0].byteLength);
  const out = new Float32Array(n * c);
  for (let ch = 0; ch < c; ch++) {
    const src = chs[ch];
    for (let i = 0, j = ch; i < n; i++, j += c) out[j] = src[i];
  }
  return new Uint8Array(out.buffer);
}

/** Zapisuje próbki do pliku. opts: { format, bitrate, outRate, outChannels }. */
export async function saveAudio(path, chs, rate, { format, bitrate = 0, outRate = 0, outChannels = 0 }) {
  await tauri().core.invoke("audio_save", interleave(chs), {
    headers: {
      "x-path": encodeURIComponent(path),
      "x-rate": String(rate),
      "x-channels": String(chs.length),
      "x-format": format,
      "x-bitrate": String(bitrate),
      "x-out-rate": String(outRate),
      "x-out-channels": String(outChannels),
    },
  });
}

/** Odszumia próbki → AudioBuffer. noise: [początek, koniec] w sekundach albo null (pomiar automatyczny). */
export async function denoise(chs, rate, { strength, noise = null }) {
  const headers = {
    "x-rate": String(rate),
    "x-channels": String(chs.length),
    "x-strength": String(strength),
  };
  if (noise) {
    headers["x-noise-start"] = String(noise[0]);
    headers["x-noise-end"] = String(noise[1]);
  }
  const res = await tauri().core.invoke("audio_denoise", interleave(chs), { headers });
  return toAudioBuffer(new Float32Array(res), rate, chs.length);
}

/** Ścieżka pliku tymczasowego (%TEMP%\cutcut\nazwa). */
export async function tempPath(name) {
  return tauri().core.invoke("audio_temp_path", { name });
}

/** Wersja FFmpeg – rzuca czytelny błąd, gdy go brak. */
export async function ffmpegStatus() {
  return tauri().core.invoke("ffmpeg_status");
}

/** Okno pytania Tak/Nie (systemowe w aplikacji, przeglądarkowe poza nią). */
export async function ask(message, title, okLabel = tr("Tak"), cancelLabel = tr("Anuluj")) {
  const dialog = tauri()?.dialog;
  if (!dialog) return confirm(message);
  return dialog.ask(message, { title, kind: "info", okLabel, cancelLabel });
}
