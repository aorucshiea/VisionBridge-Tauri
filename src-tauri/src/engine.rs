//! Local model engine (llama.cpp) manager.
//!
//! Lets the user download a self-contained llama.cpp Windows runtime and GGUF
//! models (optionally with a vision `mmproj`), then start/stop `llama-server`
//! as a local OpenAI-compatible endpoint the app can talk to directly — no
//! Ollama / LM Studio required.
//!
//! Storage defaults to `D:\VisionBridge-Engine` when a D: drive exists (large
//! model files should not land on the system drive), otherwise
//! `%APPDATA%/vision-bridge/engine`. An explicit `engineDir` in settings wins.

use serde::Serialize;
use serde_json::{json, Value};
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter};

#[cfg(windows)]
use std::os::windows::process::CommandExt;
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

const DEFAULT_PORT: u16 = 18080;
const RUNTIME_ASSET_SUFFIX: &str = "-bin-win-cpu-x64.zip";

pub struct EngineState {
    pub running: Mutex<Option<Running>>,
    pub cancel: Arc<AtomicBool>,
    pub busy: Arc<AtomicBool>,
}

pub struct Running {
    pub child: Child,
    pub info: RunningInfo,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunningInfo {
    pub pid: u32,
    pub port: u16,
    pub model: String,
    pub model_file: String,
    pub mmproj_file: Option<String>,
    pub started_at: u64,
    pub alias: String,
    pub base_url: String,
}

impl Default for EngineState {
    fn default() -> Self {
        Self {
            running: Mutex::new(None),
            cancel: Arc::new(AtomicBool::new(false)),
            busy: Arc::new(AtomicBool::new(false)),
        }
    }
}

impl EngineState {
    /// Kill the running llama-server, if any. Used by `engine_stop` and on exit.
    pub fn stop_running(&self) {
        if let Some(mut r) = self.running.lock().unwrap().take() {
            let _ = r.child.kill();
            let _ = r.child.wait();
        }
    }
}

// ---------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------
pub fn engine_root() -> PathBuf {
    let configured = crate::settings::load()
        .get("engineDir")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    if !configured.is_empty() {
        return PathBuf::from(configured);
    }
    if Path::new("D:\\").is_dir() {
        return PathBuf::from("D:\\VisionBridge-Engine");
    }
    crate::settings::data_dir().join("engine")
}

fn bin_dir(root: &Path) -> PathBuf { root.join("bin").join("llama") }
fn models_dir(root: &Path) -> PathBuf { root.join("models") }
fn downloads_dir(root: &Path) -> PathBuf { root.join("downloads") }
fn logs_dir(root: &Path) -> PathBuf { root.join("logs") }
fn runtime_json(root: &Path) -> PathBuf { root.join("bin").join("runtime.json") }

fn ensure_dirs(root: &Path) {
    let _ = fs::create_dir_all(bin_dir(root));
    let _ = fs::create_dir_all(models_dir(root));
    let _ = fs::create_dir_all(downloads_dir(root));
    let _ = fs::create_dir_all(logs_dir(root));
}

fn safe_name(name: &str) -> String {
    Path::new(name)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_string()
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn find_server_exe(root: &Path) -> Option<PathBuf> {
    // Fast path: path recorded in runtime.json.
    if let Ok(text) = fs::read_to_string(runtime_json(root)) {
        if let Ok(v) = serde_json::from_str::<Value>(&text) {
            if let Some(rel) = v.get("serverExe").and_then(|x| x.as_str()) {
                let p = root.join(rel);
                if p.is_file() {
                    return Some(p);
                }
            }
        }
    }
    // Slow path: scan the bin directory (extracted archives may nest a folder).
    fn walk(dir: &Path, depth: usize) -> Option<PathBuf> {
        if depth > 5 || !dir.is_dir() {
            return None;
        }
        let entries = fs::read_dir(dir).ok()?;
        let mut subdirs = Vec::new();
        for e in entries.flatten() {
            let p = e.path();
            if p.is_file() {
                if p.file_name().and_then(|n| n.to_str()).map(|n| n.eq_ignore_ascii_case("llama-server.exe")).unwrap_or(false) {
                    return Some(p);
                }
            } else if p.is_dir() {
                subdirs.push(p);
            }
        }
        for d in subdirs {
            if let Some(hit) = walk(&d, depth + 1) {
                return Some(hit);
            }
        }
        None
    }
    walk(&bin_dir(root), 0)
}

fn read_meta(file: &str) -> Option<Value> {
    let root = engine_root();
    let path = models_dir(&root).join(format!("{file}.meta.json"));
    fs::read_to_string(path).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok())
}

fn emit_progress(app: &AppHandle, payload: Value) {
    let _ = app.emit("engine-progress", payload);
}

fn file_size_human(bytes: u64) -> String {
    if bytes >= 1024 * 1024 * 1024 {
        format!("{:.2} GB", bytes as f64 / (1024.0 * 1024.0 * 1024.0))
    } else {
        format!("{:.1} MB", bytes as f64 / (1024.0 * 1024.0))
    }
}

// ---------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------
#[tauri::command]
pub fn engine_status(state: tauri::State<'_, EngineState>) -> Value {
    let root = engine_root();
    ensure_dirs(&root);
    let server = find_server_exe(&root);
    let meta = fs::read_to_string(runtime_json(&root))
        .ok()
        .and_then(|t| serde_json::from_str::<Value>(&t).ok());

    let mut models: Vec<Value> = Vec::new();
    if let Ok(rd) = fs::read_dir(models_dir(&root)) {
        // First collect mmproj candidates so unpaired models can borrow one.
        let mut mmproj_files: Vec<String> = Vec::new();
        for e in rd.flatten() {
            let name = e.file_name().to_string_lossy().to_string();
            if name.to_lowercase().contains("mmproj") && name.to_lowercase().ends_with(".gguf") {
                mmproj_files.push(name);
            }
        }
        if let Ok(rd2) = fs::read_dir(models_dir(&root)) {
            for e in rd2.flatten() {
                let name = e.file_name().to_string_lossy().to_string();
                let lower = name.to_lowercase();
                if lower.contains("mmproj") || !lower.ends_with(".gguf") || lower.ends_with(".part") {
                    continue;
                }
                let size = e.metadata().map(|m| m.len()).unwrap_or(0);
                let meta_file = format!("{name}.meta.json");
                let meta_text = fs::read_to_string(models_dir(&root).join(&meta_file)).ok();
                let has_meta = meta_text.is_some();
                let m: Value = meta_text
                    .and_then(|t| serde_json::from_str::<Value>(&t).ok())
                    .unwrap_or(Value::Null);
                let mut kind = m.get("kind").and_then(|v| v.as_str()).unwrap_or("").to_string();
                if kind.is_empty() {
                    kind = if lower.contains("vl") || lower.contains("vision") || lower.contains("llava") || lower.contains("minicpm") {
                        "vision".to_string()
                    } else {
                        "text".to_string()
                    };
                }
                let mut mmproj = m.get("mmproj").and_then(|v| v.as_str()).unwrap_or("").to_string();
                // Only borrow an unpaired mmproj for user-dropped vision-looking files;
                // models downloaded through the catalog carry their own exact pairing.
                if mmproj.is_empty() && !has_meta && kind == "vision" {
                    if let Some(first) = mmproj_files.first() {
                        mmproj = first.clone();
                    }
                }
                if !mmproj.is_empty() && !models_dir(&root).join(&mmproj).is_file() {
                    mmproj.clear();
                }
                let display = m.get("name").and_then(|v| v.as_str()).unwrap_or("").to_string();
                let source = m.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
                let downloaded_at = m.get("downloadedAt").and_then(|v| v.as_u64()).unwrap_or_else(|| {
                    e.metadata().ok().and_then(|x| x.modified().ok()).and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_millis() as u64).unwrap_or(0)
                });
                models.push(json!({
                    "file": name,
                    "name": if display.is_empty() { name.trim_end_matches(".gguf").to_string() } else { display },
                    "kind": kind,
                    "size": size,
                    "mmproj": if mmproj.is_empty() { Value::Null } else { Value::String(mmproj) },
                    "source": source,
                    "downloadedAt": downloaded_at,
                }));
            }
        }
    }
    models.sort_by(|a, b| b["downloadedAt"].as_u64().unwrap_or(0).cmp(&a["downloadedAt"].as_u64().unwrap_or(0)));

