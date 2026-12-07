//! Eksport filmu: opis osi czasu z interfejsu (`RenderJob`) → argumenty FFmpeg.
//!
//! Budowa grafu filtrów jest czystą funkcją (`plan`), więc da się ją w całości
//! sprawdzić testami bez uruchamiania FFmpeg. Pliki pomocnicze (tabele kolorów,
//! obrazki tekstu i strzałek) mają w grafie nazwy względne – proces startuje
//! w katalogu zadania, więc ścieżek nie trzeba escapować.

use serde::Deserialize;

/* ------------------------------ Opis zadania ------------------------------ */

#[derive(Deserialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum Fit {
    Fill,
    Fit,
    Blur,
}

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Transition {
    pub kind: String,
    pub duration: f64,
}

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Edge {
    /// none | black | white
    pub kind: String,
    pub duration: f64,
}

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct JClip {
    pub path: String,
    pub has_audio: bool,
    pub src_in: f64,
    pub src_out: f64,
    pub speed: f64,
    pub volume: f64,
    pub fade_in: f64,
    pub fade_out: f64,
    pub fit: Fit,
    /// Tabela kolorów w formacie .cube (None = bez korekcji).
    pub lut: Option<String>,
    pub audio_detached: bool,
    /// Przejście z poprzedniego klipu.
    pub transition: Option<Transition>,
}

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct JOverlay {
    /// PNG w rozdzielczości wyjściowej, base64.
    pub png: String,
    pub start: f64,
    pub end: f64,
    pub fade: f64,
}

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct JAudio {
    pub path: String,
    pub src_in: f64,
    pub src_out: f64,
    pub start: f64,
    pub speed: f64,
    pub volume: f64,
    pub fade_in: f64,
    pub fade_out: f64,
}

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Output {
    pub path: String,
    /// mp4 | mov | mkv | webm | gif | png | jpg | wav | mp3 | m4a | flac | opus
    pub container: String,
    /// h264 | h265 | av1 | vp9 | prores | gif | png | mjpeg; None = tylko dźwięk
    pub vcodec: Option<String>,
    /// nvenc | qsv | amf
    pub hw: Option<String>,
    pub w: u32,
    pub h: u32,
    pub fps: f64,
    /// 0..100
    pub quality: u8,
    pub bitrate_kbps: Option<u32>,
    /// aac | opus | mp3 | pcm | flac; None = bez dźwięku
    pub acodec: Option<String>,
    pub abitrate_kbps: u32,
    /// Wyjściowe -ss – pojedyncza klatka.
    pub seek: Option<f64>,
}

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct RenderJob {
    pub clips: Vec<JClip>,
    pub overlays: Vec<JOverlay>,
    pub audio: Vec<JAudio>,
    pub intro: Edge,
    pub outro: Edge,
    pub output: Output,
}

/// Gotowe wywołanie: argumenty, pliki do zapisania w katalogu zadania i długość wyniku.
pub struct Plan {
    pub args: Vec<String>,
    pub files: Vec<(String, Vec<u8>)>,
    pub duration: f64,
}

pub fn clip_len(c: &JClip) -> f64 {
    (c.src_out - c.src_in) / c.speed
}

const TRANSITIONS: &[&str] = &[
    "fade", "fadeblack", "fadewhite", "wipeleft", "wiperight", "slideleft", "slideright", "circleopen",
];

/// Długość przejścia z poprzedniego klipu (0 = zwykłe cięcie).
fn trans_len(job: &RenderJob, i: usize) -> f64 {
    if i == 0 {
        return 0.0;
    }
    match &job.clips[i].transition {
        Some(t) if t.kind != "none" && t.duration > 0.0 => t.duration,
        _ => 0.0,
    }
}

/// Starty klipów na osi i długość filmu (przejścia nakładają klipy na siebie).
pub fn starts(job: &RenderJob) -> (Vec<f64>, f64) {
    let mut st = Vec::with_capacity(job.clips.len());
    let mut end = 0.0;
    for (i, c) in job.clips.iter().enumerate() {
        let s = end - trans_len(job, i);
        st.push(s);
        end = s + clip_len(c);
    }
    (st, end)
}

fn audio_len(a: &JAudio) -> f64 {
    (a.src_out - a.src_in) / a.speed
}

/// Dozwolone kodeki wideo i dźwięku w kontenerze. `None` – kontener tylko dźwiękowy.
fn container_codecs(container: &str) -> Option<(Option<&'static [&'static str]>, &'static [&'static str])> {
    Some(match container {
        "mp4" => (Some(&["h264", "h265", "av1"][..]), &["aac", "mp3", "opus"][..]),
        "mov" => (Some(&["h264", "h265", "prores"][..]), &["aac", "pcm"][..]),
        "mkv" => (Some(&["h264", "h265", "av1", "vp9"][..]), &["aac", "opus", "mp3", "flac", "pcm"][..]),
        "webm" => (Some(&["vp9", "av1"][..]), &["opus"][..]),
        "gif" => (Some(&["gif"][..]), &[][..]),
        "png" => (Some(&["png"][..]), &[][..]),
        "jpg" => (Some(&["mjpeg"][..]), &[][..]),
        "wav" => (None, &["pcm"][..]),
        "mp3" => (None, &["mp3"][..]),
        "m4a" => (None, &["aac"][..]),
        "flac" => (None, &["flac"][..]),
        "opus" => (None, &["opus"][..]),
        _ => return None,
    })
}

/// Porównanie ścieżek jak w Windows: bez wielkości liter, `/` = `\`.
fn same_path(a: &str, b: &str) -> bool {
    let norm = |s: &str| s.replace('/', "\\").to_lowercase();
    norm(a) == norm(b)
}

