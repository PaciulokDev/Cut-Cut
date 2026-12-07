//! Usuwanie tła – modele AI uruchamiane przez ONNX Runtime.
//!
//! Każdy model pobiera się raz, przy pierwszym użyciu, do katalogu danych aplikacji.
//! Obliczenia idą na karcie graficznej przez DirectML (każda karta z DirectX 12);
//! gdy to się nie uda, automatycznie na procesorze. Maskę z sieci dopracowuje `matte`.

use image::{imageops, imageops::FilterType, RgbImage};
use ort::{
    environment::Environment,
    ep,
    session::{builder::GraphOptimizationLevel, Session},
    value::Tensor,
};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{BufWriter, Read, Write},
    path::{Path, PathBuf},
    sync::{Mutex, Once, OnceLock},
    time::{Duration, Instant},
};
use tauri::{
    ipc::{Channel, InvokeBody, Request, Response},
    AppHandle, Manager,
};

/* ------------------------------ Modele ------------------------------ */

#[derive(Clone, Copy, PartialEq, Debug)]
enum InputSize {
    /// Stały kwadrat.
    Square(u32),
    /// Krótszy bok = n, oba boki podzielne przez `div`.
    ShortEdge(u32, u32),
}

#[derive(Clone, Copy, PartialEq, Debug)]
enum Output {
    /// Surowa mapa – normalizacja min–max.
    MinMax,
    /// Logity – sigmoida, potem min–max.
    SigmoidMinMax,
    /// Gotowa alfa 0..1.
    Alpha,
}

#[derive(Clone, Copy, PartialEq, Debug)]
enum Device {
    /// Karta graficzna (DirectML), awaryjnie procesor.
    Auto,
    /// Tylko procesor – dla modeli, którym DirectML nie przyspiesza, a zajmuje ogrom VRAM.
    Cpu,
}

#[derive(Debug)]
pub struct Spec {
    pub id: &'static str,
    file: &'static str,
    url: &'static str,
    sha256: &'static str,
    size: u64,
    input: InputSize,
    mean: [f32; 3],
    std: [f32; 3],
    /// Dzielenie przez maksimum obrazu zamiast przez 255 (tak trenowano modele z rembg).
    by_max: bool,
    output: Output,
    device: Device,
    /// Po ilu sekundach bezczynności zwolnić model z pamięci (0 = od razu po użyciu).
    keep_secs: u64,
}

const IMAGENET_MEAN: [f32; 3] = [0.485, 0.456, 0.406];
const IMAGENET_STD: [f32; 3] = [0.229, 0.224, 0.225];

pub const MODELS: &[Spec] = &[
    // ISNet (DIS) – ostre krawędzie, świetny do obiektów, produktów i logo. Apache-2.0.
    Spec {
        id: "objects",
        file: "isnet-general-use.onnx",
        url: "https://github.com/danielgatis/rembg/releases/download/v0.0.0/isnet-general-use.onnx",
        sha256: "60920e99c45464f2ba57bee2ad08c919a52bbf852739e96947fbb4358c0d964a",
        size: 178_648_008,
        input: InputSize::Square(1024),
        mean: [0.5, 0.5, 0.5],
        std: [1.0, 1.0, 1.0],
        by_max: true,
        output: Output::MinMax,
        device: Device::Auto,
        keep_secs: 120,
    },
    // MODNet – matting portretowy: ludzie, włosy. Apache-2.0.
    Spec {
        id: "people",
        file: "modnet.onnx",
        url: "https://huggingface.co/Xenova/modnet/resolve/main/onnx/model.onnx",
        sha256: "07c308cf0fc7e6e8b2065a12ed7fc07e1de8febb7dc7839d7b7f15dd66584df9",
        size: 25_888_640,
        input: InputSize::ShortEdge(512, 32),
        mean: [0.5, 0.5, 0.5],
        std: [0.5, 0.5, 0.5],
        by_max: false,
        output: Output::Alpha,
        device: Device::Auto,
        keep_secs: 120,
    },
    // BiRefNet (wersja lite) – najdokładniejszy przy złożonych scenach. MIT.
    // Na DirectML potrafi zająć kilkanaście GB VRAM bez zysku na czasie, więc liczy procesor
    // i zwalnia pamięć zaraz po użyciu. Szczyt zużycia RAM w trakcie obliczeń: ok. 5 GB.
    Spec {
        id: "precise",
        file: "birefnet-general-lite.onnx",
        url: "https://github.com/danielgatis/rembg/releases/download/v0.0.0/BiRefNet-general-bb_swin_v1_tiny-epoch_232.onnx",
        sha256: "5600024376f572a557870a5eb0afb1e5961636bef4e1e22132025467d0f03333",
        size: 224_005_088,
        input: InputSize::Square(1024),
        mean: IMAGENET_MEAN,
        std: IMAGENET_STD,
        by_max: true,
        output: Output::SigmoidMinMax,
        device: Device::Cpu,
        keep_secs: 0,
    },
];