    let running = state.running.lock().unwrap().as_ref().map(|r| r.info.clone());
    let running = match running {
        Some(r) => serde_json::to_value(r).unwrap_or(Value::Null),
        None => Value::Null,
    };

    json!({
        "root": root.to_string_lossy(),
        "modelsDir": models_dir(&root).to_string_lossy(),
        "serverExe": server.as_ref().map(|p| p.to_string_lossy().to_string()),
        "runtime": {
            "installed": server.is_some(),
            "tag": meta.as_ref().and_then(|m| m.get("tag")).and_then(|v| v.as_str()),
            "asset": meta.as_ref().and_then(|m| m.get("asset")).and_then(|v| v.as_str()),
            "installedAt": meta.as_ref().and_then(|m| m.get("installedAt")).and_then(|v| v.as_u64()),
        },
        "running": running,
        "defaultPort": DEFAULT_PORT,
        "models": models,
    })
}

// ---------------------------------------------------------------------------
// Download helpers (blocking reqwest, streamed to disk with progress events)
// ---------------------------------------------------------------------------
fn download_to_file(
    app: &AppHandle,
    cancel: &AtomicBool,
    task: &str,
    id: &str,
    urls: &[String],
    dest: &Path,
    total_hint: u64,
) -> Result<u64, String> {
    if urls.is_empty() {
        return Err("没有可用的下载地址".into());
    }
    let client = reqwest::blocking::Client::builder()
        .user_agent("VisionBridge/0.1 (+local-engine)")
        .connect_timeout(Duration::from_secs(20))
        .timeout(Duration::from_secs(6 * 3600))
        .build()
        .map_err(|e| format!("HTTP 客户端初始化失败: {e}"))?;

    let mut last_err = String::new();
    for url in urls {
        if cancel.load(Ordering::SeqCst) {
            let _ = fs::remove_file(dest);
            return Err("cancelled".into());
        }
        emit_progress(app, json!({
            "task": task, "id": id, "stage": "connecting",
            "downloaded": 0, "total": total_hint, "percent": 0.0, "message": url
        }));
        let resp = match client.get(url).send() {
            Ok(r) if r.status().is_success() => r,
            Ok(r) => { last_err = format!("HTTP {}", r.status()); continue; }
            Err(e) => { last_err = e.to_string(); continue; }
        };
        let content_length = resp.content_length();
        let total = content_length.unwrap_or(total_hint);
        let mut file = match File::create(dest) {
            Ok(f) => f,
            Err(e) => return Err(format!("无法创建文件: {e}")),
        };
        let mut reader = resp;
        let mut buf = vec![0u8; 128 * 1024];
        let mut downloaded: u64 = 0;
        let mut last_emit = Instant::now() - Duration::from_millis(500);
        let mut io_failed: Option<String> = None;
        loop {
            if cancel.load(Ordering::SeqCst) {
                drop(file);
                let _ = fs::remove_file(dest);
                return Err("cancelled".into());
            }
            match reader.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
                    if let Err(e) = file.write_all(&buf[..n]) {
                        return Err(format!("写入失败: {e}"));
                    }
                    downloaded += n as u64;
                    if last_emit.elapsed() >= Duration::from_millis(180) {
                        let pct = if total > 0 { (downloaded as f64 * 100.0 / total as f64).min(99.9) } else { 0.0 };
                        emit_progress(app, json!({
                            "task": task, "id": id, "stage": "downloading",
                            "downloaded": downloaded, "total": total, "percent": pct
                        }));
                        last_emit = Instant::now();
                    }
                }
                Err(e) => { io_failed = Some(e.to_string()); break; }
            }
        }
        let _ = file.flush();
        drop(file);
        if let Some(e) = io_failed {
            last_err = e;
            let _ = fs::remove_file(dest);
            continue;
        }
        // A truncated stream may end cleanly with fewer bytes than promised.
        // Only trust a server-provided Content-Length (our size hint is rounded).
        if let Some(cl) = content_length {
            if downloaded < cl {
                last_err = format!("连接提前中断 ({}/{})", downloaded, cl);
                let _ = fs::remove_file(dest);
                continue;
            }
        }
        emit_progress(app, json!({
            "task": task, "id": id, "stage": "downloading",
            "downloaded": downloaded, "total": if total > 0 { total } else { downloaded }, "percent": 100.0
        }));
        return Ok(downloaded);
    }
    Err(if last_err.is_empty() { "下载失败".into() } else { format!("下载失败: {last_err}") })
}