pub fn validate(job: &RenderJob) -> Result<(), String> {
    let o = &job.output;
    let (vcodecs, acodecs) =
        container_codecs(&o.container).ok_or_else(|| format!("Nieznany format: {}", o.container))?;
    match (&o.vcodec, vcodecs) {
        (Some(v), Some(list)) if list.contains(&v.as_str()) => {}
        (None, None) => {}
        (Some(v), _) => {
            return Err(tr!("Kodek {v} nie pasuje do formatu {}.", "Codec {v} doesn't fit the {} format.", o.container))
        }
        (None, Some(_)) => return Err(tr!("Format {} wymaga obrazu.", "The {} format needs video.", o.container)),
    }
    if let Some(a) = &o.acodec {
        if !acodecs.contains(&a.as_str()) {
            return Err(tr!("Kodek {a} nie pasuje do formatu {}.", "Codec {a} doesn't fit the {} format.", o.container));
        }
    } else if o.vcodec.is_none() {
        return Err(tr!("Brak kodeka dźwięku.", "No audio codec."));
    }
    if let Some(hw) = &o.hw {
        let v = o.vcodec.as_deref().unwrap_or("");
        if !["nvenc", "qsv", "amf"].contains(&hw.as_str()) || !["h264", "h265", "av1"].contains(&v) {
            return Err(tr!("Kodowanie sprzętowe {hw} niedostępne dla {v}.", "Hardware encoding {hw} is not available for {v}."));
        }
    }
    if o.vcodec.is_some() && job.clips.is_empty() {
        return Err(tr!("Oś czasu jest pusta.", "The timeline is empty."));
    }
    if job.clips.is_empty() && job.audio.is_empty() {
        return Err(tr!("Oś czasu jest pusta.", "The timeline is empty."));
    }
    if o.w < 2 || o.h < 2 || !(o.fps > 0.0) {
        return Err(tr!("Nieprawidłowy rozmiar lub liczba klatek.", "Invalid size or frame count."));
    }
    let srcs = job.clips.iter().map(|c| c.path.as_str()).chain(job.audio.iter().map(|a| a.path.as_str()));
    for p in srcs {
        if same_path(p, &o.path) {
            return Err(tr!("Nie można zapisać do pliku źródłowego.", "Cannot overwrite a source file."));
        }
    }
    for (i, c) in job.clips.iter().enumerate() {
        if !(0.25 - 1e-9..=4.0 + 1e-9).contains(&c.speed) {
            return Err(tr!("Tempo klipu musi być między 0,25× a 4×.", "Clip speed must be between 0.25× and 4×."));
        }
        if !(c.src_in >= 0.0 && c.src_out > c.src_in) {
            return Err(tr!("Klip ma nieprawidłowy zakres.", "A clip has an invalid range."));
        }
        if let Some(t) = &c.transition {
            if i > 0 && t.kind != "none" && !TRANSITIONS.contains(&t.kind.as_str()) {
                return Err(tr!("Nieznane przejście: {}", "Unknown transition: {}", t.kind));
            }
        }
        // Przejście do klipu i z klipu nie mogą na siebie nachodzić (oś czasu w interfejsie
        // ogranicza je do połowy klipu; klatka z kawałka osi zaczyna się na początku przejścia).
        let next = if i + 1 < job.clips.len() { trans_len(job, i + 1) } else { 0.0 };
        if trans_len(job, i) + next > clip_len(c) + 1e-6 {
            return Err(tr!("Przejścia nachodzą na siebie – klip jest za krótki.", "Transitions overlap – a clip is too short."));
        }
    }
    for a in &job.audio {
        if !(0.25 - 1e-9..=4.0 + 1e-9).contains(&a.speed) || !(a.src_in >= 0.0 && a.src_out > a.src_in) {
            return Err(tr!("Element dźwięku ma nieprawidłowy zakres lub tempo.", "An audio item has an invalid range or speed."));
        }
    }
    Ok(())
}

/* ------------------------------ Budowa grafu ------------------------------ */

/// Liczba bez zbędnych zer: 4 → "4", 2.7000000001 → "2.7".
fn num(v: f64) -> String {
    let s = format!("{v:.6}");
    let s = s.trim_end_matches('0').trim_end_matches('.');
    if s == "-0" { "0".into() } else { s.into() }
}

fn even(v: u32) -> u32 {
    (v & !1).max(2)
}

/// Rozkład tempa na czynniki `atempo` z zakresu [0.5, 2].
fn atempo(speed: f64) -> String {
    let mut s = String::new();
    let mut r = speed;
    while r > 2.0 + 1e-9 {
        s.push_str(",atempo=2");
        r /= 2.0;
    }
    while r < 0.5 - 1e-9 {
        s.push_str(",atempo=0.5");
        r /= 0.5;
    }
    if (r - 1.0).abs() > 1e-9 {
        s.push_str(&format!(",atempo={}", num(r)));
    }
    s
}

/// Głośność i wyciszenia elementu dźwięku o długości `len` (czas po zmianie tempa).
fn audio_shape(volume: f64, fade_in: f64, fade_out: f64, len: f64) -> String {
    let mut s = format!(",volume={}", num(volume));
    if fade_in > 0.0 {
        s.push_str(&format!(",afade=t=in:st=0:d={}", num(fade_in)));
    }
    if fade_out > 0.0 {
        s.push_str(&format!(",afade=t=out:st={}:d={}", num((len - fade_out).max(0.0)), num(fade_out)));
    }
    s
}

const AUDIO_NORM: &str = "aresample=48000,aformat=channel_layouts=stereo";
const CM: &str = "in_color_matrix=auto:out_color_matrix=bt709";

/// Format pikseli roboczy/wyjściowy dla kodeka.
fn pix_chain(vcodec: &str) -> &'static str {
    match vcodec {
        "prores" => "scale=out_color_matrix=bt709:out_range=tv,format=yuv422p10le",
        "gif" | "png" => "format=rgb24",
        "mjpeg" => "scale=out_color_matrix=bt709:out_range=pc,format=yuvj420p",
        _ => "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p",
    }
}

fn quality(worst: f64, best: f64, q: u8) -> String {
    num((worst + (best - worst) * q.min(100) as f64 / 100.0).round())
}

fn video_codec_args(o: &Output) -> Vec<String> {
    let v = o.vcodec.as_deref().unwrap_or("");
    let q = o.quality;
    let mut a: Vec<String> = Vec::new();
    let mut push = |xs: &[&str]| a.extend(xs.iter().map(|s| s.to_string()));
    let rate = o.bitrate_kbps.map(|k| {
        vec![
            "-b:v".to_string(), format!("{k}k"),
            "-maxrate".to_string(), format!("{}k", k * 3 / 2),
            "-bufsize".to_string(), format!("{}k", k * 2),
        ]
    });
    match (v, o.hw.as_deref()) {
        ("prores", _) => push(&["-c:v", "prores_ks", "-profile:v", "2"]),
        ("gif", _) => push(&["-loop", "0"]),
        ("png", _) => push(&["-c:v", "png"]),
        ("mjpeg", _) => push(&["-c:v", "mjpeg", "-q:v", "2"]),
        (v, Some(hw)) => {
            let enc = format!("{}_{hw}", if v == "h265" { "hevc" } else { v });
            push(&["-c:v", &enc]);
            if rate.is_none() {
                let qv = quality(38.0, 16.0, q);
                match hw {
                    "nvenc" => push(&["-preset", "p5", "-rc", "vbr", "-cq", &qv, "-b:v", "0"]),
                    "qsv" => push(&["-global_quality", &qv]),
                    _ => push(&["-rc", "cqp", "-qp_i", &qv, "-qp_p", &qv]),
                }
            }
        }
        ("h264", None) => {
            push(&["-c:v", "libx264", "-preset", "medium"]);
            if rate.is_none() { push(&["-crf", &quality(35.0, 14.0, q)]); }
        }
        ("h265", None) => {
            push(&["-c:v", "libx265", "-preset", "medium"]);
            if rate.is_none() { push(&["-crf", &quality(37.0, 16.0, q)]); }
        }
        ("av1", None) => {
            push(&["-c:v", "libaom-av1", "-cpu-used", "6", "-row-mt", "1"]);
            if rate.is_none() { push(&["-crf", &quality(50.0, 20.0, q), "-b:v", "0"]); }
        }
        ("vp9", None) => {
            push(&["-c:v", "libvpx-vp9", "-row-mt", "1"]);
            if rate.is_none() { push(&["-crf", &quality(50.0, 15.0, q), "-b:v", "0"]); }
        }
        _ => {}
    }
    if let Some(r) = rate {
        if !["prores", "gif", "png", "mjpeg"].contains(&v) {
            a.extend(r);
        }
    }
    if v == "h265" {
        a.extend(["-tag:v".to_string(), "hvc1".to_string()]);
    }
    if ["h264", "h265", "av1", "vp9", "prores"].contains(&v) {
        for s in ["-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709"] {
            a.push(s.into());
        }
    }
    a
}

