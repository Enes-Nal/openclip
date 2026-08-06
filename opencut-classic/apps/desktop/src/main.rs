// Prevents an extra console window on Windows in release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod download;

fn main() {
    // Start the native yt-dlp download server (replaces the Bun sidecar).
    // Runs on its own thread + runtime so it is independent of the UI loop.
    download::spawn_server();

    tauri::Builder::default()
        .run(tauri::generate_context!())
        .expect("error while running the OpenClip application");
}