// ---------------------------------------------------------------------------
// Runtime download (llama.cpp release → engine/bin/llama)
// ---------------------------------------------------------------------------
#[tauri::command]
pub fn engine_download_runtime(app: AppHandle, state: tauri::State<'_, EngineState>) -> Result<(), String> {
    if state.busy.swap(true, Ordering::SeqCst) {
        return Err("已有下载任务正在进行，请等待完成或先取消".into());
    }
    state.cancel.store(false, Ordering::SeqCst);
    let cancel = state.cancel.clone();
    let busy = state.busy.clone();
    let app2 = app.clone();
    std::thread::spawn(move || {
        let res = do_download_runtime(&app2, &cancel);
        match res {
            Ok((tag, asset)) => emit_progress(&app2, json!({
                "task": "runtime", "id": "runtime", "stage": "done",
                "downloaded": 1, "total": 1, "percent": 100.0, "message": format!("{tag} · {asset}")
            })),
            Err(e) if e == "cancelled" => emit_progress(&app2, json!({
                "task": "runtime", "id": "runtime", "stage": "cancelled", "message": "已取消"
            })),
            Err(e) => emit_progress(&app2, json!({
                "task": "runtime", "id": "runtime", "stage": "error", "message": e
            })),
        }
        busy.store(false, Ordering::SeqCst);
    });
    Ok(())
}

