//! Wczytywanie i zapisywanie obrazów.
//!
//! Strategia wczytywania (od najszybszej):
//! 1. Formaty, które WebView2 dekoduje natywnie – zwracamy surowe bajty pliku,
//!    dekodowanie odbywa się sprzętowo po stronie interfejsu.
//! 2. Biblioteka `image` (TIFF, TGA, DDS, EXR, HDR, QOI, PNM…).
//! 3. Windows Imaging Component – kodeki systemowe (HEIC, RAW z aparatów, JXR…).

use image::{DynamicImage, ImageDecoder, ImageFormat, ImageReader, RgbaImage};
use std::path::Path;
use tauri::ipc::{InvokeBody, Request, Response};

/// Rozszerzenia dekodowane bezpośrednio przez WebView2.
const BROWSER_NATIVE: &[&str] = &[
    "jpg", "jpeg", "jpe", "jfif", "pjpeg", "pjp", "png", "apng", "gif", "webp", "avif", "bmp",
    "dib", "ico", "cur", "svg",
];

const KIND_ENCODED: u32 = 0;
const KIND_RGBA: u32 = 1;

/// Odpowiedź binarna: `[rodzaj u32][szerokość u32][wysokość u32][dane…]` (little-endian).
fn packet(kind: u32, w: u32, h: u32, data: &[u8]) -> Response {
    let mut out = Vec::with_capacity(12 + data.len());
    out.extend_from_slice(&kind.to_le_bytes());
    out.extend_from_slice(&w.to_le_bytes());
    out.extend_from_slice(&h.to_le_bytes());
    out.extend_from_slice(data);
    Response::new(out)
}

fn extension(path: &str) -> String {
    Path::new(path)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase()
}

/// Wczytuje obraz. `decode = true` wymusza dekodowanie po stronie Rust
/// (używane, gdy WebView nie poradzi sobie z plikiem).
#[tauri::command(async)]
pub fn load_image(path: String, decode: Option<bool>) -> Result<Response, String> {
    let force = decode.unwrap_or(false);
    if !force && BROWSER_NATIVE.contains(&extension(&path).as_str()) {
        let bytes = std::fs::read(&path).map_err(|e| tr!("Nie można odczytać pliku: {e}", "Cannot read the file: {e}"))?;
        return Ok(packet(KIND_ENCODED, 0, 0, &bytes));
    }

    let (w, h, rgba) = match decode_with_image(&path) {
        Ok(v) => v,
        Err(first) => decode_with_system(&path).map_err(|second| {
            tr!("Nieobsługiwany lub uszkodzony plik.\n{first}\n{second}", "Unsupported or damaged file.\n{first}\n{second}")
        })?,
    };
    Ok(packet(KIND_RGBA, w, h, &rgba))
}

fn decode_with_image(path: &str) -> Result<(u32, u32, Vec<u8>), String> {
    let mut reader = ImageReader::open(path)
        .and_then(|r| r.with_guessed_format())
        .map_err(|e| e.to_string())?;
    reader.no_limits();
    let mut decoder = reader.into_decoder().map_err(|e| e.to_string())?;
    let orientation = decoder.orientation().ok();
    let mut img = DynamicImage::from_decoder(decoder).map_err(|e| e.to_string())?;
    if let Some(o) = orientation {
        img.apply_orientation(o);
    }
    let rgba = img.to_rgba8();
    Ok((rgba.width(), rgba.height(), rgba.into_raw()))
}

#[cfg(windows)]
fn decode_with_system(path: &str) -> Result<(u32, u32, Vec<u8>), String> {
    crate::wic::decode(path)
}

#[cfg(not(windows))]
fn decode_with_system(_path: &str) -> Result<(u32, u32, Vec<u8>), String> {
    Err(tr!("Brak systemowych kodeków", "No system codecs"))
}

/// Zapisuje obraz. Dane przychodzą jako surowe ciało żądania, parametry w nagłówkach:
/// `x-path` (zakodowana procentowo), `x-format`, `x-width`, `x-height`.
/// Format `encoded` oznacza, że dane są już gotowym plikiem (JPEG/WebP z interfejsu).
#[tauri::command]
pub async fn save_image(request: Request<'_>) -> Result<(), String> {
    let headers = request.headers();
    let header = |name: &str| -> Result<String, String> {
        headers
            .get(name)
            .and_then(|v| v.to_str().ok())
            .map(str::to_owned)
            .ok_or_else(|| format!("Brak nagłówka {name}"))
    };
    let path = percent_decode(&header("x-path")?)?;
    let format = header("x-format")?;
    let dims = (
        header("x-width").ok().and_then(|v| v.parse::<u32>().ok()).unwrap_or(0),
        header("x-height").ok().and_then(|v| v.parse::<u32>().ok()).unwrap_or(0),
    );
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("Oczekiwano danych binarnych".into());
    };
    let bytes = bytes.clone();

    tauri::async_runtime::spawn_blocking(move || encode(&path, &format, dims, bytes))
        .await
        .map_err(|e| e.to_string())?
}

