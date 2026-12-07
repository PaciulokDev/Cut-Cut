//! Uruchamianie FFmpeg jako procesu potomnego – wspólne dla obszarów Dźwięk i Wideo.
//!
//! `ffmpeg.exe` leży obok `cut-cut.exe` (instalator i `cargo build` kopiują go z
//! `src-tauri/redist/`). Zmienna `CUTCUT_FFMPEG` wskazuje inny plik (testy).

use std::ffi::OsStr;
use std::io::{Read, Write};
use std::path::PathBuf;
use std::process::{Command, Stdio};

const EXE: &str = if cfg!(windows) { "ffmpeg.exe" } else { "ffmpeg" };

/// Znajduje program FFmpeg.
pub fn locate() -> Result<PathBuf, String> {
    if let Some(p) = std::env::var_os("CUTCUT_FFMPEG") {
        let p = PathBuf::from(p);
        if p.is_file() {
            return Ok(p);
        }
    }
    if let Some(dir) = std::env::current_exe().ok().and_then(|e| e.parent().map(PathBuf::from)) {
        let p = dir.join(EXE);
        if p.is_file() {
            return Ok(p);
        }
    }
    Err(tr!(
        "Brak programu FFmpeg ({EXE}) obok Cut Cut. Zainstaluj aplikację ponownie \
         albo uruchom scripts/get-ffmpeg.ps1 przed kompilacją.",
        "FFmpeg ({EXE}) is missing next to Cut Cut. Reinstall the app \
         or run scripts/get-ffmpeg.ps1 before building."
    ))
}

/// Polecenie FFmpeg bez okna konsoli. Argumenty dokłada wywołujący.
pub fn command() -> Result<Command, String> {
    let mut cmd = Command::new(locate()?);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    Ok(cmd)
}

/// Ostatnie niepuste linie komunikatów FFmpeg – do czytelnego błędu.
fn tail(stderr: &str) -> String {
    let lines: Vec<&str> = stderr.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
    lines[lines.len().saturating_sub(3)..].join("\n")
}

/// Uruchamia FFmpeg z danymi na wejściu standardowym (opcjonalnie) i zwraca wyjście standardowe.
/// Wejście pisze osobny wątek, a błędy czyta drugi – bez zakleszczeń przy dużych danych.
pub fn run_pipe<S: AsRef<OsStr>>(args: &[S], input: Option<Vec<u8>>) -> Result<Vec<u8>, String> {
    let mut cmd = command()?;
    cmd.args(args)
        .stdin(if input.is_some() { Stdio::piped() } else { Stdio::null() })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = cmd.spawn().map_err(|e| tr!("Nie można uruchomić FFmpeg: {e}", "Cannot start FFmpeg: {e}"))?;

    let writer = match (input, child.stdin.take()) {
        (Some(data), Some(mut stdin)) => Some(std::thread::spawn(move || {
            // Błąd zapisu (np. FFmpeg zakończył się wcześniej) wyjdzie w kodzie wyjścia.
            let _ = stdin.write_all(&data);
        })),
        _ => None,
    };
    let mut err_pipe = child.stderr.take().expect("stderr");
    let reader = std::thread::spawn(move || {
        let mut s = String::new();
        let _ = err_pipe.read_to_string(&mut s);
        s
    });

    let mut out = Vec::new();
    child
        .stdout
        .take()
        .expect("stdout")
        .read_to_end(&mut out)
        .map_err(|e| tr!("Błąd odczytu z FFmpeg: {e}", "Error reading from FFmpeg: {e}"))?;
    if let Some(w) = writer {
        let _ = w.join();
    }
    let status = child.wait().map_err(|e| e.to_string())?;
    let stderr = reader.join().unwrap_or_default();
    if !status.success() {
        return Err(tr!("FFmpeg zgłosił błąd:\n{}", "FFmpeg reported an error:\n{}", tail(&stderr)));
    }
    Ok(out)
}

