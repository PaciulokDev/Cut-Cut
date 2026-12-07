// Komunikacja z częścią Rust: wczytywanie, zapis, okna wyboru plików.
import { tr } from "../i18n.js";


const tauri = () => window.__TAURI__;
export const hasNative = () => !!window.__TAURI__;

/** Formaty obsługiwane przy otwieraniu (część zależy od kodeków systemu). */
export const OPEN_EXTS = [
  // natywne dla WebView2
  "jpg", "jpeg", "jpe", "jfif", "png", "apng", "gif", "webp", "avif", "bmp", "dib", "ico", "cur", "svg",
  // biblioteka image (Rust)
  "tif", "tiff", "tga", "dds", "exr", "hdr", "qoi", "pbm", "pgm", "ppm", "pnm", "pam", "ff",
  // kodeki Windows (WIC)
  "heic", "heif", "hif", "jxr", "wdp", "hdp", "jxl",
  "dng", "cr2", "cr3", "crw", "nef", "nrw", "arw", "srf", "sr2", "orf", "rw2", "raf", "pef",
  "srw", "rwl", "3fr", "erf", "kdc", "mrw", "x3f", "iiq", "raw",
];

export const EXPORT_FORMATS = [
  { id: "jpeg", label: "JPEG", ext: "jpg", alpha: false, mime: "image/jpeg", quality: true },
  { id: "png", label: "PNG", ext: "png", alpha: true },
  { id: "webp", label: "WebP", ext: "webp", alpha: true, mime: "image/webp", quality: true },
  { id: "tiff", label: "TIFF", ext: "tif", alpha: true },
  { id: "bmp", label: "BMP", ext: "bmp", alpha: false },
  { id: "gif", label: "GIF", ext: "gif", alpha: true },
  { id: "ico", label: "ICO", ext: "ico", alpha: true, maxSize: 256 },
  { id: "tga", label: "TGA", ext: "tga", alpha: true },
  { id: "qoi", label: "QOI", ext: "qoi", alpha: true },
  { id: "pnm", label: "PPM", ext: "ppm", alpha: false },
];

const MIME = {
  jpg: "image/jpeg", jpeg: "image/jpeg", jpe: "image/jpeg", jfif: "image/jpeg",
  png: "image/png", apng: "image/apng", gif: "image/gif", webp: "image/webp",
  avif: "image/avif", bmp: "image/bmp", dib: "image/bmp", ico: "image/x-icon",
  cur: "image/x-icon", svg: "image/svg+xml",
};

export const extOf = (path) => (path.match(/\.([^.\\/]+)$/)?.[1] ?? "").toLowerCase();
export const fileName = (path) => path.split(/[\\/]/).pop();
export const isImagePath = (path) => OPEN_EXTS.includes(extOf(path));

/** Okno wyboru zdjęć (można zaznaczyć wiele). Zwraca tablicę ścieżek lub null. */
export async function pickImages() {
  const res = await tauri().dialog.open({
    multiple: true,
    directory: false,
    filters: [
      { name: tr("Obrazy"), extensions: OPEN_EXTS },
      { name: tr("Wszystkie pliki"), extensions: ["*"] },
    ],
  });
  if (!res) return null;
  return Array.isArray(res) ? res : [res];
}

export async function pickSavePath(defaultName, fmt) {
  let path = await tauri().dialog.save({
    defaultPath: defaultName,
    filters: [{ name: fmt.label, extensions: fmt.id === "jpeg" ? ["jpg", "jpeg"] : [fmt.ext] }],
  });
  if (!path) return null;
  const ext = extOf(path);
  const ok = fmt.id === "jpeg" ? ["jpg", "jpeg"].includes(ext) : ext === fmt.ext;
  if (!ok) path += "." + fmt.ext;
  return path;
}

function parsePacket(buf) {
  const dv = new DataView(buf);
  return { kind: dv.getUint32(0, true), w: dv.getUint32(4, true), h: dv.getUint32(8, true), bytes: new Uint8Array(buf, 12) };
}

