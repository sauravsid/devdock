//! Project/service definitions, stored as JSON in the app's own config dir.
//! Nothing is ever written into the user's repos.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AppConfig {
    #[serde(default)]
    pub projects: Vec<Project>,
    #[serde(default)]
    pub tunnel: TunnelSettings,
}

/// The one cloudflared named tunnel every project shares.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct TunnelSettings {
    /// Name of a tunnel made with `cloudflared tunnel create <name>`.
    pub name: String,
    /// Only used to suggest hostnames (<project>.<domain>) in the editor.
    pub domain: String,
}

impl Default for TunnelSettings {
    fn default() -> Self {
        Self { name: "devdock".into(), domain: String::new() }
    }
}

/// Old (pre per-service hostnames) shape, read only so `migrate` can convert it.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectTunnel {
    pub service_id: String,
    pub hostname: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub id: String,
    pub name: String,
    /// Absolute path to the project root.
    pub path: String,
    #[serde(default)]
    pub services: Vec<Service>,
    /// Deprecated: one public service per project. Read, moved to Service::public_host
    /// by `migrate`, never written.
    #[serde(default, skip_serializing)]
    pub tunnel: Option<ProjectTunnel>,
    /// Hidden at the bottom of the sidebar and out of the tray menu.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub archived: bool,
    /// Same format as Service::icon.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Service {
    pub id: String,
    pub name: String,
    /// Run through the user's login + interactive shell, so nvm/brew PATH works.
    pub command: String,
    /// Optional working dir, relative to the project path.
    #[serde(default)]
    pub cwd: Option<String>,
    /// Extra env vars. Values may use ${PORT} and ${PROJECT_DIR}.
    #[serde(default)]
    pub env: BTreeMap<String, String>,
    /// If set, the service counts as "healthy" once this TCP port accepts connections.
    #[serde(default)]
    pub port: Option<u16>,
    /// With `port`: healthy only once GET http://localhost:<port><path> answers 2xx/3xx.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub health_path: Option<String>,
    /// Ids of services in the same project that must be up before this one starts.
    #[serde(default)]
    pub depends_on: Vec<String>,
    /// Public hostname served through the shared tunnel (needs `port`).
    #[serde(default)]
    pub public_host: Option<String>,
    /// Server (keeps running) or task (runs once). Filled in by `migrate` when missing.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<ServiceKind>,
    /// Public URL without a domain (needs `port`); see share.rs.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub share: Option<ShareKind>,
    /// Sidebar icon: "si:<slug>" (tech logo), "g:<name>" (generic) or "svg:<data URL>".
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
}

/// Servers are meant to keep running (exiting is a crash); tasks are meant to
/// finish (exit 0 = success). Tasks are left out of "Start all".
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ServiceKind {
    Server,
    Task,
}

impl Service {
    pub fn is_task(&self) -> bool {
        self.kind == Some(ServiceKind::Task)
    }
}

/// Builds, tests and scripts are tasks; anything with a port, or that says
/// dev/start/serve/watch, is a server. Defaults to server.
pub fn guess_kind(name: &str, command: &str, port: Option<u16>) -> ServiceKind {
    const TASK: &[&str] = &[
        "build", "test", "lint", "typecheck", "check", "deploy", "migrate", "seed", "prebuild", "export",
        "generate", "codegen", "install", "format", "release", "publish", "clean",
    ];
    const SERVER: &[&str] = &["dev", "start", "serve", "server", "watch", "up", "preview"];
    if port.is_some() {
        return ServiceKind::Server;
    }
    let text = format!("{name} {command}").to_lowercase();
    let words: Vec<&str> = text.split(|c: char| !c.is_ascii_alphanumeric()).collect();
    if words.iter().any(|w| TASK.contains(w)) && !words.iter().any(|w| SERVER.contains(w)) {
        ServiceKind::Task
    } else {
        ServiceKind::Server
    }
}

/// How a service gets a public URL when it has no `public_host`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ShareKind {
    /// Cloudflare quick tunnel: random *.trycloudflare.com, no account.
    Quick,
    Ngrok,
}

impl AppConfig {
    pub fn find(&self, project_id: &str, service_id: &str) -> Option<(&Project, &Service)> {
        let p = self.projects.iter().find(|p| p.id == project_id)?;
        let s = p.services.iter().find(|s| s.id == service_id)?;
        Some((p, s))
    }
}

pub fn config_path(dir: &Path) -> PathBuf {
    dir.join("projects.json")
}