fn audio_codec_args(o: &Output) -> Vec<String> {
    let br = format!("{}k", o.abitrate_kbps);
    let xs: Vec<&str> = match o.acodec.as_deref() {
        Some("aac") => vec!["-c:a", "aac", "-b:a", &br],
        Some("opus") => vec!["-c:a", "libopus", "-b:a", &br],
        Some("mp3") => vec!["-c:a", "libmp3lame", "-b:a", &br],
        Some("pcm") => vec!["-c:a", "pcm_s16le"],
        Some("flac") => vec!["-c:a", "flac"],
        _ => vec![],
    };
    xs.into_iter().map(String::from).collect()
}

pub fn plan(job: &RenderJob) -> Result<Plan, String> {
    use base64::Engine as _;
    validate(job)?;
    let o = &job.output;
    let video = o.vcodec.is_some();
    let vcodec = o.vcodec.as_deref().unwrap_or("");
    let with_audio = o.acodec.is_some() && o.seek.is_none();
    let (w, h) = if ["png", "jpg", "gif"].contains(&o.container.as_str()) { (o.w, o.h) } else { (even(o.w), even(o.h)) };
    let fps = if vcodec == "gif" { o.fps.min(25.0) } else { o.fps };
    let (st, film) = starts(job);
    let total = if job.clips.is_empty() {
        job.audio.iter().map(|a| a.start + audio_len(a)).fold(0.0, f64::max)
    } else {
        film
    };

    let mut args: Vec<String> = Vec::new();
    let mut files: Vec<(String, Vec<u8>)> = Vec::new();
    let mut g: Vec<String> = Vec::new();
    let mut input = 0usize;
    let mut add_input = |args: &mut Vec<String>, xs: Vec<String>| {
        args.extend(xs);
        input += 1;
        input - 1
    };

    // Klipy: obraz i dźwięk.
    let mut acc_v: Option<String> = None;
    let mut acc_a: Option<String> = None;
    for (i, c) in job.clips.iter().enumerate() {
        let idx = add_input(&mut args, vec![
            "-ss".into(), num(c.src_in), "-t".into(), num(c.src_out - c.src_in), "-i".into(), c.path.clone(),
        ]);
        let len = clip_len(c);
        if video {
            let src = format!("[{idx}:v]setpts=(PTS-STARTPTS)/{},fps={}", num(c.speed), num(fps));
            let mut post = String::from(",setsar=1");
            if let Some(cube) = &c.lut {
                let name = format!("c{i}.cube");
                post.push_str(&format!(",lut3d=file={name}:interp=trilinear"));
                files.push((name, cube.clone().into_bytes()));
            }
            post.push_str(&format!(",{},settb=AVTB[v{i}]", pix_chain(vcodec)));
            match c.fit {
                Fit::Fill => g.push(format!("{src},scale={w}:{h}:force_original_aspect_ratio=increase:{CM},crop={w}:{h}{post}")),
                Fit::Fit => g.push(format!(
                    "{src},scale={w}:{h}:force_original_aspect_ratio=decrease:force_divisible_by=2:{CM},pad={w}:{h}:(ow-iw)/2:(oh-ih)/2:black{post}"
                )),
                Fit::Blur => {
                    let (w8, h8) = (even(w / 8), even(h / 8));
                    g.push(format!("{src},split[f{i}][b{i}]"));
                    g.push(format!(
                        "[b{i}]scale={w8}:{h8}:force_original_aspect_ratio=increase:{CM},crop={w8}:{h8},boxblur=6:2,scale={w}:{h}:{CM}[bg{i}]"
                    ));
                    g.push(format!("[f{i}]scale={w}:{h}:force_original_aspect_ratio=decrease:force_divisible_by=2:{CM}[fg{i}]"));
                    g.push(format!("[bg{i}][fg{i}]overlay=(W-w)/2:(H-h)/2{post}"));
                }
            }
        }
        if with_audio {
            if c.has_audio && !c.audio_detached {
                g.push(format!(
                    "[{idx}:a]asetpts=PTS-STARTPTS{}{},{AUDIO_NORM}[a{i}]",
                    atempo(c.speed),
                    audio_shape(c.volume, c.fade_in, c.fade_out, len)
                ));
            } else {
                g.push(format!("anullsrc=r=48000:cl=stereo,atrim=duration={}[a{i}]", num(len)));
            }
        }
        // Łączenie z poprzednimi klipami.
        if i == 0 {
            acc_v = video.then(|| "v0".to_string());
            acc_a = with_audio.then(|| "a0".to_string());
            continue;
        }
        let d = trans_len(job, i);
        if let Some(prev) = acc_v.take() {
            if d > 0.0 {
                let kind = &c.transition.as_ref().unwrap().kind;
                g.push(format!("[{prev}][v{i}]xfade=transition={kind}:duration={}:offset={}[x{i}]", num(d), num(st[i])));
            } else {
                g.push(format!("[{prev}][v{i}]concat=n=2:v=1:a=0[x{i}]"));
            }
            acc_v = Some(format!("x{i}"));
        }
        if let Some(prev) = acc_a.take() {
            if d > 0.0 {
                g.push(format!("[{prev}][a{i}]acrossfade=d={}[y{i}]", num(d)));
            } else {
                g.push(format!("[{prev}][a{i}]concat=n=2:v=0:a=1[y{i}]"));
            }
            acc_a = Some(format!("y{i}"));
        }
    }

    // Początek i koniec filmu (przed tekstem i obiektami – tak jak na podglądzie).
    let edge_color = |k: &str| if k == "white" { "white" } else { "black" };
    let has_edge = |e: &Edge| e.kind != "none" && e.duration > 0.0;
    if let Some(mut v) = acc_v.take() {
        let mut chain = Vec::new();
        if has_edge(&job.intro) {
            chain.push(format!("fade=t=in:st=0:d={}:color={}", num(job.intro.duration), edge_color(&job.intro.kind)));
        }
        if has_edge(&job.outro) {
            chain.push(format!(
                "fade=t=out:st={}:d={}:color={}",
                num((total - job.outro.duration).max(0.0)),
                num(job.outro.duration),
                edge_color(&job.outro.kind)
            ));
        }
        if !chain.is_empty() {
            g.push(format!("[{v}]{}[e0]", chain.join(",")));
            v = "e0".into();
        }

        // Tekst i obiekty.
        for (k, ov) in job.overlays.iter().enumerate() {
            let name = format!("o{k}.png");
            let bytes = base64::engine::general_purpose::STANDARD
                .decode(ov.png.trim())
                .map_err(|e| tr!("Uszkodzony obrazek nakładki: {e}", "Damaged overlay image: {e}"))?;
            files.push((name.clone(), bytes));
            let idx = add_input(&mut args, vec![
                "-loop".into(), "1".into(), "-framerate".into(), num(fps), "-t".into(), num(total), "-i".into(), name,
            ]);
            let mut f = String::from("format=rgba");
            if ov.fade > 0.0 {
                f.push_str(&format!(",fade=t=in:st={}:d={}:alpha=1", num(ov.start), num(ov.fade)));
                f.push_str(&format!(",fade=t=out:st={}:d={}:alpha=1", num(ov.end - ov.fade), num(ov.fade)));
            }
            g.push(format!("[{idx}:v]{f}[o{k}]"));
            g.push(format!(
                "[{v}][o{k}]overlay=0:0:format=auto:enable='between(t,{},{})'[ov{k}]",
                num(ov.start),
                num(ov.end)
            ));
            v = format!("ov{k}");
        }

        if vcodec == "gif" {
            g.push(format!("[{v}]split[g1][g2]"));
            g.push("[g2]palettegen=stats_mode=diff[p]".into());
            g.push("[g1][p]paletteuse=dither=bayer[vout]".into());
        } else {
            g.push(format!("[{v}]{}[vout]", pix_chain(vcodec)));
        }
    }

    // Dźwięk: odłączony z A1 i dodatkowy z A2.
    if with_audio {
        if acc_a.is_none() {
            g.push(format!("anullsrc=r=48000:cl=stereo,atrim=duration={}[a0]", num(total)));
            acc_a = Some("a0".into());
        }
        let mut mix = vec![format!("[{}]", acc_a.clone().unwrap())];
        for (j, a) in job.audio.iter().enumerate() {
            let idx = add_input(&mut args, vec![
                "-ss".into(), num(a.src_in), "-t".into(), num(a.src_out - a.src_in), "-i".into(), a.path.clone(),
            ]);
            let ms = (a.start * 1000.0).round().max(0.0) as u64;
            g.push(format!(
                "[{idx}:a]asetpts=PTS-STARTPTS{}{},{AUDIO_NORM},adelay={ms}:all=1[x{j}]",
                atempo(a.speed),
                audio_shape(a.volume, a.fade_in, a.fade_out, audio_len(a))
            ));
            mix.push(format!("[x{j}]"));
        }
        let mut chain = Vec::new();
        if mix.len() > 1 {
            chain.push(format!("amix=inputs={}:normalize=0:duration=first", mix.len()));
        }
        if has_edge(&job.intro) {
            chain.push(format!("afade=t=in:st=0:d={}", num(job.intro.duration)));
        }
        if has_edge(&job.outro) {
            chain.push(format!("afade=t=out:st={}:d={}", num((total - job.outro.duration).max(0.0)), num(job.outro.duration)));
        }
        if chain.is_empty() {
            chain.push("anull".into());
        }
        g.push(format!("{}{}[aout]", mix.join(""), chain.join(",")));
    }

    args.push("-filter_complex".into());
    args.push(g.join(";"));
    if video {
        args.extend(["-map".into(), "[vout]".into()]);
    } else {
        args.push("-vn".into());
    }
    if with_audio {
        args.extend(["-map".into(), "[aout]".into()]);
    } else {
        args.push("-an".into());
    }
    if let Some(t) = o.seek {
        args.extend(["-ss".into(), num(t), "-frames:v".into(), "1".into()]);
    }
    if video {
        args.extend(video_codec_args(o));
    }
    if with_audio {
        args.extend(audio_codec_args(o));
    }
    if ["mp4", "mov", "m4a"].contains(&o.container.as_str()) {
        args.extend(["-movflags".into(), "+faststart".into()]);
    }
    args.push(o.path.clone());

    Ok(Plan { args, files, duration: total })
}