/// Opis pliku od FFmpeg (`ffmpeg -i plik` – kod wyjścia ≠ 0 jest tu normalny).
pub fn probe(path: &str) -> Result<String, String> {
    let out = command()?
        .args(["-hide_banner", "-nostdin", "-i"])
        .arg(path)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .output()
        .map_err(|e| tr!("Nie można uruchomić FFmpeg: {e}", "Cannot start FFmpeg: {e}"))?;
    Ok(String::from_utf8_lossy(&out.stderr).into_owned())
}

/// Częstotliwość i liczba kanałów pierwszego strumienia dźwięku z opisu `ffmpeg -i`.
/// Układy wielokanałowe są zwracane jako stereo (2) – tak je miksujemy przy dekodowaniu.
pub fn parse_audio_stream(stderr: &str) -> Option<(u32, u32)> {
    let line = stderr.lines().find(|l| l.contains("Stream #") && l.contains(": Audio:"))?;
    let parts: Vec<&str> = line.split(", ").map(str::trim).collect();
    let i = parts.iter().position(|p| p.ends_with(" Hz"))?;
    let rate = parts[i].trim_end_matches(" Hz").trim().parse().ok()?;
    let layout = parts.get(i + 1).copied().unwrap_or("");
    let channels = if layout == "mono" || layout.starts_with("1 channels") { 1 } else { 2 };
    Some((rate, channels))
}

/* ------------------------- Długie zadania: postęp i anulowanie ------------------------- */

use std::collections::HashMap;
use std::ffi::OsString;
use std::path::Path;
use std::sync::{Arc, LazyLock, Mutex};

type Shared = Arc<Mutex<std::process::Child>>;

/// Uruchomione zadania (eksport, kopia robocza) – do anulowania i sprzątania przy wyjściu.
static JOBS: LazyLock<Mutex<HashMap<String, Shared>>> = LazyLock::new(Default::default);

/// Sekundy wyniku z linii `-progress` (`out_time_us`, a także `out_time_ms`, które też jest w µs).
pub fn parse_progress(line: &str) -> Option<f64> {
    let v = line.strip_prefix("out_time_us=").or_else(|| line.strip_prefix("out_time_ms="))?;
    v.trim().parse::<i64>().ok().map(|us| us.max(0) as f64 / 1e6)
}

/// Uruchamia długie zadanie FFmpeg. Postęp (0..1) wg `total_secs`; `cancel(job_id)` przerywa.
/// Proces startuje w `cwd` (pliki pomocnicze adresowane względnie).
pub fn run(
    job_id: &str,
    args: &[OsString],
    cwd: Option<&Path>,
    total_secs: f64,
    mut on_progress: impl FnMut(f64),
) -> Result<(), String> {
    use std::io::BufRead;
    let mut cmd = command()?;
    cmd.args(["-hide_banner", "-nostdin", "-nostats", "-progress", "pipe:1", "-y"])
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if let Some(dir) = cwd {
        cmd.current_dir(dir);
    }
    let mut child = cmd.spawn().map_err(|e| tr!("Nie można uruchomić FFmpeg: {e}", "Cannot start FFmpeg: {e}"))?;
    let stdout = child.stdout.take().expect("stdout");
    let mut err_pipe = child.stderr.take().expect("stderr");
    let child: Shared = Arc::new(Mutex::new(child));
    JOBS.lock().unwrap().insert(job_id.to_string(), child.clone());

    let reader = std::thread::spawn(move || {
        let mut s = String::new();
        let _ = err_pipe.read_to_string(&mut s);
        s
    });
    for line in std::io::BufReader::new(stdout).lines().map_while(Result::ok) {
        if let Some(t) = parse_progress(&line) {
            if total_secs > 0.0 {
                on_progress((t / total_secs).clamp(0.0, 1.0));
            }
        } else if line == "progress=end" {
            on_progress(1.0);
        }
    }
    let status = child.lock().unwrap().wait().map_err(|e| e.to_string());
    let cancelled = JOBS.lock().unwrap().remove(job_id).is_none();
    let stderr = reader.join().unwrap_or_default();
    if cancelled {
        return Err("Anulowano".into());
    }
    if !status?.success() {
        return Err(format!("FFmpeg: {}", tail(&stderr)));
    }
    Ok(())
}

