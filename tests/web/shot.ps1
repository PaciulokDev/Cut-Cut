# Zrzut ekranu sceny z tests/web/shot.html (headless Edge).
#   .\tests\web\shot.ps1 -Scene audio -Out C:\tmp\audio.png
param(
    [string]$Scene = "audio",
    [Parameter(Mandatory = $true)][string]$Out,
    [int]$Width = 1400,
    [int]$Height = 860
)
$ErrorActionPreference = "Stop"

$Root = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
$Edge = @(
    "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
    "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe"
) | Where-Object { Test-Path $_ } | Select-Object -First 1

$Tmp = Join-Path ([IO.Path]::GetTempPath()) ("cutcut-shot-" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory $Tmp | Out-Null
$PortFile = Join-Path $Tmp "port.txt"
$Server = Start-Process python -ArgumentList @("`"$PSScriptRoot\serve.py`"", "`"$Root`"", "`"$Tmp\unused.txt`"", "`"$PortFile`"") -PassThru -WindowStyle Hidden
try {
    $deadline = (Get-Date).AddSeconds(10)
    while (-not (Test-Path $PortFile) -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 100 }
    $Port = (Get-Content $PortFile).Trim()
    $Url = "http://127.0.0.1:$Port/tests/web/shot.html?scene=$Scene"
    $OutFull = [IO.Path]::GetFullPath($Out)
    $EdgeArgs = @(
        "--headless=new", "--no-first-run", "--disable-extensions", "--hide-scrollbars",
        "--use-angle=swiftshader", "--enable-unsafe-swiftshader",
        "--user-data-dir=`"$Tmp\profile`"", "--window-size=$Width,$Height",
        "--virtual-time-budget=20000", "--screenshot=`"$OutFull`"", $Url
    )
    Start-Process $Edge -ArgumentList $EdgeArgs -Wait -WindowStyle Hidden
    if (-not (Test-Path $OutFull)) { throw "Nie powstał zrzut $OutFull" }
    Write-Output $OutFull
}
finally {
    if ($Server -and -not $Server.HasExited) { Stop-Process -Id $Server.Id -Force }
    Start-Sleep -Milliseconds 300
    Remove-Item -Recurse -Force $Tmp -ErrorAction SilentlyContinue
}