/* ------------------------------ Wykonanie ------------------------------ */

use std::path::{Path, PathBuf};

/// `dir\stem.ext`, a gdy zajęte – `stem (2).ext`, `stem (3).ext`…
pub fn unique_path_in(dir: &Path, stem: &str, ext: &str) -> PathBuf {
    let first = dir.join(format!("{stem}.{ext}"));
    if !first.exists() {
        return first;
    }
    (2..)
        .map(|n| dir.join(format!("{stem} ({n}).{ext}")))
        .find(|p| !p.exists())
        .expect("nieskończony zakres")
}

/// Plik tymczasowy obok docelowego z tym samym rozszerzeniem (muxer wybiera format po nim).
fn part_path(out: &Path) -> PathBuf {
    let stem = out.file_stem().and_then(|s| s.to_str()).unwrap_or("wynik");
    let ext = out.extension().and_then(|s| s.to_str()).unwrap_or("tmp");
    out.with_file_name(format!("{stem}.part.{ext}"))
}

/// Wykonuje zadanie: zapisuje pliki pomocnicze w `tmp_root/id`, renderuje do pliku `.part`,
/// a po sukcesie przenosi go na miejsce. Błąd lub anulowanie nie zostawia śmieci.
pub fn execute(job: &RenderJob, id: &str, tmp_root: &Path, on_progress: impl FnMut(f64)) -> Result<(), String> {
    let plan = plan(job)?;
    let dir = tmp_root.join(id.replace([':', '/', '\\'], "_"));
    let io = |e: std::io::Error| tr!("Błąd zapisu plików tymczasowych: {e}", "Error writing temporary files: {e}");
    std::fs::create_dir_all(&dir).map_err(io)?;
    let result = (|| {
        for (name, bytes) in &plan.files {
            std::fs::write(dir.join(name), bytes).map_err(io)?;
        }
        let out = PathBuf::from(&job.output.path);
        if let Some(parent) = out.parent() {
            std::fs::create_dir_all(parent).map_err(|e| tr!("Nie można utworzyć folderu docelowego: {e}", "Cannot create the destination folder: {e}"))?;
        }
        let part = part_path(&out);
        let mut args: Vec<std::ffi::OsString> = plan.args.iter().map(Into::into).collect();
        *args.last_mut().expect("ścieżka wyjścia") = part.as_os_str().into();
        let total = if job.output.seek.is_some() { 0.0 } else { plan.duration };
        let r = crate::ffmpeg::run(id, &args, Some(&dir), total, on_progress);
        match r {
            Ok(()) => std::fs::rename(&part, &out).map_err(|e| tr!("Nie można zapisać pliku: {e}", "Cannot save the file: {e}")),
            Err(e) => {
                let _ = std::fs::remove_file(&part);
                Err(e)
            }
        }
    })();
    let _ = std::fs::remove_dir_all(&dir);
    result
}

/* ------------------------------ Komendy ------------------------------ */

use std::sync::OnceLock;
use tauri::{ipc::Channel, AppHandle, Manager};

fn tmp_root(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().app_local_data_dir().map_err(|e| e.to_string())?.join("export-tmp"))
}

#[tauri::command(async)]
pub fn video_export(app: AppHandle, job: RenderJob, id: String, on_progress: Channel<f64>) -> Result<(), String> {
    execute(&job, &id, &tmp_root(&app)?, |p| {
        let _ = on_progress.send(p);
    })
}

#[tauri::command(async)]
pub fn video_frame(app: AppHandle, job: RenderJob) -> Result<(), String> {
    if job.output.seek.is_none() {
        return Err("Brak czasu klatki.".into());
    }
    let id = format!("frame-{}", std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0));
    execute(&job, &id, &tmp_root(&app)?, |_| {})
}

#[tauri::command(async)]
pub fn audio_export(app: AppHandle, job: RenderJob, id: String, on_progress: Channel<f64>) -> Result<(), String> {
    if job.output.vcodec.is_some() {
        return Err(tr!("Eksport dźwięku nie może zawierać obrazu.", "An audio export cannot contain video."));
    }
    video_export(app, job, id, on_progress)
}

/// Kodery sprzętowe, które naprawdę działają na tym komputerze (próbne kodowanie jednej klatki).
#[tauri::command(async)]
pub fn video_encoders() -> Vec<String> {
    static FOUND: OnceLock<Vec<String>> = OnceLock::new();
    FOUND
        .get_or_init(|| {
            let all = ["h264_nvenc", "hevc_nvenc", "av1_nvenc", "h264_qsv", "hevc_qsv", "av1_qsv", "h264_amf", "hevc_amf", "av1_amf"];
            all.iter()
                .filter(|enc| {
                    crate::ffmpeg::run_pipe(
                        &["-hide_banner", "-nostdin", "-loglevel", "error", "-f", "lavfi", "-i", "color=s=256x256:d=0.1",
                          "-frames:v", "1", "-c:v", enc, "-f", "null", "-"],
                        None,
                    )
                    .is_ok()
                })
                .map(|s| s.to_string())
                .collect()
        })
        .clone()
}

