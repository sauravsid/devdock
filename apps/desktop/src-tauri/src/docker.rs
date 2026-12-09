//! Docker / OrbStack support. Both ship the same `docker` CLI, so this only
//! shells out to it: compose import, container stats for `docker compose up`
//! services, and OrbStack's `<service>.<project>.orb.local` names.

use crate::config::DetectedScript;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::OnceLock;

/// The app is started by launchd with a bare PATH, so look in the usual places.
pub fn docker_bin() -> Option<&'static Path> {
    static BIN: OnceLock<Option<PathBuf>> = OnceLock::new();
    BIN.get_or_init(|| {
        let home = std::env::var("HOME").unwrap_or_default();
        [
            "/usr/local/bin/docker".to_string(),
            "/opt/homebrew/bin/docker".to_string(),
            format!("{home}/.orbstack/bin/docker"),
            "/Applications/Docker.app/Contents/Resources/bin/docker".to_string(),
        ]
        .into_iter()
        .map(PathBuf::from)
        .find(|p| p.exists())
    })
    .as_deref()
}

fn docker(args: &[&str], dir: Option<&Path>) -> Option<String> {
    let mut cmd = Command::new(docker_bin()?);
    cmd.args(args).stdin(std::process::Stdio::null());
    if let Some(d) = dir {
        cmd.current_dir(d);
    }
    let out = cmd.output().ok()?;
    out.status.success().then(|| String::from_utf8_lossy(&out.stdout).into_owned())
}

/// What a `docker compose … up [services]` command runs: None if it isn't one.
/// An empty list means every service in the file.
pub fn compose_up_services(command: &str) -> Option<Vec<String>> {
    // Only the first command of a chain (`a && b`).
    let words: Vec<&str> = command
        .split_whitespace()
        .take_while(|w| !matches!(*w, "&&" | "||" | ";" | "|"))
        .collect();
    let compose = words.windows(2).any(|w| w == ["docker", "compose"]) || words.contains(&"docker-compose");
    let up = words.iter().position(|w| *w == "up")?;
    if !compose {
        return None;
    }
    // ponytail: flags that take a value (`-t 10`) leak into the list; they just never match a service.
    Some(words[up + 1..].iter().filter(|w| !w.starts_with('-') && !w.contains('=')).map(|w| w.to_string()).collect())
}

/// Any docker command gets longer to stop: `docker compose up` stops its
/// containers itself on SIGTERM, which takes longer than a dev server.
pub fn is_docker(command: &str) -> bool {
    command.split_whitespace().any(|w| w == "docker" || w == "docker-compose")
}

/// Services from a compose file, via `docker compose config` (works without the daemon).
pub fn detect_compose(dir: &Path) -> Vec<DetectedScript> {
    let has_file = ["compose.yaml", "compose.yml", "docker-compose.yml", "docker-compose.yaml"]
        .iter()
        .any(|f| dir.join(f).exists());
    if !has_file {
        return vec![];
    }
    docker(&["compose", "config", "--format", "json"], Some(dir)).map(|j| parse_compose_config(&j)).unwrap_or_default()
}

fn parse_compose_config(json: &str) -> Vec<DetectedScript> {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(json) else { return vec![] };
    let Some(services) = v.get("services").and_then(|s| s.as_object()) else { return vec![] };
    services
        .iter()
        .map(|(name, svc)| {
            let port = svc
                .get("ports")
                .and_then(|p| p.as_array())
                .and_then(|ports| {
                    ports.iter().find_map(|p| match p.get("published")? {
                        serde_json::Value::String(s) => s.parse().ok(),
                        n => n.as_u64().and_then(|n| u16::try_from(n).ok()),
                    })
                });
            let image = svc.get("image").and_then(|i| i.as_str()).unwrap_or("");
            DetectedScript {
                name: name.clone(),
                command: format!("docker compose up {name}"),
                port,
                icon: Some(icon_for_image(image).into()),
                kind: crate::config::ServiceKind::Server,
            }
        })
        .collect()
}

