# OpenClip launcher
# Starts the frontend dev server (hidden, background) and opens the native app.
# The native app embeds the download + Codex-rewrite server on port 8765.
# Don't run this directly — double-click "Launch OpenClip.cmd" next to it.

$ErrorActionPreference = 'SilentlyContinue'

$base    = $PSScriptRoot
$root    = Join-Path $base 'opencut-classic'
$webDir  = Join-Path $root 'apps\web'
$deskDir = Join-Path $root 'apps\desktop'
$exe     = Join-Path $root 'target\debug\opencut.exe'
$logDir  = Join-Path $env:TEMP 'openclip-launcher'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null

function Test-Port([int]$port) {
    return [bool](Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue)
}

# Resolve bun (PATH first, then the default install location).
$bun = (Get-Command bun -ErrorAction SilentlyContinue).Source
if (-not $bun) { $bun = Join-Path $env:USERPROFILE '.bun\bin\bun.exe' }

# 1) Frontend (localhost:3000) — start hidden only if it isn't already running.
if (-not (Test-Port 3000)) {
    Start-Process -FilePath $bun -ArgumentList 'run', 'dev' `
        -WorkingDirectory $webDir -WindowStyle Hidden `
        -RedirectStandardOutput (Join-Path $logDir 'web.out.log') `
        -RedirectStandardError  (Join-Path $logDir 'web.err.log')
}

# 2) Wait for the frontend to answer before opening the window (up to 90s).
for ($i = 0; $i -lt 90; $i++) {
    if (Test-Port 3000) { break }
    Start-Sleep -Seconds 1
}

# 3) Launch the native app. It starts its own server on 8765 (download + rewrite).
if (Test-Path $exe) {
    Start-Process -FilePath $exe -WorkingDirectory $deskDir
} else {
    # No compiled binary yet — build and run through tauri dev (also opens the app).
    $cargo = (Get-Command cargo -ErrorAction SilentlyContinue).Source
    if (-not $cargo) { $cargo = Join-Path $env:USERPROFILE '.cargo\bin\cargo.exe' }
    Start-Process -FilePath $cargo -ArgumentList 'tauri', 'dev' `
        -WorkingDirectory $deskDir -WindowStyle Hidden `
        -RedirectStandardOutput (Join-Path $logDir 'app.out.log') `
        -RedirectStandardError  (Join-Path $logDir 'app.err.log')
}