fn spec(id: &str) -> Result<&'static Spec, String> {
    MODELS.iter().find(|m| m.id == id).ok_or_else(|| format!("Nieznany model: {id}"))
}

fn model_path(app: &AppHandle, spec: &Spec) -> Result<PathBuf, String> {
    let dir = app.path().app_local_data_dir().map_err(|e| e.to_string())?;
    Ok(dir.join("models").join(spec.file))
}

/* ------------------------------ Pobieranie ------------------------------ */

#[derive(Clone, Serialize)]
pub struct Progress {
    done: u64,
    total: u64,
}

#[derive(Serialize)]
pub struct ModelInfo {
    id: &'static str,
    size: u64,
    ready: bool,
}

#[tauri::command]
pub fn bg_models(app: AppHandle) -> Vec<ModelInfo> {
    MODELS
        .iter()
        .map(|m| ModelInfo {
            id: m.id,
            size: m.size,
            ready: model_path(&app, m).map(|p| p.is_file()).unwrap_or(false),
        })
        .collect()
}

#[tauri::command(async)]
pub fn download_bg_model(app: AppHandle, model: String, on_progress: Channel<Progress>) -> Result<(), String> {
    let spec = spec(&model)?;
    let path = model_path(&app, spec)?;
    if path.is_file() {
        return Ok(());
    }
    download(spec, &path, |done, total| {
        let _ = on_progress.send(Progress { done, total });
    })
}

/// Pobiera model do pliku tymczasowego, sprawdza sumę SHA-256 i dopiero wtedy
/// przenosi go na miejsce – przerwane pobieranie nigdy nie zostawi uszkodzonego modelu.
fn download(spec: &Spec, dest: &Path, mut progress: impl FnMut(u64, u64)) -> Result<(), String> {
    let net = |e: &dyn std::fmt::Display| {
        tr!("Nie udało się pobrać modelu – sprawdź połączenie z internetem. ({e})", "Could not download the model – check your internet connection. ({e})")
    };
    let io = |e: std::io::Error| tr!("Błąd zapisu modelu: {e}", "Error saving the model: {e}");

    fs::create_dir_all(dest.parent().ok_or("Zła ścieżka modelu")?).map_err(io)?;
    let part = dest.with_extension("part");

    let resp = ureq::get(spec.url).call().map_err(|e| net(&e))?;
    let total = resp
        .headers()
        .get("content-length")
        .and_then(|v| v.to_str().ok()?.parse().ok())
        .unwrap_or(spec.size);
    let mut reader = resp.into_body().into_reader();
    let mut file = BufWriter::new(fs::File::create(&part).map_err(io)?);
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 256 * 1024];
    let (mut done, mut reported) = (0u64, 0u64);
    progress(0, total);

    let result = (|| {
        loop {
            let n = reader.read(&mut buf).map_err(|e| net(&e))?;
            if n == 0 {
                break;
            }
            hasher.update(&buf[..n]);
            file.write_all(&buf[..n]).map_err(io)?;
            done += n as u64;
            if done - reported >= 1 << 20 {
                reported = done;
                progress(done, total);
            }
        }
        file.flush().map_err(io)?;
        drop(file);
        let digest: String = hasher.finalize().iter().map(|b| format!("{b:02x}")).collect();
        if digest != spec.sha256 {
            return Err(tr!("Pobrany model jest uszkodzony. Spróbuj ponownie.", "The downloaded model is damaged. Please try again."));
        }
        fs::rename(&part, dest).map_err(io)
    })();

    if result.is_err() {
        let _ = fs::remove_file(&part);
    }
    progress(done, total);
    result
}

/* ------------------------------ Silnik ------------------------------ */

struct Engine {
    path: PathBuf,
    session: Session,
    gpu: bool,
    last_used: Instant,
    keep: Duration,
}

