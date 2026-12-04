# Cut Cut

Szybki i prosty edytor wideo, zdjęć i dźwięku. Rdzeń w Rust (Tauri 2), interfejs w HTML/CSS/JS renderowany przez systemowy WebView2.

## Struktura

```
src/                 interfejs – bez bundlera
  app.js             powłoka: zakładki obszarów, powiadomienia (window.CutCut)
  photo/             obszar „Zdjęcia”
    photo.js         kontroler: stan, historia, narzędzia, panele, eksport
    renderer.js      WebGL2 – geometria + korekty + filtry w jednym shaderze
    geometry.js      macierze, obrót/odbicie, kadr
    filters.js       filtry jako macierze koloru
    heal.js          korektor punktowy (dobór łatki + wtapianie Poissona)
    ink.js           rysunki i tekst: rysowanie, trafienia, nakładanie przy eksporcie
    io.js            wywołania Rust, formaty, okna plików
  audio/             obszar „Dźwięk”
    audio.js         kontroler: biblioteka, historia, panel efektów, nagrywanie, eksport, API dla Wideo
    timeline.js      oś czasu jako lista segmentów nad niezmiennymi źródłami (cięcie, wstawianie)
    engine.js        Web Audio: odtwarzanie, przejścia, korektor, render eksportu (OfflineAudioContext)
    wave.js          fala, linijka, zoom, zaznaczenie, uchwyty przejść
    loudness.js      szczyt i LUFS (BS.1770) do normalizacji
    history.js       cofanie/ponawianie (migawki stanu)
    recorder.js      mikrofon: surowe PCM przez AudioWorklet (recorder-worklet.js), pauza
    io.js            wywołania Rust, formaty eksportu, okna plików
src-tauri/src/
  imaging.rs         wczytywanie/zapis obrazów (komendy load_image, save_image)
  ffmpeg.rs          wspólne uruchamianie FFmpeg (lokalizacja, potoki stdin/stdout, opis pliku)
  audio.rs           dekodowanie, zapis i odszumianie dźwięku przez FFmpeg
  wic.rs             dekodowanie kodekami Windows (HEIC, RAW, AVIF, JXR…)
  segment.rs         usuwanie tła – modele AI przez ONNX Runtime, pobieranie modeli
  matte.rs           dopracowanie maski: filtr prowadzony + odzyskiwanie koloru krawędzi
src-tauri/redist/
  DirectML.dll       dołączany do instalatora (obliczenia AI na karcie graficznej)
  ffmpeg.exe         FFmpeg 9.1 (pobiera scripts/get-ffmpeg.ps1, nie jest w repozytorium)
  FFMPEG-LICENSE.txt licencja FFmpeg dołączana do instalatora
```

## Formaty zdjęć

- **Otwieranie:** JPG, PNG, WebP, AVIF, GIF, BMP, ICO, SVG (WebView2); TIFF, TGA, DDS,
  EXR, HDR, QOI, PNM (Rust `image`); HEIC/HEIF, RAW z aparatów, JXR, JXL – przez kodeki
  Windows (rozszerzenia ze Sklepu Microsoft: HEIF/HEVC, Raw Image, AV1).
- **Zapis:** JPEG, WebP (koder WebView2), PNG, TIFF, BMP, GIF, ICO, TGA, QOI, PPM (Rust).

## Usuwanie tła

