//! Native yt-dlp download server.
//!
//! A faithful Rust port of `apps/web/scripts/download-server.ts`. It exposes the
//! same localhost job API the editor's `media/download/client.ts` already talks
//! to, so the web UI needs zero changes:
//!
//!   GET  /health        -> { ok: true, ytdlp: boolean }
//!   POST /jobs { url }   -> { id }
//!   GET  /jobs/:id       -> { status, percent, title, error?, errorCode? }
//!   GET  /jobs/:id/file  -> finished MP4
//!   POST /rewrite { title } -> { caption } | { error, errorCode }
//!
//! `/rewrite` shells out to the Codex CLI (signed in with the user's ChatGPT
//! account) to turn a raw video title into a short caption in the user's style.
//! The style guide lives in a user-editable file (see `load_style`).
//!
//! Bundling this into the native process means one app instead of a separate
//! Bun sidecar, and gives us a Rust home for future native work (e.g. a Chrome
//! extension native-messaging host).

use std::collections::HashMap;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;

use axum::{
    body::{Body, Bytes},
    extract::{DefaultBodyLimit, Path, State},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    routing::{delete, get, post},
    Json, Router,
};
use serde::Serialize;
use serde_json::json;
use tokio::io::{AsyncBufReadExt, AsyncRead, BufReader};
use tokio::process::Command;
use tokio::sync::{Mutex, OnceCell};

const PORT: u16 = 8765;
const YTDLP_FORMAT: &str = "bestvideo[ext=mp4]+bestaudio[ext=m4a]/best[ext=mp4]/best";

/// On Windows, suppress the console window that would otherwise flash when we
/// spawn yt-dlp from a GUI process. (CREATE_NO_WINDOW)
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

fn ytdlp() -> Command {
    let mut cmd = Command::new("yt-dlp");
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd
}

/// The Codex CLI, used to rewrite titles into captions. On Windows it is
/// usually installed as `codex.cmd`; `Command::new("codex")` resolves either.
fn codex() -> Command {
    let mut cmd = Command::new(codex_bin());
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd
}

/// Overridable so the binary name/path can be pointed elsewhere without a
/// rebuild. On Windows the npm install ships `codex.cmd` (no `codex.exe`), and
/// Rust only runs `.cmd` when the extension is explicit, so default to that.
fn codex_bin() -> String {
    std::env::var("OPENCUT_CODEX_BIN").unwrap_or_else(|_| {
        if cfg!(windows) {
            "codex.cmd".to_string()
        } else {
            "codex".to_string()
        }
    })
}

#[derive(Clone, Serialize)]
struct Job {
    status: String,
    percent: f64,
    title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none", rename = "errorCode")]
    error_code: Option<String>,
    #[serde(skip)]
    path: PathBuf,
}

#[derive(Clone)]
struct AppState {
    jobs: Arc<Mutex<HashMap<String, Job>>>,
    ytdlp_probe: Arc<OnceCell<bool>>,
}

fn downloads_dir() -> PathBuf {
    std::env::temp_dir().join("opencut-downloads")
}

/// Where auto-exported clips are saved (the x.com extension writes here, and a
/// future upload-queue feature reads from here). Overridable via env var;
/// defaults to `<home>/.opencut/clips`.
fn clips_dir() -> PathBuf {
    if let Ok(explicit) = std::env::var("OPENCUT_CLIPS_DIR") {
        if !explicit.is_empty() {
            return PathBuf::from(explicit);
        }
    }
    let home = std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .unwrap_or_else(|_| ".".into());
    PathBuf::from(home).join(".opencut").join("clips")
}

/// Strip any directory components and characters that are illegal in filenames
/// so a caller can never write outside `clips_dir()`.
fn sanitize_clip_name(name: &str) -> String {
    let base = name.rsplit(['/', '\\']).next().unwrap_or(name);
    let cleaned: String = base
        .chars()
        .filter(|c| !matches!(c, '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|'))
        .collect();
    let trimmed = cleaned.trim().trim_start_matches('.').to_string();
    if trimmed.is_empty() {
        format!("clip-{}.mp4", uuid::Uuid::new_v4())
    } else if trimmed.to_ascii_lowercase().ends_with(".mp4") {
        trimmed
    } else {
        format!("{trimmed}.mp4")
    }
}

fn job_file_path(id: &str) -> PathBuf {
    downloads_dir().join(format!("{id}.mp4"))
}

