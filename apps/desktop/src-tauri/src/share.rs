//! Public URLs that need no domain: a Cloudflare quick tunnel (random
//! `*.trycloudflare.com`, no account) or ngrok (needs `ngrok config add-authtoken`
//! once). The domain-based named tunnel lives in tunnel.rs.
//!
//! Each shared service gets its own process, run as a hidden runner service keyed
//! `share/<project>:<service>` (logs, stop-on-quit and leftover tracking for free).
//! It starts just before its service, so `${TUNNEL_HOST}` can be the real random
//! hostname, and stops once the service stops.

use crate::config::{Project, Service, ShareKind};
use crate::runner::key;
use crate::AppState;
use std::thread::sleep;
use std::time::{Duration, Instant};

const PROJECT_ID: &str = "share";
const URL_TIMEOUT: Duration = Duration::from_secs(30);

pub fn share_key(project_id: &str, service_id: &str) -> String {
    key(PROJECT_ID, &format!("{project_id}:{service_id}"))
}

/// The service key a share key belongs to.
fn owner(share_key: &str) -> Option<String> {
    let (p, s) = share_key.strip_prefix("share/")?.split_once(':')?;
    Some(key(p, s))
}

/// "atlas › web" for a service's share, "port 5173" for a shared port.
pub fn label_for(cfg: &crate::config::AppConfig, share_key: &str) -> String {
    if let Some(port) = share_key.strip_prefix("share/port-") {
        return format!("port {port}");
    }
    let svc = owner(share_key).unwrap_or_default();
    cfg.projects
        .iter()
        .flat_map(|p| p.services.iter().map(move |s| (p, s)))
        .find(|(p, s)| key(&p.id, &s.id) == svc)
        .map(|(p, s)| format!("{} › {}", p.name, s.name))
        .unwrap_or(svc)
}

pub fn is_share_key(k: &str) -> bool {
    k.starts_with("share/")
}

fn command(kind: ShareKind, port: u16) -> String {
    match kind {
        ShareKind::Quick => format!("cloudflared tunnel --no-autoupdate --url http://localhost:{port}"),
        ShareKind::Ngrok => format!("ngrok http {port} --log stdout"),
    }
}

fn label(kind: ShareKind) -> &'static str {
    match kind {
        ShareKind::Quick => "cloudflared",
        ShareKind::Ngrok => "ngrok",
    }
}

/// The public URL in quick-tunnel or ngrok output, if this chunk has it.
pub fn find_url(text: &str) -> Option<String> {
    text.match_indices("https://").find_map(|(i, _)| {
        let host: String =
            text[i + 8..].chars().take_while(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '.').collect();
        // cloudflared also prints api.trycloudflare.com in errors; ngrok links its dashboard.
        let quick = host.ends_with(".trycloudflare.com") && host != "api.trycloudflare.com";
        let ngrok = text[..i].ends_with("url=") && host.contains(".ngrok");
        (quick || ngrok).then(|| format!("https://{host}"))
    })
}

/// Start (or reuse) the share process for `service` and wait for its URL.
/// Returns the hostname, or None (with the reason printed in the service's terminal).
/// Blocks up to 30s, so call it off the main thread.
pub fn start(state: &AppState, project: &Project, service: &Service) -> Option<String> {
    let (kind, port) = (service.share?, service.port?);
    let svc_key = key(&project.id, &service.id);
    state.runner.note(&svc_key, &format!("starting {} for a public URL…", label(kind)));
    match launch(state, format!("{}:{}", project.id, service.id), format!("{} share", service.name), kind, port) {
        Ok(url) => {
            state.runner.note(&svc_key, &format!("public at {url}"));
            Some(url.trim_start_matches("https://").to_string())
        }
        Err(e) => {
            state.runner.note(&svc_key, &e);
            None
        }
    }
}