Trzy tryby, każdy z innym modelem (pobieranym przy pierwszym użyciu do
`%LOCALAPPDATA%\app.cutcut.editor\models\`, z kontrolą sumy SHA-256):

| Tryb | Model | Rozmiar | Licencja | Do czego |
|---|---|---|---|---|
| Ludzie | MODNet | 25 MB | Apache-2.0 | portrety, włosy |
| Obiekty | ISNet (DIS) | 170 MB | Apache-2.0 | produkty, logo, grafiki |
| Dokładny | BiRefNet lite | 214 MB | MIT | złożone sceny (wolniejszy, ok. 5 GB RAM w trakcie) |

- Maska z sieci jest dopracowywana (`matte.rs`): kolorowy filtr prowadzony dociąga krawędź do
  zdjęcia w pełnej rozdzielczości, a „blur fusion” odzyskuje czysty kolor obiektu na
  półprzezroczystej krawędzi – bez jasnej poświaty starego tła.
- ONNX Runtime jest statycznie wbudowany w `.exe`. Ludzie i Obiekty liczą na karcie graficznej
  (DirectML, każda karta z DirectX 12; ok. 0,3–0,9 GB VRAM), w razie błędu na procesorze.
  Dokładny liczy zawsze na procesorze – na DirectML zajmował kilkanaście GB VRAM bez zysku na czasie.
  `CUTCUT_CPU=1` wymusza procesor.
- Model jest zwalniany z pamięci: Dokładny zaraz po użyciu, pozostałe po 2 minutach bezczynności.
- `DirectML.dll` musi leżeć obok `cut-cut.exe` – `cargo build` kopiuje ją sam, a instalator
  bierze ją z `src-tauri/redist/`.

## Rysowanie i tekst

Narzędzia **Rysowanie (B)** i **Tekst (T)** oraz zakładka „Rysuj”: pisak, zakreślacz, linia,
strzałka, prostokąt, elipsa, tekst (pogrubienie, tło pod tekstem) i gumka; 8 kolorów + własny.

- Elementy są zapisane we współrzędnych oryginału, więc podążają za kadrem, obrotem i odbiciem.
  Są częścią parametrów zdjęcia, dlatego Ctrl+Z działa na nich jak na każdej innej zmianie.
- Linie, strzałki, kształty i tekst to obiekty: klik zaznacza, przeciąganie przesuwa,
  uchwyty zmieniają rozmiar (Shift – proporcje), okrągły uchwyt nad obiektem obraca
  (Shift – co 15°, bez Shift przyciąga do 90°; dokładny kąt i ±90° w panelu – prostokąt,
  elipsa, tekst; linie i strzałki obraca się końcami), panel zmienia kolor i grubość,
  Delete usuwa. Klik w tekst narzędziem „Tekst” (albo dwuklik) otwiera edycję.
- Grubość i wielkość odnoszą się do widoku na ekranie (to, co widać, trafia do pliku).
- Podgląd rysuje je na osobnym płótnie 2D nad WebGL; eksport i miniatury nakładają je
  na wyrenderowane piksele (`compositeMarks`), więc korekty i filtry ich nie zmieniają.

## Dźwięk

Biblioteka nagrań na dole (każde to osobna oś czasu), **Nowy projekt** zaczyna od pustej osi.
Cięcie i przycinanie zaznaczenia, przejścia (fade in/out – uchwyty na fali), głośniej/ciszej
(zaznaczenie albo całość), normalizacja (szczyt −1 dBFS albo −16 LUFS), korektor
basy / średnie / soprany z porównaniem do oryginału (przytrzymaj `\`), usuwanie szumu
z odsłuchem przed/po. Wszystko słychać od razu – eksport renderuje ten sam graf Web Audio.

- **Otwieranie:** wszystko, co zdekoduje FFmpeg (WAV, MP3, M4A/AAC, FLAC, OGG, Opus, WMA,
  AIFF…), także ścieżka dźwiękowa z filmów (MP4, MKV, MOV…).
- **Eksport (Ctrl+S):** WAV 16/24 bit, FLAC, MP3 128/192/320 kb/s, M4A (AAC) 128/192/256 kb/s,
  OGG 160/224/320 kb/s, Opus 64/96/128 kb/s (zawsze 48 kHz); kanały bez zmian / mono,
  częstotliwość bez zmian / 44,1 / 48 kHz.
- **Usuwanie szumu:** filtr `afftdn` z poziomem szumu zmierzonym przez Cut Cut – z zaznaczenia
  („naucz z zaznaczenia”) albo z najcichszych fragmentów nagrania. Bez AI.
- **Nagrywanie (R):** pauza i wznawianie (Spacja), Enter – koniec ujęcia, Esc – odrzuć.
  Ujęcie wstawia się w miejscu kursora; każde to jeden krok Ctrl+Z. Systemowe „poprawianie”
  głosu (redukcja echa i szumu, automatyczne wzmocnienie) jest wyłączone. Aplikacja sama zezwala
  oknu na mikrofon, ale Windows musi pozwalać aplikacjom na mikrofon (Ustawienia → Prywatność).
- **Dla edytora filmów:** `await CutCut.audio.edit({ path, title })` otwiera ścieżkę dźwiękową
  w Dźwięku; „Wróć do filmu” zwraca `{ path }` do pliku WAV 24 bit w `%TEMP%\cutcut\`,
  zamknięcie nagrania bez powrotu zwraca `null`.

### FFmpeg

Przed pierwszym `cargo build` pobierz FFmpeg (wersja i suma SHA-256 są zapisane w skrypcie):

```powershell
.\scripts\get-ffmpeg.ps1    # → src-tauri\redist\ffmpeg.exe + FFMPEG-LICENSE.txt
```

`cargo build` kopiuje `ffmpeg.exe` obok `cut-cut.exe`, instalator bierze go z `src-tauri/redist/`.
Do testów można wskazać inny plik zmienną `CUTCUT_FFMPEG`.

Dołączany jest build „essentials” od Gyan Doshi (licencja **GPL v3** – zawiera m.in. libmp3lame).
FFmpeg działa jako osobny program, Cut Cut nie linkuje jego bibliotek. Licencja trafia do
instalatora jako `FFMPEG-LICENSE.txt`; źródła: <https://ffmpeg.org/download.html> i
<https://github.com/GyanD/codexffmpeg> (wydanie 9.1).

## Testy

```powershell
cd src-tauri
cargo test

# testy dźwięku na prawdziwym FFmpeg
$env:CUTCUT_FFMPEG = "$PWD\redist\ffmpeg.exe"
cargo test audio -- --ignored

# testy na prawdziwych modelach AI (katalog z pobranymi plikami .onnx)
$env:CUTCUT_MODELS = "katalog_z_modelami"
cargo test models_separate -- --ignored --nocapture
# porównanie modeli na własnych zdjęciach – podglądy trafią do katalog\out
$env:CUTCUT_PHOTOS = "katalog_ze_zdjęciami"
cargo test compare -- --ignored --nocapture
```

## Wymagania (Windows)

- Rust (toolchain `x86_64-pc-windows-msvc`)
- Visual Studio Build Tools z obciążeniem „Programowanie aplikacji klasycznych w C++” (MSVC + Windows SDK)
- WebView2 (wbudowany w Windows 11)

## Uruchamianie

Z **PowerShell** (nie z Git Bash – tam `link` wskazuje na uniksowe narzędzie zamiast linkera MSVC):

```powershell
cd src-tauri
cargo run              # wersja deweloperska
cargo build --release  # zoptymalizowany plik: src-tauri\target\release\cut-cut.exe
```

Podgląd samego interfejsu bez kompilacji: otwórz `src/index.html` w przeglądarce.
