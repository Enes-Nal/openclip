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
    body::Body,
    extract::{Path, State},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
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
        HeaderValue::from_static("GET, POST, OPTIONS"),
    );
    response_headers.insert(
        header::ACCESS_CONTROL_ALLOW_HEADERS,
        HeaderValue::from_static("Content-Type"),
    );
}

fn cors_json(request_headers: &HeaderMap, status: StatusCode, body: serde_json::Value) -> Response {
    let mut response = (status, Json(body)).into_response();
    apply_cors(response.headers_mut(), request_headers);
    response
}
