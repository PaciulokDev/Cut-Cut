//! Pliki wideo i dźwięku dla obszaru Wideo: opis pliku, kopia robocza do podglądu,
//! miniatury klatek i przebieg fali dźwięku. Wszystko przez FFmpeg (`ffmpeg.rs`).

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct VideoInfo {
    pub w: u32,
    pub h: u32,
    pub fps: f64,
    pub codec: String,
    pub pix_fmt: String,
    pub rotation: i32,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct AudioInfo {
    pub codec: String,
    pub channels: u32,
    pub rate: u32,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct MediaInfo {
    pub path: String,
    pub duration: f64,
    pub container: String,
    pub video: Option<VideoInfo>,
    pub audio: Option<AudioInfo>,
}

/// Dzieli po przecinkach poza nawiasami: `yuv420p(tv, progressive), 640x360` → 2 części.
fn split_top(s: &str) -> Vec<&str> {
    let (mut depth, mut start, mut out) = (0i32, 0usize, Vec::new());
    for (i, ch) in s.char_indices() {
        match ch {
            '(' | '[' => depth += 1,
            ')' | ']' => depth -= 1,
            ',' if depth == 0 => {
                out.push(s[start..i].trim());
                start = i + 1;
            }
            _ => {}
        }
    }
    out.push(s[start..].trim());
    out
}

fn parse_hms(s: &str) -> Option<f64> {
    let mut it = s.trim().split(':');
    let h: f64 = it.next()?.parse().ok()?;
    let m: f64 = it.next()?.parse().ok()?;
    let sec: f64 = it.next()?.parse().ok()?;
    Some(h * 3600.0 + m * 60.0 + sec)
}

fn channels_of(layout: &str) -> u32 {
    match layout {
        "mono" => 1,
        "stereo" | "2.0" | "downmix" => 2,
        "2.1" | "3.0" => 3,
        "quad" | "4.0" | "3.1" => 4,
        "5.0" | "5.0(side)" | "4.1" => 5,
        "5.1" | "5.1(side)" | "6.0" => 6,
        "7.1" | "7.1(wide)" => 8,
        l => l.split_whitespace().next().and_then(|n| n.parse().ok()).unwrap_or(2),
    }
}

/// Opis pliku z wyjścia `ffmpeg -hide_banner -i <plik>`.
pub fn parse_probe(path: &str, stderr: &str) -> Result<MediaInfo, String> {
    let header = stderr.lines().find(|l| l.starts_with("Input #0, ")).ok_or_else(|| {
        let last = stderr.lines().map(str::trim).filter(|l| !l.is_empty()).last().unwrap_or("");
        tr!("Nie można otworzyć pliku: {last}", "Cannot open the file: {last}")
    })?;
    let container = header["Input #0, ".len()..].split(", from '").next().unwrap_or("").to_string();
    let duration = stderr
        .lines()
        .find_map(|l| l.trim().strip_prefix("Duration: "))
        .and_then(|r| parse_hms(r.split(',').next().unwrap_or("")))
        .ok_or_else(|| tr!("Nie można odczytać długości pliku.", "Cannot read the file's duration."))?;

    let lines: Vec<&str> = stderr.lines().collect();
    let mut video = None;
    let mut audio = None;
    for (i, line) in lines.iter().enumerate() {
        let l = line.trim();
        if !l.starts_with("Stream #") {
            continue;
        }
        if let Some(rest) = l.split_once(": Video: ").map(|x| x.1) {
            if video.is_some() || l.contains("(attached pic)") {
                continue;
            }
            let parts = split_top(rest);
            let codec = parts[0].split_whitespace().next().unwrap_or("").to_string();
            let pix_fmt = parts.get(1).map(|p| p.split('(').next().unwrap_or("").trim().to_string()).unwrap_or_default();
            let dims = parts.iter().find_map(|p| {
                let d = p.split_whitespace().next()?;
                let (w, h) = d.split_once('x')?;
                Some((w.parse::<u32>().ok()?, h.parse::<u32>().ok()?))
            });
            let num_with = |suffix: &str| {
                parts.iter().find_map(|p| p.strip_suffix(suffix).and_then(|n| n.trim().parse::<f64>().ok()))
            };
            let fps = num_with(" fps").or_else(|| num_with(" tbr")).unwrap_or(0.0);
            // Obrót z macierzy wyświetlania – w liniach pod strumieniem, do następnego „Stream #”.
            let mut rotation = 0;
            for next in &lines[i + 1..] {
                let n = next.trim();
                if n.starts_with("Stream #") {
                    break;
                }
                let low = n.to_lowercase();
                if let Some(r) = low.strip_prefix("displaymatrix: rotation of ").or_else(|| low.strip_prefix("display matrix: rotation of ")) {
                    if let Ok(deg) = r.trim_end_matches(" degrees").trim().parse::<f64>() {
                        rotation = ((-deg).round() as i32).rem_euclid(360) / 90 * 90;
                    }
                }
            }
            let (mut w, mut h) = dims.unwrap_or((0, 0));
            if rotation % 180 == 90 {
                std::mem::swap(&mut w, &mut h);
            }
            video = Some(VideoInfo { w, h, fps, codec, pix_fmt, rotation });
        } else if let Some(rest) = l.split_once(": Audio: ").map(|x| x.1) {
            if audio.is_some() {
                continue;
            }
            let parts = split_top(rest);
            let codec = parts[0].split_whitespace().next().unwrap_or("").to_string();
            let hz = parts.iter().position(|p| p.ends_with(" Hz"));
            let rate = hz.and_then(|i| parts[i].trim_end_matches(" Hz").trim().parse().ok()).unwrap_or(0);
            let channels = hz.and_then(|i| parts.get(i + 1)).map(|l| channels_of(l)).unwrap_or(2);
            audio = Some(AudioInfo { codec, channels, rate });
        }
    }
    Ok(MediaInfo { path: path.to_string(), duration, container, video, audio })
}

/// Czy WebView2 odtworzy plik sam, czy potrzebna jest kopia robocza (H.264 / AAC).
pub fn needs_proxy(info: &MediaInfo, hevc_ok: bool) -> bool {
    let ext = Path::new(&info.path).extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase();
    let container_ok = match info.container.as_str() {
        "mov,mp4,m4a,3gp,3g2,mj2" | "mp3" | "wav" | "ogg" | "flac" | "aac" => true,
        "matroska,webm" => ext == "webm",
        _ => false,
    };
    let video_ok = match &info.video {
        None => true,
        Some(v) => match v.codec.as_str() {
            "h264" => v.pix_fmt == "yuv420p" || v.pix_fmt == "yuvj420p",
            "vp8" | "vp9" | "av1" => true,
            "hevc" => hevc_ok,
            _ => false,
        },
    };
    let audio_ok = match &info.audio {
        None => true,
        Some(a) => ["aac", "mp3", "opus", "vorbis", "flac", "pcm_s16le", "pcm_f32le"].contains(&a.codec.as_str()),
    };
    !(container_ok && video_ok && audio_ok)
}

/// Szczyty fali: największa |próbka| w każdym z `points` kubełków, 0..1.
pub fn peaks(samples: &[i16], points: usize) -> Vec<f32> {
    let n = samples.len();
    (0..points)
        .map(|i| {
            let (a, b) = (i * n / points, ((i + 1) * n / points).max(i * n / points));
            samples[a..b].iter().map(|s| (*s as i32).unsigned_abs()).max().unwrap_or(0) as f32 / 32768.0
        })
        .collect()
}

/// Stały klucz pliku do pamięci podręcznej: ścieżka, rozmiar i data zmiany.
pub fn cache_key(path: &Path) -> Result<String, String> {
    use sha2::{Digest, Sha256};
    let meta = std::fs::metadata(path).map_err(|e| tr!("Nie można odczytać pliku: {e}", "Cannot read the file: {e}"))?;
    let mtime = meta.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_nanos()).unwrap_or(0);
    let mut h = Sha256::new();
    h.update(format!("{}|{}|{}", path.display(), meta.len(), mtime).as_bytes());
    Ok(h.finalize().iter().take(8).map(|b| format!("{b:02x}")).collect())
}

fn path_str(p: &Path) -> Result<&str, String> {
    p.to_str().ok_or_else(|| tr!("Nieobsługiwana ścieżka pliku.", "Unsupported file path."))
}

pub fn probe_file(path: &Path) -> Result<MediaInfo, String> {
    let s = path_str(path)?;
    parse_probe(s, &crate::ffmpeg::probe(s)?)
}

/// Kopia robocza do podglądu (H.264 720p z gęstymi klatkami kluczowymi albo AAC).
/// Gotowa kopia z pamięci podręcznej jest używana ponownie.
pub fn make_proxy(src: &Path, info: &MediaInfo, dir: &Path, on_progress: impl FnMut(f64)) -> Result<PathBuf, String> {
    let key = cache_key(src)?;
    let ext = if info.video.is_some() { "mp4" } else { "m4a" };
    let out = dir.join(format!("{key}.{ext}"));
    if out.is_file() {
        return Ok(out);
    }
    std::fs::create_dir_all(dir).map_err(|e| tr!("Nie można utworzyć katalogu kopii: {e}", "Cannot create the working-copy folder: {e}"))?;
    let part = dir.join(format!("{key}.part.{ext}"));
    let mut args: Vec<std::ffi::OsString> = vec!["-i".into(), src.as_os_str().into()];
    if info.video.is_some() {
        for a in ["-map", "0:v:0", "-map", "0:a:0?", "-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-g", "12",
            "-vf", "scale=-2:'min(720,ih)'", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart"] {
            args.push(a.into());
        }
    } else {
        for a in ["-vn", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart"] {
            args.push(a.into());
        }
    }
    args.push(part.as_os_str().into());
    let r = crate::ffmpeg::run(&format!("proxy:{key}"), &args, None, info.duration, on_progress);
    if let Err(e) = r {
        let _ = std::fs::remove_file(&part);
        return Err(e);
    }
    std::fs::rename(&part, &out).map_err(|e| tr!("Nie można zapisać kopii roboczej: {e}", "Cannot save the working copy: {e}"))?;
    Ok(out)
}

/// Miniatury klatek (JPEG) w podanych chwilach; gotowe pliki z pamięci podręcznej.
pub fn make_thumbs(src: &Path, times: &[f64], height: u32, dir: &Path) -> Result<Vec<PathBuf>, String> {
    let dir = dir.join(cache_key(src)?);
    std::fs::create_dir_all(&dir).map_err(|e| tr!("Nie można utworzyć katalogu miniatur: {e}", "Cannot create the thumbnail folder: {e}"))?;
    let s = path_str(src)?;
    let mut out = Vec::with_capacity(times.len());
    for &t in times {
        let file = dir.join(format!("{height}_{}.jpg", (t * 1000.0).round() as i64));
        if !file.is_file() {
            let f = path_str(&file)?.to_string();
            let t = format!("{:.3}", t.max(0.0));
            let vf = format!("scale=-2:{height}");
            crate::ffmpeg::run_pipe(
                &["-hide_banner", "-nostdin", "-loglevel", "error", "-y", "-ss", &t, "-i", s, "-frames:v", "1", "-vf", &vf, "-q:v", "4", &f],
                None,
            )?;
        }
        out.push(file);
    }
    Ok(out)
}

/// Przebieg fali dźwięku: `points` szczytów 0..1 (mono, 4 kHz – wystarczy do rysowania).
pub fn waveform(src: &Path, points: usize) -> Result<Vec<f32>, String> {
    let s = path_str(src)?;
    let raw = crate::ffmpeg::run_pipe(
        &["-hide_banner", "-nostdin", "-loglevel", "error", "-i", s, "-vn", "-ac", "1", "-ar", "4000", "-f", "s16le", "-"],
        None,
    )?;
    let samples: Vec<i16> = raw.chunks_exact(2).map(|b| i16::from_le_bytes([b[0], b[1]])).collect();
    Ok(peaks(&samples, points))
}

/* ------------------------------ Komendy ------------------------------ */

use tauri::{ipc::Channel, AppHandle, Manager};

fn data_dir(app: &AppHandle, sub: &str) -> Result<PathBuf, String> {
    Ok(app.path().app_local_data_dir().map_err(|e| e.to_string())?.join(sub))
}

/// Udostępnia plik podglądowi (protokół zasobów Tauri).
fn allow(app: &AppHandle, p: &Path) {
    let _ = app.asset_protocol_scope().allow_file(p);
}

#[tauri::command(async)]
pub fn media_probe(app: AppHandle, path: String) -> Result<MediaInfo, String> {
    let p = PathBuf::from(&path);
    let info = probe_file(&p)?;
    allow(&app, &p);
    Ok(info)
}

#[tauri::command(async)]
pub fn media_thumbs(app: AppHandle, path: String, times: Vec<f64>, height: u32) -> Result<Vec<String>, String> {
    let files = make_thumbs(Path::new(&path), &times, height.clamp(16, 1080), &data_dir(&app, "thumbs")?)?;
    files.iter().for_each(|f| allow(&app, f));
    Ok(files.iter().map(|f| f.to_string_lossy().into_owned()).collect())
}

#[tauri::command(async)]
pub fn media_waveform(path: String, points: u32) -> Result<Vec<f32>, String> {
    waveform(Path::new(&path), points.clamp(1, 200_000) as usize)
}

#[tauri::command(async)]
pub fn media_proxy(app: AppHandle, path: String, hevc_ok: bool, on_progress: Channel<f64>) -> Result<String, String> {
    let src = PathBuf::from(&path);
    let info = probe_file(&src)?;
    if !needs_proxy(&info, hevc_ok) {
        allow(&app, &src);
        return Ok(path);
    }
    let out = make_proxy(&src, &info, &data_dir(&app, "proxies")?, |p| {
        let _ = on_progress.send(p);
    })?;
    allow(&app, &out);
    Ok(out.to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    const H264: &str = "Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'h264.mp4':
  Metadata:
    major_brand     : isom
  Duration: 00:00:12.50, start: 0.000000, bitrate: 145 kb/s
  Stream #0:0[0x1](und): Video: h264 (Constrained Baseline) (avc1 / 0x31637661), yuv420p(progressive), 1920x1080 [SAR 1:1 DAR 16:9], 11 kb/s, 29.97 fps, 29.97 tbr, 30k tbn (default)
    Metadata:
      handler_name    : VideoHandler
  Stream #0:1[0x2](und): Audio: aac (LC) (mp4a / 0x6134706D), 48000 Hz, stereo, fltp, 126 kb/s (default)
    Metadata:
      handler_name    : SoundHandler
";

    const ROTATED: &str = "Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'rot.mp4':
  Duration: 00:00:12.50, start: 0.000000, bitrate: 145 kb/s
  Stream #0:0[0x1](und): Video: h264 (Constrained Baseline) (avc1 / 0x31637661), yuv420p(progressive), 1920x1080 [SAR 1:1 DAR 16:9], 11 kb/s, 29.97 fps, 29.97 tbr, 30k tbn (default)
    Metadata:
      handler_name    : VideoHandler
    Side data:
      Display Matrix: rotation of -90.00 degrees
  Stream #0:1[0x2](und): Audio: aac (LC) (mp4a / 0x6134706D), 48000 Hz, stereo, fltp, 126 kb/s (default)
";

    const COVER_MP3: &str = "Input #0, mp3, from 'cover.mp3':
  Duration: 00:00:03.00, start: 0.025056, bitrate: 65 kb/s
  Stream #0:0: Audio: mp3 (mp3float), 44100 Hz, mono, fltp, 64 kb/s, start 0.025057
  Stream #0:1: Video: png, rgb24(pc, gbr/unknown/unknown), 64x64 [SAR 1:1 DAR 1:1], 90k tbr, 90k tbn, start 0.025056 (attached pic)
    Metadata:
      comment         : Other
";

    const VP9: &str = "Input #0, matroska,webm, from 'vp9.webm':
  Duration: 00:00:01.00, start: 0.000000, bitrate: 747 kb/s
  Stream #0:0: Video: vp9 (Profile 0), yuv420p(tv, progressive), 640x360, SAR 1:1 DAR 16:9, 25 fps, 25 tbr, 1k tbn
";

    const WAV: &str = "[aist#0:0/pcm_s16le @ 0000027ee8b0f200] Guessed Channel Layout: mono
Input #0, wav, from 'w.wav':
  Duration: 00:00:01.00, bitrate: 706 kb/s
  Stream #0:0: Audio: pcm_s16le ([1][0][0][0] / 0x0001), 44100 Hz, mono, s16, 705 kb/s
";

    fn info(path: &str, container: &str, v: Option<(&str, &str)>, a: Option<&str>) -> MediaInfo {
        MediaInfo {
            path: path.into(),
            duration: 1.0,
            container: container.into(),
            video: v.map(|(codec, pix)| VideoInfo { w: 640, h: 360, fps: 25.0, codec: codec.into(), pix_fmt: pix.into(), rotation: 0 }),
            audio: a.map(|codec| AudioInfo { codec: codec.into(), channels: 2, rate: 48000 }),
        }
    }

    #[test]
    fn probe_h264_mp4() {
        let m = parse_probe("C:/a.mp4", H264).unwrap();
        assert_eq!(m.container, "mov,mp4,m4a,3gp,3g2,mj2");
        assert!((m.duration - 12.5).abs() < 1e-9);
        let v = m.video.unwrap();
        assert_eq!((v.w, v.h, v.codec.as_str(), v.pix_fmt.as_str(), v.rotation), (1920, 1080, "h264", "yuv420p", 0));
        assert!((v.fps - 29.97).abs() < 1e-9);
        assert_eq!(m.audio, Some(AudioInfo { codec: "aac".into(), channels: 2, rate: 48000 }));
    }

    #[test]
    fn probe_rotated_reports_display_size() {
        let v = parse_probe("C:/r.mp4", ROTATED).unwrap().video.unwrap();
        assert_eq!((v.w, v.h, v.rotation), (1080, 1920, 90));
        let pos = ROTATED.replace("-90.00", "90.00");
        let v = parse_probe("C:/r.mp4", &pos).unwrap().video.unwrap();
        assert_eq!((v.w, v.h, v.rotation), (1080, 1920, 270));
    }

    #[test]
    fn probe_skips_cover_art() {
        let m = parse_probe("C:/c.mp3", COVER_MP3).unwrap();
        assert!(m.video.is_none());
        assert_eq!(m.audio, Some(AudioInfo { codec: "mp3".into(), channels: 1, rate: 44100 }));
    }

    #[test]
    fn probe_vp9_webm_and_wav() {
        let v = parse_probe("C:/v.webm", VP9).unwrap().video.unwrap();
        assert_eq!((v.w, v.h, v.codec.as_str(), v.pix_fmt.as_str()), (640, 360, "vp9", "yuv420p"));
        let m = parse_probe("C:/w.wav", WAV).unwrap();
        assert_eq!(m.container, "wav");
        assert_eq!(m.audio.unwrap().codec, "pcm_s16le");
    }

    #[test]
    fn probe_rejects_garbage() {
        let e = parse_probe("C:/x.txt", "x.txt: Invalid data found when processing input\n").unwrap_err();
        assert!(e.contains("Invalid data"), "{e}");
    }

    #[test]
    fn proxy_rules() {
        let mp4 = "mov,mp4,m4a,3gp,3g2,mj2";
        assert!(!needs_proxy(&info("a.mp4", mp4, Some(("h264", "yuv420p")), Some("aac")), false));
        assert!(needs_proxy(&info("a.mp4", mp4, Some(("h264", "yuv420p10le")), Some("aac")), false));
        assert!(needs_proxy(&info("a.mkv", "matroska,webm", Some(("h264", "yuv420p")), Some("aac")), false));
        assert!(!needs_proxy(&info("a.webm", "matroska,webm", Some(("vp9", "yuv420p")), Some("opus")), false));
        assert!(needs_proxy(&info("a.mp4", mp4, Some(("hevc", "yuv420p")), None), false));
        assert!(!needs_proxy(&info("a.mp4", mp4, Some(("hevc", "yuv420p")), None), true));
        assert!(needs_proxy(&info("a.avi", "avi", Some(("mpeg4", "yuv420p")), Some("mp3")), false));
        assert!(!needs_proxy(&info("a.wav", "wav", None, Some("pcm_s16le")), false));
        assert!(needs_proxy(&info("a.wma", "asf", None, Some("wmav2")), false));
        assert!(needs_proxy(&info("a.mp4", mp4, Some(("h264", "yuv420p")), Some("ac3")), false));
    }

    #[test]
    fn peaks_buckets() {
        assert_eq!(peaks(&[0, 16384, -32768, 100], 2), vec![0.5, 1.0]);
        assert_eq!(peaks(&[], 3), vec![0.0, 0.0, 0.0]);
    }

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("cutcut-media-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn ff(args: &[&str]) {
        crate::ffmpeg::run_pipe(&[&["-hide_banner", "-loglevel", "error", "-y"], args].concat(), None).unwrap();
    }

    #[test]
    #[ignore = "wymaga CUTCUT_FFMPEG"]
    fn real_probe_proxy_thumbs_unicode() {
        let dir = tmp("ółć").join("wakacje ółć");
        std::fs::create_dir_all(&dir).unwrap();
        let src = dir.join("klip ł.mkv");
        let s = src.to_str().unwrap();
        ff(&["-f", "lavfi", "-i", "testsrc2=s=320x180:d=2", "-f", "lavfi", "-i", "sine=d=2", "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", "-shortest", s]);
        let m = probe_file(&src).unwrap();
        assert!((m.duration - 2.0).abs() < 0.1, "{}", m.duration);
        assert!(needs_proxy(&m, false));
        let proxy = make_proxy(&src, &m, &dir.join("proxies"), |_| {}).unwrap();
        assert!(proxy.extension().unwrap() == "mp4");
        let pm = probe_file(&proxy).unwrap();
        assert_eq!(pm.video.as_ref().unwrap().codec, "h264");
        assert!(!needs_proxy(&pm, false));
        let th = make_thumbs(&src, &[0.5, 1.5], 90, &dir.join("thumbs")).unwrap();
        assert_eq!(th.len(), 2);
        assert!(th.iter().all(|p| p.is_file()));
        let w = waveform(&src, 50).unwrap();
        assert_eq!(w.len(), 50);
        assert!(w.iter().any(|&v| v > 0.05));
    }

    #[test]
    #[ignore = "wymaga CUTCUT_FFMPEG"]
    fn real_rotated_phone_clip() {
        let dir = tmp("rot");
        let a = dir.join("a.mp4");
        let b = dir.join("b.mp4");
        ff(&["-f", "lavfi", "-i", "testsrc2=s=320x180:d=1", "-c:v", "libx264", "-preset", "ultrafast", a.to_str().unwrap()]);
        ff(&["-display_rotation", "90", "-i", a.to_str().unwrap(), "-c", "copy", b.to_str().unwrap()]);
        let v = probe_file(&b).unwrap().video.unwrap();
        assert!(v.w < v.h, "{v:?}");
    }
}