/// Trzymamy w pamięci najwyżej jeden model – przełączenie trybu wczytuje nowy,
/// a nieużywany model jest zwalniany po `keep_secs`.
static ENGINE: Mutex<Option<Engine>> = Mutex::new(None);
static ENV: OnceLock<Environment> = OnceLock::new();
static JANITOR: Once = Once::new();

fn environment() -> Result<&'static Environment, String> {
    if let Some(env) = ENV.get() {
        return Ok(env);
    }
    let env = ort::init().with_name("cutcut").build().map_err(|e| e.to_string())?;
    Ok(ENV.get_or_init(|| env))
}

/// Wątek w tle, który zwalnia model po okresie bezczynności.
fn start_janitor() {
    JANITOR.call_once(|| {
        std::thread::Builder::new()
            .name("cutcut-model-janitor".into())
            .spawn(|| loop {
                std::thread::sleep(Duration::from_secs(5));
                let mut slot = ENGINE.lock().unwrap_or_else(|e| e.into_inner());
                if slot.as_ref().is_some_and(|e| e.last_used.elapsed() >= e.keep) {
                    *slot = None;
                }
            })
            .ok();
    });
}

/// Natychmiast zwalnia wczytany model (RAM i VRAM).
#[cfg(test)]
fn unload() {
    *ENGINE.lock().unwrap_or_else(|e| e.into_inner()) = None;
}

impl Engine {
    fn load(model: &Path, gpu: bool, keep: Duration) -> Result<Self, String> {
        let fail = |e: &dyn std::fmt::Display| tr!("Nie udało się wczytać modelu: {e}", "Could not load the model: {e}");
        let mut builder = Session::builder(environment()?)
            .map_err(|e| fail(&e))?
            .with_optimization_level(GraphOptimizationLevel::Level3)
            .map_err(|e| fail(&e))?
            // Bez wzorca pamięci: mniejsze szczyty zużycia RAM, a DirectML i tak tego wymaga.
            .with_memory_pattern(false)
            .map_err(|e| fail(&e))?;
        builder = if gpu {
            builder
                .with_parallel_execution(false)
                .map_err(|e| fail(&e))?
                .with_execution_providers([ep::DirectML::default()
                    .with_performance_preference(ep::directml::PerformancePreference::HighPerformance)
                    .build()
                    .error_on_failure()])
                .map_err(|e| fail(&e))?
        } else {
            // Bez puli pamięci: po obliczeniach RAM wraca do systemu, zamiast czekać w puli.
            builder
                .with_execution_providers([ep::CPU::default().with_arena_allocator(false).build()])
                .map_err(|e| fail(&e))?
        };
        let session = builder.commit_from_file(model).map_err(|e| fail(&e))?;
        Ok(Self { path: model.to_owned(), session, gpu, last_used: Instant::now(), keep })
    }

    /// Najpierw karta graficzna (jeśli model na to pozwala), a gdy się nie da – procesor.
    /// CUTCUT_CPU=1 wymusza procesor.
    fn load_best(spec: &Spec, model: &Path) -> Result<Self, String> {
        let keep = Duration::from_secs(spec.keep_secs);
        if cfg!(windows) && spec.device == Device::Auto && std::env::var_os("CUTCUT_CPU").is_none() {
            if let Ok(engine) = Self::load(model, true, keep) {
                return Ok(engine);
            }
        }
        Self::load(model, false, keep)
    }

    fn run(&mut self, input: &[f32], iw: u32, ih: u32) -> Result<Vec<f32>, String> {
        let fail = |e: ort::Error| tr!("Błąd modelu: {e}", "Model error: {e}");
        let shape = [1usize, 3, ih as usize, iw as usize];
        let tensor = Tensor::from_array((shape, input.to_vec())).map_err(fail)?;
        let outputs = self.session.run(ort::inputs![tensor]).map_err(fail)?;
        let (_, data) = outputs[0].try_extract_tensor::<f32>().map_err(fail)?;
        let n = (iw * ih) as usize;
        if data.len() < n {
            return Err("Nieoczekiwany wynik modelu".into());
        }
        Ok(data[..n].to_vec())
    }
}