/// Start the server on a dedicated thread with its own Tokio runtime so it is
/// fully decoupled from Tauri's event loop.
pub fn spawn_server() {
    std::thread::Builder::new()
        .name("download-server".into())
        .spawn(|| {
            let rt = tokio::runtime::Builder::new_multi_thread()
                .enable_all()
                .build()
                .expect("failed to build download-server runtime");
            rt.block_on(run_server());
        })
        .expect("failed to spawn download-server thread");
}

async fn run_server() {
    let state = AppState {
        jobs: Arc::new(Mutex::new(HashMap::new())),
        ytdlp_probe: Arc::new(OnceCell::new()),
    };

    // Spawning yt-dlp costs ~1.6s on Windows (the .exe self-extracts), which
    // blows the 1.5s timeout the client puts on /health. Whether the binary
    // exists can't change while we run, so probe once eagerly and reuse it.
    {
        let probe = state.ytdlp_probe.clone();
        tokio::spawn(async move {
            let _ = probe.get_or_init(probe_ytdlp).await;
        });
    }

    let app = Router::new()
        .route("/health", get(health).options(preflight))
        .route("/jobs", post(create_job).options(preflight))
        .route("/jobs/:id", get(get_job).options(preflight))
        .route("/jobs/:id/file", get(get_job_file).options(preflight))
        .route("/rewrite", post(rewrite).options(preflight))
        // Auto-exported clips (e.g. from the x.com Chrome extension) land here.
        // Videos are far bigger than axum's 2 MB default, so lift the limit.
        .route(
            "/save",
            post(save_clip)
                .options(preflight)
                .layer(DefaultBodyLimit::max(1024 * 1024 * 1024)),
        )
        .route("/clips", get(list_clips).options(preflight))
        .route("/clips/:name", get(get_clip).options(preflight))
        // Global template store (shared by the editor and the x.com extension so
        // templates aren't trapped in one browser's IndexedDB). Thumbnails are
        // embedded data URLs, so lift the body limit for saves.
        .route(
            "/templates",
            get(list_templates)
                .post(save_template)
                .options(preflight)
                .layer(DefaultBodyLimit::max(64 * 1024 * 1024)),
        )
        .route(
            "/templates/:id",
            delete(delete_template).options(preflight),
        )
        .with_state(state);

    let addr = std::net::SocketAddr::from(([127, 0, 0, 1], PORT));
    match tokio::net::TcpListener::bind(addr).await {
        Ok(listener) => {
            eprintln!("[download-server] listening on http://localhost:{PORT}");
            eprintln!("[download-server] downloads dir: {}", downloads_dir().display());
            if let Err(err) = axum::serve(listener, app).await {
                eprintln!("[download-server] serve error: {err}");
            }
        }
        Err(err) => {
            eprintln!(
                "[download-server] failed to bind port {PORT}: {err} \
                 (is another instance already running?)"
            );
        }
    }
}

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

async fn health(State(state): State<AppState>, headers: HeaderMap) -> Response {
    let ytdlp = *state.ytdlp_probe.get_or_init(probe_ytdlp).await;
    cors_json(&headers, StatusCode::OK, json!({ "ok": true, "ytdlp": ytdlp }))
}

#[derive(serde::Deserialize)]
struct CreateJobBody {
    url: Option<String>,
}

async fn create_job(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: String,
) -> Response {
    let parsed = match serde_json::from_str::<CreateJobBody>(&body) {
        Ok(parsed) => parsed,
        Err(_) => {
            return cors_json(
                &headers,
                StatusCode::BAD_REQUEST,
                json!({ "error": "Invalid JSON" }),
            );
        }
    };

    let url = match parsed.url {
        Some(url) if is_valid_http_url(&url) => url,
        _ => {
            return cors_json(
                &headers,
                StatusCode::BAD_REQUEST,
                json!({ "error": "A valid http(s) URL is required" }),
            );
        }
    };

    let id = uuid::Uuid::new_v4().to_string();
    let job = Job {
        status: "starting".into(),
        percent: 0.0,
        title: String::new(),
        error: None,
        error_code: None,
        path: job_file_path(&id),
    };
    state.jobs.lock().await.insert(id.clone(), job);

    let task_state = state.clone();
    let task_id = id.clone();
    tokio::spawn(async move {
        run_download(task_state, task_id, url).await;
    });

    cors_json(&headers, StatusCode::CREATED, json!({ "id": id }))
}

