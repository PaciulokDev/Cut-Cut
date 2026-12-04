//! Obszar Dźwięk: wczytywanie, odszumianie i zapis nagrań przez FFmpeg.
//! Próbki wędrują jako `f32` little-endian, kanały przeplatane.

use crate::ffmpeg;
use tauri::ipc::Response;

/// Zdekodowane nagranie: próbki przeplatane.
#[derive(Debug)]
pub struct Decoded {
    pub rate: u32,
    pub channels: u32,
    pub samples: Vec<f32>,
}

fn f32_from_le(bytes: &[u8]) -> Vec<f32> {
    bytes.chunks_exact(4).map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect()
}

pub fn audio_load_impl(path: &str) -> Result<Decoded, String> {
    if !std::path::Path::new(path).is_file() {
        return Err("Plik nie istnieje".into());
    }
    let info = ffmpeg::probe(path)?;
    let (rate, channels) =
        ffmpeg::parse_audio_stream(&info).ok_or("Plik nie zawiera dźwięku (lub jest uszkodzony)")?;
    let ch = channels.to_string();
    let args = [
        "-hide_banner", "-nostdin", "-loglevel", "error", "-i", path, "-vn", "-map", "0:a:0",
        "-ac", &ch, "-f", "f32le", "-c:a", "pcm_f32le", "-",
    ];
    let bytes = ffmpeg::run_pipe(&args, None)?;
    Ok(Decoded { rate, channels, samples: f32_from_le(&bytes) })
}

/// Wczytuje nagranie. Odpowiedź: `[częstotliwość u32][kanały u32][próbki f32…]` (little-endian).
#[tauri::command(async)]
pub fn audio_load(path: String) -> Result<Response, String> {
    let d = audio_load_impl(&path)?;
    let mut out = Vec::with_capacity(8 + d.samples.len() * 4);
    out.extend_from_slice(&d.rate.to_le_bytes());
    out.extend_from_slice(&d.channels.to_le_bytes());
    for s in &d.samples {
        out.extend_from_slice(&s.to_le_bytes());
    }
    Ok(Response::new(out))
}

/// Wersja FFmpeg (pierwsza linia `-version`) albo czytelny błąd, gdy go brak.
#[tauri::command(async)]
pub fn ffmpeg_status() -> Result<String, String> {
    let out = ffmpeg::run_pipe(&["-hide_banner", "-version"], None)?;
    Ok(String::from_utf8_lossy(&out).lines().next().unwrap_or_default().to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    /// Katalog testowy z polskimi znakami i spacją w nazwie.
    fn temp_dir() -> PathBuf {
        let dir = std::env::temp_dir().join("cutcut-test ąę");
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// Generuje plik testowy filtrem lavfi FFmpeg.
    fn generate(lavfi: &str, extra: &[&str], out: &PathBuf) {
        let mut cmd = crate::ffmpeg::command().unwrap();
        cmd.args(["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", lavfi]);
        cmd.args(extra);
        cmd.arg(out);
        let st = cmd.status().unwrap();
        assert!(st.success(), "ffmpeg nie wygenerował {out:?}");
    }

    #[test]
    #[ignore = "wymaga FFmpeg (CUTCUT_FFMPEG)"]
    fn load_roundtrip() {
        let path = temp_dir().join("ąę test.wav");
        generate("sine=f=440:d=1:sample_rate=8000", &["-ac", "1"], &path);
        let a = audio_load_impl(path.to_str().unwrap()).unwrap();
        assert_eq!(a.rate, 8000);
        assert_eq!(a.channels, 1);
        assert_eq!(a.samples.len(), 8000);
        let peak = a.samples.iter().fold(0f32, |m, v| m.max(v.abs()));
        assert!((peak - 0.125).abs() < 0.01, "szczyt {peak}");
    }

    #[test]
    #[ignore = "wymaga FFmpeg (CUTCUT_FFMPEG)"]
    fn load_no_audio() {
        let path = temp_dir().join("obraz.png");
        generate("color=c=red:s=16x16", &["-frames:v", "1"], &path);
        let err = audio_load_impl(path.to_str().unwrap()).unwrap_err();
        assert!(err.contains("dźwięk"), "{err}");
    }
}
