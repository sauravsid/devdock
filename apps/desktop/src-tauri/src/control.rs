//! Local control socket, used by the devdock MCP server (packages/mcp).
//!
//! A Unix socket, `control.sock` in the app config dir, mode 0600: only this
//! user's processes can connect, and unlike a localhost port, web pages can't
//! reach it. One JSON request per line in, one JSON reply per line out:
//!   {"cmd":"status"}
//!   {"cmd":"start"|"stop","project":"<name or id>","service":"<name or id>"?}
//!   {"cmd":"restart","project":"…","service":"…"}
//!   {"cmd":"logs","project":"…","service":"…"}       project "tunnel" = cloudflared
//!   {"cmd":"tunnel","mode":"auto"|"on"|"off"?}
//! Replies: {"ok":true,"result":…} or {"ok":false,"error":"…"}.

use crate::config::AppConfig;
use crate::runner::key;
use crate::{tunnel, AppState};
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Write};
use std::os::unix::fs::PermissionsExt;
use std::os::unix::net::{UnixListener, UnixStream};
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{AppHandle, Emitter, Manager};

/// Set once this instance has bound the socket, so quitting removes only our own.
static OWNED: AtomicBool = AtomicBool::new(false);

/// Terminal size for services started from outside the window; the UI resizes on attach.
const COLS: u16 = 120;
const ROWS: u16 = 32;

pub fn socket_path(state: &AppState) -> std::path::PathBuf {
    state.config_dir.join("control.sock")
}

/// Remove the socket on quit, if this instance created it.
pub fn cleanup(state: &AppState) {
    if OWNED.load(Ordering::SeqCst) {
        let _ = std::fs::remove_file(socket_path(state));
    }
}

pub fn serve(app: AppHandle) {
    let path = socket_path(&app.state::<AppState>());
    // A socket that still answers belongs to another running devdock (e.g. a dev
    // build next to the installed app): leave it alone rather than steal it.
    if UnixStream::connect(&path).is_ok() {
        eprintln!("devdock: another instance owns {}; MCP control is off here", path.display());
        return;
    }
    let _ = std::fs::remove_file(&path);
    let listener = match UnixListener::bind(&path) {
        Ok(l) => l,
        Err(e) => return eprintln!("devdock: couldn't open {}: {e}", path.display()),
    };
    let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600));
    OWNED.store(true, Ordering::SeqCst);
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let app = app.clone();
            std::thread::spawn(move || handle(&app, stream));
        }
    });
}

fn handle(app: &AppHandle, stream: UnixStream) {
    let Ok(mut out) = stream.try_clone() else { return };
    for line in BufReader::new(stream).lines() {
        let Ok(line) = line else { return };
        if line.trim().is_empty() {
            continue;
        }
        let reply = match serde_json::from_str::<Value>(&line) {
            Ok(req) => match dispatch(app, &req) {
                Ok(result) => json!({ "ok": true, "result": result }),
                Err(error) => json!({ "ok": false, "error": error }),
            },
            Err(e) => json!({ "ok": false, "error": format!("bad request: {e}") }),
        };
        if writeln!(out, "{reply}").is_err() {
            return;
        }
    }
}

fn str_arg<'a>(req: &'a Value, name: &str) -> Option<&'a str> {
    req.get(name).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty())
}

/// Find a project (and optionally a service) by id or case-insensitive name.
fn resolve(cfg: &AppConfig, project: &str, service: Option<&str>) -> Result<(String, Option<String>), String> {
    let p = cfg
        .projects
        .iter()
        .find(|p| p.id == project || p.name.eq_ignore_ascii_case(project))
        .ok_or_else(|| {
            let names: Vec<&str> = cfg.projects.iter().map(|p| p.name.as_str()).collect();
            format!("no project \"{project}\"; projects: {}", names.join(", "))
        })?;
    let Some(service) = service else { return Ok((p.id.clone(), None)) };
    let s = p
        .services
        .iter()
        .find(|s| s.id == service || s.name.eq_ignore_ascii_case(service))
        .ok_or_else(|| {
            let names: Vec<&str> = p.services.iter().map(|s| s.name.as_str()).collect();
            format!("no service \"{service}\" in {}; services: {}", p.name, names.join(", "))
        })?;
    Ok((p.id.clone(), Some(s.id.clone())))
}