/// Load the config. A missing file is a fresh start. A file that can't be read
/// or parsed is moved aside first, so the next save can't overwrite the user's
/// projects; the returned message says where it went.
pub fn load(dir: &Path) -> (AppConfig, Option<String>) {
    let path = config_path(dir);
    let parsed = match std::fs::read_to_string(&path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(AppConfig::default()),
        Err(e) => Err(e.to_string()),
        Ok(s) => serde_json::from_str(&s).map_err(|e| e.to_string()),
    };
    let (mut cfg, warning) = match parsed {
        Ok(cfg) => (cfg, None),
        Err(why) => {
            let secs = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_secs())
                .unwrap_or(0);
            let backup = dir.join(format!("projects.json.unreadable-{secs}"));
            let msg = match std::fs::rename(&path, &backup) {
                Ok(()) => format!(
                    "Couldn't read projects.json ({why}). Your old config was moved to {} and devdock started with no projects.",
                    backup.display()
                ),
                // ponytail: if even the rename fails, the next save still overwrites; only on a broken disk/permissions.
                Err(e) => format!("Couldn't read projects.json ({why}) or move it aside ({e}). Saving will overwrite it."),
            };
            (AppConfig::default(), Some(msg))
        }
    };
    migrate(&mut cfg);
    (cfg, warning)
}

/// Move the old per-project tunnel onto its service.
fn migrate(cfg: &mut AppConfig) {
    for s in cfg.projects.iter_mut().flat_map(|p| p.services.iter_mut()) {
        if s.kind.is_none() {
            s.kind = Some(guess_kind(&s.name, &s.command, s.port));
        }
    }
    for p in &mut cfg.projects {
        let Some(t) = p.tunnel.take() else { continue };
        if let Some(s) = p.services.iter_mut().find(|s| s.id == t.service_id && s.public_host.is_none()) {
            s.public_host = Some(t.hostname);
        }
    }
}

pub fn save(dir: &Path, cfg: &AppConfig) -> std::io::Result<()> {
    std::fs::create_dir_all(dir)?;
    let tmp = dir.join("projects.json.tmp");
    std::fs::write(&tmp, serde_json::to_string_pretty(cfg)?)?;
    // Write-then-rename so a crash mid-write can't leave a half-written config.
    std::fs::rename(tmp, config_path(dir))
}

/// Expand ${PORT}, ${PROJECT_DIR}, ${TUNNEL_HOST} (this service's public host) and
/// ${TUNNEL_HOST:<name>} (another service's, by name or id) in an env value.
/// Unknown or non-public services expand to "".
pub fn expand(value: &str, project: &Project, service: &Service) -> String {
    const OTHER: &str = "${TUNNEL_HOST:";
    let port = service.port.map(|p| p.to_string()).unwrap_or_default();
    let mut out = value
        .replace("${PORT}", &port)
        .replace("${PROJECT_DIR}", &project.path)
        .replace("${TUNNEL_HOST}", service.public_host.as_deref().unwrap_or(""));
    // Hosts are validated (no "$" or "}"), so a replacement can't create another match.
    while let Some(start) = out.find(OTHER) {
        let Some(len) = out[start..].find('}') else { break };
        let name = &out[start + OTHER.len()..start + len];
        let host = project
            .services
            .iter()
            .find(|s| s.name == name || s.id == name)
            .and_then(|s| s.public_host.clone())
            .unwrap_or_default();
        out.replace_range(start..=start + len, &host);
    }
    out
}

/// DNS hostname: lowercase letters, digits, '-' and '.'. Also keeps it safe to
/// write into the ingress YAML unquoted.
pub fn valid_hostname(h: &str) -> bool {
    !h.is_empty()
        && h.len() <= 253
        && h.contains('.')
        && !h.starts_with(['.', '-'])
        && !h.ends_with(['.', '-'])
        && h.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '.')
}

