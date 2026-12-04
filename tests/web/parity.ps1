# Zgodność podglądu z eksportem: te same klatki z kompozytora WebGL (headless Edge) i z FFmpeg.
#   .\tests\web\parity.ps1
# Projekt: 2 klipy-wzorce, korekcja kolorów, przejście wipeleft 1 s, strzałka na T1.
# Wynik (klatki podglądu, eksportu i różnicy ×8) zostaje w %TEMP%\cutcut-parity.
#   $env:CUTCUT_FFMPEG – ffmpeg.exe (domyślnie src-tauri/redist/ffmpeg.exe)
param([int]$TimeoutSec = 60)
$ErrorActionPreference = "Stop"

$Root = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
if (-not $env:CUTCUT_FFMPEG) { $env:CUTCUT_FFMPEG = Join-Path $Root "src-tauri\redist\ffmpeg.exe" }
& (Join-Path $PSScriptRoot "vd-fixtures.ps1")

$Edge = @(
    "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
    "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe"
) | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $Edge) { throw "Nie znaleziono Microsoft Edge" }

$Out = Join-Path ([IO.Path]::GetTempPath()) "cutcut-parity"
if (Test-Path $Out) { Remove-Item -Recurse -Force $Out }
New-Item -ItemType Directory $Out | Out-Null
$Json = Join-Path $Out "parity.json"
$PortFile = Join-Path $Out "port.txt"

$Server = Start-Process python -ArgumentList @("`"$PSScriptRoot\serve.py`"", "`"$Root`"", "`"$Json`"", "`"$PortFile`"") -PassThru -WindowStyle Hidden
$BrowserProc = $null
try {
    $deadline = (Get-Date).AddSeconds(10)
    while (-not (Test-Path $PortFile) -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 100 }
    $Port = (Get-Content $PortFile -ErrorAction Stop).Trim()
    $EdgeArgs = @(
        "--headless=new", "--no-first-run", "--no-default-browser-check", "--disable-extensions",
        "--autoplay-policy=no-user-gesture-required", "--user-data-dir=`"$Out\profile`"",
        "--use-angle=swiftshader", "--enable-unsafe-swiftshader",
        "http://127.0.0.1:$Port/tests/web/vd-parity.html"
    )
    $BrowserProc = Start-Process $Edge -ArgumentList $EdgeArgs -PassThru
    $deadline = (Get-Date).AddSeconds($TimeoutSec)
    while (-not (Test-Path $Json) -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 200 }
    if (-not (Test-Path $Json)) { throw "Brak klatek podglądu po $TimeoutSec s" }
}
finally {
    if ($BrowserProc -and -not $BrowserProc.HasExited) {
        try { & taskkill /PID $BrowserProc.Id /T /F 2>&1 | Out-Null } catch { }
    }
    if ($Server -and -not $Server.HasExited) { Stop-Process -Id $Server.Id -Force }
    Start-Sleep -Milliseconds 300
    Remove-Item -Recurse -Force (Join-Path $Out "profile") -ErrorAction SilentlyContinue
}

$env:CUTCUT_PARITY = $Json
$env:CUTCUT_PARITY_BASE = $PSScriptRoot
Push-Location (Join-Path $Root "src-tauri")
try {
    # cargo pisze postęp na stderr – w PowerShell 5.1 to nie błąd.
    $ErrorActionPreference = "Continue"
    cargo test --quiet parity_frames -- --ignored --nocapture 2>&1 | ForEach-Object { "$_" } |
        Where-Object { $_ -match "^t=|panicked|podgląd różni|błąd strony|test result" }
    $code = $LASTEXITCODE
}
finally { Pop-Location }
Write-Output "Klatki: $Out"
exit $code
