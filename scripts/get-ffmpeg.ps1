# Pobiera FFmpeg (kompilacja Gyan „essentials”, przypięta wersja) do src-tauri\redist\ffmpeg.exe.
# Uruchom raz przed pierwszym `cargo build` – plik trafia do instalatora obok cut-cut.exe.

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"

$Version = "9.1"
$Url = "https://github.com/GyanD/codexffmpeg/releases/download/$Version/ffmpeg-$Version-essentials_build.zip"
$Sha256 = "b9bbbb3acece000cbeec994f856649354e52c773807841e78908374b24d658fd"

$Redist = Join-Path $PSScriptRoot "..\src-tauri\redist"
$Exe = Join-Path $Redist "ffmpeg.exe"
$License = Join-Path $Redist "FFMPEG-LICENSE.txt"

if ((Test-Path $Exe) -and (Test-Path $License) -and -not $args.Contains("-Force")) {
    Write-Host "FFmpeg już jest: $Exe"
    exit 0
}

$Tmp = Join-Path ([IO.Path]::GetTempPath()) "cutcut-ffmpeg-$Version"
New-Item -ItemType Directory -Force $Tmp | Out-Null
$Zip = Join-Path $Tmp "ffmpeg.zip"

Write-Host "Pobieranie FFmpeg $Version…"
Invoke-WebRequest -Uri $Url -OutFile $Zip

$Actual = (Get-FileHash -Algorithm SHA256 $Zip).Hash.ToLowerInvariant()
if ($Actual -ne $Sha256) {
    Remove-Item $Zip -Force
    throw "Niezgodna suma SHA-256 pobranego FFmpeg ($Actual) – przerwano."
}

$Out = Join-Path $Tmp "x"
if (Test-Path $Out) { Remove-Item -Recurse -Force $Out }
Expand-Archive -Path $Zip -DestinationPath $Out
$Root = Get-ChildItem $Out -Directory | Select-Object -First 1

New-Item -ItemType Directory -Force $Redist | Out-Null
Copy-Item (Join-Path $Root.FullName "bin\ffmpeg.exe") $Exe -Force
Copy-Item (Join-Path $Root.FullName "LICENSE") $License -Force
Remove-Item -Recurse -Force $Tmp

Write-Host "Gotowe: $Exe"
