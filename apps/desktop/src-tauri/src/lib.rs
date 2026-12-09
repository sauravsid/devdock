//! devdock: run each project's dev services in terminals, from one window and the menu bar.
//!
//! Layout:
//! - `config`: projects/services, stored in the app config dir (never in your repos)
//! - `runner`: PTY processes, output scrollback, status + health checks
//! - `tray`:   menu bar icon and menu
//! - this file: Tauri commands (the UI's API) and app lifecycle

mod cloudflare;
mod config;
mod control;
mod docker;
mod runner;
mod share;
mod tray;
mod tunnel;

use config::{AppConfig, DetectedScript, Project, TunnelSettings};
use runner::{key, Leftover, RuntimeInfo, Runner, Scrollback, Status};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager, RunEvent, State, WindowEvent};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

pub struct AppState {
    pub config: Mutex<AppConfig>,
    pub config_dir: PathBuf,
    pub runner: Arc<Runner>,
    /// Tunnel name + ingress cloudflared was last started with (see tunnel::ensure).
    pub tunnel_ingress: Mutex<String>,
    /// Auto (follow tunneled services), or forced on/off from the UI.
    pub tunnel_mode: Mutex<tunnel::TunnelMode>,
    /// Set when projects.json couldn't be loaded; shown once in the UI.
    pub startup_warning: Mutex<Option<String>>,
}

type CmdResult<T> = Result<T, String>;

/// How long a dependency gets to become healthy (first builds can be slow).
const DEPENDENCY_TIMEOUT: Duration = Duration::from_secs(120);

// ---------- shared logic (used by commands and the tray) ----------

/// Start a service, first starting its `dependsOn` services and waiting for them
/// to be up. Blocks while waiting, so never call it on the main thread.
pub(crate) fn start_service_inner(
    state: &AppState,
    project_id: &str,
    service_id: &str,
    cols: u16,
    rows: u16,
) -> CmdResult<()> {
    start_with_deps(state, project_id, service_id, cols, rows, &mut Vec::new())?;
    tunnel::ensure(state);
    Ok(())
}

/// `chain` is the services currently waiting on their deps, to detect cycles.
fn start_with_deps(
    state: &AppState,
    project_id: &str,
    service_id: &str,
    cols: u16,
    rows: u16,
    chain: &mut Vec<String>,
) -> CmdResult<()> {
    let cfg = state.config.lock().unwrap().clone();
    let (project, service) = cfg
        .find(project_id, service_id)
        .ok_or_else(|| "service not found".to_string())?;
    if !Path::new(&project.path).is_dir() {
        return Err(format!("project folder not found: {}", project.path));
    }
    if chain.iter().any(|id| id == service_id) {
        return Err(format!("dependency cycle involving {}", service.name));
    }
    chain.push(service_id.to_string());
    let k = key(project_id, service_id);
    for dep_id in &service.depends_on {
        let dep = project
            .services
            .iter()
            .find(|s| &s.id == dep_id)
            .ok_or_else(|| format!("{} depends on a service that no longer exists", service.name))?;
        let dep_key = key(project_id, dep_id);
        if !state.runner.status(&dep_key).is_alive() {
            start_with_deps(state, project_id, dep_id, cols, rows, chain)?;
        }
        if dep.is_task() {
            state.runner.note(&k, &format!("waiting for {} to finish…", dep.name));
            wait_until_done(state, &dep_key, &dep.name)?;
        } else {
            state.runner.note(&k, &format!("waiting for {} to be ready…", dep.name));
            wait_until_up(state, &dep_key, &dep.name)?;
        }
    }
    chain.pop();
    // Quick tunnel / ngrok: get the public URL first, so ${TUNNEL_HOST} is the real host.
    let mut service = service.clone();
    if let Some(host) = share::start(state, project, &service) {
        service.public_host = Some(host);
    }
    state.runner.start(project, &service, cols, rows).map_err(|e| e.to_string())
}

