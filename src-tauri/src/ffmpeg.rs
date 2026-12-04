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
    Err(format!(
        "Brak programu FFmpeg ({EXE}) obok Cut Cut. Zainstaluj aplikację ponownie \
         albo uruchom scripts/get-ffmpeg.ps1 przed kompilacją."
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
    let mut child = cmd.spawn().map_err(|e| format!("Nie można uruchomić FFmpeg: {e}"))?;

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
        .map_err(|e| format!("Błąd odczytu z FFmpeg: {e}"))?;
    if let Some(w) = writer {
        let _ = w.join();
    }
    let status = child.wait().map_err(|e| e.to_string())?;
    let stderr = reader.join().unwrap_or_default();
    if !status.success() {
        return Err(format!("FFmpeg zgłosił błąd:\n{}", tail(&stderr)));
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
        .map_err(|e| format!("Nie można uruchomić FFmpeg: {e}"))?;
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
    fn parse_none() {
        let s = "Input #0, png_pipe, from 'a.png':\n  Stream #0:0: Video: png, rgb24(pc), 16x16, 25 fps";
        assert_eq!(parse_audio_stream(s), None);
    }
}
