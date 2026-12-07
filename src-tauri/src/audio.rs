//! Obszar Dźwięk: wczytywanie, odszumianie i zapis nagrań przez FFmpeg.
//! Próbki wędrują jako `f32` little-endian, kanały przeplatane.

use crate::ffmpeg;
use tauri::ipc::{InvokeBody, Request, Response};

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
        return Err(tr!("Plik nie istnieje", "The file does not exist"));
    }
    let info = ffmpeg::probe(path)?;
    let (rate, channels) =
        ffmpeg::parse_audio_stream(&info).ok_or_else(|| tr!("Plik nie zawiera dźwięku (lub jest uszkodzony)", "The file contains no audio (or is damaged)"))?;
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

fn f32_to_le(samples: &[f32]) -> Vec<u8> {
    samples.iter().flat_map(|s| s.to_le_bytes()).collect()
}

/// Argumenty wyjściowe FFmpeg dla formatu eksportu.
/// `out_rate`/`out_ch` = 0 – bez zmian. Opus koduje zawsze w 48 kHz.
fn encode_args(fmt: &str, bitrate: u32, out_rate: u32, out_ch: u32) -> Result<Vec<String>, String> {
    let kbps = |b: u32| format!("{}k", b.max(32));
    let mut a: Vec<String> = match fmt {
        "wav16" => vec!["-c:a".into(), "pcm_s16le".into(), "-f".into(), "wav".into()],
        "wav24" => vec!["-c:a".into(), "pcm_s24le".into(), "-f".into(), "wav".into()],
        "flac" => vec!["-c:a".into(), "flac".into(), "-f".into(), "flac".into()],
        "mp3" => vec!["-c:a".into(), "libmp3lame".into(), "-b:a".into(), kbps(bitrate), "-f".into(), "mp3".into()],
        "m4a" => vec![
            "-c:a".into(), "aac".into(), "-b:a".into(), kbps(bitrate),
            "-movflags".into(), "+faststart".into(), "-f".into(), "ipod".into(),
        ],
        "ogg" => vec!["-c:a".into(), "libvorbis".into(), "-b:a".into(), kbps(bitrate), "-f".into(), "ogg".into()],
        "opus" => vec!["-c:a".into(), "libopus".into(), "-b:a".into(), kbps(bitrate), "-f".into(), "opus".into()],
        other => return Err(format!("Nieznany format: {other}")),
    };
    let rate = if fmt == "opus" { 48000 } else { out_rate };
    if rate > 0 {
        a.extend(["-ar".into(), rate.to_string()]);
    }
    if out_ch > 0 {
        a.extend(["-ac".into(), out_ch.to_string()]);
    }
    Ok(a)
}

/// Filtr odszumiający. `afftdn` sam nie wyznacza poziomu szumu (`tn`, `sn` przez `asendcmd`
/// prawie nic nie dają – sprawdzone na FFmpeg 9.1), więc podajemy zmierzony poziom w `nf`.
fn denoise_filter(strength: f32, floor_db: f32) -> String {
    let nr = (strength.clamp(1.0, 97.0) * 100.0).round() / 100.0;
    let nf = floor_db.clamp(-80.0, -20.0).round();
    format!("afftdn=nr={nr}:nf={nf}")
}

/// Poziom szumu (dBFS RMS). Z `region` (początek, koniec w s) – RMS tego fragmentu;
/// bez niego – 10. percentyl RMS okien 50 ms, czyli poziom przerw między słowami.
fn noise_floor_db(samples: &[f32], rate: u32, channels: u32, region: Option<(f64, f64)>) -> f32 {
    let ch = channels.max(1) as usize;
    let frames = samples.len() / ch;
    let rms = |a: usize, b: usize| -> f64 {
        let s = &samples[a * ch..b * ch];
        (s.iter().map(|v| (*v as f64).powi(2)).sum::<f64>() / s.len() as f64).sqrt()
    };
    let level = match region {
        Some((a, b)) => {
            let a = ((a * rate as f64) as usize).min(frames);
            let b = ((b * rate as f64) as usize).min(frames);
            if b <= a { 0.0 } else { rms(a, b) }
        }
        None => {
            let win = (rate as usize / 20).max(1);
            let mut levels: Vec<f64> = (0..frames / win).map(|i| rms(i * win, (i + 1) * win)).collect();
            if levels.is_empty() {
                0.0
            } else {
                levels.sort_by(|x, y| x.total_cmp(y));
                levels[levels.len() / 10]
            }
        }
    };
    if level <= 0.0 { -80.0 } else { (20.0 * level.log10()).max(-80.0) as f32 }
}