/// Uruchamia sieć; zwraca surowe wyjście i informację, czy liczyła karta graficzna.
fn infer(spec: &Spec, model: &Path, input: &[f32], iw: u32, ih: u32) -> Result<(Vec<f32>, bool), String> {
    start_janitor();
    let mut slot = ENGINE.lock().unwrap_or_else(|e| e.into_inner());
    if slot.as_ref().is_none_or(|e| e.path != model) {
        *slot = None; // zwolnij poprzedni model przed wczytaniem nowego
        *slot = Some(Engine::load_best(spec, model)?);
    }
    let engine = slot.as_mut().unwrap();
    let result = match engine.run(input, iw, ih) {
        Ok(out) => Ok((out, engine.gpu)),
        Err(_) if engine.gpu => {
            // Sterownik karty zawiódł w trakcie – przełączamy się na procesor.
            let keep = engine.keep;
            *slot = None;
            let mut cpu = Engine::load(model, false, keep)?;
            let out = cpu.run(input, iw, ih);
            *slot = Some(cpu);
            out.map(|o| (o, false))
        }
        Err(e) => Err(e),
    };
    match slot.as_mut() {
        Some(e) if !e.keep.is_zero() => e.last_used = Instant::now(),
        _ => *slot = None, // ciężki model: zwalniamy od razu
    }
    result
}

/* ------------------------------ Przetwarzanie ------------------------------ */

fn input_size(spec: &Spec, w: u32, h: u32) -> (u32, u32) {
    match spec.input {
        InputSize::Square(s) => (s, s),
        InputSize::ShortEdge(s, div) => {
            let k = s as f32 / w.min(h) as f32;
            let snap = |v: u32| (((v as f32 * k) / div as f32).round() as u32).max(1) * div;
            (snap(w), snap(h))
        }
    }
}

/// Skalowanie do wejścia sieci i normalizacja; układ CHW.
fn preprocess(spec: &Spec, rgba: &[u8], w: u32, h: u32) -> (Vec<f32>, u32, u32) {
    let (iw, ih) = input_size(spec, w, h);
    let rgb = RgbImage::from_fn(w, h, |x, y| {
        let i = ((y * w + x) * 4) as usize;
        image::Rgb([rgba[i], rgba[i + 1], rgba[i + 2]])
    });
    let small = imageops::resize(&rgb, iw, ih, FilterType::Triangle);
    let scale = if spec.by_max {
        small.as_raw().iter().copied().max().unwrap_or(255).max(1) as f32
    } else {
        255.0
    };
    let plane = (iw * ih) as usize;
    let mut out = vec![0f32; plane * 3];
    for (i, px) in small.pixels().enumerate() {
        for c in 0..3 {
            out[c * plane + i] = (px[c] as f32 / scale - spec.mean[c]) / spec.std[c];
        }
    }
    (out, iw, ih)
}

/// Sprowadza wyjście sieci do maski 0..1.
fn normalize(spec: &Spec, mut pred: Vec<f32>) -> Vec<f32> {
    if spec.output == Output::SigmoidMinMax {
        for v in &mut pred {
            *v = 1.0 / (1.0 + (-*v).exp());
        }
    }
    if spec.output == Output::Alpha {
        for v in &mut pred {
            *v = v.clamp(0.0, 1.0);
        }
        return pred;
    }
    let (lo, hi) = pred.iter().fold((f32::MAX, f32::MIN), |(lo, hi), &v| (lo.min(v), hi.max(v)));
    let range = (hi - lo).max(1e-6);
    pred.iter().map(|&v| (v - lo) / range).collect()
}

/// Wynik usuwania tła: alfa (w×h), oczyszczone kolory RGB (w×h×3), czy liczyła karta graficzna.
pub struct Cutout {
    pub alpha: Vec<u8>,
    pub rgb: Vec<u8>,
    pub gpu: bool,
}

pub fn segment(spec: &Spec, model: &Path, rgba: &[u8], w: u32, h: u32) -> Result<Cutout, String> {
    if w == 0 || h == 0 || rgba.len() != (w as usize) * (h as usize) * 4 {
        return Err("Niepoprawny rozmiar danych obrazu".into());
    }
    let (input, iw, ih) = preprocess(spec, rgba, w, h);
    let (pred, gpu) = infer(spec, model, &input, iw, ih)?;
    let mask = normalize(spec, pred);
    let (alpha, rgb) = crate::matte::refine(rgba, w, h, &mask, iw, ih);
    Ok(Cutout { alpha, rgb, gpu })
}