#[tauri::command]
pub fn unique_path(dir: String, stem: String, ext: String) -> String {
    unique_path_in(Path::new(&dir), &stem, &ext).to_string_lossy().into_owned()
}

/// Pokazuje plik w Eksploratorze.
#[tauri::command]
pub fn reveal_in_folder(path: String) -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        std::process::Command::new("explorer.exe")
            .raw_arg(format!("/select,\"{}\"", path.replace('/', "\\")))
            .spawn()
            .map(|_| ())
            .map_err(|e| e.to_string())
    }
    #[cfg(not(windows))]
    {
        let _ = path;
        Ok(())
    }
}

/* ------------------------------ Testy ------------------------------ */

#[cfg(test)]
mod tests {
    use super::*;

    fn clip(path: &str, len: f64) -> JClip {
        JClip {
            path: path.into(),
            has_audio: true,
            src_in: 0.0,
            src_out: len,
            speed: 1.0,
            volume: 1.0,
            fade_in: 0.0,
            fade_out: 0.0,
            fit: Fit::Fit,
            lut: Some(identity_cube()),
            audio_detached: false,
            transition: None,
        }
    }

    fn output() -> Output {
        Output {
            path: "C:/out/film.mp4".into(),
            container: "mp4".into(),
            vcodec: Some("h264".into()),
            hw: None,
            w: 1920,
            h: 1080,
            fps: 30.0,
            quality: 70,
            bitrate_kbps: None,
            acodec: Some("aac".into()),
            abitrate_kbps: 192,
            seek: None,
        }
    }

    fn none_edge() -> Edge {
        Edge { kind: "none".into(), duration: 0.5 }
    }

    fn job(clips: Vec<JClip>) -> RenderJob {
        RenderJob { clips, overlays: vec![], audio: vec![], intro: none_edge(), outro: none_edge(), output: output() }
    }

    fn trans(kind: &str, d: f64) -> Option<Transition> {
        Some(Transition { kind: kind.into(), duration: d })
    }

    fn ok(j: &RenderJob) -> Plan {
        plan(j).unwrap_or_else(|e| panic!("plan: {e}"))
    }

    fn line(p: &Plan) -> String {
        p.args.join(" ")
    }

    fn graph(p: &Plan) -> String {
        let i = p.args.iter().position(|a| a == "-filter_complex").expect("brak -filter_complex");
        p.args[i + 1].clone()
    }

    #[test]
    fn single_clip_basic() {
        let mut c = clip("a.mp4", 5.0);
        c.src_in = 1.0;
        let p = ok(&job(vec![c]));
        let l = line(&p);
        assert!(l.contains("-ss 1 -t 4 -i a.mp4"), "{l}");
        let g = graph(&p);
        assert!(g.contains("setpts=(PTS-STARTPTS)/1"), "{g}");
        assert!(g.contains("lut3d=file=c0.cube:interp=trilinear"), "{g}");
        assert!(p.files.iter().any(|(n, _)| n == "c0.cube"));
        assert!((p.duration - 4.0).abs() < 1e-9);
    }

    #[test]
    fn no_lut_when_identity() {
        let mut c = clip("a.mp4", 2.0);
        c.lut = None;
        let p = ok(&job(vec![c]));
        assert!(!graph(&p).contains("lut3d"));
        assert!(p.files.is_empty());
    }

    #[test]
    fn speed_two_halves_duration() {
        let mut c = clip("a.mp4", 10.0);
        c.speed = 2.0;
        let p = ok(&job(vec![c]));
        assert!((p.duration - 5.0).abs() < 1e-9);
        assert!(graph(&p).contains("atempo=2"));
    }

    #[test]
    fn speed_quarter_chains_atempo() {
        let mut c = clip("a.mp4", 2.0);
        c.speed = 0.25;
        let g = graph(&ok(&job(vec![c])));
        assert!(g.contains("atempo=0.5,atempo=0.5"), "{g}");
    }

    #[test]
    fn transition_offsets() {
        let mut b = clip("b.mp4", 4.0);
        b.transition = trans("fade", 1.0);
        let mut c = clip("c.mp4", 4.0);
        c.transition = trans("wipeleft", 0.5);
        let j = job(vec![clip("a.mp4", 4.0), b, c]);
        let (st, total) = starts(&j);
        assert_eq!(st, vec![0.0, 3.0, 6.5]);
        assert!((total - 10.5).abs() < 1e-9);
        let p = ok(&j);
        let g = graph(&p);
        assert!(g.contains("xfade=transition=fade:duration=1:offset=3"), "{g}");
        assert!(g.contains("xfade=transition=wipeleft:duration=0.5:offset=6.5"), "{g}");
        assert!(g.contains("acrossfade=d=1"), "{g}");
        assert!(g.contains("acrossfade=d=0.5"), "{g}");
        assert!((p.duration - 10.5).abs() < 1e-9);
    }

    #[test]
    fn cut_uses_concat() {
        let g = graph(&ok(&job(vec![clip("a.mp4", 2.0), clip("b.mp4", 2.0)])));
        assert!(g.contains("concat=n=2:v=1:a=0"), "{g}");
        assert!(g.contains("concat=n=2:v=0:a=1"), "{g}");
    }

    #[test]
    fn clip_without_audio_uses_silence() {
        let mut c = clip("a.mp4", 4.0);
        c.has_audio = false;
        let g = graph(&ok(&job(vec![c])));
        assert!(g.contains("anullsrc=r=48000:cl=stereo,atrim=duration=4"), "{g}");
        assert!(!g.contains("[0:a]"), "{g}");
    }

    #[test]
    fn detached_audio_is_silenced_in_clip_and_mixed() {
        let mut c = clip("a.mp4", 4.0);
        c.audio_detached = true;
        let mut j = job(vec![c]);
        j.audio.push(JAudio { path: "a.mp4".into(), src_in: 0.0, src_out: 4.0, start: 2.0, speed: 1.0, volume: 0.5, fade_in: 0.0, fade_out: 0.0 });
        let p = ok(&j);
        let g = graph(&p);
        assert!(g.contains("anullsrc=r=48000:cl=stereo,atrim=duration=4"), "{g}");
        assert!(g.contains("adelay=2000:all=1"), "{g}");
        assert!(g.contains("amix=inputs=2:normalize=0:duration=first"), "{g}");
        assert!(line(&p).contains("-ss 0 -t 4 -i a.mp4"));
    }

    #[test]
    fn overlay_enable_window() {
        let mut j = job(vec![clip("a.mp4", 4.0)]);
        j.overlays.push(JOverlay { png: "iVBORw0KGgo=".into(), start: 1.0, end: 3.0, fade: 0.3 });
        let p = ok(&j);
        let g = graph(&p);
        assert!(g.contains("enable='between(t,1,3)'"), "{g}");
        assert!(g.contains("fade=t=in:st=1:d=0.3:alpha=1"), "{g}");
        assert!(g.contains("fade=t=out:st=2.7:d=0.3:alpha=1"), "{g}");
        let l = line(&p);
        assert!(l.contains("-loop 1 -framerate 30 -t 4 -i o0.png"), "{l}");
        let png = p.files.iter().find(|(n, _)| n == "o0.png").expect("o0.png");
        assert_eq!(&png.1[..4], &[0x89, b'P', b'N', b'G']);
    }