async fn get_job(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Response {
    let jobs = state.jobs.lock().await;
    match jobs.get(&id) {
        Some(job) => {
            let body = serde_json::to_value(job).unwrap_or_else(|_| json!({}));
            cors_json(&headers, StatusCode::OK, body)
        }
        None => cors_json(&headers, StatusCode::NOT_FOUND, json!({ "error": "Unknown job" })),
    }
}

async fn get_job_file(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Response {
    let path = {
        let jobs = state.jobs.lock().await;
        match jobs.get(&id) {
            None => {
                return cors_json(
                    &headers,
                    StatusCode::NOT_FOUND,
                    json!({ "error": "Unknown job" }),
                );
            }
            Some(job) if job.status != "done" => {
                return cors_json(
                    &headers,
                    StatusCode::CONFLICT,
                    json!({ "error": "Job is not finished" }),
                );
            }
            Some(job) => job.path.clone(),
        }
    };

    match tokio::fs::read(&path).await {
        Ok(bytes) => {
            let mut response = Response::new(Body::from(bytes));
            response
                .headers_mut()
                .insert(header::CONTENT_TYPE, HeaderValue::from_static("video/mp4"));
            apply_cors(response.headers_mut(), &headers);
            response
        }
        Err(_) => cors_json(
            &headers,
            StatusCode::NOT_FOUND,
            json!({ "error": "Downloaded file is missing" }),
        ),
    }
}

async fn preflight(headers: HeaderMap) -> Response {
    let mut response = Response::new(Body::empty());
    *response.status_mut() = StatusCode::NO_CONTENT;
    apply_cors(response.headers_mut(), &headers);
    response
}

#[derive(serde::Deserialize)]
struct RewriteBody {
    title: Option<String>,
}

async fn rewrite(headers: HeaderMap, body: String) -> Response {
    let parsed = match serde_json::from_str::<RewriteBody>(&body) {
        Ok(parsed) => parsed,
        Err(_) => {
            return cors_json(&headers, StatusCode::BAD_REQUEST, json!({ "error": "Invalid JSON" }));
        }
    };

    let title = parsed.title.unwrap_or_default();
    let title = title.trim();
    if title.is_empty() {
        return cors_json(
            &headers,
            StatusCode::BAD_REQUEST,
            json!({ "error": "A non-empty title is required" }),
        );
    }

    match rewrite_caption(title).await {
        Ok(caption) => cors_json(&headers, StatusCode::OK, json!({ "caption": caption })),
        Err(RewriteError::NotFound) => cors_json(
            &headers,
            StatusCode::SERVICE_UNAVAILABLE,
            json!({
                "error": "Codex CLI not found. Install it and run `codex login`.",
                "errorCode": "CODEX_NOT_FOUND",
            }),
        ),
        Err(RewriteError::Failed(message)) => cors_json(
            &headers,
            StatusCode::BAD_GATEWAY,
            json!({ "error": message, "errorCode": "REWRITE_FAILED" }),
        ),
    }
}

// ---------------------------------------------------------------------------
// Auto-exported clip storage
// ---------------------------------------------------------------------------

/// Save a finished clip. The raw MP4 bytes are the request body; the desired
/// file name comes from the `X-Clip-Name` header (falls back to a random name).
/// A unique suffix is added if the name already exists so nothing is clobbered.
async fn save_clip(headers: HeaderMap, body: Bytes) -> Response {
    if body.is_empty() {
        return cors_json(
            &headers,
            StatusCode::BAD_REQUEST,
            json!({ "error": "Empty clip body" }),
        );
    }

    let requested = headers
        .get("x-clip-name")
        .and_then(|value| value.to_str().ok())
        .unwrap_or("clip.mp4");
    let name = sanitize_clip_name(&percent_decode(requested));

    let dir = clips_dir();
    if let Err(err) = tokio::fs::create_dir_all(&dir).await {
        return cors_json(
            &headers,
            StatusCode::INTERNAL_SERVER_ERROR,
            json!({ "error": format!("Could not create clips dir: {err}") }),
        );
    }

    // Avoid overwriting an existing clip with the same name.
    let mut target = dir.join(&name);
    if target.exists() {
        let stem = name.strip_suffix(".mp4").unwrap_or(&name);
        let suffix = &uuid::Uuid::new_v4().to_string()[..8];
        target = dir.join(format!("{stem}-{suffix}.mp4"));
    }

    match tokio::fs::write(&target, &body).await {
        Ok(()) => cors_json(
            &headers,
            StatusCode::CREATED,
            json!({
                "ok": true,
                "name": target.file_name().and_then(|n| n.to_str()).unwrap_or(&name),
                "path": target.to_string_lossy(),
                "bytes": body.len(),
            }),
        ),
        Err(err) => cors_json(
            &headers,
            StatusCode::INTERNAL_SERVER_ERROR,
            json!({ "error": format!("Failed to write clip: {err}") }),
        ),
    }
}

/// List saved clips (newest first). Used by the future upload-queue feature and
/// handy for verifying `/save`.
async fn list_clips(headers: HeaderMap) -> Response {
    let dir = clips_dir();
    let mut entries = match tokio::fs::read_dir(&dir).await {
        Ok(entries) => entries,
        // No dir yet just means nothing has been saved.
        Err(_) => return cors_json(&headers, StatusCode::OK, json!({ "clips": [] })),
    };

    let mut clips: Vec<serde_json::Value> = Vec::new();
    while let Ok(Some(entry)) = entries.next_entry().await {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("mp4") {
            continue;
        }
        let metadata = entry.metadata().await.ok();
        let bytes = metadata.as_ref().map(|m| m.len()).unwrap_or(0);
        let modified = metadata
            .as_ref()
            .and_then(|m| m.modified().ok())
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        clips.push(json!({
            "name": entry.file_name().to_string_lossy(),
            "path": path.to_string_lossy(),
            "bytes": bytes,
            "modifiedMs": modified,
        }));
    }
    clips.sort_by(|a, b| {
        let am = a.get("modifiedMs").and_then(|v| v.as_u64()).unwrap_or(0);
        let bm = b.get("modifiedMs").and_then(|v| v.as_u64()).unwrap_or(0);
        bm.cmp(&am)
    });

    cors_json(&headers, StatusCode::OK, json!({ "clips": clips }))
}

/// Serve a saved clip's bytes so the upload-queue extension can fetch it.
async fn get_clip(headers: HeaderMap, Path(name): Path<String>) -> Response {
    let safe = sanitize_clip_name(&percent_decode(&name));
    let path = clips_dir().join(&safe);
    match tokio::fs::read(&path).await {
        Ok(bytes) => {
            let mut response = Response::new(Body::from(bytes));
            response
                .headers_mut()
                .insert(header::CONTENT_TYPE, HeaderValue::from_static("video/mp4"));
            apply_cors(response.headers_mut(), &headers);
            response
        }
        Err(_) => cors_json(&headers, StatusCode::NOT_FOUND, json!({ "error": "Clip not found" })),
    }
}

// ---------------------------------------------------------------------------
// Global template store
// ---------------------------------------------------------------------------

/// Where templates live so they're shared across the editor and the extension
/// (instead of being stuck in one browser's IndexedDB). One JSON file per
/// template, named `<id>.json`. Overridable via `OPENCUT_TEMPLATES_DIR`.
fn templates_dir() -> PathBuf {
    if let Ok(explicit) = std::env::var("OPENCUT_TEMPLATES_DIR") {
        if !explicit.is_empty() {
            return PathBuf::from(explicit);
        }
    }
    let home = std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .unwrap_or_else(|_| ".".into());
    PathBuf::from(home).join(".opencut").join("templates")
}

/// Template ids are UUIDs; keep only filename-safe chars so an id can never
/// escape `templates_dir()`.
fn sanitize_id(id: &str) -> String {
    id.chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'))
        .collect()
}

async fn list_templates(headers: HeaderMap) -> Response {
    let dir = templates_dir();
    let mut entries = match tokio::fs::read_dir(&dir).await {
        Ok(entries) => entries,
        Err(_) => return cors_json(&headers, StatusCode::OK, json!({ "templates": [] })),
    };

    let mut templates: Vec<serde_json::Value> = Vec::new();
    while let Ok(Some(entry)) = entries.next_entry().await {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("json") {
            continue;
        }
        if let Ok(text) = tokio::fs::read_to_string(&path).await {
            if let Ok(value) = serde_json::from_str::<serde_json::Value>(&text) {
                templates.push(value);
            }
        }
    }

    cors_json(&headers, StatusCode::OK, json!({ "templates": templates }))
}

async fn save_template(headers: HeaderMap, body: String) -> Response {
    let value = match serde_json::from_str::<serde_json::Value>(&body) {
        Ok(value) => value,
        Err(_) => {
            return cors_json(&headers, StatusCode::BAD_REQUEST, json!({ "error": "Invalid JSON" }));
        }
    };

    let id = value.get("id").and_then(|v| v.as_str()).unwrap_or("");
    let safe = sanitize_id(id);
    if safe.is_empty() {
        return cors_json(
            &headers,
            StatusCode::BAD_REQUEST,
            json!({ "error": "Template must have a valid id" }),
        );
    }

    let dir = templates_dir();
    if let Err(err) = tokio::fs::create_dir_all(&dir).await {
        return cors_json(
            &headers,
            StatusCode::INTERNAL_SERVER_ERROR,
            json!({ "error": format!("Could not create templates dir: {err}") }),
        );
    }

    match tokio::fs::write(dir.join(format!("{safe}.json")), body.as_bytes()).await {
        Ok(()) => cors_json(&headers, StatusCode::CREATED, json!({ "ok": true, "id": id })),
        Err(err) => cors_json(
            &headers,
            StatusCode::INTERNAL_SERVER_ERROR,
            json!({ "error": format!("Failed to write template: {err}") }),
        ),
    }
}

async fn delete_template(headers: HeaderMap, Path(id): Path<String>) -> Response {
    let safe = sanitize_id(&id);
    if safe.is_empty() {
        return cors_json(&headers, StatusCode::BAD_REQUEST, json!({ "error": "Invalid id" }));
    }
    let _ = tokio::fs::remove_file(templates_dir().join(format!("{safe}.json"))).await;
    cors_json(&headers, StatusCode::OK, json!({ "ok": true }))
}

// ---------------------------------------------------------------------------
// Codex caption rewriting
// ---------------------------------------------------------------------------

/// Compile-time default; also seeded to the user-editable file on first run.
const DEFAULT_STYLE: &str = include_str!("../style.md");

enum RewriteError {
    /// The `codex` binary isn't on PATH.
    NotFound,
    /// Codex ran but failed, timed out, or produced nothing usable.
    Failed(String),
}

/// Resolve the user-editable style file. `OPENCUT_STYLE_PATH` wins; otherwise
/// `<home>/.opencut/style.md`, seeded from `DEFAULT_STYLE` on first read.
fn style_file_path() -> Option<PathBuf> {
    if let Ok(explicit) = std::env::var("OPENCUT_STYLE_PATH") {
        if !explicit.is_empty() {
            return Some(PathBuf::from(explicit));
        }
    }
    let home = std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .ok()?;
    Some(PathBuf::from(home).join(".opencut").join("style.md"))
}

/// Read the style guide, seeding the default the first time. Falls back to the
/// embedded default if anything goes wrong so a rewrite never hard-fails here.
async fn load_style() -> String {
    let Some(path) = style_file_path() else {
        return DEFAULT_STYLE.to_string();
    };
    if let Ok(existing) = tokio::fs::read_to_string(&path).await {
        return existing;
    }
    if let Some(parent) = path.parent() {
        let _ = tokio::fs::create_dir_all(parent).await;
    }
    let _ = tokio::fs::write(&path, DEFAULT_STYLE).await;
    DEFAULT_STYLE.to_string()
}

async fn rewrite_caption(title: &str) -> Result<String, RewriteError> {
    let style = load_style().await;
    let prompt = format!("{style}\n\nTitle: {title}");

    // Codex writes its final message to `--output-last-message`, which is far
    // more reliable than scraping stdout. We feed the prompt over stdin (no
    // command-line escaping to worry about) and run read-only in a temp dir so
    // it never touches the project. `--ephemeral` skips session persistence.
    let out_path =
        std::env::temp_dir().join(format!("opencut-caption-{}.txt", uuid::Uuid::new_v4()));

    let spawned = codex()
        .arg("exec")
        .arg("--skip-git-repo-check")
        .arg("--sandbox")
        .arg("read-only")
        .arg("--ephemeral")
        .arg("--output-last-message")
        .arg(&out_path)
        .current_dir(std::env::temp_dir())
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn();

    let mut child = match spawned {
        Ok(child) => child,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            return Err(RewriteError::NotFound);
        }
        Err(err) => return Err(RewriteError::Failed(err.to_string())),
    };

    // Write the prompt, then close stdin so Codex stops waiting for input.
    if let Some(mut stdin) = child.stdin.take() {
        use tokio::io::AsyncWriteExt;
        let _ = stdin.write_all(prompt.as_bytes()).await;
        let _ = stdin.shutdown().await;
    }

    let output = match tokio::time::timeout(Duration::from_secs(90), child.wait_with_output()).await
    {
        Ok(Ok(output)) => output,
        Ok(Err(err)) => {
            let _ = tokio::fs::remove_file(&out_path).await;
            return Err(RewriteError::Failed(err.to_string()));
        }
        Err(_) => {
            let _ = tokio::fs::remove_file(&out_path).await;
            return Err(RewriteError::Failed("Codex timed out".into()));
        }
    };

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let tail = stderr.lines().rev().take(5).collect::<Vec<_>>();
        let tail = tail.into_iter().rev().collect::<Vec<_>>().join("\n");
        let _ = tokio::fs::remove_file(&out_path).await;
        return Err(RewriteError::Failed(format!(
            "Codex exited unsuccessfully.\n{tail}"
        )));
    }

    let raw = tokio::fs::read_to_string(&out_path).await.unwrap_or_default();
    let _ = tokio::fs::remove_file(&out_path).await;
    let caption = raw
        .trim()
        .trim_matches(|c| c == '"' || c == '\'' || c == '`')
        .trim()
        .to_string();

    if caption.is_empty() {
        return Err(RewriteError::Failed("Codex returned an empty caption".into()));
    }
    Ok(caption)
}

