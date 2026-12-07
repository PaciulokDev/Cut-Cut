# Cut Cut

Szybki i prosty edytor wideo, zdjęć i dźwięku dla Windows – trzy narzędzia w jednym lekkim
programie. Rdzeń w Rust (Tauri 2), interfejs w HTML/CSS/JS renderowany przez systemowy WebView2.

*A fast, simple video, photo and audio editor for Windows, built with Rust (Tauri 2) and a
vanilla web UI. The interface is available in Polish and English (switch PL / EN in the top bar).*

## Co potrafi

- **Wideo** – montaż na osi czasu (obraz, tekst i obiekty, dwie ścieżki dźwięku), cięcie,
  tempo, przejścia, korekcja kolorów, eksport przez FFmpeg z presetami YouTube / TikTok /
  Instagram i kodowaniem na karcie graficznej. [Więcej](#wideo)
- **Zdjęcia** – kadrowanie, obrót, korekty i filtry w WebGL2, korektor punktowy, rysowanie
  i tekst, usuwanie tła modelami AI liczonymi lokalnie (ONNX Runtime + DirectML), dziesiątki
  formatów łącznie z HEIC i RAW. [Więcej](#usuwanie-tła)
- **Dźwięk** – cięcie, przejścia, normalizacja do LUFS, korektor, usuwanie szumu, nagrywanie
  z mikrofonu, eksport do WAV / FLAC / MP3 / AAC / OGG / Opus. [Więcej](#dźwięk)

- **Dwa języki** – interfejs po polsku albo po angielsku, przełącznik **PL / EN** na górnym
  pasku. Przy pierwszym uruchomieniu język dobiera się do systemu. [Więcej](#języki)
- **O programie** – przycisk ⓘ z informacją o autorach i przycisk ♥ „Wesprzyj” prowadzący
  do dobrowolnej wpłaty na [coffee.to/czako](https://coffee.to/czako).

Wszystko działa na Twoim komputerze – żadnych kont, chmury ani wysyłania plików.

## Szybki start

```powershell
git clone https://github.com/PaciulokDev/Cut-Cut.git
cd Cut-Cut
.\scripts\get-ffmpeg.ps1   # FFmpeg dla Wideo i Dźwięku
cd src-tauri
cargo run
```

Wymagania i szczegóły – zob. [Wymagania](#wymagania-windows) i [Uruchamianie](#uruchamianie).

## Struktura

```
src/                 interfejs – bez bundlera
  app.js             powłoka: zakładki obszarów, powiadomienia (window.CutCut), język, „O programie”
  i18n.js            tłumaczenia: tr("polski tekst") / tr`… ${x} …`, wybór języka
  lang/en.js         słownik angielski (klucz = tekst polski z kodu)
  photo/             obszar „Zdjęcia”
    photo.js         kontroler: stan, historia, narzędzia, panele, eksport
    renderer.js      WebGL2 – geometria + korekty + filtry w jednym shaderze
    geometry.js      macierze, obrót/odbicie, kadr
    filters.js       filtry jako macierze koloru
    heal.js          korektor punktowy (dobór łatki + wtapianie Poissona)
    ink.js           rysunki i tekst: rysowanie, trafienia, nakładanie przy eksporcie
    io.js            wywołania Rust, formaty, okna plików
  video/             obszar „Wideo”
    video.js         kontroler: stan projektu, historia, autozapis, galeria, skróty, menu
    model.js         projekt jako czyste funkcje: ścieżki V1/T1/A1/A2, cięcie, tempo, przejścia
    player.js        podgląd: dwa ukryte <video> + Web Audio, przewijanie z dokładnością do klatki
    gl.js            kompozytor WebGL2: dopasowanie kadru, LUT 3D kolorów, przejścia jak xfade
    color.js         korekcja kolorów jako funkcja → LUT dla podglądu i plik .cube dla FFmpeg
    timeline.js      oś czasu: przycinanie, przesuwanie, przyciąganie, miniatury, fala dźwięku
    inspector.js     panel właściwości: projekt, klip, kolor, przejście, element dźwięku
    overlays.js      tekst i obiekty na T1: rysowanie, uchwyty, PNG do eksportu
    export.js        presety, opis zadania FFmpeg (film, klatka, dźwięk), okno eksportu
    gallery.js       dolny pasek plików
    io.js            wywołania Rust (FFmpeg, okna plików)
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
  ffmpeg.rs          uruchamianie FFmpeg: postęp, anulowanie, sprzątanie przy zamknięciu
  media.rs           opis pliku (ffprobe), miniatury, fala dźwięku, kopia robocza do podglądu
  render.rs          eksport: oś czasu → graf filtrów FFmpeg (czysta funkcja `plan`)
  imaging.rs         wczytywanie/zapis obrazów (komendy load_image, save_image)
  ffmpeg.rs          wspólne uruchamianie FFmpeg (lokalizacja, potoki stdin/stdout, opis pliku)
  audio.rs           dekodowanie, zapis i odszumianie dźwięku przez FFmpeg
  wic.rs             dekodowanie kodekami Windows (HEIC, RAW, AVIF, JXR…)
  segment.rs         usuwanie tła – modele AI przez ONNX Runtime, pobieranie modeli
  matte.rs           dopracowanie maski: filtr prowadzony + odzyskiwanie koloru krawędzi
  i18n.rs            język komunikatów błędów (makro tr!, komenda set_language)
  about.rs           otwieranie strony wsparcia (stały adres) w przeglądarce
src-tauri/redist/
  DirectML.dll       dołączany do instalatora (obliczenia AI na karcie graficznej)
  ffmpeg.exe         FFmpeg 9.1 (pobiera scripts/get-ffmpeg.ps1, nie jest w repozytorium)
  FFMPEG-LICENSE.txt licencja FFmpeg dołączana do instalatora
tests/web/           testy interfejsu w headless Edge (run.ps1, parity.ps1, shot.ps1)
```

## Wideo

Montaż wielu klipów na osi czasu: **V1** – obraz (klipy jeden za drugim), **T1** – tekst i
obiekty w wybranym czasie, **A1** – dźwięk odłączony od klipów, **A2** – muzyka i inne nagrania.

- **Cięcie i przycinanie:** S tnie pod głowicą, krawędzie klipów przeciąga się myszą
  (przyciąganie do głowicy i sąsiadów, Shift wyłącza), klipy przestawia się przeciągnięciem.
- **Tempo** 0,25–4× (dźwięk bez zmiany wysokości), **głośność** 0–200 %, narastanie i wyciszanie.
- **Dźwięk:** „Odłącz dźwięk” przenosi go na A1 (można go przesunąć i edytować osobno);
  „Eksportuj dźwięk” zapisuje WAV/MP3 na pulpit, „Wyślij do Dźwięku” otwiera go w obszarze
  Dźwięk, a „Wróć do filmu” podmienia dźwięk na osi.
- **Przejścia:** przenikanie, przez czerń / biel, wycieranie, przesunięcie, koło (0,2–2 s);
  początek i koniec filmu z czerni / do czerni lub bieli.
- **Kolory:** jasność, kontrast, gamma, nasycenie, temperatura, odcień i filtry ze Zdjęć;
  „\\” (przytrzymany) pokazuje oryginał, „Skopiuj kolory na wszystkie klipy”.
- **Tekst i obiekty:** strzałka, linia, prostokąt, elipsa, tekst, pisak – z czasem pojawienia,
  długością i płynnym pojawianiem się; edycja jak w Zdjęciach (uchwyty, obrót, panel Element).
- **Proporcje projektu „jak materiał”:** rozmiar i FPS projektu biorą się z pierwszego klipu
  na V1 (także po zmianie kolejności), dopóki w panelu Projekt nie wybierze się formatu
  (16:9, 9:16, 1:1, 4:5), rozdzielczości albo FPS. Pusta oś wraca do trybu „jak materiał”.
- **Eksport (Ctrl+E):** domyślnie „Jak materiał” (rozmiar i FPS projektu, H.264, jakość
  zamiast stałego bitrate); zapamiętany preset o innych proporcjach niż projekt nie jest
  podsuwany. Presety YouTube 1080p / 4K, TikTok / Reels / Shorts (9:16),
  Instagram 4:5 i 1:1 albo „Własne”: MP4, MOV, MKV, WebM, GIF; H.264, H.265, AV1, VP9,
  ProRes; kodowanie na karcie graficznej (NVENC, Quick Sync, AMF – gdy działa na tym
  komputerze); rozdzielczość, FPS, jakość lub bitrate, dźwięk AAC / MP3 / Opus / PCM / FLAC.
  Postęp z szacowanym czasem, „Anuluj” usuwa niedokończony plik.
- **Klatka:** bieżąca klatka jako PNG/JPG na pulpit, „Zapisz jako…” albo do obszaru Zdjęcia.
- Projekt zapisuje się sam (localStorage) i wraca po ponownym uruchomieniu; brakujące pliki
  są oznaczone. Pliki, których WebView2 nie odtworzy (np. HEVC bez rozszerzenia, MKV, AVI),
  dostają kopię roboczą H.264 720p tylko do podglądu – eksport zawsze czyta oryginał.

Skróty: Spacja – odtwarzanie, ←/→ – klatka, Shift+←/→ – sekunda, Home/End, S – cięcie,
Delete – usuń, +/− – powiększenie osi, V – zaznaczanie, T – tekst, Esc – koniec rysowania,
Ctrl+Z / Ctrl+Y, Ctrl+O – dodaj pliki, Ctrl+E – eksport.

**Podgląd a eksport:** podgląd składa obraz w WebGL (te same wzory przejść co `xfade`
w FFmpeg, kolory przez tę samą tabelę LUT co `lut3d`), eksport buduje graf filtrów FFmpeg
z tego samego opisu osi. `tests/web/parity.ps1` porównuje klatki z obu dróg.

### FFmpeg i licencja

Obszary Wideo i Dźwięk używają FFmpeg 9.1 (kompilacja „essentials” Gyan Doshi, GPLv3) uruchamianego jako
osobny program – `ffmpeg.exe` leży obok `cut-cut.exe`. Pobranie przed pierwszą kompilacją:

```powershell
.\scripts\get-ffmpeg.ps1    # src-tauri\redist\ffmpeg.exe + FFMPEG-LICENSE.txt (suma SHA-256 sprawdzana)
```

Instalator dołącza `ffmpeg.exe` i tekst licencji GPLv3 (`FFMPEG-LICENSE.txt`). Rozpowszechniając
instalator, trzeba też udostępnić źródła tej kompilacji FFmpeg – są na
[ffmpeg.org](https://ffmpeg.org/download.html) i w wydaniu
[GyanD/codexffmpeg 9.1](https://github.com/GyanD/codexffmpeg/releases/tag/9.1).
Bez `ffmpeg.exe` Wideo i Dźwięk pokazują komunikat, a Zdjęcia działają normalnie.
`CUTCUT_FFMPEG` wskazuje inny plik `ffmpeg.exe` (testy, wersja deweloperska).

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

FFmpeg (pobranie, licencja GPL, źródła) – zob. [FFmpeg i licencja](#ffmpeg-i-licencja).

## Testy

```powershell
cd src-tauri
cargo test

# testy na prawdziwych modelach AI (katalog z pobranymi plikami .onnx)
$env:CUTCUT_MODELS = "katalog_z_modelami"
cargo test models_separate -- --ignored --nocapture
# porównanie modeli na własnych zdjęciach – podglądy trafią do katalog\out
$env:CUTCUT_PHOTOS = "katalog_ze_zdjęciami"
cargo test compare -- --ignored --nocapture

# testy eksportu wideo i dźwięku na prawdziwym FFmpeg
$env:CUTCUT_FFMPEG = "$PWD\redist\ffmpeg.exe"
cargo test -- --ignored --skip models --skip compare --skip memory
```

Interfejs (headless Edge, z katalogu repozytorium; wymaga Pythona do serwera testów):

```powershell
.\tests\web\vd-fixtures.ps1          # pliki testowe obszaru Wideo (raz, FFmpeg z redist)
.\tests\web\run.ps1 -Gpu             # wszystkie testy; -Test vd-export,vd-timeline – wybrane
.\tests\web\parity.ps1               # klatki podglądu WebGL vs eksport FFmpeg (różnice w %TEMP%\cutcut-parity)
.\tests\web\shot.ps1 -Page "vd-shot.html?files=vd-fixtures/red.mp4&clips=1&demo=1" -Out zrzut.png
.\tests\web\shot.ps1 -Page "shot.html?scene=audio" -Gpu -WaitMs 20000 -Out dzwiek.png   # sceny: audio, audio-export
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

## Języki

Interfejs jest dostępny po polsku i po angielsku. Wybór (PL / EN na górnym pasku) jest
zapamiętywany; zmiana wczytuje okno ponownie – projekt wideo ma autozapis, a przy
niewyeksportowanych zdjęciach lub nagraniach program najpierw zapyta.

Tłumaczenia działają jak gettext – kluczem jest polski tekst z kodu:

```js
import { tr } from "../i18n.js";
tr("Zapisz jako…");                       // → "Save as…"
tr`Wczytywanie ${i} z ${n}…`;             // klucz "Wczytywanie {} z {}…"
```

Angielskie teksty są w [src/lang/en.js](src/lang/en.js) (brak wpisu = tekst polski).
Statyczny HTML tłumaczy się sam przy starcie, a komunikaty błędów z Rusta korzystają
z makra `tr!("…", "…")`. Test `tests/web/i18n.test.js` pilnuje, żeby w wersji angielskiej
nie został żaden polski napis.

## Autorzy i wsparcie

- **Mateusz Wódkowski** – pomysł
- **Claude** – programowanie, design

Cut Cut jest darmowy. Jeśli Ci się przydaje, możesz postawić kawę: [coffee.to/czako](https://coffee.to/czako) ♥

## Licencja

Kod Cut Cut jest udostępniony na licencji [MIT](LICENSE). FFmpeg (GPLv3) jest osobnym
programem uruchamianym przez Cut Cut – zob. [FFmpeg i licencja](#ffmpeg-i-licencja).
Modele AI mają własne licencje (Apache-2.0 / MIT) – zob. [Usuwanie tła](#usuwanie-tła).