/// Tunnel names go on the cloudflared command line; keep them boring.
pub fn valid_tunnel_name(n: &str) -> bool {
    !n.is_empty() && n.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DetectedScript {
    pub name: String,
    pub command: String,
    /// Compose services: the first published port.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub port: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
    pub kind: ServiceKind,
}

/// Read package.json scripts and turn them into run commands for the right package manager.
pub fn detect_scripts(project_dir: &Path) -> Vec<DetectedScript> {
    let Ok(raw) = std::fs::read_to_string(project_dir.join("package.json")) else {
        return vec![];
    };
    let Ok(json) = serde_json::from_str::<serde_json::Value>(&raw) else {
        return vec![];
    };
    let pm = if project_dir.join("pnpm-lock.yaml").exists() {
        "pnpm"
    } else if project_dir.join("yarn.lock").exists() {
        "yarn"
    } else if project_dir.join("bun.lockb").exists() || project_dir.join("bun.lock").exists() {
        "bun run"
    } else {
        "npm run"
    };
    json.get("scripts")
        .and_then(|s| s.as_object())
        .map(|scripts| {
            scripts
                .keys()
                .map(|k| DetectedScript { name: k.clone(), command: format!("{pm} {k}"), port: None, icon: None, kind: guess_kind(k, k, None) })
                .collect()
        })
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// load() falls back to an empty config on a parse error, and the next save
    /// would overwrite the user's projects, so new fields must stay optional.
    #[test]
    fn kinds_guessed() {
        assert_eq!(guess_kind("build-android", "yarn build-android", None), ServiceKind::Task);
        assert_eq!(guess_kind("typecheck", "pnpm tsc --noEmit", None), ServiceKind::Task);
        assert_eq!(guess_kind("expo-start", "yarn expo-start", None), ServiceKind::Server);
        assert_eq!(guess_kind("build", "tsc --watch", None), ServiceKind::Server);
        assert_eq!(guess_kind("test", "vitest", Some(51204)), ServiceKind::Server);
        assert_eq!(guess_kind("worker", "node worker.js", None), ServiceKind::Server);
    }

    #[test]
    fn m1_config_still_loads() {
        let m1 = r#"{"projects":[{"id":"a","name":"A","path":"/x","services":[{"id":"s","name":"web","command":"npm run dev","cwd":null,"env":{},"port":5173}]}]}"#;
        let cfg: AppConfig = serde_json::from_str(m1).unwrap();
        assert_eq!(cfg.projects[0].services[0].port, Some(5173));
        assert!(cfg.projects[0].services[0].depends_on.is_empty());
        assert!(cfg.projects[0].services[0].public_host.is_none());
        assert_eq!(cfg.tunnel.name, "devdock");
    }

    fn svc(id: &str, name: &str, host: Option<&str>) -> Service {
        Service {
            id: id.into(),
            name: name.into(),
            command: "true".into(),
            cwd: None,
            env: Default::default(),
            port: Some(1),
            health_path: None,
            share: None,
            kind: None,
            depends_on: vec![],
            public_host: host.map(Into::into),
            icon: None,
        }
    }

    /// The single per-project tunnel saved before per-service hosts must carry over.
    #[test]
    fn project_tunnel_moves_to_its_service() {
        let old = r#"{"projects":[{"id":"a","name":"A","path":"/x","tunnel":{"serviceId":"fe","hostname":"a.example.com"},
            "services":[{"id":"api","name":"api","command":"x"},{"id":"fe","name":"web","command":"y"}]}]}"#;
        let mut cfg: AppConfig = serde_json::from_str(old).unwrap();
        migrate(&mut cfg);
        let p = &cfg.projects[0];
        assert_eq!(p.services[1].public_host.as_deref(), Some("a.example.com"));
        assert!(p.services[0].public_host.is_none());
        assert!(!serde_json::to_string(&cfg).unwrap().contains("\"tunnel\":{\"serviceId"));
    }

    #[test]
    fn tunnel_host_templates() {
        let web = svc("fe", "web", Some("app.example.com"));
        let project = Project {
            id: "p".into(),
            name: "P".into(),
            path: "/x".into(),
            services: vec![svc("api", "start-server", Some("app-api.example.com")), web.clone(), svc("db", "db", None)],
            tunnel: None,
            archived: false,
            icon: None,
        };
        let e = |v: &str| expand(v, &project, &web);
        assert_eq!(e("${TUNNEL_HOST}"), "app.example.com");
        assert_eq!(e("https://${TUNNEL_HOST:start-server}/v1"), "https://app-api.example.com/v1");
        assert_eq!(e("${TUNNEL_HOST:api},${TUNNEL_HOST:db},${TUNNEL_HOST:nope}"), "app-api.example.com,,");
        assert_eq!(e("${TUNNEL_HOST:unclosed"), "${TUNNEL_HOST:unclosed");
    }

    /// A config that fails to parse must survive: moved aside, never left to be overwritten.
    #[test]
    fn unreadable_config_is_moved_aside() {
        let dir = std::env::temp_dir().join(format!("devdock-config-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        let (cfg, warning) = load(&dir); // missing file: fresh start, no warning
        assert!(cfg.projects.is_empty() && warning.is_none());

        std::fs::write(config_path(&dir), "{ not json").unwrap();
        let (cfg, warning) = load(&dir);
        assert!(cfg.projects.is_empty());
        assert!(warning.unwrap().contains("unreadable-"));
        assert!(!config_path(&dir).exists(), "broken file left where save would overwrite it");
        let backups: Vec<_> = std::fs::read_dir(&dir).unwrap().filter_map(|e| e.ok()).collect();
        assert_eq!(backups.len(), 1);
        assert_eq!(std::fs::read_to_string(backups[0].path()).unwrap(), "{ not json");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn hostnames_validated() {
        assert!(valid_hostname("intrface.dev.example.com"));
        for bad in ["", "localhost", "UPPER.example.com", "a b.com", "-a.com", "a.com.", "x.com\n- y"] {
            assert!(!valid_hostname(bad), "{bad:?}");
        }
    }
}