// ---------------------------------------------------------------------------
// yt-dlp orchestration
// ---------------------------------------------------------------------------

async fn probe_ytdlp() -> bool {
    match ytdlp()
        .arg("--version")
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .await
    {
        Ok(status) => status.success(),
        Err(_) => false,
    }
}

async fn fetch_title(url: &str) -> String {
    let child = ytdlp()
        .args(["--skip-download", "--no-playlist", "--print", "title"])
        .arg(url)
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn();

    let child = match child {
        Ok(child) => child,
        Err(_) => return String::new(),
    };

    match tokio::time::timeout(Duration::from_secs(15), child.wait_with_output()).await {
        Ok(Ok(output)) => String::from_utf8_lossy(&output.stdout)
            .lines()
            .next()
            .unwrap_or("")
            .trim()
            .to_string(),
        _ => String::new(),
    }
}

async fn run_download(state: AppState, id: String, url: String) {
    let _ = tokio::fs::create_dir_all(downloads_dir()).await;
    let out_path = job_file_path(&id);

    // Fetch the title in parallel; fill it in whenever it resolves.
    {
        let state = state.clone();
        let id = id.clone();
        let url = url.clone();
        tokio::spawn(async move {
            let title = fetch_title(&url).await;
            if let Some(job) = state.jobs.lock().await.get_mut(&id) {
                job.title = title;
            }
        });
    }

    let spawned = ytdlp()
        .args([
            "--format",
            YTDLP_FORMAT,
            "--merge-output-format",
            "mp4",
            "--no-playlist",
            "--newline",
            "--output",
        ])
        .arg(&out_path)
        .arg(&url)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn();

    let mut child = match spawned {
        Ok(child) => child,
        Err(err) => {
            if err.kind() == std::io::ErrorKind::NotFound {
                set_error(&state, &id, "YTDLP_NOT_FOUND", "yt-dlp was not found on PATH.".into())
                    .await;
            } else {
                set_error(&state, &id, "DOWNLOAD_FAILED", err.to_string()).await;
            }
            return;
        }
    };

    let output_lines: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();

    let mut readers = Vec::new();
    if let Some(stdout) = stdout {
        readers.push(tokio::spawn(consume(
            stdout,
            state.clone(),
            id.clone(),
            output_lines.clone(),
        )));
    }
    if let Some(stderr) = stderr {
        readers.push(tokio::spawn(consume(
            stderr,
            state.clone(),
            id.clone(),
            output_lines.clone(),
        )));
    }

    let status = child.wait().await;
    for reader in readers {
        let _ = reader.await;
    }

    let succeeded = matches!(&status, Ok(status) if status.success());
    if !succeeded {
        let tail = {
            let lines = output_lines.lock().await;
            let start = lines.len().saturating_sub(20);
            lines[start..].join("\n")
        };
        let code = status
            .ok()
            .and_then(|status| status.code())
            .map(|code| code.to_string())
            .unwrap_or_else(|| "unknown".into());
        set_error(
            &state,
            &id,
            "DOWNLOAD_FAILED",
            format!("yt-dlp exited with code {code}\n{tail}"),
        )
        .await;
        return;
    }

    if tokio::fs::metadata(&out_path).await.is_err() {
        set_error(
            &state,
            &id,
            "DOWNLOAD_FAILED",
            "yt-dlp finished but no output file was produced.".into(),
        )
        .await;
        return;
    }

    if let Some(job) = state.jobs.lock().await.get_mut(&id) {
        job.percent = 100.0;
        job.status = "done".into();
    }
}