    #[test]
    fn fit_modes() {
        let mut j = job(vec![clip("a.mp4", 2.0)]);
        j.clips[0].fit = Fit::Fill;
        assert!(graph(&ok(&j)).contains("crop=1920:1080"));
        j.clips[0].fit = Fit::Fit;
        assert!(graph(&ok(&j)).contains("pad=1920:1080"));
        j.clips[0].fit = Fit::Blur;
        assert!(graph(&ok(&j)).contains("boxblur=6:2"));
    }

    #[test]
    fn bt709_everywhere() {
        let mut j = job(vec![clip("a.mp4", 2.0), clip("b.mp4", 2.0)]);
        j.clips[1].fit = Fit::Blur;
        let p = ok(&j);
        let g = graph(&p);
        for part in g.split(|c| c == ',' || c == ';').filter(|s| s.contains("scale=")) {
            assert!(part.contains("out_color_matrix=bt709"), "{part}");
        }
        assert!(line(&p).contains("-colorspace bt709 -color_primaries bt709 -color_trc bt709"));
    }

    #[test]
    fn odd_output_size_is_rounded_even() {
        let mut j = job(vec![clip("a.mp4", 2.0)]);
        j.output.w = 1081;
        j.output.h = 1351;
        let g = graph(&ok(&j));
        assert!(g.contains("pad=1080:1350"), "{g}");
        assert!(!g.contains("1081") && !g.contains("1351"), "{g}");
    }

    #[test]
    fn intro_outro() {
        let mut j = job(vec![clip("a.mp4", 8.0)]);
        j.intro = Edge { kind: "black".into(), duration: 1.0 };
        j.outro = Edge { kind: "white".into(), duration: 0.5 };
        let g = graph(&ok(&j));
        assert!(g.contains("fade=t=in:st=0:d=1:color=black"), "{g}");
        assert!(g.contains("fade=t=out:st=7.5:d=0.5:color=white"), "{g}");
        assert!(g.contains("afade=t=in:st=0:d=1"), "{g}");
        assert!(g.contains("afade=t=out:st=7.5:d=0.5"), "{g}");
    }

    #[test]
    fn codec_table() {
        let mut j = job(vec![clip("a.mp4", 2.0)]);
        j.output.container = "webm".into();
        j.output.path = "C:/out/f.webm".into();
        assert!(plan(&j).is_err());

        let mut j = job(vec![clip("a.mp4", 2.0)]);
        j.output.container = "mov".into();
        j.output.vcodec = Some("prores".into());
        j.output.path = "C:/out/f.mov".into();
        assert!(line(&ok(&j)).contains("prores_ks"));

        let mut j = job(vec![clip("a.mp4", 2.0)]);
        j.output.vcodec = Some("h265".into());
        j.output.hw = Some("nvenc".into());
        j.output.quality = 100;
        let l = line(&ok(&j));
        assert!(l.contains("hevc_nvenc") && l.contains("-cq 16") && l.contains("-tag:v hvc1"), "{l}");

        let mut j = job(vec![clip("a.mp4", 2.0)]);
        j.output.bitrate_kbps = Some(8000);
        let l = line(&ok(&j));
        assert!(l.contains("-b:v 8000k -maxrate 12000k -bufsize 16000k"), "{l}");
        assert!(!l.contains("-crf"), "{l}");

        let mut j = job(vec![clip("a.mp4", 2.0)]);
        j.output.vcodec = Some("av1".into());
        assert!(line(&ok(&j)).contains("libaom-av1"));
    }

    #[test]
    fn gif_palette() {
        let mut j = job(vec![clip("a.mp4", 2.0)]);
        j.output.container = "gif".into();
        j.output.vcodec = Some("gif".into());
        j.output.acodec = None;
        j.output.path = "C:/out/f.gif".into();
        let p = ok(&j);
        let g = graph(&p);
        assert!(g.contains("palettegen") && g.contains("paletteuse"), "{g}");
        assert!(g.contains("fps=25"), "{g}");
        assert!(!line(&p).contains("-c:a"));
    }

    #[test]
    fn audio_only_export() {
        let mut j = job(vec![clip("a.mp4", 2.0), clip("b.mp4", 2.0)]);
        j.clips[1].transition = trans("fade", 0.5);
        j.output.container = "mp3".into();
        j.output.vcodec = None;
        j.output.acodec = Some("mp3".into());
        j.output.path = "C:/out/f.mp3".into();
        let p = ok(&j);
        let g = graph(&p);
        assert!(!g.contains("xfade") && !g.contains("lut3d"), "{g}");
        assert!(g.contains("acrossfade=d=0.5"), "{g}");
        let l = line(&p);
        assert!(l.contains("-vn") && l.contains("libmp3lame"), "{l}");
        assert!(p.files.is_empty());
    }

    #[test]
    fn audio_only_without_clips() {
        let mut j = job(vec![]);
        j.audio.push(JAudio { path: "m.mp3".into(), src_in: 0.0, src_out: 3.0, start: 1.0, speed: 1.0, volume: 1.0, fade_in: 0.0, fade_out: 0.0 });
        j.output.container = "wav".into();
        j.output.vcodec = None;
        j.output.acodec = Some("pcm".into());
        j.output.path = "C:/out/f.wav".into();
        let p = ok(&j);
        assert!(graph(&p).contains("anullsrc=r=48000:cl=stereo,atrim=duration=4"));
        assert!((p.duration - 4.0).abs() < 1e-9);
        assert!(line(&p).contains("pcm_s16le"));
    }

    #[test]
    fn frame_seek() {
        let mut j = job(vec![clip("a.mp4", 4.0)]);
        j.output.container = "png".into();
        j.output.vcodec = Some("png".into());
        j.output.acodec = None;
        j.output.seek = Some(2.5);
        j.output.path = "C:/out/k.png".into();
        let l = line(&ok(&j));
        assert!(l.contains("-ss 2.5 -frames:v 1"), "{l}");
        assert!(l.contains("-an"), "{l}");
    }

    #[test]
    fn rejects_writing_over_source() {
        let mut j = job(vec![clip("C:\\Wideo\\a.mp4", 2.0)]);
        j.output.path = "c:/wideo/A.MP4".into();
        assert_eq!(plan(&j).err().as_deref(), Some("Nie można zapisać do pliku źródłowego."));
    }

    #[test]
    fn rejects_too_long_transition() {
        let mut b = clip("b.mp4", 1.0);
        b.transition = trans("fade", 1.2);
        assert!(validate(&job(vec![clip("a.mp4", 2.0), b.clone()])).is_err());
        // Klip w całości pod przejściem – dozwolony (klatka z kawałka osi).
        b.transition = trans("fade", 1.0);
        assert!(validate(&job(vec![clip("a.mp4", 1.0), b])).is_ok());
        // Przejście do i z klipu nachodzą na siebie.
        let (mut m, mut c) = (clip("m.mp4", 1.0), clip("c.mp4", 2.0));
        m.transition = trans("fade", 0.6);
        c.transition = trans("fade", 0.6);
        assert!(validate(&job(vec![clip("a.mp4", 2.0), m, c])).is_err());
    }