fn do_download_runtime(app: &AppHandle, cancel: &AtomicBool) -> Result<(String, String), String> {
    let root = engine_root();
    ensure_dirs(&root);
    emit_progress(app, json!({
        "task": "runtime", "id": "runtime", "stage": "connecting",
        "downloaded": 0, "total": 0, "percent": 0.0, "message": "查询 llama.cpp 最新版本…"
    }));

    let api = reqwest::blocking::Client::builder()
        .user_agent("VisionBridge/0.1 (+local-engine)")
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(40))
        .build()
        .map_err(|e| format!("HTTP 客户端初始化失败: {e}"))?;
    let releases: Vec<Value> = api
        .get("https://api.github.com/repos/ggml-org/llama.cpp/releases?per_page=12")
        .header("Accept", "application/vnd.github+json")
        .send()
        .map_err(|e| format!("无法获取 llama.cpp 发布信息: {e}"))?
        .json()
        .map_err(|e| format!("解析发布信息失败: {e}"))?;

    // Latest releases may be tag-only (no binaries) — pick the newest one
    // that actually ships the Windows CPU x64 archive.
    let mut chosen: Option<(String, String, String, u64)> = None; // tag, asset, url, size
    'outer: for rel in &releases {
        let tag = rel.get("tag_name").and_then(|v| v.as_str()).unwrap_or("").to_string();
        if let Some(assets) = rel.get("assets").and_then(|v| v.as_array()) {
            for a in assets {
                let name = a.get("name").and_then(|v| v.as_str()).unwrap_or("");
                if name.ends_with(RUNTIME_ASSET_SUFFIX) {
                    let url = a.get("browser_download_url").and_then(|v| v.as_str()).unwrap_or("").to_string();
                    let size = a.get("size").and_then(|v| v.as_u64()).unwrap_or(0);
                    if !url.is_empty() {
                        chosen = Some((tag, name.to_string(), url, size));
                        break 'outer;
                    }
                }
            }
        }
    }
    let (tag, asset, url, size) = chosen.ok_or_else(|| "没有在 llama.cpp 发布中找到 Windows CPU 版运行库".to_string())?;

    let zip_path = downloads_dir(&root).join("llama-runtime.zip");
    emit_progress(app, json!({
        "task": "runtime", "id": "runtime", "stage": "connecting",
        "downloaded": 0, "total": size, "percent": 0.0, "message": format!("准备下载 {tag} ({})", file_size_human(size))
    }));
    // GitHub release downloads can be very slow on some networks; try the
    // common GitHub proxies first and fall back to the direct URL last.
    let proxy1 = format!("https://gh-proxy.com/{url}");
    let proxy2 = format!("https://ghproxy.net/{url}");
    let urls = vec![proxy1, proxy2, url];
    download_to_file(app, cancel, "runtime", "runtime", &urls, &zip_path, size)?;

    // Extract
    emit_progress(app, json!({
        "task": "runtime", "id": "runtime", "stage": "extracting",
        "downloaded": size, "total": size, "percent": 100.0, "message": "解压运行库…"
    }));
    let target_dir = bin_dir(&root);
    let _ = fs::remove_dir_all(&target_dir);
    fs::create_dir_all(&target_dir).map_err(|e| format!("无法创建目录: {e}"))?;

    let zf = File::open(&zip_path).map_err(|e| format!("打开压缩包失败: {e}"))?;
    let mut archive = zip::ZipArchive::new(zf).map_err(|e| format!("解析压缩包失败: {e}"))?;
    for i in 0..archive.len() {
        if cancel.load(Ordering::SeqCst) {
            return Err("cancelled".into());
        }
        let mut entry = archive.by_index(i).map_err(|e| format!("读取压缩包条目失败: {e}"))?;
        let Some(rel) = entry.enclosed_name().map(|p| p.to_path_buf()) else { continue };
        let out_path = target_dir.join(&rel);
        if entry.is_dir() {
            let _ = fs::create_dir_all(&out_path);
            continue;
        }
        if let Some(parent) = out_path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        let mut out = File::create(&out_path).map_err(|e| format!("写入 {} 失败: {e}", out_path.display()))?;
        std::io::copy(&mut entry, &mut out).map_err(|e| format!("解压失败: {e}"))?;
    }
    drop(archive);
    let _ = fs::remove_file(&zip_path);

    let server = find_server_exe(&root).ok_or_else(|| "解压完成但未找到 llama-server.exe".to_string())?;
    let rel_server = server
        .strip_prefix(&root)
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_else(|_| server.to_string_lossy().to_string());
    let meta = json!({
        "tag": tag,
        "asset": asset,
        "serverExe": rel_server,
        "installedAt": now_ms(),
    });
    if let Some(parent) = runtime_json(&root).parent() {
        let _ = fs::create_dir_all(parent);
    }
    fs::write(runtime_json(&root), serde_json::to_string_pretty(&meta).unwrap_or_default())
        .map_err(|e| format!("保存运行库信息失败: {e}"))?;
    Ok((tag, asset))
}