async fn consume<R>(stream: R, state: AppState, id: String, output_lines: Arc<Mutex<Vec<String>>>)
where
    R: AsyncRead + Unpin,
{
    let mut lines = BufReader::new(stream).lines();
    while let Ok(Some(raw)) = lines.next_line().await {
        let line = raw.trim().to_string();
        if line.is_empty() {
            continue;
        }
        output_lines.lock().await.push(line.clone());
        if let Some(percent) = parse_progress(&line) {
            if let Some(job) = state.jobs.lock().await.get_mut(&id) {
                job.status = "downloading".into();
                job.percent = percent;
                if percent >= 100.0 {
                    job.status = "processing".into();
                }
            }
        }
    }
}

async fn set_error(state: &AppState, id: &str, code: &str, message: String) {
    if let Some(job) = state.jobs.lock().await.get_mut(id) {
        job.status = "error".into();
        job.error_code = Some(code.into());
        job.error = Some(message);
    }
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

/// Mirrors `parseProgressLine`: pull the percent out of `[download]  12.3% ...`.
fn parse_progress(line: &str) -> Option<f64> {
    let after = line.split_once("[download]")?.1.trim_start();
    let percent_pos = after.find('%')?;
    after[..percent_pos].trim().parse::<f64>().ok()
}

fn is_valid_http_url(url: &str) -> bool {
    url.starts_with("http://") || url.starts_with("https://")
}

/// Decode `%XX` percent-encoding (UTF-8) — the client percent-encodes the clip
/// name so unicode titles survive the latin-1 HTTP header. Invalid sequences are
/// passed through unchanged so this never panics on malformed input.
fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).ok();
            if let Some(byte) = hex.and_then(|h| u8::from_str_radix(h, 16).ok()) {
                out.push(byte);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn is_local_origin(origin: &str) -> bool {
    let Some(rest) = origin
        .strip_prefix("http://")
        .or_else(|| origin.strip_prefix("https://"))
    else {
        return false;
    };
    let (host, port) = match rest.split_once(':') {
        Some((host, port)) => (host, Some(port)),
        None => (rest, None),
    };
    if host != "localhost" && host != "127.0.0.1" {
        return false;
    }
    match port {
        None => true,
        Some(port) => !port.is_empty() && port.chars().all(|c| c.is_ascii_digit()),
    }
}

fn cors_origin(headers: &HeaderMap) -> HeaderValue {
    let origin = headers
        .get(header::ORIGIN)
        .and_then(|value| value.to_str().ok())
        .unwrap_or("");
    let allowed = if is_local_origin(origin) { origin } else { "null" };
    HeaderValue::from_str(allowed).unwrap_or_else(|_| HeaderValue::from_static("null"))
}

fn apply_cors(response_headers: &mut HeaderMap, request_headers: &HeaderMap) {
    response_headers.insert(
        header::ACCESS_CONTROL_ALLOW_ORIGIN,
        cors_origin(request_headers),
    );
    response_headers.insert(
        header::ACCESS_CONTROL_ALLOW_METHODS,
        HeaderValue::from_static("GET, POST, DELETE, OPTIONS"),
    );
    response_headers.insert(
        header::ACCESS_CONTROL_ALLOW_HEADERS,
        HeaderValue::from_static("Content-Type, X-Clip-Name"),
    );
}

fn cors_json(request_headers: &HeaderMap, status: StatusCode, body: serde_json::Value) -> Response {
    let mut response = (status, Json(body)).into_response();
    apply_cors(response.headers_mut(), request_headers);
    response
}