fn encode(path: &str, format: &str, (w, h): (u32, u32), data: Vec<u8>) -> Result<(), String> {
    let fail = |e: image::ImageError| tr!("Błąd zapisu: {e}", "Write error: {e}");
    if format == "encoded" {
        return std::fs::write(path, data).map_err(|e| tr!("Błąd zapisu: {e}", "Write error: {e}"));
    }
    let rgba = RgbaImage::from_raw(w, h, data).ok_or("Niepoprawny rozmiar danych obrazu")?;
    let img = DynamicImage::ImageRgba8(rgba);
    let fmt = match format {
        "png" => ImageFormat::Png,
        "bmp" => ImageFormat::Bmp,
        "tiff" => ImageFormat::Tiff,
        "gif" => ImageFormat::Gif,
        "ico" => ImageFormat::Ico,
        "tga" => ImageFormat::Tga,
        "qoi" => ImageFormat::Qoi,
        "pnm" => {
            return DynamicImage::ImageRgb8(img.to_rgb8())
                .save_with_format(path, ImageFormat::Pnm)
                .map_err(fail)
        }
        other => return Err(format!("Nieznany format: {other}")),
    };
    img.save_with_format(path, fmt).map_err(fail)
}

pub(crate) fn percent_decode(s: &str) -> Result<String, String> {
    let src = s.as_bytes();
    let mut out = Vec::with_capacity(src.len());
    let mut i = 0;
    while i < src.len() {
        if src[i] == b'%' && i + 2 < src.len() {
            let hex = std::str::from_utf8(&src[i + 1..i + 3]).map_err(|e| e.to_string())?;
            out.push(u8::from_str_radix(hex, 16).map_err(|e| e.to_string())?);
            i += 3;
        } else {
            out.push(src[i]);
            i += 1;
        }
    }
    String::from_utf8(out).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample(w: u32, h: u32) -> Vec<u8> {
        (0..w * h)
            .flat_map(|i| {
                let (x, y) = (i % w, i / w);
                [(x * 255 / w) as u8, (y * 255 / h) as u8, 128, 255]
            })
            .collect()
    }

    #[test]
    fn percent_decode_handles_polish_paths() {
        let encoded = "C%3A%5CZdj%C4%99cia%5Cza%C5%BC%C3%B3%C5%82%C4%87.png";
        assert_eq!(percent_decode(encoded).unwrap(), r"C:\Zdjęcia\zażółć.png");
    }

    #[test]
    fn every_export_format_roundtrips() {
        let dir = std::env::temp_dir().join("cutcut-test");
        std::fs::create_dir_all(&dir).unwrap();
        let (w, h) = (64, 48);
        for (fmt, ext) in [
            ("png", "png"), ("bmp", "bmp"), ("tiff", "tif"), ("gif", "gif"), ("ico", "ico"),
            ("tga", "tga"), ("qoi", "qoi"), ("pnm", "ppm"),
        ] {
            let path = dir.join(format!("out.{ext}"));
            let path = path.to_str().unwrap();
            encode(path, fmt, (w, h), sample(w, h)).unwrap_or_else(|e| panic!("{fmt}: {e}"));
            let (dw, dh, px) = decode_with_image(path).unwrap_or_else(|e| panic!("{fmt}: {e}"));
            assert_eq!((dw, dh), (w, h), "{fmt}");
            assert_eq!(px.len(), (w * h * 4) as usize, "{fmt}");
        }
    }

    #[test]
    fn rejects_wrong_buffer_size() {
        let path = std::env::temp_dir().join("cutcut-bad.png");
        assert!(encode(path.to_str().unwrap(), "png", (10, 10), vec![0; 12]).is_err());
    }

    #[cfg(windows)]
    #[test]
    fn system_codecs_decode_png() {
        let dir = std::env::temp_dir().join("cutcut-test");
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("wic.png");
        let path = path.to_str().unwrap();
        let (w, h) = (37, 21);
        let src = sample(w, h);
        encode(path, "png", (w, h), src.clone()).unwrap();
        let (dw, dh, px) = crate::wic::decode(path).unwrap();
        assert_eq!((dw, dh), (w, h));
        assert_eq!(px, src);
    }
}
