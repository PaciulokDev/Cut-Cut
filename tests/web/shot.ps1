# Zrzut ekranu strony testowej w headless Edge (czas wirtualny – klatki <video> mogą nie zdążyć się wczytać).
#   .\tests\web\shot.ps1 -Page "vd-shot.html?files=C:/a.mp4" -Out shot.png [-Gpu]
param(
    [Parameter(Mandatory)] [string]$Page,
    [Parameter(Mandatory)] [string]$Out,
    [int]$Width = 1280,
    [int]$Height = 800,
    [int]$WaitMs = 4000,
    [switch]$Gpu
)
$ErrorActionPreference = "Stop"

$Root = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
$Edge = @(
    "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
    "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe"
) | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $Edge) { throw "Nie znaleziono Microsoft Edge" }

$Tmp = Join-Path ([IO.Path]::GetTempPath()) ("cutcut-shot-" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory $Tmp | Out-Null
$PortFile = Join-Path $Tmp "port.txt"
$Server = Start-Process python -ArgumentList @("`"$PSScriptRoot\serve.py`"", "`"$Root`"", "`"$Tmp\result.txt`"", "`"$PortFile`"") -PassThru -WindowStyle Hidden
try {
    $deadline = (Get-Date).AddSeconds(10)
    while (-not (Test-Path $PortFile) -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 100 }
    $Port = (Get-Content $PortFile -ErrorAction Stop).Trim()
    $OutPath = if ([IO.Path]::IsPathRooted($Out)) { $Out } else { Join-Path (Get-Location).Path $Out }
    $EdgeArgs = @(
        "--headless=new", "--no-first-run", "--disable-extensions", "--hide-scrollbars",
        "--user-data-dir=`"$Tmp\profile`"", "--window-size=$Width,$Height",
        "--virtual-time-budget=$WaitMs", "--screenshot=`"$OutPath`""
    )
    if ($Gpu) { $EdgeArgs += @("--use-angle=swiftshader", "--enable-unsafe-swiftshader") } else { $EdgeArgs += "--disable-gpu" }
    $EdgeArgs += "http://127.0.0.1:$Port/tests/web/$Page"
    $p = Start-Process $Edge -ArgumentList $EdgeArgs -PassThru -Wait
    if (-not (Test-Path $OutPath)) { throw "Brak zrzutu $OutPath" }
    Write-Output $OutPath
}
finally {
    if ($Server -and -not $Server.HasExited) { Stop-Process -Id $Server.Id -Force }
    Remove-Item -Recurse -Force $Tmp -ErrorAction SilentlyContinue
}