    #[test]
    fn rejects_empty_timeline_for_video() {
        assert!(validate(&job(vec![])).is_err());
    }

    /* ---------- Wykonanie (Task 5) ---------- */

    fn tmp(name: &str) -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("cutcut-render-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn unique_path_appends_number() {
        let d = tmp("unique");
        std::fs::write(d.join("a.png"), b"x").unwrap();
        std::fs::write(d.join("a (2).png"), b"x").unwrap();
        let p = unique_path_in(&d, "a", "png");
        assert_eq!(p, d.join("a (3).png"));
        assert_eq!(unique_path_in(&d, "b", "png"), d.join("b.png"));
    }

    fn ff(args: &[&str]) {
        crate::ffmpeg::run_pipe(&[&["-hide_banner", "-loglevel", "error", "-y"], args].concat(), None).unwrap();
    }

    /// Klip testowy: obraz 320x180 (+ opcjonalnie dźwięk), `secs` sekund.
    fn make_src(dir: &std::path::Path, name: &str, secs: u32, sound: bool) -> String {
        let p = dir.join(name);
        let s = p.to_str().unwrap().to_string();
        let v = format!("testsrc2=s=320x180:r=30:d={secs}");
        let a = format!("sine=d={secs}");
        if sound {
            ff(&["-f", "lavfi", "-i", &v, "-f", "lavfi", "-i", &a, "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", "-shortest", &s]);
        } else {
            ff(&["-f", "lavfi", "-i", &v, "-c:v", "libx264", "-preset", "ultrafast", &s]);
        }
        s
    }

    const PNG_1X1: &str = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

    #[test]
    #[ignore = "wymaga CUTCUT_FFMPEG"]
    fn export_mixed_audio_and_silent() {
        let d = tmp("mixed");
        let mut a = clip(&make_src(&d, "a.mp4", 2, true), 2.0);
        a.lut = None;
        let mut b = clip(&make_src(&d, "b.mp4", 2, false), 2.0);
        b.has_audio = false;
        b.transition = trans("fade", 0.5);
        let mut j = job(vec![a, b]);
        j.overlays.push(JOverlay { png: PNG_1X1.into(), start: 0.5, end: 1.5, fade: 0.0 });
        j.output.w = 640;
        j.output.h = 360;
        j.output.path = d.join("out.mp4").to_str().unwrap().into();
        let mut last = 0.0;
        execute(&j, "t-mixed", &d.join("tmp"), |p| last = p).unwrap();
        let m = crate::media::probe_file(std::path::Path::new(&j.output.path)).unwrap();
        assert!((m.duration - 3.5).abs() < 0.1, "{}", m.duration);
        let v = m.video.unwrap();
        assert_eq!((v.w, v.h), (640, 360));
        assert!(m.audio.is_some());
        assert!(last > 0.9, "{last}");
        assert!(!d.join("tmp").join("t-mixed").exists(), "katalog zadania nie został usunięty");
    }

    #[test]
    #[ignore = "wymaga CUTCUT_FFMPEG"]
    fn export_unicode_paths() {
        let d = tmp("uni").join("ółć ę");
        std::fs::create_dir_all(&d).unwrap();
        let mut j = job(vec![clip(&make_src(&d, "źródło ł.mp4", 1, true), 1.0)]);
        j.output.w = 320;
        j.output.h = 180;
        j.output.path = d.join("wynik ż.mp4").to_str().unwrap().into();
        execute(&j, "t-uni", &d.join("tmp"), |_| {}).unwrap();
        assert!(std::path::Path::new(&j.output.path).is_file());
    }

    #[test]
    #[ignore = "wymaga CUTCUT_FFMPEG"]
    fn export_cancel_removes_partial() {
        let d = tmp("cancel");
        let src = make_src(&d, "a.mp4", 1, true);
        let mut c = clip(&src, 1.0);
        c.speed = 0.25;
        let mut j = job(vec![c.clone(), c.clone(), c.clone(), c]);
        j.output.vcodec = Some("h265".into());
        j.output.quality = 100;
        j.output.path = d.join("out.mp4").to_str().unwrap().into();
        let jj = j.clone();
        let dd = d.clone();
        let h = std::thread::spawn(move || execute(&jj, "t-cancel-exp", &dd.join("tmp"), |_| {}));
        std::thread::sleep(std::time::Duration::from_millis(700));
        assert!(crate::ffmpeg::cancel("t-cancel-exp"));
        assert_eq!(h.join().unwrap(), Err("Anulowano".to_string()));
        let left: Vec<_> = std::fs::read_dir(&d).unwrap().filter_map(|e| e.ok()).map(|e| e.file_name()).collect();
        assert!(!left.iter().any(|n| n.to_string_lossy().starts_with("out")), "{left:?}");
    }

    #[test]
    #[ignore = "wymaga CUTCUT_FFMPEG"]
    fn frame_png_has_canvas_size() {
        let d = tmp("frame");
        let mut j = job(vec![clip(&make_src(&d, "a.mp4", 2, false), 2.0)]);
        j.clips[0].has_audio = false;
        j.clips[0].lut = Some(identity_cube());
        j.output = Output { container: "png".into(), vcodec: Some("png".into()), acodec: None, w: 320, h: 180, seek: Some(1.0), path: d.join("k.png").to_str().unwrap().into(), ..output() };
        execute(&j, "t-frame", &d.join("tmp"), |_| {}).unwrap();
        let img = image::open(d.join("k.png")).unwrap();
        assert_eq!((img.width(), img.height()), (320, 180));
    }

    /// Klatka z wyciętego kawałka osi (jak `sliceJob` w export.js) = ta sama klatka z całego filmu.
    /// Kawałek zaczyna się od początku przejścia, więc pierwszy klip trwa dokładnie tyle co przejście.
    #[test]
    #[ignore = "wymaga CUTCUT_FFMPEG"]
    fn frame_slice_in_transition_matches_full() {
        let d = tmp("slice");
        let (a_src, b_src) = (make_src(&d, "a.mp4", 2, false), make_src(&d, "b.mp4", 2, false));
        let frame = |clips: Vec<JClip>, seek: f64, name: &str| {
            let mut j = job(clips);
            j.output = Output { container: "png".into(), vcodec: Some("png".into()), acodec: None, w: 320, h: 180, seek: Some(seek), path: d.join(name).to_str().unwrap().into(), ..output() };
            execute(&j, &format!("t-{name}"), &d.join("tmp"), |_| {}).unwrap();
            image::open(d.join(name)).unwrap().to_rgb8()
        };
        let mk = |src: &str, a: f64, b: f64, t: Option<Transition>| {
            let mut c = clip(src, b);
            c.src_in = a;
            c.has_audio = false;
            c.lut = None;
            c.transition = t;
            c
        };
        // B przesunięte (od 0,5 s źródła), żeby obraz A i B w tej samej chwili był inny.
        let full = frame(vec![mk(&a_src, 0.0, 2.0, None), mk(&b_src, 0.5, 2.0, trans("fade", 1.0))], 1.5, "full.png");
        let part = frame(vec![mk(&a_src, 1.0, 2.0, None), mk(&b_src, 0.5, 1.5, trans("fade", 1.0))], 0.5, "part.png");
        let diff = full.pixels().zip(part.pixels())
            .map(|(x, y)| (0..3).map(|k| (x[k] as i32 - y[k] as i32).abs()).max().unwrap())
            .max().unwrap();
        assert!(diff <= 6, "różnica {diff}");
    }

