# Pliki testowe obszaru Wideo w tests/web/vd-fixtures/ (katalog ignorowany przez git).
#   $env:CUTCUT_FFMPEG – ścieżka do ffmpeg.exe (domyślnie src-tauri/redist/ffmpeg.exe)
#   -Force – utwórz ponownie, nawet gdy pliki już są
param([switch]$Force)
$ErrorActionPreference = "Stop"

$Root = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
$Ffmpeg = if ($env:CUTCUT_FFMPEG) { $env:CUTCUT_FFMPEG } else { Join-Path $Root "src-tauri\redist\ffmpeg.exe" }
if (-not (Test-Path $Ffmpeg)) { throw "Brak FFmpeg: $Ffmpeg (ustaw CUTCUT_FFMPEG albo uruchom scripts/get-ffmpeg.ps1)" }

$Dir = Join-Path $PSScriptRoot "vd-fixtures"
New-Item -ItemType Directory -Force $Dir | Out-Null

function Make([string]$name, [string[]]$ffArgs) {
    $out = Join-Path $Dir $name
    if ((Test-Path $out) -and -not $Force) { return }
    & $Ffmpeg -hide_banner -loglevel error -y @ffArgs $out
    if ($LASTEXITCODE -ne 0) { throw "FFmpeg nie utworzył $name" }
    Write-Output "utworzono $name"
}

$V = @("-c:v", "libx264", "-pix_fmt", "yuv420p", "-g", "12", "-preset", "veryfast", "-movflags", "+faststart")
Make "red.mp4" (@("-f", "lavfi", "-i", "color=red:s=320x180:r=30:d=2", "-f", "lavfi", "-i", "sine=frequency=440:duration=2") + $V + @("-c:a", "aac", "-shortest"))
Make "blue.mp4" (@("-f", "lavfi", "-i", "color=blue:s=320x180:r=30:d=2") + $V)
# Wzorce do testu zgodności podglądu z eksportem (parity.ps1): wiele kolorów i ruch.
Make "pattern.mp4" (@("-f", "lavfi", "-i", "testsrc2=s=320x180:r=30:d=2") + $V)
Make "pattern2.mp4" (@("-f", "lavfi", "-i", "testsrc=s=320x180:r=30:d=2") + $V)
Make "red.jpg" @("-f", "lavfi", "-i", "color=red:s=320x180", "-frames:v", "1", "-update", "1")