// ---------------------------------------------------------------------------
// Model download
// ---------------------------------------------------------------------------
#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadModelArgs {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub filename: String,
    #[serde(default)]
    pub urls: Vec<String>,
    #[serde(default)]
    pub size: Option<u64>,
    #[serde(default)]
    pub mmproj_filename: Option<String>,
    #[serde(default)]
    pub mmproj_urls: Option<Vec<String>>,
    #[serde(default)]
    pub mmproj_size: Option<u64>,
}

#[tauri::command]
pub fn engine_download_model(app: AppHandle, state: tauri::State<'_, EngineState>, args: DownloadModelArgs) -> Result<(), String> {
    if state.busy.swap(true, Ordering::SeqCst) {
        return Err("已有下载任务正在进行，请等待完成或先取消".into());
    }
    state.cancel.store(false, Ordering::SeqCst);
    let cancel = state.cancel.clone();
    let busy = state.busy.clone();
    let app2 = app.clone();
    std::thread::spawn(move || {
        let res = do_download_model(&app2, &cancel, args.clone());
        match res {
            Ok(()) => emit_progress(&app2, json!({
                "task": "model", "id": args.id, "stage": "done",
                "filename": args.filename, "downloaded": 1, "total": 1, "percent": 100.0
            })),
            Err(e) if e == "cancelled" => emit_progress(&app2, json!({
                "task": "model", "id": args.id, "stage": "cancelled", "filename": args.filename, "message": "已取消"
            })),
            Err(e) => emit_progress(&app2, json!({
                "task": "model", "id": args.id, "stage": "error", "filename": args.filename, "message": e
            })),
        }
        busy.store(false, Ordering::SeqCst);
    });
    Ok(())
}

