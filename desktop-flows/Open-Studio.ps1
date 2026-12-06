# Opens the Desktop Flows studio: starts the local server (hidden) if it is not running, then opens the page.
#   Open-Studio.ps1             start if needed, open http://127.0.0.1:<port>/
#   Open-Studio.ps1 -NoBrowser  start if needed only
#   Open-Studio.ps1 -Stop       stop the studio server
# The port comes from config.json (else config.example.json, else 4790). Logs: %LOCALAPPDATA%\desktop-flows\.
param([int]$Port = 0, [switch]$NoBrowser, [switch]$Stop)
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$cli = Join-Path $root 'bin\desktop-flow.js'

if (-not $Port) {
    $Port = 4790
    $cfg = @((Join-Path $root 'config.json'), (Join-Path $root 'config.example.json')) | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
    if ($cfg) { try { $c = Get-Content -LiteralPath $cfg -Raw | ConvertFrom-Json; if ($c.port) { $Port = [int]$c.port } } catch { } }
}
$url = "http://127.0.0.1:$Port/"

function Test-Studio {
    try { return (Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 -Uri ($url + 'api/health')).StatusCode -eq 200 } catch { return $false }
}

function Get-StudioProcess {
    Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" |
        Where-Object { $_.CommandLine -and $_.CommandLine.Contains('desktop-flow.js') -and $_.CommandLine -match '\bserve\b' }
}

if ($Stop) {
    $procs = @(Get-StudioProcess)
    foreach ($p in $procs) { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue }
    "Stopped $($procs.Count) studio process(es)."
    return
}

if (-not (Test-Studio)) {
    $node = (Get-Command node -ErrorAction SilentlyContinue | Select-Object -First 1).Source
    if (-not $node) { throw 'Node.js 20 or later is needed (node was not found on PATH).' }
    $logDir = Join-Path $env:LOCALAPPDATA 'desktop-flows'
    New-Item -ItemType Directory -Force -Path $logDir | Out-Null
    Start-Process -FilePath $node -ArgumentList ('"' + $cli + '" serve --port ' + $Port) -WorkingDirectory $root -WindowStyle Hidden `
        -RedirectStandardOutput (Join-Path $logDir 'studio.log') -RedirectStandardError (Join-Path $logDir 'studio.err') | Out-Null
    $watch = [Diagnostics.Stopwatch]::StartNew()
    while (-not (Test-Studio) -and $watch.ElapsedMilliseconds -lt 15000) { Start-Sleep -Milliseconds 300 }
    if (-not (Test-Studio)) { throw ('The studio did not start; see ' + (Join-Path $logDir 'studio.err')) }
}
if (-not $NoBrowser) { Start-Process $url }
"Desktop Flows studio: $url"
