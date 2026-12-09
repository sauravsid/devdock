//! One shared named cloudflared tunnel for every project.
//!
//! devdock writes its own ingress file (`cloudflared.yml` in the app config dir;
//! `~/.cloudflared/config.yml` is never touched) and runs
//! `cloudflared tunnel --config <that file> run <name>` as a hidden service
//! through the normal Runner, so it gets logs, session kill, stop-on-quit and
//! leftover tracking for free.
//!
//! It runs only while at least one tunneled service is alive. It starts (or
//! restarts, if the ingress changed) after a service starts, and stops once the
//! last tunneled service stops. A crashed cloudflared is left alone until the
//! next service start, so a bad setup doesn't turn into a restart loop.
//!
//! That is `TunnelMode::Auto`. The user can also force it on (runs even with no
//! service up, e.g. to check DNS) or off (stays down while services run). The
//! mode isn't saved: every launch starts in Auto.

use crate::config::{AppConfig, Project, Service};
use crate::runner::key;
use crate::AppState;
use std::time::{Duration, Instant};

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum TunnelMode {
    #[default]
    Auto,
    On,
    Off,
}

const PROJECT_ID: &str = "devdock";
const SERVICE_ID: &str = "tunnel";

/// Runner key of the cloudflared process.
pub fn tunnel_key() -> String {
    key(PROJECT_ID, SERVICE_ID)
}

/// Ingress rules for every public service, or None if there are none.
/// Includes services that aren't running (cloudflared answers 502 for those),
/// so the file only changes when the config does.
pub fn ingress(cfg: &AppConfig) -> Option<String> {
    let rules: Vec<String> = cfg
        .projects
        .iter()
        .flat_map(|p| &p.services)
        .filter_map(|s| {
            let host = s.public_host.as_deref()?;
            let port = s.port?;
            crate::config::valid_hostname(host)
                .then(|| format!("  - hostname: {host}\n    service: http://localhost:{port}\n"))
        })
        .collect();
    if rules.is_empty() {
        return None;
    }
    Some(format!(
        "# Written by devdock and regenerated on every change; edits here are lost.\ningress:\n{}  - service: http_status:404\n",
        rules.concat()
    ))
}

/// Is any public service alive?
fn any_tunneled_alive(state: &AppState, cfg: &AppConfig) -> bool {
    cfg.projects.iter().any(|p| {
        p.services
            .iter()
            .any(|s| s.public_host.is_some() && state.runner.status(&key(&p.id, &s.id)).is_alive())
    })
}

/// Start, restart or stop cloudflared to match the config and what's running.
/// May wait for a restart, so call it off the main thread.
pub fn ensure(state: &AppState) {
    let cfg = state.config.lock().unwrap().clone();
    let k = tunnel_key();
    // Held for the whole call: serializes concurrent ensures.
    let mut started_with = state.tunnel_ingress.lock().unwrap();
    let running = state.runner.status(&k).is_alive();
    let wanted = match *state.tunnel_mode.lock().unwrap() {
        TunnelMode::On => true,
        TunnelMode::Off => false,
        TunnelMode::Auto => any_tunneled_alive(state, &cfg),
    };
    let yaml = ingress(&cfg).filter(|_| wanted);
    let Some(yaml) = yaml else {
        if running {
            let _ = state.runner.stop(&k);
        }
        return;
    };
    // Restart only when something cloudflared reads at startup changed.
    let signature = format!("{}\n{yaml}", cfg.tunnel.name);
    if running && *started_with == signature {
        return;
    }
    if running {
        let _ = state.runner.stop(&k);
        let deadline = Instant::now() + Duration::from_secs(5);
        while state.runner.status(&k).is_alive() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(100));
        }
    }
    let config_dir = &state.config_dir;
    let file = config_dir.join("cloudflared.yml");
    if let Err(e) = std::fs::write(&file, &yaml) {
        state.runner.note(&k, &format!("couldn't write {}: {e}", file.display()));
        return;
    }
    *started_with = signature;
    let project = Project {
        id: PROJECT_ID.into(),
        name: "devdock".into(),
        path: config_dir.to_string_lossy().into_owned(),
        services: vec![],
        tunnel: None,
        archived: false,
        icon: None,
    };
    let service = Service {
        id: SERVICE_ID.into(),
        name: "tunnel".into(),
        command: format!(
            "cloudflared tunnel --no-autoupdate --config {} run {}",
            shell_quote(&file.to_string_lossy()),
            shell_quote(&cfg.tunnel.name)
        ),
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
    if let Err(e) = state.runner.start(&project, &service, 120, 32) {
        state.runner.note(&k, &format!("couldn't start cloudflared: {e}"));
    }
}

/// Stop cloudflared once nothing tunneled is alive. Cheap; runs on every status change.
pub fn stop_if_idle(state: &AppState) {
    if *state.tunnel_mode.lock().unwrap() != TunnelMode::Auto {
        return;
    }
    let k = tunnel_key();
    if !state.runner.status(&k).is_alive() {
        return;
    }
    let cfg = state.config.lock().unwrap().clone();
    if !any_tunneled_alive(state, &cfg) {
        let _ = state.runner.stop(&k);
    }
}

/// Single-quote for sh/zsh: the config path has a space ("Application Support").
fn shell_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', r"'\''"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::TunnelSettings;

    fn project(id: &str, host: &str, port: Option<u16>) -> Project {
        Project {
            id: id.into(),
            name: id.into(),
            path: "/tmp".into(),
            services: vec![Service {
                id: "web".into(),
                name: "web".into(),
                command: "true".into(),
                cwd: None,
                env: Default::default(),
                port,
                health_path: None,
                share: None,
                kind: None,
                depends_on: vec![],
                public_host: Some(host.into()),
                icon: None,
            }],
            tunnel: None,
            archived: false,
            icon: None,
        }
    }

    #[test]
    fn ingress_lists_valid_public_services_then_404() {
        let mut a = project("a", "a.dev.example.com", Some(5173));
        let mut api = a.services[0].clone();
        (api.id, api.port, api.public_host) = ("api".into(), Some(8000), Some("a-api.dev.example.com".into()));
        a.services.push(api);
        let cfg = AppConfig {
            projects: vec![
                a,
                project("b", "b.dev.example.com", None),          // no port: skipped
                project("c", "Bad Host\n- evil: x", Some(3000)), // invalid: skipped
            ],
            tunnel: TunnelSettings::default(),
        };
        assert_eq!(
            ingress(&cfg).unwrap(),
            "# Written by devdock and regenerated on every change; edits here are lost.\ningress:\n  - hostname: a.dev.example.com\n    service: http://localhost:5173\n  - hostname: a-api.dev.example.com\n    service: http://localhost:8000\n  - service: http_status:404\n"
        );
        assert!(ingress(&AppConfig::default()).is_none());
    }

    #[test]
    fn shell_quote_survives_quotes_and_spaces() {
        assert_eq!(shell_quote("/a b/c'd"), r"'/a b/c'\''d'");
    }
}