/// Healthy if it has a port, Running if it doesn't (nothing better to check).
fn wait_until_up(state: &AppState, k: &str, name: &str) -> CmdResult<()> {
    let deadline = Instant::now() + DEPENDENCY_TIMEOUT;
    loop {
        match state.runner.status(k) {
            Status::Healthy | Status::Running => return Ok(()),
            Status::Starting | Status::Unhealthy => {}
            _ => return Err(format!("{name} stopped before it was ready")),
        }
        if Instant::now() > deadline {
            return Err(format!("{name} wasn't ready after {}s", DEPENDENCY_TIMEOUT.as_secs()));
        }
        std::thread::sleep(Duration::from_millis(200));
    }
}

/// A task dependency (e.g. codegen) must finish with exit code 0.
fn wait_until_done(state: &AppState, k: &str, name: &str) -> CmdResult<()> {
    loop {
        match state.runner.status(k) {
            Status::Exited => return Ok(()),
            s if s.is_alive() => std::thread::sleep(Duration::from_millis(200)),
            _ => return Err(format!("{name} failed")),
        }
    }
}

/// Run blocking work (waiting on deps, ports, processes) off the main thread.
async fn blocking<T: Send + 'static>(
    app: AppHandle,
    f: impl FnOnce(&AppState) -> CmdResult<T> + Send + 'static,
) -> CmdResult<T> {
    tauri::async_runtime::spawn_blocking(move || f(&app.state::<AppState>()))
        .await
        .map_err(|e| e.to_string())?
}

pub(crate) fn start_project_inner(state: &AppState, project_id: &str, cols: u16, rows: u16) -> CmdResult<()> {
    let services: Vec<String> = {
        let cfg = state.config.lock().unwrap();
        let project = cfg.projects.iter().find(|p| p.id == project_id).ok_or("project not found")?;
        // Tasks (builds, tests) run only when asked for, not with the rest.
        project.services.iter().filter(|s| !s.is_task()).map(|s| s.id.clone()).collect()
    };
    let mut errors = vec![];
    for service_id in services {
        if state.runner.status(&key(project_id, &service_id)).is_alive() {
            continue;
        }
        if let Err(e) = start_service_inner(state, project_id, &service_id, cols, rows) {
            errors.push(e);
        }
    }
    if errors.is_empty() { Ok(()) } else { Err(errors.join("; ")) }
}

pub(crate) fn stop_project_inner(state: &AppState, project_id: &str) {
    let prefix = format!("{project_id}/");
    for info in state.runner.snapshot() {
        if info.key.starts_with(&prefix) && info.status.is_alive() {
            let _ = state.runner.stop(&info.key);
        }
    }
}

/// ⌥⌘D: hide the window if it's in front, otherwise bring it up.
fn toggle_main_window(app: &AppHandle) {
    let Some(w) = app.get_webview_window("main") else { return };
    if w.is_visible().unwrap_or(false) && w.is_focused().unwrap_or(false) {
        let _ = w.hide();
    } else {
        show_main_window(app);
    }
}