fn input_args(rate: u32, channels: u32) -> Vec<String> {
    ["-hide_banner", "-nostdin", "-loglevel", "error", "-f", "f32le", "-ar"]
        .iter()
        .map(|s| s.to_string())
        .chain([rate.to_string(), "-ac".into(), channels.to_string(), "-i".into(), "-".into()])
        .collect()
}

pub fn denoise_impl(
    samples: &[f32],
    rate: u32,
    channels: u32,
    strength: f32,
    noise: Option<(f64, f64)>,
) -> Result<Vec<f32>, String> {
    let floor = noise_floor_db(samples, rate, channels, noise);
    let mut args = input_args(rate, channels);
    args.extend(["-af".into(), denoise_filter(strength, floor), "-f".into(), "f32le".into(), "-".into()]);
    let out = f32_from_le(&ffmpeg::run_pipe(&args, Some(f32_to_le(samples)))?);
    // Filtr FFT może oddać kilka próbek więcej/mniej – wyrównujemy do długości wejścia.
    let mut out = out;
    out.resize(samples.len(), 0.0);
    Ok(out)
}

#[allow(clippy::too_many_arguments)]
pub fn save_impl(
    path: &str,
    samples: &[f32],
    rate: u32,
    channels: u32,
    fmt: &str,
    bitrate: u32,
    out_rate: u32,
    out_ch: u32,
) -> Result<(), String> {
    let mut args = input_args(rate, channels);
    args.extend(encode_args(fmt, bitrate, out_rate, out_ch)?);
    args.extend(["-y".into(), path.into()]);
    ffmpeg::run_pipe(&args, Some(f32_to_le(samples))).map(|_| ())
}

/// Nagłówki i surowe ciało żądania binarnego.
struct Body {
    headers: tauri::http::HeaderMap,
    samples: Vec<f32>,
}

impl Body {
    fn from(request: &Request<'_>) -> Result<Self, String> {
        let InvokeBody::Raw(bytes) = request.body() else {
            return Err("Oczekiwano danych binarnych".into());
        };
        Ok(Body { headers: request.headers().clone(), samples: f32_from_le(bytes) })
    }
    fn text(&self, name: &str) -> Option<String> {
        self.headers.get(name).and_then(|v| v.to_str().ok()).map(str::to_owned)
    }
    fn num<T: std::str::FromStr>(&self, name: &str) -> Result<T, String> {
        self.text(name)
            .and_then(|v| v.parse().ok())
            .ok_or_else(|| format!("Brak lub zły nagłówek {name}"))
    }
    fn opt<T: std::str::FromStr>(&self, name: &str) -> Option<T> {
        self.text(name).and_then(|v| v.parse().ok())
    }
}

async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| e.to_string())?
}

/// Zapis nagrania. Ciało: próbki f32 LE przeplatane. Nagłówki: `x-path` (zakodowana procentowo),
/// `x-rate`, `x-channels`, `x-format`, `x-bitrate`, `x-out-rate`, `x-out-channels`.
#[tauri::command]
pub async fn audio_save(request: Request<'_>) -> Result<(), String> {
    let b = Body::from(&request)?;
    let path = crate::imaging::percent_decode(&b.text("x-path").ok_or("Brak nagłówka x-path")?)?;
    let (rate, ch): (u32, u32) = (b.num("x-rate")?, b.num("x-channels")?);
    let fmt = b.text("x-format").ok_or("Brak nagłówka x-format")?;
    let (br, orate, och) = (b.opt("x-bitrate").unwrap_or(0), b.opt("x-out-rate").unwrap_or(0), b.opt("x-out-channels").unwrap_or(0));
    blocking(move || save_impl(&path, &b.samples, rate, ch, &fmt, br, orate, och)).await
}