fn do_download_model(app: &AppHandle, cancel: &AtomicBool, args: DownloadModelArgs) -> Result<(), String> {
    let root = engine_root();
    ensure_dirs(&root);
    let dir = models_dir(&root);
    let filename = safe_name(&args.filename);
    if filename.is_empty() || !filename.to_lowercase().ends_with(".gguf") {
        return Err("模型文件名无效".into());
    }
    let main_path = dir.join(&filename);
    let main_part = dir.join(format!("{filename}.part"));
    let expected_main = args.size.unwrap_or(0);
    // The catalog size is rounded to 0.1 MiB, so allow a small tolerance
    // instead of re-downloading a complete file just because it is a few bytes short.
    let looks_complete = |path: &Path, expected: u64| -> bool {
        fs::metadata(path).map(|m| expected == 0 || m.len() >= expected.saturating_mul(98) / 100).unwrap_or(false)
    };
    let need_main = !looks_complete(&main_path, expected_main);

    let mut mmproj_name: Option<String> = None;
    if need_main {
        emit_progress(app, json!({
            "task": "model", "id": args.id, "stage": "connecting", "filename": filename,
            "downloaded": 0, "total": expected_main, "percent": 0.0, "message": format!("下载 {}", args.name)
        }));
        download_to_file(app, cancel, "model", &args.id, &args.urls, &main_part, expected_main)?;
        fs::rename(&main_part, &main_path).map_err(|e| format!("保存模型失败: {e}"))?;
    }

    if let (Some(mm_file), Some(mm_urls)) = (args.mmproj_filename.as_ref(), args.mmproj_urls.as_ref()) {
        let mm_name = safe_name(mm_file);
        if !mm_name.is_empty() {
            let mm_path = dir.join(&mm_name);
            let expected_mm = args.mmproj_size.unwrap_or(0);
            let need_mm = !looks_complete(&mm_path, expected_mm);
            if need_mm {
                let mm_part = dir.join(format!("{mm_name}.part"));
                emit_progress(app, json!({
                    "task": "model", "id": args.id, "stage": "connecting", "filename": mm_name,
                    "downloaded": 0, "total": expected_mm, "percent": 0.0, "message": "下载视觉投影文件 (mmproj)"
                }));
                download_to_file(app, cancel, "model", &args.id, mm_urls, &mm_part, expected_mm)?;
                fs::rename(&mm_part, &mm_path).map_err(|e| format!("保存 mmproj 失败: {e}"))?;
            }
            mmproj_name = Some(mm_name);
        }
    }

    let meta = json!({
        "id": args.id,
        "name": args.name,
        "kind": if args.kind == "vision" { "vision" } else { "text" },
        "mmproj": mmproj_name,
        "downloadedAt": now_ms(),
    });
    fs::write(dir.join(format!("{filename}.meta.json")), serde_json::to_string_pretty(&meta).unwrap_or_default())
        .map_err(|e| format!("写入模型信息失败: {e}"))?;
    Ok(())
}

#[tauri::command]
pub fn engine_cancel_download(state: tauri::State<'_, EngineState>) {
    state.cancel.store(true, Ordering::SeqCst);
}

// ---------------------------------------------------------------------------
// Start / stop llama-server
// ---------------------------------------------------------------------------
fn free_port(preferred: u16) -> u16 {
    for p in preferred..preferred.saturating_add(12) {
        if TcpListener::bind(("127.0.0.1", p)).is_ok() {
            return p;
        }
    }
    preferred
}