/// Usuwa tło. Piksele RGBA w ciele żądania; nagłówki `x-width`, `x-height`, `x-model`.
/// Odpowiedź: `[gpu u8][alfa w×h][RGB w×h×3]`.
#[tauri::command]
pub async fn remove_background(app: AppHandle, request: Request<'_>) -> Result<Response, String> {
    let header = |name: &str| -> Result<String, String> {
        request
            .headers()
            .get(name)
            .and_then(|v| v.to_str().ok())
            .map(str::to_owned)
            .ok_or_else(|| format!("Brak nagłówka {name}"))
    };
    let dim = |name: &str| header(name)?.parse::<u32>().map_err(|e| e.to_string());
    let (w, h) = (dim("x-width")?, dim("x-height")?);
    let spec = spec(&header("x-model")?)?;
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("Oczekiwano danych binarnych".into());
    };
    let bytes = bytes.clone();
    let model = model_path(&app, spec)?;
    if !model.is_file() {
        return Err(tr!("Model AI nie jest pobrany", "The AI model has not been downloaded"));
    }

    tauri::async_runtime::spawn_blocking(move || {
        let cut = segment(spec, &model, &bytes, w, h)?;
        let mut out = Vec::with_capacity(1 + cut.alpha.len() + cut.rgb.len());
        out.push(cut.gpu as u8);
        out.extend_from_slice(&cut.alpha);
        out.extend_from_slice(&cut.rgb);
        Ok(Response::new(out))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn model_from_env(spec: &Spec) -> Option<PathBuf> {
        let dir = PathBuf::from(std::env::var("CUTCUT_MODELS").ok()?);
        let p = dir.join(spec.file);
        p.is_file().then_some(p)
    }

    /// Test na prawdziwych modelach: `CUTCUT_MODELS=katalog_z_modelami cargo test -- --ignored`.
    /// Czerwony krąg na jasnoszarym tle – krąg musi zostać, tło zniknąć.
    #[test]
    #[ignore]
    fn models_separate_subject_from_background() {
        let (w, h) = (640u32, 480u32);
        let (cx, cy, r) = (320.0f32, 240.0f32, 150.0f32);
        let mut rgba = Vec::with_capacity((w * h * 4) as usize);
        for y in 0..h {
            for x in 0..w {
                let d = ((x as f32 - cx).powi(2) + (y as f32 - cy).powi(2)).sqrt();
                rgba.extend_from_slice(&if d < r { [220, 30, 40, 255] } else { [235, 235, 235, 255] });
            }
        }
        // MODNet jest tylko do portretów – krąg to nie człowiek.
        for spec in MODELS.iter().filter(|s| s.id != "people") {
            let model = model_from_env(spec).unwrap_or_else(|| panic!("brak pliku {}", spec.file));
            for _ in 0..2 {
                let t = std::time::Instant::now();
                let cut = segment(spec, &model, &rgba, w, h).unwrap();
                eprintln!("{} gpu={} czas={:?}", spec.id, cut.gpu, t.elapsed());
                let at = |x: u32, y: u32| cut.alpha[(y * w + x) as usize];
                assert!(at(320, 240) > 200, "{}: środek kręgu {}", spec.id, at(320, 240));
                assert!(at(10, 10) < 40, "{}: róg tła {}", spec.id, at(10, 10));
            }
        }
    }

    /// Porównanie modeli na prawdziwych zdjęciach – zapisuje podglądy na ciemnym tle
    /// (tam najlepiej widać poświatę): `CUTCUT_MODELS=… CUTCUT_PHOTOS=katalog cargo test compare -- --ignored`.
    #[test]
    #[ignore]
    fn compare_models_on_photos() {
        let photos = PathBuf::from(std::env::var("CUTCUT_PHOTOS").expect("ustaw CUTCUT_PHOTOS"));
        let out_dir = photos.join("out");
        fs::create_dir_all(&out_dir).unwrap();
        for entry in fs::read_dir(&photos).unwrap() {
            let path = entry.unwrap().path();
            if !path.extension().is_some_and(|e| e == "jpg" || e == "png") {
                continue;
            }
            let img = image::open(&path).unwrap().to_rgba8();
            let (w, h) = img.dimensions();
            for spec in MODELS {
                let Some(model) = model_from_env(spec) else { continue };
                let t = std::time::Instant::now();
                let cut = segment(spec, &model, img.as_raw(), w, h).unwrap();
                eprintln!("{} {}: {w}×{h} gpu={} {:?}", path.display(), spec.id, cut.gpu, t.elapsed());
                let view = RgbImage::from_fn(w, h, |x, y| {
                    let i = (y * w + x) as usize;
                    let a = cut.alpha[i] as f32 / 255.0;
                    let bg = [24.0, 26.0, 32.0];
                    image::Rgb(std::array::from_fn(|c| (cut.rgb[i * 3 + c] as f32 * a + bg[c] * (1.0 - a)) as u8))
                });
                let stem = path.file_stem().unwrap().to_string_lossy();
                view.save(out_dir.join(format!("{stem}-{}.png", spec.id))).unwrap();
                // Dla porównania: bez dopracowania (maska przeskalowana, oryginalne kolory).
                let (input, iw, ih) = preprocess(spec, img.as_raw(), w, h);
                let mask = normalize(spec, infer(spec, &model, &input, iw, ih).unwrap().0);
                let raw: image::ImageBuffer<image::Luma<f32>, Vec<f32>> =
                    image::ImageBuffer::from_raw(iw, ih, mask).unwrap();
                let raw = imageops::resize(&raw, w, h, FilterType::Triangle);
                let view = RgbImage::from_fn(w, h, |x, y| {
                    let a = raw.get_pixel(x, y)[0].clamp(0.0, 1.0);
                    let p = img.get_pixel(x, y);
                    let bg = [24.0, 26.0, 32.0];
                    image::Rgb(std::array::from_fn(|c| (p[c] as f32 * a + bg[c] * (1.0 - a)) as u8))
                });
                view.save(out_dir.join(format!("{stem}-{}-raw.png", spec.id))).unwrap();
            }
        }
    }

    /// Pomiar pamięci (RAM/VRAM obserwowane z zewnątrz): uruchamia model, potem zwalnia.
    /// `CUTCUT_MODELS=… CUTCUT_MODEL_ID=precise cargo test memory_profile -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn memory_profile() {
        let spec = spec(&std::env::var("CUTCUT_MODEL_ID").expect("ustaw CUTCUT_MODEL_ID")).unwrap();
        let model = model_from_env(spec).expect("brak modelu");
        let (w, h) = (2400u32, 2400u32);
        let rgba: Vec<u8> = (0..w * h).flat_map(|i| [(i % 251) as u8, (i % 241) as u8, 90, 255]).collect();
        eprintln!("MARK start");
        let t = std::time::Instant::now();
        let cut = segment(spec, &model, &rgba, w, h).unwrap();
        eprintln!("MARK done gpu={} {:?} loaded={}", cut.gpu, t.elapsed(), ENGINE.lock().unwrap().is_some());
        drop(cut);
        std::thread::sleep(Duration::from_secs(4));
        unload();
        eprintln!("MARK unloaded");
        std::thread::sleep(Duration::from_secs(4));
    }

    #[test]
    fn rejects_wrong_buffer_size() {
        assert!(segment(&MODELS[0], Path::new("brak.onnx"), &[0; 10], 4, 4).is_err());
    }

    #[test]
    fn preprocess_layout_is_chw() {
        let (w, h) = (8u32, 8u32);
        let rgba: Vec<u8> = (0..w * h).flat_map(|_| [255u8, 0, 0, 255]).collect();
        let (t, iw, ih) = preprocess(&MODELS[0], &rgba, w, h);
        let plane = (iw * ih) as usize;
        assert_eq!((iw, ih), (1024, 1024));
        assert_eq!(t.len(), plane * 3);
        assert!((t[0] - 0.5).abs() < 1e-6); // czerwony = 1,0 − 0,5
        assert!((t[plane] + 0.5).abs() < 1e-6); // zielony = 0 − 0,5
    }

    #[test]
    fn short_edge_input_is_divisible() {
        let people = spec("people").unwrap();
        assert_eq!(input_size(people, 1200, 800), (768, 512));
        let (w, h) = input_size(people, 1000, 333);
        assert!(w % 32 == 0 && h % 32 == 0 && h == 512);
    }

    #[test]
    fn download_rejects_bad_url() {
        let dest = std::env::temp_dir().join("cutcut-test").join("nie-ma.onnx");
        let bad = Spec { url: "http://127.0.0.1:9/nie-ma.onnx", ..MODELS[0] };
        assert!(download(&bad, &dest, |_, _| {}).is_err());
        assert!(!dest.exists());
    }
}
