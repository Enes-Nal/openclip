# Desktop

The OpenClip native desktop app, built with [Tauri](https://tauri.app) (Rust).

It opens the OpenCut editor (the `apps/web` Next.js app) in a native window and
runs a **native Rust yt-dlp download server** in-process on `localhost:8765` —
the same job API the web app already talks to, so the editor needs no changes.
This replaces the separate Bun `download-server.ts` sidecar.

## Getting started (Windows)

**1. Install Rust:**

```powershell
powershell -ExecutionPolicy Bypass -File .\script\setup-rust.ps1
```

**2. Install the MSVC C++ build tools** (required to compile any Rust on
Windows). Install "Desktop development with C++":

```powershell
winget install --id Microsoft.VisualStudio.2022.BuildTools --override "--wait --quiet --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"
```

Or download the installer from
<https://visualstudio.microsoft.com/visual-cpp-build-tools/> and check the
"Desktop development with C++" workload.

**3. Install the Tauri CLI and generate app icons:**

```powershell
powershell -ExecutionPolicy Bypass -File .\apps\desktop\script\setup-tauri.ps1
```

**4. Run the app (dev):**

```bash
bun run dev:desktop
```

This starts the Next.js editor dev server, opens the native window pointed at
it, and serves the yt-dlp download API from Rust. `yt-dlp` and `ffmpeg` must be
on `PATH`.

## Layout

- `src/main.rs` — Tauri entry point; boots the download server, opens the window.
- `src/download.rs` — native Rust port of `apps/web/scripts/download-server.ts`.
- `tauri.conf.json` — window + build config. `beforeDevCommand` launches the
  Next dev server; `devUrl` points the window at `http://localhost:3000`.
- `capabilities/` — Tauri v2 permission grants for the main window.
- `dist/` — production placeholder shell (see below).
- `app-icon.png` — 1024×1024 source icon; `cargo tauri icon` expands it into
  `icons/`.

## Known limitations / next steps

- **Production packaging is not wired yet.** The editor is a Next.js
  `output: "standalone"` server app, so it can't be a static Tauri frontend.
  A packaged `.exe` needs the Next standalone server bundled as a Tauri
  **sidecar** and started on launch. Until then, `dist/` shows a placeholder in
  release builds and dev mode is the supported path.
- **Chrome extension bridge** (the reason this is native): the Rust process is
  the intended home for a native-messaging host. Not implemented yet.
