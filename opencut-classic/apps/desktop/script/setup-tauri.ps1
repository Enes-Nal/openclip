# Installs the Tauri CLI and generates the app icons.
# Prerequisites: script/setup-rust.ps1 (Rust) and the MSVC C++ build tools.

$ErrorActionPreference = "Stop"

$cargoBin = Join-Path $env:USERPROFILE ".cargo\bin"
if (Test-Path $cargoBin) {
    $env:PATH = "$cargoBin;$env:PATH"
}

if (-not (Get-Command cargo -ErrorAction SilentlyContinue)) {
    Write-Output "cargo not found. Run script/setup-rust.ps1 first, then reopen your shell."
    exit 1
}

if (-not (Get-Command cargo-tauri -ErrorAction SilentlyContinue)) {
    Write-Output "Installing tauri-cli (this compiles from source and takes a few minutes)..."
    cargo install tauri-cli --version "^2" --locked
} else {
    Write-Output "tauri-cli already installed: $(cargo tauri --version)"
}

$desktopDir = Split-Path $PSScriptRoot -Parent
Push-Location $desktopDir
try {
    Write-Output "Generating icons from app-icon.png..."
    cargo tauri icon app-icon.png
} finally {
    Pop-Location
}

Write-Output ""
Write-Output "Desktop tooling ready. Run: bun run dev:desktop"