async function loadSvg(blob) {
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    // Grafika wektorowa – rasteryzujemy w sensownej rozdzielczości.
    const w0 = img.naturalWidth || 1024, h0 = img.naturalHeight || 1024;
    const k = Math.max(1, 2048 / Math.max(w0, h0));
    return createImageBitmap(img, { resizeWidth: Math.round(w0 * k), resizeHeight: Math.round(h0 * k) });
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Rysuje źródło do płótna (z ewentualnym zmniejszeniem) i zwraca piksele RGBA. */
function rasterize(source, w, h, maxSize) {
  const k = Math.min(1, maxSize / Math.max(w, h));
  const tw = Math.max(1, Math.round(w * k)), th = Math.max(1, Math.round(h * k));
  const cv = new OffscreenCanvas(tw, th);
  const ctx = cv.getContext("2d", { willReadFrequently: true });
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(source, 0, 0, tw, th);
  return { w: tw, h: th, data: ctx.getImageData(0, 0, tw, th).data, downscaled: k < 1 };
}

async function decodePacket(pkt, ext, maxSize) {
  if (pkt.kind === 0) {
    const blob = new Blob([pkt.bytes], { type: MIME[ext] ?? "" });
    const bmp = ext === "svg"
      ? await loadSvg(blob)
      : await createImageBitmap(blob, { premultiplyAlpha: "none", imageOrientation: "from-image" });
    try {
      return rasterize(bmp, bmp.width, bmp.height, maxSize);
    } finally {
      bmp.close();
    }
  }
  const data = new Uint8ClampedArray(pkt.bytes.buffer, pkt.bytes.byteOffset, pkt.w * pkt.h * 4);
  if (Math.max(pkt.w, pkt.h) <= maxSize) return { w: pkt.w, h: pkt.h, data, downscaled: false };
  const bmp = await createImageBitmap(new ImageData(data, pkt.w, pkt.h), { premultiplyAlpha: "none" });
  try {
    return rasterize(bmp, pkt.w, pkt.h, maxSize);
  } finally {
    bmp.close();
  }
}

/** Wczytuje obraz z dysku → { w, h, data: Uint8ClampedArray RGBA, downscaled }. */
export async function loadImage(path, maxSize) {
  const { invoke } = tauri().core;
  const ext = extOf(path);
  const pkt = parsePacket(await invoke("load_image", { path }));
  try {
    return await decodePacket(pkt, ext, maxSize);
  } catch (err) {
    if (pkt.kind !== 0) throw err;
    // WebView nie zdekodował pliku – próbujemy po stronie Rust.
    return decodePacket(parsePacket(await invoke("load_image", { path, decode: true })), ext, maxSize);
  }
}

/** Koduje piksele w przeglądarce (JPEG/WebP – szybkie, natywne kodery). */
export async function encodeInBrowser(pixels, w, h, mime, quality) {
  const cv = new OffscreenCanvas(w, h);
  cv.getContext("2d").putImageData(new ImageData(new Uint8ClampedArray(pixels.buffer), w, h), 0, 0);
  const blob = await cv.convertToBlob({ type: mime, quality });
  return new Uint8Array(await blob.arrayBuffer());
}

/** Zapisuje plik przez Rust. format = id formatu lub "encoded" dla gotowych bajtów. */
export async function saveImage(path, format, w, h, bytes) {
  await tauri().core.invoke("save_image", bytes, {
    headers: {
      "x-path": encodeURIComponent(path),
      "x-format": format,
      "x-width": String(w),
      "x-height": String(h),
    },
  });
}

/* ------------------------------ Usuwanie tła (AI) ------------------------------ */

/** Lista modeli AI: [{ id, size, ready }]. */
export async function bgModels() {
  return tauri().core.invoke("bg_models");
}

/** Pobiera model (jednorazowo). onProgress({ done, total }) w bajtach. */
export async function downloadBgModel(model, onProgress) {
  const { invoke, Channel } = tauri().core;
  const channel = new Channel();
  channel.onmessage = onProgress;
  await invoke("download_bg_model", { model, onProgress: channel });
}

/** Usuwa tło: zwraca alfę (w×h), oczyszczone kolory (w×h×3) i czy liczyła karta graficzna. */
export async function removeBackground(img, model) {
  const body = new Uint8Array(img.data.buffer, img.data.byteOffset, img.data.byteLength);
  const res = await tauri().core.invoke("remove_background", body, {
    headers: { "x-width": String(img.w), "x-height": String(img.h), "x-model": model },
  });
  const bytes = new Uint8Array(res);
  const n = img.w * img.h;
  if (bytes.length !== 1 + n * 4) throw new Error(tr("Nieoczekiwany rozmiar wyniku"));
  return { gpu: bytes[0] === 1, alpha: bytes.subarray(1, 1 + n), rgb: bytes.subarray(1 + n) };
}

/** Okno pytania Tak/Nie (systemowe w aplikacji, przeglądarkowe w podglądzie). */
export async function ask(message, title, okLabel = tr("Tak"), cancelLabel = tr("Anuluj")) {
  const dialog = tauri()?.dialog;
  if (!dialog) return confirm(message);
  return dialog.ask(message, { title, kind: "info", okLabel, cancelLabel });
}
