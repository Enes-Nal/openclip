# Start the OpenCut editor and the yt-dlp download server together.
# Ctrl+C stops both.

$ErrorActionPreference = "Stop"

$repoRoot = Split-Path $PSScriptRoot -Parent
$webDir = Join-Path $repoRoot "apps\web"

Set-Location $webDir

# Ensure the editor can boot: next dev needs .env.local.
if (-not (Test-Path ".env.local")) {
    Write-Output "[dev] apps/web/.env.local missing - copying from .env.example"
    Copy-Item ".env.example" ".env.local"
}

# Install deps on first run.
if (-not (Test-Path "node_modules")) {
    Write-Output "[dev] Installing dependencies..."
    Push-Location $repoRoot
    try { & bun install } finally { Pop-Location }
}

$download = $null
try {
    Write-Output "[dev] Starting download server on http://localhost:8765"
    $download = Start-Process -FilePath "bun" `
        -ArgumentList "scripts/download-server.ts" `
        -WorkingDirectory $webDir -NoNewWindow -PassThru

    # Editor runs in the foreground; Ctrl+C stops it and the finally block
    # stops the download server too.
    Write-Output "[dev] Starting editor on http://localhost:3000"
    & bun run dev
}
finally {
    Write-Output ""
    Write-Output "[dev] Shutting down..."
    if ($download -and -not $download.HasExited) {
        Stop-Process -Id $download.Id -Force -ErrorAction SilentlyContinue
    }
}
