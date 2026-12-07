# Cut Cut

**English** · [Polski](README.pl.md)

A fast, simple video, photo and audio editor for Windows – three tools in one lightweight
app. Rust core (Tauri 2), HTML/CSS/JS interface rendered by the system WebView2.

**Download:** Windows installer on the [Releases](https://github.com/PaciulokDev/Cut-Cut/releases/latest) page.

## Features

- **Video** – timeline editing (picture, text and objects, two audio tracks), splitting,
  speed, transitions, colour correction, export through FFmpeg with YouTube / TikTok /
  Instagram presets and GPU encoding. [More](#video)
- **Photos** – crop, rotate, adjustments and filters in WebGL2, spot healing, drawing and
  text, background removal with AI models running locally (ONNX Runtime + DirectML), dozens
  of formats including HEIC and RAW. [More](#background-removal)
- **Audio** – cutting, fades, LUFS normalization, equalizer, noise removal, microphone
  recording, export to WAV / FLAC / MP3 / AAC / OGG / Opus. [More](#audio)
- **Two languages** – English or Polish interface, **PL / EN** switch in the top bar.
  On first start the language follows the system. [More](#languages)
- **About** – the ⓘ button shows the authors, and the ♥ “Support” button leads to a
  voluntary tip at [coffee.to/czako](https://coffee.to/czako).

Everything runs on your computer – no accounts, no cloud, no uploads.

## Quick start

```powershell
git clone https://github.com/PaciulokDev/Cut-Cut.git
cd Cut-Cut
.\scripts\get-ffmpeg.ps1   # FFmpeg for Video and Audio
cd src-tauri
cargo run
```

Requirements and details – see [Requirements](#requirements-windows) and [Running](#running).

## Project layout

```
src/                 interface – no bundler
  app.js             shell: workspace tabs, notifications (window.CutCut), language, About
  i18n.js            translations: tr("Polish text") / tr`… ${x} …`, language choice
  lang/en.js         English dictionary (key = Polish text from the code)
  photo/             “Photos” workspace
    photo.js         controller: state, history, tools, panels, export
    renderer.js      WebGL2 – geometry + adjustments + filters in a single shader
    geometry.js      matrices, rotate/flip, crop
    filters.js       filters as colour matrices
    heal.js          spot healing (patch search + Poisson blending)
    ink.js           drawings and text: drawing, hit testing, compositing at export
    io.js            Rust calls, formats, file dialogs
  video/             “Video” workspace
    video.js         controller: project state, history, autosave, gallery, shortcuts, menus
    model.js         project as pure functions: tracks V1/T1/A1/A2, splitting, speed, transitions
    player.js        preview: two hidden <video> elements + Web Audio, frame-accurate seeking
    gl.js            WebGL2 compositor: frame fitting, 3D colour LUT, xfade-style transitions
    color.js         colour correction as a function → LUT for preview and .cube file for FFmpeg
    timeline.js      timeline: trimming, moving, snapping, thumbnails, waveforms
    inspector.js     properties panel: project, clip, colour, transition, audio item
    overlays.js      text and objects on T1: drawing, handles, PNG for export
    export.js        presets, FFmpeg job description (video, frame, audio), export dialog
    gallery.js       bottom file strip
    io.js            Rust calls (FFmpeg, file dialogs)
  audio/             “Audio” workspace
    audio.js         controller: library, history, effects panel, recording, export, API for Video
    timeline.js      timeline as a list of segments over immutable sources (cut, insert)
    engine.js        Web Audio: playback, fades, equalizer, export render (OfflineAudioContext)
    wave.js          waveform, ruler, zoom, selection, fade handles
    loudness.js      peak and LUFS (BS.1770) for normalization
    history.js       undo/redo (state snapshots)
    recorder.js      microphone: raw PCM through an AudioWorklet (recorder-worklet.js), pause
    io.js            Rust calls, export formats, file dialogs
src-tauri/src/
  ffmpeg.rs          running FFmpeg: locating, pipes, progress, cancelling, cleanup on exit
  media.rs           file info (ffprobe), thumbnails, waveforms, preview proxy
  render.rs          export: timeline → FFmpeg filter graph (pure function `plan`)
  imaging.rs         image loading/saving (load_image, save_image commands)
  audio.rs           audio decoding, saving and noise removal through FFmpeg
  wic.rs             decoding with Windows codecs (HEIC, RAW, AVIF, JXR…)
  segment.rs         background removal – AI models through ONNX Runtime, model downloads
  matte.rs           mask refinement: guided filter + edge colour recovery
  i18n.rs            language of error messages (tr! macro, set_language command)
  about.rs           opens the support page (fixed address) in the browser
src-tauri/redist/
  DirectML.dll       shipped with the installer (AI on the GPU)
  ffmpeg.exe         FFmpeg 9.1 (downloaded by scripts/get-ffmpeg.ps1, not in the repository)
  FFMPEG-LICENSE.txt FFmpeg licence shipped with the installer
tests/web/           interface tests in headless Edge (run.ps1, parity.ps1, shot.ps1)
```

## Video

Multi-clip editing on a timeline: **V1** – picture (clips one after another), **T1** – text and
objects at chosen times, **A1** – audio detached from clips, **A2** – music and other recordings.

- **Split and trim:** S splits at the playhead, clip edges are dragged with the mouse
  (snapping to the playhead and neighbours, Shift disables it), clips are reordered by dragging.
- **Speed** 0.25–4× (audio keeps its pitch), **volume** 0–200 %, fade in and out.
- **Audio:** “Detach audio” moves it to A1 (it can be moved and edited separately);
  “Export audio” saves WAV/MP3 to the desktop, “Send to Audio” opens it in the Audio
  workspace, and “Back to video” replaces the audio on the timeline.
- **Transitions:** crossfade, through black / white, wipe, slide, circle (0.2–2 s);
  the start and end of the video can fade from / to black or white.
- **Colours:** brightness, contrast, gamma, saturation, temperature, tint and the filters from
  Photos; holding “\\” shows the original, “Copy colours to all clips”.
- **Text and objects:** arrow, line, rectangle, ellipse, text, pen – with start time,
  duration and smooth fade in/out; editing works as in Photos (handles, rotation, Item panel).
- **“Same as source” project format:** project size and FPS come from the first clip on V1
  (also after reordering) until a format (16:9, 9:16, 1:1, 4:5), resolution or FPS is chosen
  in the Project panel. An empty timeline goes back to “same as source”.
- **Export (Ctrl+E):** “Same as source” by default (project size and FPS, H.264, quality
  instead of a fixed bitrate); a remembered preset with a different aspect ratio than the
  project is not suggested. Presets YouTube 1080p / 4K, TikTok / Reels / Shorts (9:16),
  Instagram 4:5 and 1:1, or “Custom”: MP4, MOV, MKV, WebM, GIF; H.264, H.265, AV1, VP9,
  ProRes; GPU encoding (NVENC, Quick Sync, AMF – when it works on the computer);
  resolution, FPS, quality or bitrate, audio AAC / MP3 / Opus / PCM / FLAC.
  Progress with a time estimate; “Cancel” deletes the unfinished file.
- **Frame:** the current frame as PNG/JPG to the desktop, “Save as…” or into the Photos workspace.
- The project saves itself (localStorage) and comes back after a restart; missing files
  are marked. Files WebView2 can't play (e.g. HEVC without the extension, MKV, AVI)
  get an H.264 720p working copy for preview only – export always reads the original.

Shortcuts: Space – play, ←/→ – frame, Shift+←/→ – second, Home/End, S – split,
Delete – delete, +/− – timeline zoom, V – select, T – text, Esc – stop drawing,
Ctrl+Z / Ctrl+Y, Ctrl+O – add files, Ctrl+E – export.

**Preview vs export:** the preview composites in WebGL (the same transition formulas as
FFmpeg's `xfade`, colours through the same LUT as `lut3d`), and export builds an FFmpeg filter
graph from the same timeline description. `tests/web/parity.ps1` compares frames from both paths.

### FFmpeg and its licence

The Video and Audio workspaces use FFmpeg 9.1 (Gyan Doshi's “essentials” build, GPLv3), run as
a separate program – `ffmpeg.exe` sits next to `cut-cut.exe`. Download it before the first build:

```powershell
.\scripts\get-ffmpeg.ps1    # src-tauri\redist\ffmpeg.exe + FFMPEG-LICENSE.txt (SHA-256 checked)
```

The installer includes `ffmpeg.exe` and the GPLv3 licence text (`FFMPEG-LICENSE.txt`). When
distributing the installer, the sources of this FFmpeg build must be available too – they are on
[ffmpeg.org](https://ffmpeg.org/download.html) and in the
[GyanD/codexffmpeg 9.1](https://github.com/GyanD/codexffmpeg/releases/tag/9.1) release.
Without `ffmpeg.exe`, Video and Audio show a message and Photos work normally.
`CUTCUT_FFMPEG` points to a different `ffmpeg.exe` (tests, development builds).

## Photo formats

- **Open:** JPG, PNG, WebP, AVIF, GIF, BMP, ICO, SVG (WebView2); TIFF, TGA, DDS,
  EXR, HDR, QOI, PNM (Rust `image`); HEIC/HEIF, camera RAW, JXR, JXL – through Windows
  codecs (Microsoft Store extensions: HEIF/HEVC, Raw Image, AV1).
- **Save:** JPEG, WebP (WebView2 encoder), PNG, TIFF, BMP, GIF, ICO, TGA, QOI, PPM (Rust).

## Background removal

Three modes, each with a different model (downloaded on first use to
`%LOCALAPPDATA%\app.cutcut.editor\models\`, with a SHA-256 check):

| Mode | Model | Size | Licence | Best for |
|---|---|---|---|---|
| People | MODNet | 25 MB | Apache-2.0 | portraits, hair |
| Objects | ISNet (DIS) | 170 MB | Apache-2.0 | products, logos, graphics |
| Precise | BiRefNet lite | 214 MB | MIT | complex scenes (slower, about 5 GB RAM while running) |

- The network's mask is refined (`matte.rs`): a colour guided filter snaps the edge to the
  full-resolution photo, and “blur fusion” recovers the clean object colour on the
  semi-transparent edge – without a light halo from the old background.
- ONNX Runtime is statically linked into the `.exe`. People and Objects run on the GPU
  (DirectML, any DirectX 12 card; about 0.3–0.9 GB VRAM), falling back to the CPU on errors.
  Precise always runs on the CPU – on DirectML it took over ten GB of VRAM with no speed gain.
  `CUTCUT_CPU=1` forces the CPU.
- Models are unloaded from memory: Precise right after use, the others after 2 idle minutes.
- `DirectML.dll` must sit next to `cut-cut.exe` – `cargo build` copies it, and the installer
  takes it from `src-tauri/redist/`.

## Drawing and text

The **Draw (B)** and **Text (T)** tools and the “Draw” tab: pen, highlighter, line, arrow,
rectangle, ellipse, text (bold, text background) and eraser; 8 colours + a custom one.

- Items are stored in the original's coordinates, so they follow the crop, rotation and flip.
  They are part of the photo's parameters, so Ctrl+Z works on them like on any other change.
- Lines, arrows, shapes and text are objects: a click selects, dragging moves,
  handles resize (Shift – keep proportions), the round handle above the object rotates it
  (Shift – 15° steps, without Shift it snaps to 90°; exact angle and ±90° in the panel for
  rectangles, ellipses and text; lines and arrows are rotated by their ends), the panel changes
  colour and thickness, Delete removes. Clicking text with the Text tool (or double-clicking)
  edits it.
- Thickness and size refer to the on-screen view (what you see goes into the file).
- The preview draws them on a separate 2D canvas above WebGL; export and thumbnails composite
  them onto the rendered pixels (`compositeMarks`), so adjustments and filters don't change them.

## Audio

A library of recordings at the bottom (each one is its own timeline); **New project** starts from
an empty timeline. Cut and trim to selection, fades (fade in/out – handles on the waveform),
louder/quieter (selection or everything), normalization (peak −1 dBFS or −16 LUFS), a
bass / mid / treble equalizer with comparison to the original (hold `\`), noise removal
with before/after preview. You hear everything right away – export renders the same Web Audio graph.

- **Open:** anything FFmpeg decodes (WAV, MP3, M4A/AAC, FLAC, OGG, Opus, WMA,
  AIFF…), including the soundtrack of videos (MP4, MKV, MOV…).
- **Export (Ctrl+S):** WAV 16/24 bit, FLAC, MP3 128/192/320 kb/s, M4A (AAC) 128/192/256 kb/s,
  OGG 160/224/320 kb/s, Opus 64/96/128 kb/s (always 48 kHz); channels unchanged / mono,
  sample rate unchanged / 44.1 / 48 kHz.
- **Noise removal:** the `afftdn` filter with a noise level measured by Cut Cut – from the selection
  (“learn from the selection”) or from the quietest parts of the recording. No AI.
- **Recording (R):** pause and resume (Space), Enter – finish the take, Esc – discard.
  A take is inserted at the cursor; each one is a single Ctrl+Z step. The system's voice
  “enhancements” (echo and noise reduction, automatic gain) are turned off. The app allows the
  window to use the microphone itself, but Windows must allow apps to use the microphone
  (Settings → Privacy).
- **For the video editor:** `await CutCut.audio.edit({ path, title })` opens a soundtrack
  in Audio; “Back to video” returns `{ path }` of a 24-bit WAV file in `%TEMP%\cutcut\`,
  and closing the recording without going back returns `null`.

FFmpeg (download, GPL licence, sources) – see [FFmpeg and its licence](#ffmpeg-and-its-licence).

## Languages

The interface is available in English and Polish. The choice (PL / EN in the top bar) is
remembered; switching reloads the window – the video project is autosaved, and with
unexported photos or recordings the app asks first.

Translations work like gettext – the key is the Polish text in the code:

```js
import { tr } from "../i18n.js";
tr("Zapisz jako…");                       // → "Save as…"
tr`Wczytywanie ${i} z ${n}…`;             // key "Wczytywanie {} z {}…"
```

English texts live in [src/lang/en.js](src/lang/en.js) (no entry = Polish text).
Static HTML is translated on startup, and Rust error messages use the
`tr!("…", "…")` macro. The `tests/web/i18n.test.js` test makes sure no Polish text is left
in the English version.

## Tests

```powershell
cd src-tauri
cargo test

# tests with the real AI models (folder with downloaded .onnx files)
$env:CUTCUT_MODELS = "folder_with_models"
cargo test models_separate -- --ignored --nocapture
# compare models on your own photos – previews go to folder\out
$env:CUTCUT_PHOTOS = "folder_with_photos"
cargo test compare -- --ignored --nocapture

# video and audio export tests with real FFmpeg
$env:CUTCUT_FFMPEG = "$PWD\redist\ffmpeg.exe"
cargo test -- --ignored --skip models --skip compare --skip memory
```

Interface (headless Edge, from the repository root; needs Python for the test server):

```powershell
.\tests\web\vd-fixtures.ps1          # Video workspace test files (once, FFmpeg from redist)
.\tests\web\run.ps1 -Gpu             # all tests; -Test vd-export,vd-timeline – selected ones
.\tests\web\parity.ps1               # WebGL preview frames vs FFmpeg export (diffs in %TEMP%\cutcut-parity)
.\tests\web\shot.ps1 -Page "vd-shot.html?files=vd-fixtures/red.mp4&clips=1&demo=1" -Out shot.png
.\tests\web\shot.ps1 -Page "shot.html?scene=audio" -Gpu -WaitMs 20000 -Out audio.png   # scenes: audio, audio-export
```

## Requirements (Windows)

- Rust (toolchain `x86_64-pc-windows-msvc`)
- Visual Studio Build Tools with the “Desktop development with C++” workload (MSVC + Windows SDK)
- WebView2 (built into Windows 11)

## Running

From **PowerShell** (not Git Bash – there `link` points to the Unix tool instead of the MSVC linker):

```powershell
cd src-tauri
cargo run              # development build
cargo build --release  # optimized binary: src-tauri\target\release\cut-cut.exe
cargo tauri build      # installers (NSIS + MSI) in src-tauri\target\release\bundle
```

Previewing just the interface without building: serve the `src` folder over HTTP
(e.g. `python -m http.server` in `src`) and open it in a browser – ES modules don't load from `file://`.

## Authors and support

- **Mateusz Wódkowski** – idea
- **Claude** – programming, design

Cut Cut is free. If you find it useful, you can buy the author a coffee: [coffee.to/czako](https://coffee.to/czako) ♥

## Licence

Cut Cut's code is released under the [MIT](LICENSE) licence. FFmpeg (GPLv3) is a separate
program run by Cut Cut – see [FFmpeg and its licence](#ffmpeg-and-its-licence).
The AI models have their own licences (Apache-2.0 / MIT) – see [Background removal](#background-removal).