/// Przerywa zadanie. `false`, gdy już się zakończyło.
pub fn cancel(job_id: &str) -> bool {
    let job = JOBS.lock().unwrap().remove(job_id);
    match job {
        Some(c) => {
            let _ = c.lock().unwrap().kill();
            true
        }
        None => false,
    }
}

/// Zabija wszystkie zadania – przy zamykaniu programu.
pub fn kill_all() {
    let jobs: Vec<Shared> = JOBS.lock().unwrap().drain().map(|(_, c)| c).collect();
    for c in jobs {
        let _ = c.lock().unwrap().kill();
    }
}

#[tauri::command]
pub fn ffmpeg_cancel(id: String) -> bool {
    cancel(&id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_stereo() {
        let s = "  Stream #0:0: Audio: mp3 (mp3float), 44100 Hz, stereo, fltp, 128 kb/s";
        assert_eq!(parse_audio_stream(s), Some((44100, 2)));
    }

    #[test]
    fn parse_mono() {
        let s = "  Stream #0:0: Audio: pcm_s16le ([1][0][0][0] / 0x0001), 48000 Hz, mono, s16, 768 kb/s";
        assert_eq!(parse_audio_stream(s), Some((48000, 1)));
    }

    #[test]
    fn parse_surround() {
        let s = "  Stream #0:1(und): Audio: aac (LC) (mp4a / 0x6134706D), 48000 Hz, 5.1, fltp (default)";
        assert_eq!(parse_audio_stream(s), Some((48000, 2)));
    }

    #[test]
    fn progress_parses_us() {
        assert_eq!(parse_progress("out_time_us=1500000"), Some(1.5));
    }

    #[test]
    fn progress_parses_ms_key_as_us() {
        assert_eq!(parse_progress("out_time_ms=2000000"), Some(2.0));
    }

    #[test]
    fn progress_ignores_na() {
        assert_eq!(parse_progress("out_time_us=N/A"), None);
        assert_eq!(parse_progress("frame=12"), None);
    }

    fn lavfi(src: &str) -> Vec<std::ffi::OsString> {
        ["-f", "lavfi", "-i", src, "-f", "null", "-"].iter().map(|s| s.into()).collect()
    }

    #[test]
    #[ignore = "wymaga CUTCUT_FFMPEG"]
    fn cancel_kills_and_reports() {
        let t0 = std::time::Instant::now();
        let h = std::thread::spawn(|| run("t-cancel", &lavfi("testsrc2=d=600:s=1280x720"), None, 600.0, |_| {}));
        std::thread::sleep(std::time::Duration::from_millis(500));
        assert!(cancel("t-cancel"));
        let r = h.join().unwrap();
        assert_eq!(r, Err("Anulowano".to_string()));
        assert!(t0.elapsed().as_secs_f64() < 3.0);
        assert!(!JOBS.lock().unwrap().contains_key("t-cancel"));
    }

    #[test]
    #[ignore = "wymaga CUTCUT_FFMPEG"]
    fn run_reports_progress() {
        let mut last = 0.0;
        run("t-progress", &lavfi("testsrc2=d=3:s=320x180"), None, 3.0, |p| last = p).unwrap();
        assert!(last >= 0.95, "{last}");
    }

    #[test]
    #[ignore = "wymaga CUTCUT_FFMPEG"]
    fn run_error_has_message() {
        let args: Vec<std::ffi::OsString> = ["-i", "nie-ma-takiego-pliku.mp4", "-f", "null", "-"].iter().map(|s| s.into()).collect();
        let e = run("t-err", &args, None, 1.0, |_| {}).unwrap_err();
        assert!(e.starts_with("FFmpeg: "), "{e}");
        assert!(e.contains("nie-ma-takiego-pliku"), "{e}");
    }

    #[test]
    fn parse_none() {
        let s = "Input #0, png_pipe, from 'a.png':\n  Stream #0:0: Video: png, rgb24(pc), 16x16, 25 fps";
        assert_eq!(parse_audio_stream(s), None);
    }
}