/// Odszumianie. Ciało jak w `audio_save`; nagłówki `x-rate`, `x-channels`, `x-strength` (dB)
/// i opcjonalnie `x-noise-start`, `x-noise-end` (s). Odpowiedź: próbki f32 LE tej samej długości.
#[tauri::command]
pub async fn audio_denoise(request: Request<'_>) -> Result<Response, String> {
    let b = Body::from(&request)?;
    let (rate, ch): (u32, u32) = (b.num("x-rate")?, b.num("x-channels")?);
    let strength: f32 = b.num("x-strength")?;
    let noise = match (b.opt::<f64>("x-noise-start"), b.opt::<f64>("x-noise-end")) {
        (Some(a), Some(z)) if z > a => Some((a, z)),
        _ => None,
    };
    let out = blocking(move || denoise_impl(&b.samples, rate, ch, strength, noise)).await?;
    Ok(Response::new(f32_to_le(&out)))
}

/// Ścieżka pliku tymczasowego `%TEMP%\cutcut\<nazwa>` (katalog jest tworzony).
#[tauri::command]
pub fn audio_temp_path(name: String) -> Result<String, String> {
    let safe: String = name
        .chars()
        .map(|c| if c.is_alphanumeric() || "._- ".contains(c) { c } else { '_' })
        .collect();
    let dir = std::env::temp_dir().join("cutcut");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join(safe).to_string_lossy().into_owned())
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

    fn has(args: &[String], seq: &[&str]) -> bool {
        args.windows(seq.len()).any(|w| w.iter().zip(seq).all(|(a, b)| a == b))
    }

    #[test]
    fn encode_args_formats() {
        let a = encode_args("mp3", 192, 0, 0).unwrap();
        assert!(has(&a, &["-c:a", "libmp3lame", "-b:a", "192k"]), "{a:?}");
        assert!(has(&encode_args("wav24", 0, 0, 0).unwrap(), &["-c:a", "pcm_s24le"]));
        assert!(has(&encode_args("wav16", 0, 0, 0).unwrap(), &["-c:a", "pcm_s16le"]));
        assert!(has(&encode_args("flac", 0, 0, 0).unwrap(), &["-c:a", "flac"]));
        let m4a = encode_args("m4a", 192, 0, 0).unwrap();
        assert!(has(&m4a, &["-c:a", "aac"]) && has(&m4a, &["-movflags", "+faststart"]), "{m4a:?}");
        assert!(has(&encode_args("ogg", 224, 0, 0).unwrap(), &["-c:a", "libvorbis"]));
    }

    #[test]
    fn encode_args_opus_forces_48k() {
        let a = encode_args("opus", 96, 44100, 0).unwrap();
        assert!(has(&a, &["-ar", "48000"]) && has(&a, &["-c:a", "libopus"]), "{a:?}");
    }

    #[test]
    fn encode_args_channels_and_unknown() {
        assert!(has(&encode_args("mp3", 128, 0, 1).unwrap(), &["-ac", "1"]));
        assert!(has(&encode_args("wav16", 0, 44100, 0).unwrap(), &["-ar", "44100"]));
        assert!(encode_args("xyz", 0, 0, 0).is_err());
    }

    #[test]
    fn denoise_filter_uses_floor() {
        assert_eq!(denoise_filter(12.0, -42.0), "afftdn=nr=12:nf=-42");
        // Poziom szumu poza zakresem filtra jest przycinany do [-80, -20].
        assert_eq!(denoise_filter(20.0, -95.0), "afftdn=nr=20:nf=-80");
        assert_eq!(denoise_filter(20.0, -5.0), "afftdn=nr=20:nf=-20");
    }

    /// 0,5 s samego szumu (ok. −30 dBFS RMS), potem 1,5 s sinusa 440 Hz (amp. 0,3) z tym szumem.
    fn speech_like(rate: u32, channels: u32) -> Vec<f32> {
        let mut seed = 12345u32;
        let n = rate as usize * 2;
        let mut out = Vec::with_capacity(n * channels as usize);
        for i in 0..n {
            seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
            let noise = ((seed >> 8) as f32 / (1u32 << 24) as f32 * 2.0 - 1.0) * 0.055;
            let tone = if i < rate as usize / 2 { 0.0 } else { 0.3 };
            let s = (i as f32 / rate as f32 * 440.0 * std::f32::consts::TAU).sin() * tone + noise;
            for _ in 0..channels {
                out.push(s);
            }
        }
        out
    }

    #[test]
    fn noise_floor_auto_finds_pauses() {
        let x = speech_like(48000, 2);
        let nf = noise_floor_db(&x, 48000, 2, None);
        assert!((nf + 30.0).abs() < 2.0, "{nf}");
    }

    #[test]
    fn noise_floor_from_region() {
        let x = speech_like(48000, 1);
        let nf = noise_floor_db(&x, 48000, 1, Some((0.1, 0.4)));
        assert!((nf + 30.0).abs() < 1.0, "{nf}");
        // Fragment z tonem jest dużo głośniejszy niż szum.
        assert!(noise_floor_db(&x, 48000, 1, Some((1.0, 1.5))) > -15.0);
    }

    #[test]
    fn noise_floor_of_silence_and_empty() {
        assert_eq!(noise_floor_db(&vec![0.0; 48000], 48000, 1, None), -80.0);
        assert_eq!(noise_floor_db(&[], 48000, 1, None), -80.0);
        assert_eq!(noise_floor_db(&vec![0.1; 4800], 48000, 1, Some((5.0, 6.0))), -80.0);
    }

    /// Sinus 440 Hz (amp. 0,3) + szum biały ok. −30 dBFS, 48 kHz.
    fn noisy(rate: u32, secs: f32, channels: u32) -> Vec<f32> {
        let mut seed = 12345u32;
        let n = (rate as f32 * secs) as usize;
        let mut out = Vec::with_capacity(n * channels as usize);
        for i in 0..n {
            seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
            let noise = ((seed >> 8) as f32 / (1u32 << 24) as f32 * 2.0 - 1.0) * 0.055;
            let s = (i as f32 / rate as f32 * 440.0 * std::f32::consts::TAU).sin() * 0.3 + noise;
            for _ in 0..channels {
                out.push(s);
            }
        }
        out
    }

    fn rms_db(x: &[f32]) -> f64 {
        10.0 * (x.iter().map(|v| (*v as f64).powi(2)).sum::<f64>() / x.len() as f64).log10()
    }

    #[test]
    #[ignore = "wymaga FFmpeg (CUTCUT_FFMPEG)"]
    fn denoise_reduces_noise() {
        let x = speech_like(48000, 1);
        let pause = 2400..21600; // 0,05–0,45 s: sam szum
        let tone = 48000..96000; // 1–2 s: ton z szumem
        for noise in [None, Some((0.1, 0.4))] {
            let y = denoise_impl(&x, 48000, 1, 20.0, noise).unwrap();
            assert_eq!(y.len(), x.len(), "długość bez zmian ({noise:?})");
            let drop = rms_db(&x[pause.clone()]) - rms_db(&y[pause.clone()]);
            assert!(drop >= 6.0, "spadek szumu w przerwie {drop:.1} dB ({noise:?})");
            let change = (rms_db(&x[tone.clone()]) - rms_db(&y[tone.clone()])).abs();
            assert!(change < 1.0, "ton zmieniony o {change:.1} dB ({noise:?})");
        }
    }

    #[test]
    #[ignore = "wymaga FFmpeg (CUTCUT_FFMPEG)"]
    fn save_each_format() {
        let x = noisy(48000, 1.0, 2);
        let dir = temp_dir().join("eksport ąę");
        std::fs::create_dir_all(&dir).unwrap();
        for (fmt, ext, br) in [
            ("wav16", "wav", 0), ("wav24", "wav", 0), ("flac", "flac", 0), ("mp3", "mp3", 192),
            ("m4a", "m4a", 192), ("ogg", "ogg", 224), ("opus", "opus", 96),
        ] {
            let path = dir.join(format!("plik {fmt}.{ext}"));
            let _ = std::fs::remove_file(&path);
            save_impl(path.to_str().unwrap(), &x, 48000, 2, fmt, br, 0, 0).unwrap();
            let d = audio_load_impl(path.to_str().unwrap()).unwrap();
            let secs = d.samples.len() as f32 / d.channels as f32 / d.rate as f32;
            assert!((secs - 1.0).abs() < 0.1, "{fmt}: {secs} s");
        }
    }
}
