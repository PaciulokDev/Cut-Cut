# Uruchamia testy interfejsu (tests/web/*.test.js) w headless Edge.
#   .\tests\web\run.ps1                  – wszystkie
#   .\tests\web\run.ps1 -Test timeline   – wybrane (lista po przecinku, bez .test.js)
#   -Gpu                                 – WebGL przez SwiftShader (testy obszaru Wideo/Zdjęcia)
param(
    [string[]]$Test = @(),
    [switch]$Gpu,
    [int]$TimeoutSec = 90
)
$ErrorActionPreference = "Stop"

$Root = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
$Test = ($Test -join ",")
if (-not $Test) {
    $Test = (Get-ChildItem (Join-Path $PSScriptRoot "*.test.js") | ForEach-Object { $_.Name -replace "\.test\.js$", "" }) -join ","
}

$Edge = @(
    "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
    "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe"
) | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $Edge) { throw "Nie znaleziono Microsoft Edge" }

$Tmp = Join-Path ([IO.Path]::GetTempPath()) ("cutcut-web-" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory $Tmp | Out-Null
$ResultFile = Join-Path $Tmp "result.txt"
$PortFile = Join-Path $Tmp "port.txt"

$Server = Start-Process python -ArgumentList @("`"$PSScriptRoot\serve.py`"", "`"$Root`"", "`"$ResultFile`"", "`"$PortFile`"") -PassThru -WindowStyle Hidden
$BrowserProc = $null
try {
    $deadline = (Get-Date).AddSeconds(10)
    while (-not (Test-Path $PortFile) -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 100 }
    $Port = (Get-Content $PortFile -ErrorAction Stop).Trim()

    $Url = "http://127.0.0.1:$Port/tests/web/index.html?t=$Test"
    $EdgeArgs = @(
        "--headless=new", "--no-first-run", "--no-default-browser-check", "--disable-extensions",
        "--autoplay-policy=no-user-gesture-required", "--user-data-dir=`"$Tmp\profile`"",
        # Sztuczny mikrofon (ton testowy) i automatyczna zgoda – testy nagrywania.
        "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"
    )
    if ($Gpu) { $EdgeArgs += @("--use-angle=swiftshader", "--enable-unsafe-swiftshader") } else { $EdgeArgs += "--disable-gpu" }
    $EdgeArgs += $Url
    $BrowserProc = Start-Process $Edge -ArgumentList $EdgeArgs -PassThru

    $deadline = (Get-Date).AddSeconds($TimeoutSec)
    while (-not (Test-Path $ResultFile) -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 200 }
    if (-not (Test-Path $ResultFile)) { throw "Brak wyniku testów po $TimeoutSec s ($Url)" }

    $Result = Get-Content $ResultFile -Encoding UTF8
    $Result | ForEach-Object { Write-Output $_ }
    if (($Result -match "^FAIL") -or -not ($Result -match "^DONE")) { $code = 1 } else { $code = 0 }
}
finally {
    if ($BrowserProc -and -not $BrowserProc.HasExited) {
        # Edge uruchamia procesy potomne – zamykamy całe drzewo.
        # Część procesów potomnych może już nie istnieć – to nie jest błąd testów.
        try { & taskkill /PID $BrowserProc.Id /T /F 2>&1 | Out-Null } catch { }
    }
    if ($Server -and -not $Server.HasExited) { Stop-Process -Id $Server.Id -Force }
    Start-Sleep -Milliseconds 300
    Remove-Item -Recurse -Force $Tmp -ErrorAction SilentlyContinue
}
exit $code