fn icon_for_image(image: &str) -> &'static str {
    // "docker.io/library/postgres:16-alpine" -> "postgres"
    let base = image.rsplit('/').next().unwrap_or("").split([':', '@']).next().unwrap_or("");
    match base {
        "postgres" | "postgis" => "si:postgresql",
        "redis" | "valkey" => "si:redis",
        "mysql" => "si:mysql",
        "mariadb" => "si:mariadb",
        "mongo" => "si:mongodb",
        "nginx" => "si:nginx",
        "rabbitmq" => "si:rabbitmq",
        "elasticsearch" => "si:elasticsearch",
        "minio" => "si:minio",
        _ => "si:docker",
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct Container {
    pub id: String,
    pub project: String,
    pub service: String,
    pub working_dir: String,
}

/// Running containers started by compose.
pub fn compose_containers() -> Vec<Container> {
    let fmt = "{{.ID}}\t{{.Label \"com.docker.compose.project\"}}\t{{.Label \"com.docker.compose.service\"}}\t{{.Label \"com.docker.compose.project.working_dir\"}}";
    docker(&["ps", "--format", fmt], None).map(|o| parse_ps(&o)).unwrap_or_default()
}

fn parse_ps(out: &str) -> Vec<Container> {
    out.lines()
        .filter_map(|l| {
            let mut f = l.split('\t');
            let c = Container {
                id: f.next()?.into(),
                project: f.next()?.into(),
                service: f.next()?.into(),
                working_dir: f.next()?.trim_end_matches('/').into(),
            };
            (!c.service.is_empty()).then_some(c)
        })
        .collect()
}

/// (cpu %, memory bytes) per container id. Slow (~2s: docker samples CPU over an interval).
pub fn container_stats(ids: &[String]) -> Vec<(String, f32, u64)> {
    if ids.is_empty() {
        return vec![];
    }
    let mut args = vec!["stats", "--no-stream", "--format", "{{.ID}}\t{{.CPUPerc}}\t{{.MemUsage}}"];
    args.extend(ids.iter().map(String::as_str));
    docker(&args, None).map(|o| parse_stats(&o)).unwrap_or_default()
}

fn parse_stats(out: &str) -> Vec<(String, f32, u64)> {
    out.lines()
        .filter_map(|l| {
            let mut f = l.split('\t');
            let id = f.next()?.to_string();
            let cpu = f.next()?.trim().trim_end_matches('%').parse().ok()?;
            let mem = parse_size(f.next()?.split('/').next()?.trim())?;
            Some((id, cpu, mem))
        })
        .collect()
}

/// "45.3MiB" / "1.2GiB" / "512kB" -> bytes.
fn parse_size(s: &str) -> Option<u64> {
    let split = s.find(|c: char| c.is_ascii_alphabetic())?;
    let (num, unit) = s.split_at(split);
    let n: f64 = num.trim().parse().ok()?;
    let mult = match unit {
        "B" => 1.0,
        "kB" | "KB" => 1e3,
        "KiB" => 1024.0,
        "MB" => 1e6,
        "MiB" => 1024.0 * 1024.0,
        "GB" => 1e9,
        "GiB" => 1024.0 * 1024.0 * 1024.0,
        _ => return None,
    };
    Some((n * mult) as u64)
}

/// OrbStack gives each compose container a `<service>.<project>.orb.local` name.
pub fn is_orbstack() -> bool {
    static ORB: OnceLock<bool> = OnceLock::new();
    *ORB.get_or_init(|| docker(&["context", "show"], None).is_some_and(|c| c.trim() == "orbstack"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compose_up_commands_recognised() {
        assert_eq!(compose_up_services("docker compose up postgres redis"), Some(vec!["postgres".into(), "redis".into()]));
        assert_eq!(compose_up_services("docker compose -f dev.yml up --build"), Some(vec![]));
        assert_eq!(compose_up_services("docker-compose up db && echo done"), Some(vec!["db".into()]));
        assert_eq!(compose_up_services("docker compose up --scale web=2 web"), Some(vec!["web".into()]));
        assert_eq!(compose_up_services("pnpm dev"), None);
        assert_eq!(compose_up_services("docker run -p 5432:5432 postgres"), None);
        assert!(is_docker("docker run postgres") && !is_docker("pnpm docker:up"));
    }

    #[test]
    fn compose_config_parsed() {
        let json = r#"{"name":"atlas","services":{
            "db":{"image":"postgres:16-alpine","ports":[{"mode":"ingress","target":5432,"published":"5433","protocol":"tcp"}]},
            "worker":{"image":"ghcr.io/acme/worker:latest"}}}"#;
        let mut found = parse_compose_config(json);
        found.sort_by(|a, b| a.name.cmp(&b.name));
        assert_eq!(found[0].name, "db");
        assert_eq!(found[0].command, "docker compose up db");
        assert_eq!(found[0].port, Some(5433));
        assert_eq!(found[0].icon.as_deref(), Some("si:postgresql"));
        assert_eq!(found[1].port, None);
        assert_eq!(found[1].icon.as_deref(), Some("si:docker"));
    }

    #[test]
    fn docker_output_parsed() {
        let ps = "abc\tatlas\tdb\t/Users/me/atlas/\ndef\t\t\t\n";
        assert_eq!(
            parse_ps(ps),
            vec![Container { id: "abc".into(), project: "atlas".into(), service: "db".into(), working_dir: "/Users/me/atlas".into() }]
        );
        let stats = parse_stats("abc\t12.50%\t45.5MiB / 7.6GiB\n");
        assert_eq!(stats, vec![("abc".into(), 12.5, (45.5 * 1024.0 * 1024.0) as u64)]);
        assert_eq!(parse_size("1.5GB"), Some(1_500_000_000));
        assert_eq!(parse_size("??"), None);
    }
}