pub(crate) fn show_main_window(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

fn persist(state: &AppState, app: &AppHandle) -> CmdResult<AppConfig> {
    let cfg = state.config.lock().unwrap().clone();
    config::save(&state.config_dir, &cfg).map_err(|e| e.to_string())?;
    tray::refresh(app);
    // The ingress may have changed; restarting cloudflared waits, so not on this thread.
    let app = app.clone();
    std::thread::spawn(move || tunnel::ensure(&app.state::<AppState>()));
    Ok(cfg)
}

/// Public hostnames must be valid, need a port, and be unique across all projects
/// (cloudflared would silently send a duplicate to the first match).
fn validate_public_hosts(project: &Project, cfg: &AppConfig) -> CmdResult<()> {
    let others: Vec<&str> = cfg
        .projects
        .iter()
        .filter(|p| p.id != project.id)
        .flat_map(|p| &p.services)
        .filter_map(|s| s.public_host.as_deref())
        .collect();
    let mut seen = Vec::new();
    for s in &project.services {
        let Some(host) = s.public_host.as_deref() else { continue };
        if !config::valid_hostname(host) {
            return Err(format!("\"{host}\" isn't a valid hostname (lowercase, like app.dev.example.com)"));
        }
        if s.port.is_none() {
            return Err(format!("{} needs a port to be exposed through the tunnel", s.name));
        }
        if others.contains(&host) || seen.contains(&host) {
            return Err(format!("{host} is already used by another service"));
        }
        seen.push(host);
    }
    Ok(())
}

// ---------- commands ----------

#[tauri::command]
fn take_startup_warning(state: State<'_, AppState>) -> Option<String> {
    state.startup_warning.lock().unwrap().take()
}

#[tauri::command]
fn get_config(state: State<'_, AppState>) -> AppConfig {
    state.config.lock().unwrap().clone()
}

#[tauri::command]
fn save_project(app: AppHandle, state: State<'_, AppState>, project: Project) -> CmdResult<AppConfig> {
    if project.id.trim().is_empty() || project.name.trim().is_empty() {
        return Err("project needs an id and a name".into());
    }
    {
        let mut cfg = state.config.lock().unwrap();
        validate_public_hosts(&project, &cfg)?;
        match cfg.projects.iter_mut().find(|p| p.id == project.id) {
            Some(existing) => *existing = project,
            None => cfg.projects.push(project),
        }
    }
    persist(&state, &app)
}

#[tauri::command]
fn delete_project(app: AppHandle, state: State<'_, AppState>, project_id: String) -> CmdResult<AppConfig> {
    stop_project_inner(&state, &project_id);
    state.config.lock().unwrap().projects.retain(|p| p.id != project_id);
    persist(&state, &app)
}

#[tauri::command]
fn reorder_projects(app: AppHandle, state: State<'_, AppState>, ids: Vec<String>) -> CmdResult<AppConfig> {
    {
        let mut cfg = state.config.lock().unwrap();
        cfg.projects.sort_by_key(|p| ids.iter().position(|id| *id == p.id).unwrap_or(usize::MAX));
    }
    persist(&state, &app)
}

/// Post a macOS notification when a service crashes while devdock isn't in front,
/// since the red dot is easy to miss with the window hidden.
fn notify_crashes(app: &AppHandle) {
    use tauri::Listener;
    use tauri_plugin_notification::NotificationExt;
    let handle = app.clone();
    app.listen("service-status", move |event| {
        let Ok(info) = serde_json::from_str::<serde_json::Value>(event.payload()) else { return };
        let crashed = info["status"] == "crashed";
        if !crashed && info["status"] != "exited" {
            return;
        }
        let in_front = handle
            .get_webview_window("main")
            .map(|w| w.is_visible().unwrap_or(false) && w.is_focused().unwrap_or(false))
            .unwrap_or(false);
        if in_front {
            return;
        }
        let k = info["key"].as_str().unwrap_or_default();
        let state = handle.state::<AppState>();
        let (name, task) = {
            let cfg = state.config.lock().unwrap();
            cfg.projects
                .iter()
                .flat_map(|p| p.services.iter().map(move |s| (p, s)))
                .find(|(p, s)| key(&p.id, &s.id) == k)
                .map(|(p, s)| (format!("{} › {}", p.name, s.name), s.is_task()))
        }
        .unwrap_or_else(|| (if k == tunnel::tunnel_key() { "Tunnel".into() } else { k.to_string() }, false));
        // A server exiting cleanly isn't news; a task finishing is (builds take a while).
        if !crashed && !task {
            return;
        }
        let took = info["lastDurationMs"].as_u64().map(|ms| format!(" after {}s", ms / 1000)).unwrap_or_default();
        let (title, body) = match (task, crashed, info["exitCode"].as_i64()) {
            (true, false, _) => (format!("{name} finished"), format!("Done{took}.")),
            (true, true, Some(c)) => (format!("{name} failed"), format!("Exited with code {c}{took}.")),
            (_, _, Some(c)) => (format!("{name} crashed"), format!("Exited with code {c}.")),
            _ => (format!("{name} stopped unexpectedly"), "Exited without a code.".into()),
        };
        let _ = handle.notification().builder().title(title).body(body).show();
    });
}

/// `git worktree add` a branch into a sibling folder `<repo>-<branch>` and return its path.
/// Checks out the branch if it exists, else creates it from the current HEAD.
#[tauri::command]
async fn create_worktree(app: AppHandle, project_id: String, branch: String) -> CmdResult<String> {
    blocking(app, move |state| {
        let repo = state
            .config
            .lock()
            .unwrap()
            .projects
            .iter()
            .find(|p| p.id == project_id)
            .map(|p| PathBuf::from(&p.path))
            .ok_or("unknown project")?;
        let git = |args: &[&str]| -> CmdResult<String> {
            let out = std::process::Command::new("git").arg("-C").arg(&repo).args(args).output().map_err(|e| e.to_string())?;
            if out.status.success() {
                Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
            } else {
                Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
            }
        };
        let branch = branch.trim();
        git(&["check-ref-format", "--branch", branch]).map_err(|_| format!("\"{branch}\" isn't a valid branch name"))?;
        let top = PathBuf::from(git(&["rev-parse", "--show-toplevel"]).map_err(|_| "this project's folder isn't a git repository")?);
        let folder = format!(
            "{}-{}",
            top.file_name().and_then(|n| n.to_str()).unwrap_or("worktree"),
            branch.replace(['/', ' '], "-")
        );
        let dir = top.parent().ok_or("repository has no parent folder")?.join(folder);
        if dir.exists() {
            return Err(format!("{} already exists", dir.display()));
        }
        let dir_s = dir.to_string_lossy().into_owned();
        let exists = git(&["rev-parse", "--verify", "--quiet", &format!("refs/heads/{branch}")]).is_ok();
        if exists {
            git(&["worktree", "add", &dir_s, branch])?;
        } else {
            git(&["worktree", "add", "-b", branch, &dir_s])?;
        }
        // Keep a monorepo subfolder: if the project lives below the repo root, point there.
        let sub = repo.strip_prefix(&top).unwrap_or(Path::new(""));
        Ok(dir.join(sub).to_string_lossy().into_owned())
    })
    .await
}

#[derive(serde::Serialize)]
struct DotenvFile {
    file: String,
    keys: Vec<String>,
}

/// Variable names (never values: they're often secrets) from the .env files a dev
/// server in `dir` would load itself, so the editor can show them beside devdock's env.
#[tauri::command]
fn read_dotenv(dir: String) -> CmdResult<Vec<DotenvFile>> {
    let dir = Path::new(&dir);
    if !dir.is_absolute() {
        return Ok(vec![]);
    }
    const FILES: [&str; 4] = [".env", ".env.local", ".env.development", ".env.development.local"];
    Ok(FILES
        .iter()
        .filter_map(|name| {
            let text = std::fs::read_to_string(dir.join(name)).ok()?;
            let keys = text
                .lines()
                .map(str::trim)
                .filter(|l| !l.starts_with('#'))
                .filter_map(|l| l.strip_prefix("export ").unwrap_or(l).split_once('='))
                .map(|(k, _)| k.trim().to_string())
                .filter(|k| !k.is_empty() && k.chars().all(|c| c.is_ascii_alphanumeric() || c == '_'))
                .collect();
            Some(DotenvFile { file: name.to_string(), keys })
        })
        .collect())
}

#[derive(serde::Serialize)]
struct GitInfo {
    branch: String,
    dirty: bool,
}

/// Branch and uncommitted-changes flag for one folder; None if it isn't a git repo.
fn git_info(dir: &str) -> Option<GitInfo> {
    let git = |args: &[&str]| {
        std::process::Command::new("git")
            .arg("-C")
            .arg(dir)
            .args(args)
            .output()
            .ok()
            .filter(|o| o.status.success())
            .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
    };
    let branch = git(&["rev-parse", "--abbrev-ref", "HEAD"])?;
    let dirty = git(&["status", "--porcelain"]).is_some_and(|out| !out.is_empty());
    // A detached HEAD reports "HEAD"; the short commit is more useful.
    let branch = if branch == "HEAD" { git(&["rev-parse", "--short", "HEAD"]).unwrap_or(branch) } else { branch };
    Some(GitInfo { branch, dirty })
}

/// Git branch + dirty flag for every project folder that is a repo.
#[tauri::command]
async fn git_statuses(app: AppHandle) -> CmdResult<std::collections::HashMap<String, GitInfo>> {
    blocking(app, |state| {
        let projects: Vec<(String, String)> =
            state.config.lock().unwrap().projects.iter().map(|p| (p.id.clone(), p.path.clone())).collect();
        Ok(projects.into_iter().filter_map(|(id, path)| Some((id, git_info(&path)?))).collect())
    })
    .await
}

#[tauri::command]
fn get_tunnel_mode(state: State<'_, AppState>) -> tunnel::TunnelMode {
    *state.tunnel_mode.lock().unwrap()
}

/// Start or stop the tunnel by hand, or hand it back to Auto. Waits for cloudflared.
#[tauri::command]
async fn set_tunnel_mode(app: AppHandle, mode: tunnel::TunnelMode) -> CmdResult<tunnel::TunnelMode> {
    blocking(app, move |state| {
        if mode == tunnel::TunnelMode::On && tunnel::ingress(&state.config.lock().unwrap()).is_none() {
            return Err("no service has a public URL yet; add one in a project's settings".into());
        }
        *state.tunnel_mode.lock().unwrap() = mode;
        tunnel::ensure(state);
        Ok(mode)
    })
    .await
}

/// Archiving stops the project's services first: an archived project is out of sight.
#[tauri::command]
fn set_archived(app: AppHandle, state: State<'_, AppState>, project_id: String, archived: bool) -> CmdResult<AppConfig> {
    if archived {
        stop_project_inner(&state, &project_id);
    }
    {
        let mut cfg = state.config.lock().unwrap();
        let p = cfg.projects.iter_mut().find(|p| p.id == project_id).ok_or("unknown project")?;
        p.archived = archived;
    }
    persist(&state, &app)
}

/// Open a project's folder in Finder ("finder") or Terminal ("terminal").
/// Takes a project id, not a path, so the UI can only open configured folders.
#[tauri::command]
fn open_project_folder(state: State<'_, AppState>, project_id: String, app_name: String) -> CmdResult<()> {
    let path = state
        .config
        .lock()
        .unwrap()
        .projects
        .iter()
        .find(|p| p.id == project_id)
        .map(|p| p.path.clone())
        .ok_or("unknown project")?;
    if !Path::new(&path).is_dir() {
        return Err(format!("{path} doesn't exist"));
    }
    let mut cmd = std::process::Command::new("open");
    match app_name.as_str() {
        "finder" => cmd.arg(&path),
        "terminal" => cmd.args(["-a", "Terminal", &path]),
        _ => return Err("unknown app".into()),
    };
    cmd.status().map(|_| ()).map_err(|e| e.to_string())
}

/// Read a custom icon. The UI shows it through <img>, where an SVG's scripts don't run.
#[tauri::command]
fn read_svg(path: String) -> CmdResult<String> {
    let meta = std::fs::metadata(&path).map_err(|e| e.to_string())?;
    if meta.len() > 64 * 1024 {
        return Err("icon must be an SVG under 64 KB".into());
    }
    let text = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
    if !text.contains("<svg") {
        return Err("that file isn't an SVG".into());
    }
    Ok(text)
}

#[tauri::command]
fn save_tunnel_settings(app: AppHandle, state: State<'_, AppState>, tunnel: TunnelSettings) -> CmdResult<AppConfig> {
    if !config::valid_tunnel_name(&tunnel.name) {
        return Err("tunnel name: letters, digits, - and _ only".into());
    }
    let domain = tunnel.domain.trim().trim_start_matches('.').to_lowercase();
    if !domain.is_empty() && !config::valid_hostname(&domain) {
        return Err(format!("\"{domain}\" isn't a valid domain"));
    }
    state.config.lock().unwrap().tunnel = TunnelSettings { name: tunnel.name, domain };
    persist(&state, &app)
}

/// Everything listening on a TCP port, for the Ports view.
#[tauri::command]
async fn list_listeners(app: AppHandle) -> CmdResult<Vec<runner::Listener>> {
    blocking(app, |state| Ok(state.runner.listeners())).await
}

/// Give any local port a public URL (quick tunnel or ngrok); waits for the URL.
#[tauri::command]
async fn share_port(app: AppHandle, port: u16, kind: config::ShareKind) -> CmdResult<String> {
    blocking(app, move |state| share::share_port(state, port, kind)).await
}

#[tauri::command]
fn stop_share(state: State<'_, AppState>, key: String) -> CmdResult<()> {
    if !share::is_share_key(&key) {
        return Err("not a share".into());
    }
    state.runner.stop(&key).map_err(|e| e.to_string())
}

#[tauri::command]
fn detect_scripts(path: String) -> Vec<DetectedScript> {
    let dir = Path::new(&path);
    let mut found = config::detect_scripts(dir);
    found.extend(docker::detect_compose(dir));
    found
}

#[tauri::command]
async fn start_service(app: AppHandle, project_id: String, service_id: String, cols: u16, rows: u16) -> CmdResult<()> {
    blocking(app, move |state| start_service_inner(state, &project_id, &service_id, cols, rows)).await
}

#[tauri::command]
fn stop_service(state: State<'_, AppState>, project_id: String, service_id: String) -> CmdResult<()> {
    state.runner.stop(&key(&project_id, &service_id)).map_err(|e| e.to_string())
}

/// Stop, wait for the old process to exit (it may need to free its port), then start again.
#[tauri::command]
async fn restart_service(app: AppHandle, project_id: String, service_id: String, cols: u16, rows: u16) -> CmdResult<()> {
    blocking(app, move |state| restart_service_inner(state, &project_id, &service_id, cols, rows)).await
}

pub(crate) fn restart_service_inner(state: &AppState, project_id: &str, service_id: &str, cols: u16, rows: u16) -> CmdResult<()> {
    let k = key(project_id, service_id);
    if state.runner.status(&k).is_alive() {
        let port = state.config.lock().unwrap().find(project_id, service_id).and_then(|(_, s)| s.port);
        state.runner.stop(&k).map_err(|e| e.to_string())?;
        let deadline = Instant::now() + Duration::from_secs(5);
        while state.runner.status(&k).is_alive() {
            if Instant::now() > deadline {
                return Err("old process didn't exit in time".to_string());
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        // The shell can exit a moment before its server releases the port;
        // don't report our own dying process as a port conflict.
        while port.is_some_and(runner::port_open) && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(100));
        }
    }
    start_service_inner(state, project_id, service_id, cols, rows)
}

#[tauri::command]
async fn start_project(app: AppHandle, project_id: String, cols: u16, rows: u16) -> CmdResult<()> {
    blocking(app, move |state| start_project_inner(state, &project_id, cols, rows)).await
}

#[tauri::command]
fn stop_project(state: State<'_, AppState>, project_id: String) {
    stop_project_inner(&state, &project_id)
}

#[tauri::command]
fn write_to_service(state: State<'_, AppState>, key: String, data: String) -> CmdResult<()> {
    state.runner.write(&key, &data).map_err(|e| e.to_string())
}

#[tauri::command]
fn resize_service(state: State<'_, AppState>, key: String, cols: u16, rows: u16) {
    state.runner.resize(&key, cols, rows)
}

#[tauri::command]
fn get_runtime(state: State<'_, AppState>) -> Vec<RuntimeInfo> {
    state.runner.snapshot()
}

#[tauri::command]
fn get_scrollback(state: State<'_, AppState>, key: String) -> Scrollback {
    state.runner.scrollback(&key)
}

#[tauri::command]
fn clear_scrollback(state: State<'_, AppState>, key: String) {
    state.runner.clear(&key)
}

/// Open http://localhost:<port> in the default browser. Takes a port, not a URL,
/// so the webview can't ask us to open anything else.
#[tauri::command]
fn open_port(port: u16) -> CmdResult<()> {
    std::process::Command::new("open")
        .arg(format!("http://localhost:{port}"))
        .status()
        .map(|_| ())
        .map_err(|e| e.to_string())
}

/// Open a link clicked in a terminal. Only http(s): output is untrusted, and `open` would
/// happily launch file:// paths or other apps' URL schemes.
#[tauri::command]
fn open_url(url: String) -> CmdResult<()> {
    if !(url.starts_with("http://") || url.starts_with("https://")) || url.chars().any(char::is_whitespace) {
        return Err("only http and https links open from the terminal".into());
    }
    std::process::Command::new("open").arg("--").arg(&url).status().map(|_| ()).map_err(|e| e.to_string())
}

/// Kill whatever holds `port`, if it's still `pid` (the process the user was shown).
#[tauri::command]
async fn kill_port_holder(app: AppHandle, port: u16, pid: u32) -> CmdResult<()> {
    blocking(app, move |_| runner::kill_port_holder(port, pid)).await
}

/// Open a service's public URL. Looks the host up in config rather than taking
/// a URL from the webview.
#[tauri::command]
fn open_tunnel(state: State<'_, AppState>, project_id: String, service_id: String) -> CmdResult<()> {
    let host = {
        let cfg = state.config.lock().unwrap();
        let (_, service) = cfg.find(&project_id, &service_id).ok_or("service not found")?;
        service.public_host.clone().ok_or("this service has no public hostname")?
    };
    std::process::Command::new("open")
        .arg(format!("https://{host}"))
        .status()
        .map(|_| ())
        .map_err(|e| e.to_string())
}

// ---------- tunnel settings: setup, token, DNS ----------

fn public_hosts(state: &AppState) -> (String, Vec<String>) {
    let cfg = state.config.lock().unwrap();
    let hosts = cfg.projects.iter().flat_map(|p| &p.services).filter_map(|s| s.public_host.clone()).collect();
    (cfg.tunnel.name.clone(), hosts)
}

#[tauri::command]
async fn tunnel_setup(app: AppHandle) -> CmdResult<cloudflare::Setup> {
    blocking(app, |state| Ok(cloudflare::setup(&state.config.lock().unwrap().tunnel.name.clone()))).await
}

#[tauri::command]
async fn save_cf_token(app: AppHandle, token: String) -> CmdResult<()> {
    blocking(app, move |_| cloudflare::save_token(&token)).await
}

#[tauri::command]
fn delete_cf_token() -> CmdResult<()> {
    cloudflare::delete_token()
}

#[tauri::command]
async fn dns_status(app: AppHandle) -> CmdResult<Vec<cloudflare::HostDns>> {
    blocking(app, |state| {
        let (name, hosts) = public_hosts(state);
        cloudflare::status(&name, &hosts)
    })
    .await
}

/// Only for hostnames a service is configured with.
#[tauri::command]
async fn dns_create(app: AppHandle, host: String) -> CmdResult<()> {
    blocking(app, move |state| {
        let (name, hosts) = public_hosts(state);
        if !hosts.contains(&host) {
            return Err(format!("{host} isn't a public hostname of any service"));
        }
        cloudflare::create(&name, &host)
    })
    .await
}

/// Any hostname, but cloudflare::remove only deletes CNAMEs pointing at our tunnel.
#[tauri::command]
async fn dns_remove(app: AppHandle, host: String) -> CmdResult<()> {
    blocking(app, move |state| {
        if !config::valid_hostname(&host) {
            return Err("invalid hostname".into());
        }
        let (name, _) = public_hosts(state);
        cloudflare::remove(&name, &host)
    })
    .await
}

/// Show a service's saved logs in Finder.
#[tauri::command]
fn open_logs(state: State<'_, AppState>, key: String) -> CmdResult<()> {
    let dir = state.runner.log_dir(&key);
    if !dir.is_dir() {
        return Err("no saved logs yet; they start with the next run".into());
    }
    std::process::Command::new("open").arg(dir).status().map(|_| ()).map_err(|e| e.to_string())
}

#[tauri::command]
fn get_leftovers(state: State<'_, AppState>) -> Vec<Leftover> {
    state.runner.leftovers()
}

#[tauri::command]
fn resolve_leftover(state: State<'_, AppState>, sid: u32, kill: bool) -> CmdResult<()> {
    state.runner.resolve_leftover(sid, kill)
}

// ---------- app ----------

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        // In-app updates from GitHub releases (see the Release workflow); relaunch after installing.
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        // Remembers window size and position across launches.
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _shortcut, event| {
                    if event.state() == ShortcutState::Pressed {
                        toggle_main_window(app);
                    }
                })
                .build(),
        )
        .setup(|app| {
            let handle = app.handle().clone();
            let config_dir = app.path().app_config_dir()?;
            let (config, startup_warning) = config::load(&config_dir);
            if let Some(w) = &startup_warning {
                eprintln!("devdock: {w}");
            }
            std::fs::create_dir_all(&config_dir)?;
            let logs_dir = app.path().app_log_dir()?;
            let runner = Runner::new(handle.clone(), config_dir.join("runs.json"), logs_dir, |app| {
                tray::refresh(app);
                if let Some(state) = app.try_state::<AppState>() {
                    tunnel::stop_if_idle(&state);
                    share::stop_idle(&state);
                }
            });
            app.manage(AppState {
                config: Mutex::new(config),
                config_dir,
                runner,
                tunnel_ingress: Mutex::new(String::new()),
                tunnel_mode: Mutex::new(tunnel::TunnelMode::Auto),
                startup_warning: Mutex::new(startup_warning),
            });
            tray::create(&handle)?;
            notify_crashes(&handle);
            control::serve(handle.clone());
            // macOS uses ⌥⌘D for "Turn Dock hiding on/off" by default; if the system
            // (or another app) holds it, registration fails and devdock runs without it.
            let toggle = Shortcut::new(Some(Modifiers::ALT | Modifiers::SUPER), Code::KeyD);
            if let Err(e) = handle.global_shortcut().register(toggle) {
                eprintln!("devdock: couldn't register ⌥⌘D: {e}");
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            // Closing the window keeps services running; quit (⌘Q or tray) stops them.
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_config,
            take_startup_warning,
            save_project,
            delete_project,
            reorder_projects,
            set_archived,
            get_tunnel_mode,
            git_statuses,
            read_dotenv,
            create_worktree,
            set_tunnel_mode,
            open_project_folder,
            read_svg,
            detect_scripts,
            list_listeners,
            share_port,
            stop_share,
            start_service,
            stop_service,
            restart_service,
            start_project,
            stop_project,
            write_to_service,
            resize_service,
            get_runtime,
            get_scrollback,
            clear_scrollback,
            open_port,
            open_url,
            kill_port_holder,
            get_leftovers,
            resolve_leftover,
            save_tunnel_settings,
            open_tunnel,
            tunnel_setup,
            save_cf_token,
            delete_cf_token,
            dns_status,
            dns_create,
            dns_remove,
            open_logs,
        ])
        .build(tauri::generate_context!())
        .expect("error while building devdock");

    app.run(|app, event| match event {
        // Dock icon clicked while the window is hidden.
        #[cfg(target_os = "macos")]
        RunEvent::Reopen { .. } => show_main_window(app),
        RunEvent::Exit => {
            if let Some(state) = app.try_state::<AppState>() {
                control::cleanup(&state);
                state.runner.stop_all_blocking();
            }
        }
        _ => {}
    });
}