/// Share any local port (not just a devdock service) until stopped or devdock quits.
pub fn share_port(state: &AppState, port: u16, kind: ShareKind) -> Result<String, String> {
    launch(state, format!("port-{port}"), format!("port {port}"), kind, port)
}

pub fn port_key(port: u16) -> String {
    key(PROJECT_ID, &format!("port-{port}"))
}

/// Run `kind` for `port` as runner service share/<id> and wait for its URL.
fn launch(state: &AppState, id: String, name: String, kind: ShareKind, port: u16) -> Result<String, String> {
    let runner = &state.runner;
    let k = key(PROJECT_ID, &id);
    let cmd = command(kind, port);

    if runner.status(&k).is_alive() {
        // Same command still running (e.g. after a restart): keep its URL.
        if runner.running_command(&k).as_deref() == Some(cmd.as_str()) {
            if let Some(url) = runner.public_url(&k) {
                return Ok(url);
            }
        }
        let _ = runner.stop(&k);
        let deadline = Instant::now() + Duration::from_secs(5);
        while runner.status(&k).is_alive() && Instant::now() < deadline {
            sleep(Duration::from_millis(100));
        }
    }

    let host = Project {
        id: PROJECT_ID.into(),
        name: "share".into(),
        path: state.config_dir.to_string_lossy().into_owned(),
        services: vec![],
        tunnel: None,
        archived: false,
        icon: None,
    };
    let proc = Service {
        id,
        name,
        command: cmd,
        cwd: None,
        env: Default::default(),
        port: None,
        health_path: None,
        depends_on: vec![],
        public_host: None,
        share: None,
        kind: None,
        icon: None,
    };
    runner.start(&host, &proc, 120, 32).map_err(|e| format!("couldn't start {}: {e}", label(kind)))?;
    let deadline = Instant::now() + URL_TIMEOUT;
    while runner.status(&k).is_alive() && Instant::now() < deadline {
        if let Some(url) = runner.public_url(&k) {
            return Ok(url);
        }
        sleep(Duration::from_millis(200));
    }
    let output = runner.scrollback(&k).data;
    let tail: Vec<&str> = output.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
    if runner.status(&k).is_alive() {
        let _ = runner.stop(&k);
    }
    Err(format!("{} gave no public URL. Its last output:\r\n{}", label(kind), tail[tail.len().saturating_sub(3)..].join("\r\n")))
}

/// Stop share processes whose service stopped or no longer wants one. Runs on every status change.
pub fn stop_idle(state: &AppState) {
    let cfg = state.config.lock().unwrap().clone();
    for info in state.runner.snapshot() {
        if !is_share_key(&info.key) || !info.status.is_alive() {
            continue;
        }
        let Some(svc_key) = owner(&info.key) else { continue };
        let wanted = cfg.projects.iter().any(|p| {
            p.services.iter().any(|s| s.share.is_some() && key(&p.id, &s.id) == svc_key)
        });
        // ponytail: a restart stops it too, so a quick tunnel's random URL changes on restart.
        if !wanted || !state.runner.status(&svc_key).is_alive() {
            let _ = state.runner.stop(&info.key);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn urls_found_in_tool_output() {
        assert_eq!(
            find_url("INF |  https://actual-nursery-immune-cloth.trycloudflare.com                |"),
            Some("https://actual-nursery-immune-cloth.trycloudflare.com".into())
        );
        assert_eq!(find_url(r#"ERR failed to request quick Tunnel: Post "https://api.trycloudflare.com/tunnel""#), None);
        assert_eq!(
            find_url("lvl=info msg=\"started tunnel\" addr=http://localhost:5173 url=https://backward-apple.ngrok-free.dev"),
            Some("https://backward-apple.ngrok-free.dev".into())
        );
        assert_eq!(find_url("ERR_NGROK_4018 see https://dashboard.ngrok.com/get-started/your-authtoken"), None);
        assert_eq!(owner(&share_key("p1", "web")), Some("p1/web".into()));
    }
}