#[tauri::command]
pub fn engine_start(
    state: tauri::State<'_, EngineState>,
    model_file: String,
    mmproj: Option<String>,
    port: Option<u16>,
    ctx_size: Option<u32>,
) -> Result<Value, String> {
    let root = engine_root();
    ensure_dirs(&root);
    let server = find_server_exe(&root).ok_or_else(|| "尚未安装引擎运行库，请先下载运行库".to_string())?;
    let file = safe_name(&model_file);
    let model_path = models_dir(&root).join(&file);
    if !model_path.is_file() {
        return Err(format!("模型文件不存在: {file}"));
    }

    // Resolve the vision projection file: explicit arg → sidecar meta → none.
    let mut mm_name: Option<String> = mmproj.map(|s| safe_name(&s)).filter(|s| !s.is_empty());
    if mm_name.is_none() {
        if let Some(meta) = read_meta(&file) {
            if let Some(m) = meta.get("mmproj").and_then(|v| v.as_str()) {
                if !m.trim().is_empty() {
                    mm_name = Some(safe_name(m));
                }
            }
        }
    }
    let mm_path = mm_name.as_ref().map(|m| models_dir(&root).join(m)).filter(|p| p.is_file());
    if mm_name.is_some() && mm_path.is_none() {
        mm_name = None;
    }

    // Stop any previous instance first.
    state.stop_running();

    let chosen_port = free_port(port.unwrap_or(DEFAULT_PORT));
    let ctx = ctx_size.unwrap_or(4096).clamp(1024, 32768);
    let stem = file.trim_end_matches(".gguf").to_string();
    let alias = stem.clone();

    let log_path = logs_dir(&root).join("llama-server.log");
    let log_file = OpenOptions::new().create(true).append(true).open(&log_path).map_err(|e| format!("无法打开日志文件: {e}"))?;
    let log_err = log_file.try_clone().map_err(|e| format!("无法复制日志句柄: {e}"))?;

    let mut cmd = Command::new(&server);
    cmd.arg("-m").arg(&model_path);
    if let Some(mp) = &mm_path {
        cmd.arg("--mmproj").arg(mp);
    }
    cmd.arg("--host").arg("127.0.0.1")
        .arg("--port").arg(chosen_port.to_string())
        .arg("-c").arg(ctx.to_string())
        .arg("--alias").arg(&alias)
        .arg("--jinja")
        .stdin(Stdio::null())
        .stdout(Stdio::from(log_file))
        .stderr(Stdio::from(log_err));
    if let Some(dir) = server.parent() {
        cmd.current_dir(dir);
    }
    #[cfg(windows)]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let child = cmd.spawn().map_err(|e| format!("启动 llama-server 失败: {e}"))?;
    let info = RunningInfo {
        pid: child.id(),
        port: chosen_port,
        model: alias.clone(),
        model_file: file.clone(),
        mmproj_file: mm_name.clone(),
        started_at: now_ms(),
        alias: alias.clone(),
        base_url: format!("http://127.0.0.1:{chosen_port}"),
    };
    *state.running.lock().unwrap() = Some(Running { child, info: info.clone() });
    Ok(serde_json::to_value(info).unwrap_or(Value::Null))
}

#[tauri::command]
pub fn engine_stop(state: tauri::State<'_, EngineState>) -> Value {
    state.stop_running();
    json!({ "ok": true })
}

#[tauri::command]
pub fn engine_delete_model(state: tauri::State<'_, EngineState>, file: String) -> Result<(), String> {
    let root = engine_root();
    let name = safe_name(&file);
    if name.is_empty() {
        return Err("文件名无效".into());
    }
    // Stop the engine first if it is serving this model.
    {
        let mut guard = state.running.lock().unwrap();
        let matches = guard.as_ref().map(|r| r.info.model_file == name).unwrap_or(false);
        if matches {
            if let Some(mut r) = guard.take() {
                let _ = r.child.kill();
                let _ = r.child.wait();
            }
        }
    }
    let dir = models_dir(&root);
    let meta = read_meta(&name);
    let _ = fs::remove_file(dir.join(&name));
    let _ = fs::remove_file(dir.join(format!("{name}.meta.json")));
    if let Some(mm) = meta.and_then(|m| m.get("mmproj").and_then(|v| v.as_str()).map(|s| s.to_string())) {
        if !mm.is_empty() {
            // Only delete mmproj when no other model references it.
            let referenced = fs::read_dir(&dir).ok().map(|rd| {
                rd.flatten().any(|e| {
                    let n = e.file_name().to_string_lossy().to_string();
                    if n == format!("{name}.meta.json") || !n.ends_with(".meta.json") { return false; }
                    fs::read_to_string(e.path()).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok())
                        .and_then(|v| v.get("mmproj").and_then(|x| x.as_str()).map(|s| s == mm)).unwrap_or(false)
                })
            }).unwrap_or(false);
            if !referenced {
                let _ = fs::remove_file(dir.join(&mm));
            }
        }
    }
    Ok(())
}

#[tauri::command]
pub fn engine_open_dir() -> Result<(), String> {
    let root = engine_root();
    ensure_dirs(&root);
    Command::new("explorer")
        .arg(&root)
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("打开目录失败: {e}"))
}

/// Log tail helper so the UI can show why llama-server failed to start.
#[tauri::command]
pub fn engine_log_tail(lines: Option<usize>) -> String {
    let root = engine_root();
    let n = lines.unwrap_or(20).clamp(1, 200);
    let text = fs::read_to_string(logs_dir(&root).join("llama-server.log")).unwrap_or_default();
    let all: Vec<&str> = text.lines().collect();
    let start = all.len().saturating_sub(n);
    all[start..].join("\n")
}