fn dispatch(app: &AppHandle, req: &Value) -> Result<Value, String> {
    let state = app.state::<AppState>();
    let cmd = str_arg(req, "cmd").ok_or("missing \"cmd\"")?;
    let target = || {
        let project = str_arg(req, "project").ok_or("missing \"project\"")?;
        resolve(&state.config.lock().unwrap(), project, str_arg(req, "service"))
    };
    match cmd {
        "status" => Ok(status(&state)),
        "start" => {
            match target()? {
                (p, Some(s)) => crate::start_service_inner(&state, &p, &s, COLS, ROWS)?,
                (p, None) => crate::start_project_inner(&state, &p, COLS, ROWS)?,
            }
            Ok(status(&state))
        }
        "stop" => {
            match target()? {
                (p, Some(s)) => state.runner.stop(&key(&p, &s)).map_err(|e| e.to_string())?,
                (p, None) => crate::stop_project_inner(&state, &p),
            }
            Ok(status(&state))
        }
        "restart" => {
            let (p, s) = target()?;
            let s = s.ok_or("restart needs a \"service\"")?;
            crate::restart_service_inner(&state, &p, &s, COLS, ROWS)?;
            Ok(status(&state))
        }
        "listening" => Ok(json!(state.runner.listeners().into_iter().filter(|l| !l.system).collect::<Vec<_>>())),
        "share" => {
            let port = req.get("port").and_then(Value::as_u64).and_then(|p| u16::try_from(p).ok()).ok_or("share needs a \"port\"")?;
            let kind = match str_arg(req, "via").unwrap_or("quick") {
                "ngrok" => crate::config::ShareKind::Ngrok,
                _ => crate::config::ShareKind::Quick,
            };
            let url = crate::share::share_port(&state, port, kind)?;
            Ok(json!({ "port": port, "url": url }))
        }
        "unshare" => {
            let port = req.get("port").and_then(Value::as_u64).and_then(|p| u16::try_from(p).ok()).ok_or("unshare needs a \"port\"")?;
            state.runner.stop(&crate::share::port_key(port)).map_err(|_| format!("port {port} isn't shared"))?;
            Ok(json!({ "port": port, "shared": false }))
        }
        "logs" => {
            let k = if str_arg(req, "project").is_some_and(|p| p.eq_ignore_ascii_case("tunnel")) {
                tunnel::tunnel_key()
            } else {
                let (p, s) = target()?;
                key(&p, &s.ok_or("logs needs a \"service\"")?)
            };
            Ok(json!({ "output": state.runner.scrollback(&k).data, "status": state.runner.status(&k) }))
        }
        "tunnel" => {
            if let Some(mode) = req.get("mode") {
                let mode: tunnel::TunnelMode = serde_json::from_value(mode.clone()).map_err(|_| "mode is auto, on or off")?;
                if mode == tunnel::TunnelMode::On && tunnel::ingress(&state.config.lock().unwrap()).is_none() {
                    return Err("no service has a public URL yet".into());
                }
                *state.tunnel_mode.lock().unwrap() = mode;
                tunnel::ensure(&state);
                let _ = app.emit("tunnel-mode", mode);
            }
            Ok(status(&state)["tunnel"].clone())
        }
        other => Err(format!("unknown cmd \"{other}\"")),
    }
}

/// Every project and service with its live status, plus the tunnel.
fn status(state: &AppState) -> Value {
    let cfg = state.config.lock().unwrap().clone();
    let runtime: std::collections::HashMap<String, _> =
        state.runner.snapshot().into_iter().map(|r| (r.key.clone(), r)).collect();
    let stats = state.runner.stats();
    let now_ms = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0);
    let projects: Vec<Value> = cfg
        .projects
        .iter()
        .map(|p| {
            let services: Vec<Value> = p
                .services
                .iter()
                .map(|s| {
                    let info = runtime.get(&key(&p.id, &s.id));
                    let usage = stats.get(&key(&p.id, &s.id));
                    json!({
                        "name": s.name,
                        "id": s.id,
                        "command": s.command,
                        "kind": if s.is_task() { "task" } else { "server" },
                        "lastRunSeconds": info.and_then(|i| i.last_duration_ms).map(|ms| ms / 1000),
                        "status": info.map(|i| i.status).unwrap_or(crate::runner::Status::Stopped),
                        "exitCode": info.and_then(|i| i.exit_code),
                        "pid": info.and_then(|i| i.pid),
                        "port": s.port,
                        "localUrl": s.port.map(|port| format!("http://localhost:{port}")),
                        "publicUrl": match s.share {
                            Some(_) => runtime.get(&crate::share::share_key(&p.id, &s.id)).and_then(|i| i.public_url.clone()),
                            None => s.public_host.as_ref().map(|h| format!("https://{h}")),
                        },
                        "publicVia": match (s.share, &s.public_host) {
                            (Some(crate::config::ShareKind::Quick), _) => Some("cloudflare quick tunnel"),
                            (Some(crate::config::ShareKind::Ngrok), _) => Some("ngrok"),
                            (None, Some(_)) => Some("cloudflare named tunnel"),
                            _ => None,
                        },
                        "dependsOn": s.depends_on,
                        "portConflict": info.and_then(|i| i.conflict.clone()),
                        "healthUrl": s.port.zip(s.health_path.as_ref()).map(|(port, path)| format!("http://localhost:{port}{path}")),
                        "uptimeSeconds": info.and_then(|i| i.started_at).map(|t| now_ms.saturating_sub(t) / 1000),
                        "startsThisSession": info.map(|i| i.starts).unwrap_or(0),
                        "cpuPercent": usage.map(|u| (u.cpu * 10.0).round() / 10.0),
                        "memoryMB": usage.map(|u| u.mem_bytes / 1_000_000),
                        "listeningPorts": usage.map(|u| u.ports.clone()),
                        "orbstackHosts": usage.map(|u| u.orb_hosts.clone()).filter(|h| !h.is_empty()),
                    })
                })
                .collect();
            json!({ "name": p.name, "id": p.id, "path": p.path, "archived": p.archived, "services": services })
        })
        .collect();
    json!({
        "projects": projects,
        "tunnel": {
            "name": cfg.tunnel.name,
            "mode": *state.tunnel_mode.lock().unwrap(),
            "status": state.runner.status(&tunnel::tunnel_key()),
        }
    })
}