    /// Zgodność podglądu z eksportem – uruchamiane przez tests/web/parity.ps1, który zapisuje
    /// klatki podglądu (PNG z kompozytora WebGL) i opisy tych samych klatek (`sliceJob`).
    /// CUTCUT_PARITY – plik JSON strony, CUTCUT_PARITY_BASE – katalog dla ścieżek względnych.
    #[test]
    #[ignore = "uruchamia tests/web/parity.ps1"]
    fn parity_frames() {
        use base64::Engine as _;
        #[derive(Deserialize)]
        struct Frame { t: f64, limit: f64, preview: String, job: RenderJob }
        #[derive(Deserialize)]
        struct Page { frames: Vec<Frame>, error: Option<String> }

        let Ok(json) = std::env::var("CUTCUT_PARITY") else { return };
        let json = PathBuf::from(json);
        let dir = json.parent().unwrap().to_path_buf();
        let base = PathBuf::from(std::env::var("CUTCUT_PARITY_BASE").expect("CUTCUT_PARITY_BASE"));
        let page: Page = serde_json::from_slice(&std::fs::read(&json).unwrap()).unwrap();
        if let Some(e) = page.error {
            panic!("błąd strony: {e}");
        }
        assert!(!page.frames.is_empty(), "brak klatek");
        let mut bad = Vec::new();
        for (k, f) in page.frames.into_iter().enumerate() {
            let mut job = f.job;
            for c in &mut job.clips {
                if !Path::new(&c.path).is_absolute() {
                    c.path = base.join(&c.path).to_string_lossy().into_owned();
                }
            }
            let exp = dir.join(format!("export-{k}.png"));
            job.output.path = exp.to_string_lossy().into_owned();
            execute(&job, &format!("t-parity-{k}"), &dir.join("tmp"), |_| {}).unwrap();
            let prev = base64::engine::general_purpose::STANDARD.decode(&f.preview).unwrap();
            std::fs::write(dir.join(format!("preview-{k}.png")), &prev).unwrap();
            let a = image::open(&exp).unwrap().to_rgb8();
            let b = image::load_from_memory(&prev).unwrap().to_rgb8();
            assert_eq!(a.dimensions(), b.dimensions(), "rozmiar klatki t={}", f.t);
            let mut sum = [0f64; 3];
            let mut diff = image::RgbImage::new(a.width(), a.height());
            for ((x, y), d) in a.pixels().zip(b.pixels()).zip(diff.pixels_mut()) {
                for c in 0..3 {
                    let v = (x[c] as f64 - y[c] as f64).abs();
                    sum[c] += v;
                    d[c] = (v * 8.0).min(255.0) as u8;
                }
            }
            diff.save(dir.join(format!("diff-{k}.png"))).unwrap();
            let n = (a.width() * a.height()) as f64;
            let px = sum.map(|s| s / n);
            // Bez pikseli na ostrych krawędziach (skok > 32 do sąsiada w którymkolwiek obrazie):
            // dekoder przeglądarki i swscale inaczej interpolują chrominancję 4:2:0 na granicach
            // kolorów. Błędy podglądu (kolory, położenie przejścia, obiekty) obejmują płaskie obszary.
            let (w, h) = a.dimensions();
            let edge = |img: &image::RgbImage, x: u32, y: u32| {
                let p = img.get_pixel(x, y);
                (x.saturating_sub(1)..=(x + 1).min(w - 1)).any(|nx| {
                    (y.saturating_sub(1)..=(y + 1).min(h - 1)).any(|ny| {
                        let q = img.get_pixel(nx, ny);
                        (0..3).any(|c| (p[c] as i32 - q[c] as i32).abs() > 32)
                    })
                })
            };
            let (mut fsum, mut flat) = ([0f64; 3], 0usize);
            for y in 0..h {
                for x in 0..w {
                    if edge(&a, x, y) || edge(&b, x, y) {
                        continue;
                    }
                    flat += 1;
                    let (p, q) = (a.get_pixel(x, y), b.get_pixel(x, y));
                    for c in 0..3 {
                        fsum[c] += (p[c] as f64 - q[c] as f64).abs();
                    }
                }
            }
            assert!(flat as f64 > n * 0.5, "za mało płaskich pikseli t={}", f.t);
            let mean = fsum.map(|s| s / flat as f64);
            println!(
                "t={:.2}: średnia różnica R {:.2}  G {:.2}  B {:.2}  (limit {}; {:.0} % pikseli poza krawędziami; wszystkie: {:.2} {:.2} {:.2})",
                f.t, mean[0], mean[1], mean[2], f.limit, 100.0 * flat as f64 / n, px[0], px[1], px[2]
            );
            if mean.iter().any(|&m| m >= f.limit) {
                bad.push(format!("t={} {:?}", f.t, mean));
            }
        }
        assert!(bad.is_empty(), "podgląd różni się od eksportu: {bad:?} (pliki w {})", dir.display());
    }

    fn identity_cube() -> String {
        let mut s = String::from("LUT_3D_SIZE 2\n");
        for b in 0..2 { for g in 0..2 { for r in 0..2 { s.push_str(&format!("{r} {g} {b}\n")); } } }
        s
    }

    #[test]
    #[ignore = "wymaga CUTCUT_FFMPEG"]
    fn presets_codecs_smoke() {
        let d = tmp("codecs");
        let src = make_src(&d, "a.mp4", 1, true);
        let cases: &[(&str, &str, Option<&str>)] = &[
            ("mp4", "h264", Some("aac")), ("mp4", "h265", Some("mp3")), ("mp4", "av1", Some("opus")),
            ("mov", "prores", Some("pcm")), ("mkv", "vp9", Some("flac")), ("webm", "vp9", Some("opus")),
            ("webm", "av1", Some("opus")), ("gif", "gif", None), ("jpg", "mjpeg", None),
        ];
        for (k, (cont, v, a)) in cases.iter().enumerate() {
            let mut c = clip(&src, 0.5);
            c.lut = Some(identity_cube());
            let mut j = job(vec![c]);
            j.output = Output {
                container: cont.to_string(), vcodec: Some(v.to_string()), acodec: a.map(String::from),
                w: 320, h: 180, seek: if *cont == "jpg" { Some(0.2) } else { None },
                path: d.join(format!("o{k}.{cont}")).to_str().unwrap().into(), ..output()
            };
            execute(&j, &format!("t-codec-{k}"), &d.join("tmp"), |_| {}).unwrap_or_else(|e| panic!("{cont}/{v}: {e}"));
            assert!(std::fs::metadata(&j.output.path).unwrap().len() > 0, "{cont}/{v}");
        }
        // Tylko dźwięk.
        for (k, (cont, a)) in [("wav", "pcm"), ("mp3", "mp3"), ("m4a", "aac"), ("flac", "flac"), ("opus", "opus")].iter().enumerate() {
            let mut j = job(vec![clip(&src, 0.5)]);
            j.output = Output { container: cont.to_string(), vcodec: None, acodec: Some(a.to_string()), path: d.join(format!("a{k}.{cont}")).to_str().unwrap().into(), ..output() };
            execute(&j, &format!("t-aud-{k}"), &d.join("tmp"), |_| {}).unwrap_or_else(|e| panic!("{cont}: {e}"));
        }
    }
}
