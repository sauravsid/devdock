//! Runs services inside pseudo-terminals and tracks their state.
//!
//! Each service is started as `$SHELL -l -i -c "<command>"` in its own PTY.
//! The PTY makes the child a session leader (setsid), so the shell and
//! everything it spawns share one session: stopping a service signals that
//! whole session, which is how we avoid orphaned dev servers holding ports.

use crate::config::{expand, Project, Service};
use crate::docker;
use portable_pty::{native_pty_system, CommandBuilder, MasterPty, PtySize};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter};

/// How much terminal output we keep per service, so a terminal opened later
/// (or after the window was closed) can replay recent history.
const SCROLLBACK_BYTES: usize = 512 * 1024;
/// How long a service gets to exit after SIGTERM before we SIGKILL it.
const STOP_GRACE: Duration = Duration::from_secs(3);
/// `docker compose up` stops its containers itself on SIGTERM; killing it early leaves them running.
const DOCKER_STOP_GRACE: Duration = Duration::from_secs(15);
/// Saved logs per service: at most this many runs and this many bytes in total.
/// Old runs are trimmed to half the budget before a run starts, and a run may use
/// the other half, so a service's log folder never exceeds LOG_BYTES.
const LOG_RUNS: usize = 5;
const LOG_BYTES: u64 = 50 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Status {
    Stopped,
    /// Process is alive but its port isn't accepting connections yet.
    Starting,
    /// Process is alive and has no port configured to check.
    Running,
    /// Process is alive and its port accepts TCP connections (and the health URL answers, if set).
    Healthy,
    /// Port accepts connections but the health URL fails or errors.
    Unhealthy,
    /// Exited on its own with code 0.
    Exited,
    /// Exited on its own with a non-zero code.
    Crashed,
}

impl Status {
    pub fn is_alive(self) -> bool {
        matches!(self, Status::Starting | Status::Running | Status::Healthy | Status::Unhealthy)
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeInfo {
    pub key: String,
    pub status: Status,
    pub exit_code: Option<i32>,
    pub pid: Option<u32>,
    /// Set when the last start was refused because something else holds the port.
    pub conflict: Option<PortHolder>,
    /// Unix ms of the current run's start.
    pub started_at: Option<u64>,
    /// How many times it has been started since devdock opened.
    pub starts: u32,
    /// Share processes (share.rs): the public URL they printed.
    pub public_url: Option<String>,
    /// How long the last finished run took.
    pub last_duration_ms: Option<u64>,
}

/// Resource use of everything a service started, refreshed every couple of seconds.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceStats {
    /// Sum over its processes (and compose containers); 100 = one full core.
    pub cpu: f32,
    pub mem_bytes: u64,
    /// Every TCP port its processes listen on.
    pub ports: Vec<u16>,
    /// OrbStack domain names of its compose containers.
    pub orb_hosts: Vec<String>,
}

/// Who is listening on a port we wanted. pid/command are None when lsof can't
/// see the process (e.g. it belongs to another user).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PortHolder {
    pub port: u16,
    pub pid: Option<u32>,
    pub command: Option<String>,
}

/// One live run, persisted to runs.json so a crash or force-quit doesn't
/// leave dev servers running that we've forgotten about.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunRecord {
    pub key: String,
    /// Session id = pid of the PTY's shell; every process the service forked shares it.
    pub sid: u32,
    pub command: String,
    /// Boot time when recorded: after a reboot pids are reused, so old records mean nothing.
    pub boot: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Leftover {
    #[serde(flatten)]
    pub record: RunRecord,
    pub processes: Vec<ProcInfo>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProcInfo {
    pub pid: i32,
    pub command: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct OutputEvent {
    key: String,
    data: String,
    seq: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Scrollback {
    pub data: String,
    /// Sequence number of the last chunk included in `data`.
    pub seq: u64,
}

#[derive(Debug, thiserror::Error)]
pub enum RunError {
    #[error("service is already running")]
    AlreadyRunning,
    #[error("service is not running")]
    NotRunning,
    #[error("{0}")]
    PortInUse(String),
    #[error("failed to start: {0}")]
    Spawn(String),
    #[error("io: {0}")]
    Io(#[from] std::io::Error),
}

struct Run {
    pid: u32,
    command: String,
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    port: Option<u16>,
    health_path: Option<String>,
    started_at: u64,
    grace: Duration,
    /// Working dir, and the compose services if this is `docker compose up` (for container stats).
    dir: PathBuf,
    compose: Option<Vec<String>>,
    /// Set when the user asked to stop, so the exit is reported as Stopped, not Crashed.
    stopping: bool,
    /// Distinguishes this run from a later restart of the same service.
    generation: u64,
}

#[derive(Default)]
struct Entry {
    status: Option<Status>,
    exit_code: Option<i32>,
    scrollback: String,
    seq: u64,
    run: Option<Run>,
    conflict: Option<PortHolder>,
    starts: u32,
    public_url: Option<String>,
    last_duration_ms: Option<u64>,
    /// This run's saved log (raw output, ANSI kept). Stays open after exit so the
    /// "exited" line lands in it too; replaced on the next start.
    log: Option<RunLog>,
}

struct RunLog {
    file: std::fs::File,
    bytes: u64,
    capped: bool,
}

impl RunLog {
    fn write(&mut self, text: &str) {
        if self.capped {
            return;
        }
        if self.bytes + text.len() as u64 > LOG_BYTES / 2 {
            let _ = self.file.write_all(b"\r\n[devdock: log size limit reached; the terminal still shows new output]\r\n");
            self.capped = true;
            return;
        }
        if self.file.write_all(text.as_bytes()).is_ok() {
            self.bytes += text.len() as u64;
        }
    }
}

pub struct Runner {
    app: AppHandle,
    entries: Mutex<HashMap<String, Entry>>,
    generation: AtomicU64,
    on_change: Box<dyn Fn(&AppHandle) + Send + Sync>,
    runs_file: PathBuf,
    logs_dir: PathBuf,
    boot: u64,
    /// Runs from a previous devdock that are still alive and that the user hasn't
    /// decided about yet. Kept in runs.json until they do.
    leftovers: Mutex<Vec<RunRecord>>,
    stats: Mutex<HashMap<String, ServiceStats>>,
}

pub fn key(project_id: &str, service_id: &str) -> String {
    format!("{project_id}/{service_id}")
}

impl Runner {
    pub fn new(
        app: AppHandle,
        runs_file: PathBuf,
        logs_dir: PathBuf,
        on_change: impl Fn(&AppHandle) + Send + Sync + 'static,
    ) -> Arc<Self> {
        let boot = boot_time();
        let leftovers = find_leftovers(&runs_file, boot);
        let runner = Arc::new(Self {
            app,
            entries: Mutex::new(HashMap::new()),
            generation: AtomicU64::new(1),
            on_change: Box::new(on_change),
            runs_file,
            logs_dir,
            boot,
            leftovers: Mutex::new(leftovers),
            stats: Mutex::new(HashMap::new()),
        });
        runner.save_runs(&runner.entries.lock().unwrap());
        Runner::spawn_health_loop(Arc::downgrade(&runner));
        Runner::spawn_stats_loop(Arc::downgrade(&runner));
        runner
    }

    pub fn start(
        self: &Arc<Self>,
        project: &Project,
        service: &Service,
        cols: u16,
        rows: u16,
    ) -> Result<(), RunError> {
        let key = key(&project.id, &service.id);
        {
            let entries = self.entries.lock().unwrap();
            if entries.get(&key).is_some_and(|e| e.run.is_some()) {
                return Err(RunError::AlreadyRunning);
            }
        }
        if let Some(port) = service.port.filter(|&p| port_open(p)) {
            let holder = port_holder(port);
            let who = match (&holder.command, holder.pid) {
                (Some(c), Some(pid)) => format!("{c} (pid {pid})"),
                _ => "a process devdock can't see".to_string(),
            };
            self.entries.lock().unwrap().entry(key.clone()).or_default().conflict = Some(holder);
            self.emit_status(&key);
            return Err(RunError::PortInUse(format!("port {port} is already in use by {who}")));
        }

        let pair = native_pty_system()
            .openpty(PtySize { rows: rows.max(5), cols: cols.max(20), pixel_width: 0, pixel_height: 0 })
            .map_err(|e| RunError::Spawn(e.to_string()))?;

        let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".into());
        let mut cmd = CommandBuilder::new(&shell);
        // -l: login shell (PATH from .zprofile/brew), -i: interactive (.zshrc, nvm).
        cmd.args(["-l", "-i", "-c", &service.command]);
        let mut dir = PathBuf::from(&project.path);
        if let Some(cwd) = service.cwd.as_deref().filter(|c| !c.trim().is_empty()) {
            dir = dir.join(cwd);
        }
        cmd.cwd(&dir);
        cmd.env("TERM", "xterm-256color");
        cmd.env("COLORTERM", "truecolor");
        cmd.env("FORCE_COLOR", "1");
        if let Some(port) = service.port {
            cmd.env("PORT", port.to_string());
        }
        for (k, v) in &service.env {
            cmd.env(k, expand(v, project, service));
        }

        let mut child = pair
            .slave
            .spawn_command(cmd)
            .map_err(|e| RunError::Spawn(format!("{e} (cwd: {})", dir.display())))?;
        // The child has its own handle to the slave side; ours must close so we see EOF on exit.
        drop(pair.slave);

        let pid = child.process_id().unwrap_or(0);
        let reader = pair.master.try_clone_reader().map_err(|e| RunError::Spawn(e.to_string()))?;
        let writer = pair.master.take_writer().map_err(|e| RunError::Spawn(e.to_string()))?;
        let generation = self.generation.fetch_add(1, Ordering::Relaxed);
        let initial = if service.port.is_some() { Status::Starting } else { Status::Running };

        {
            let mut entries = self.entries.lock().unwrap();
            let entry = entries.entry(key.clone()).or_default();
            entry.log = open_log(&self.log_dir(&key));
            if !entry.scrollback.is_empty() {
                let banner = format!(
                    "\r\n\x1b[2m──── started {} ────\x1b[0m\r\n",
                    service.command.replace('\n', " ")
                );
                self.push_output(&key, entry, banner);
            }
            entry.run = Some(Run {
                pid,
                command: service.command.clone(),
                master: pair.master,
                writer,
                port: service.port,
                health_path: service.health_path.clone().filter(|p| !p.trim().is_empty()),
                started_at: unix_ms(),
                grace: if docker::is_docker(&service.command) { DOCKER_STOP_GRACE } else { STOP_GRACE },
                dir: dir.clone(),
                compose: docker::compose_up_services(&service.command),
                stopping: false,
                generation,
            });
            entry.starts += 1;
            entry.public_url = None;
            entry.status = Some(initial);
            entry.exit_code = None;
            entry.conflict = None;
            self.save_runs(&entries);
        }
        self.emit_status(&key);

        // Warn (in the terminal) when the shell's Node isn't the one .nvmrc asks for.
        let me = Arc::clone(self);
        let (k, root) = (key.clone(), PathBuf::from(&project.path));
        thread::spawn(move || {
            if let Some(warning) = node_version_warning(&dir, &root) {
                me.note(&k, &warning);
            }
        });

        // Reader: PTY output -> scrollback + event to the UI.
        let me = Arc::clone(self);
        let k = key.clone();
        thread::spawn(move || me.read_loop(k, reader));

        // Waiter: record how the process ended.
        let me = Arc::clone(self);
        thread::spawn(move || {
            let code = child.wait().ok().map(|s| s.exit_code() as i32);
            me.on_exit(&key, generation, code);
        });
        Ok(())
    }

    fn read_loop(&self, key: String, mut reader: Box<dyn Read + Send>) {
        let mut buf = [0u8; 8192];
        let mut pending: Vec<u8> = Vec::new();
        loop {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    let text = decode_utf8(&mut pending, &buf[..n]);
                    if text.is_empty() {
                        continue;
                    }
                    let mut found_url = false;
                    {
                        let mut entries = self.entries.lock().unwrap();
                        if let Some(entry) = entries.get_mut(&key) {
                            if crate::share::is_share_key(&key) && entry.public_url.is_none() {
                                entry.public_url = crate::share::find_url(&text);
                                found_url = entry.public_url.is_some();
                            }
                            self.push_output(&key, entry, text);
                        }
                    }
                    if found_url {
                        self.emit_status(&key);
                    }
                }
            }
        }
    }

    /// Append to scrollback and send to the UI. Caller holds the lock, so
    /// sequence numbers and scrollback stay consistent with each other.
    fn push_output(&self, key: &str, entry: &mut Entry, text: String) {
        entry.seq += 1;
        entry.scrollback.push_str(&text);
        if let Some(log) = entry.log.as_mut() {
            log.write(&text);
        }
        if entry.scrollback.len() > SCROLLBACK_BYTES {
            let mut cut = entry.scrollback.len() - SCROLLBACK_BYTES;
            // Cut at a line start so we don't replay half an escape sequence.
            if let Some(nl) = entry.scrollback[cut..].find('\n') {
                cut += nl + 1;
            }
            while !entry.scrollback.is_char_boundary(cut) {
                cut += 1;
            }
            entry.scrollback.drain(..cut);
        }
        let _ = self.app.emit(
            "service-output",
            OutputEvent { key: key.to_string(), data: text, seq: entry.seq },
        );
    }

    fn on_exit(&self, key: &str, generation: u64, code: Option<i32>) {
        {
            let mut entries = self.entries.lock().unwrap();
            let Some(entry) = entries.get_mut(key) else { return };
            let Some(run) = entry.run.as_ref() else { return };
            if run.generation != generation {
                return; // a newer run already replaced this one
            }
            let stopping = run.stopping;
            let took = unix_ms().saturating_sub(run.started_at);
            entry.last_duration_ms = Some(took);
            entry.run = None; // drops the PTY master
            entry.exit_code = code;
            entry.status = Some(if stopping {
                Status::Stopped
            } else if code == Some(0) {
                Status::Exited
            } else {
                Status::Crashed
            });
            let msg = match code {
                _ if stopping => "\r\n\x1b[2m──── stopped ────\x1b[0m\r\n".to_string(),
                Some(c) => format!("\r\n\x1b[2m──── exited with code {c} after {} ────\x1b[0m\r\n", human_duration(took)),
                None => "\r\n\x1b[2m──── exited ────\x1b[0m\r\n".to_string(),
            };
            self.push_output(key, entry, msg);
            self.save_runs(&entries);
        }
        self.emit_status(key);
    }

    pub fn stop(self: &Arc<Self>, key: &str) -> Result<(), RunError> {
        let (pid, generation, grace) = {
            let mut entries = self.entries.lock().unwrap();
            let run = entries
                .get_mut(key)
                .and_then(|e| e.run.as_mut())
                .ok_or(RunError::NotRunning)?;
            run.stopping = true;
            (run.pid, run.generation, run.grace)
        };
        signal_session(pid, libc::SIGTERM);

        // Escalate to SIGKILL if it's still the same run after the grace period.
        let me = Arc::clone(self);
        let key = key.to_string();
        thread::spawn(move || {
            thread::sleep(grace);
            let still_running = me
                .entries
                .lock()
                .unwrap()
                .get(&key)
                .and_then(|e| e.run.as_ref())
                .is_some_and(|r| r.generation == generation);
            if still_running {
                signal_session(pid, libc::SIGKILL);
            }
        });
        Ok(())
    }

    /// Stop everything and wait (bounded) for it to exit. Used on app quit.
    pub fn stop_all_blocking(&self) {
        let mut grace = STOP_GRACE;
        let pids: Vec<u32> = {
            let mut entries = self.entries.lock().unwrap();
            entries
                .values_mut()
                .filter_map(|e| e.run.as_mut())
                .map(|r| {
                    r.stopping = true;
                    grace = grace.max(r.grace);
                    r.pid
                })
                .collect()
        };
        if pids.is_empty() {
            return;
        }
        for &pid in &pids {
            signal_session(pid, libc::SIGTERM);
        }
        let deadline = Instant::now() + grace;
        while Instant::now() < deadline {
            let any_alive = self.entries.lock().unwrap().values().any(|e| e.run.is_some());
            if !any_alive {
                return;
            }
            thread::sleep(Duration::from_millis(100));
        }
        for &pid in &pids {
            signal_session(pid, libc::SIGKILL);
        }
    }

    pub fn write(&self, key: &str, data: &str) -> Result<(), RunError> {
        let mut entries = self.entries.lock().unwrap();
        let run = entries.get_mut(key).and_then(|e| e.run.as_mut()).ok_or(RunError::NotRunning)?;
        run.writer.write_all(data.as_bytes())?;
        run.writer.flush()?;
        Ok(())
    }

    pub fn resize(&self, key: &str, cols: u16, rows: u16) {
        let entries = self.entries.lock().unwrap();
        if let Some(run) = entries.get(key).and_then(|e| e.run.as_ref()) {
            let _ = run.master.resize(PtySize { rows: rows.max(5), cols: cols.max(20), pixel_width: 0, pixel_height: 0 });
        }
    }

    pub fn scrollback(&self, key: &str) -> Scrollback {
        let entries = self.entries.lock().unwrap();
        entries
            .get(key)
            .map(|e| Scrollback { data: e.scrollback.clone(), seq: e.seq })
            .unwrap_or(Scrollback { data: String::new(), seq: 0 })
    }

    pub fn clear(&self, key: &str) {
        if let Some(e) = self.entries.lock().unwrap().get_mut(key) {
            e.scrollback.clear();
        }
    }

    pub fn snapshot(&self) -> Vec<RuntimeInfo> {
        let entries = self.entries.lock().unwrap();
        entries.iter().map(|(k, e)| runtime_info(k, e)).collect()
    }

    pub fn status(&self, key: &str) -> Status {
        self.entries
            .lock()
            .unwrap()
            .get(key)
            .and_then(|e| e.status)
            .unwrap_or(Status::Stopped)
    }

    /// Folder holding a service's saved runs. Keys become one safe path segment.
    pub fn log_dir(&self, key: &str) -> PathBuf {
        let name: String = key
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() || c == '_' || c == '-' { c } else { '-' })
            .collect();
        self.logs_dir.join(name)
    }

    /// Print a dim status line in a service's terminal (e.g. while it waits on a dependency).
    pub fn note(&self, key: &str, text: &str) {
        let mut entries = self.entries.lock().unwrap();
        let entry = entries.entry(key.to_string()).or_default();
        self.push_output(key, entry, format!("\x1b[2m{text}\x1b[0m\r\n"));
    }

    /// Write current runs + undecided leftovers to runs.json. Caller holds the entries lock.
    fn save_runs(&self, entries: &HashMap<String, Entry>) {
        let mut records: Vec<RunRecord> = entries
            .iter()
            .filter_map(|(k, e)| {
                let run = e.run.as_ref()?;
                Some(RunRecord { key: k.clone(), sid: run.pid, command: run.command.clone(), boot: self.boot })
            })
            .collect();
        records.extend(self.leftovers.lock().unwrap().iter().cloned());
        // ponytail: plain write, not write+rename; a torn file only loses the leftover check once.
        if let Ok(json) = serde_json::to_string_pretty(&records) {
            let _ = std::fs::write(&self.runs_file, json);
        }
    }

    /// Leftover runs whose processes are still alive, with what they're running.
    pub fn leftovers(&self) -> Vec<Leftover> {
        let records = self.leftovers.lock().unwrap().clone();
        records
            .into_iter()
            .map(|record| Leftover { processes: session_procs(record.sid), record })
            .filter(|l| !l.processes.is_empty())
            .collect()
    }

    /// Forget a leftover run, killing its session first if asked. Only sids we
    /// recorded are accepted, so the UI can't use this to signal arbitrary processes.
    pub fn resolve_leftover(&self, sid: u32, kill: bool) -> Result<(), String> {
        {
            let mut leftovers = self.leftovers.lock().unwrap();
            let before = leftovers.len();
            leftovers.retain(|r| r.sid != sid);
            if leftovers.len() == before {
                return Err("not a leftover devdock process".into());
            }
        }
        if kill {
            signal_session(sid, libc::SIGTERM);
            thread::spawn(move || {
                thread::sleep(STOP_GRACE);
                signal_session(sid, libc::SIGKILL);
            });
        }
        self.save_runs(&self.entries.lock().unwrap());
        Ok(())
    }

    fn emit_status(&self, key: &str) {
        let info = {
            let entries = self.entries.lock().unwrap();
            entries.get(key).map(|e| runtime_info(key, e))
        };
        if let Some(info) = info {
            let _ = self.app.emit("service-status", info);
        }
        // Called without holding the lock: the tray reads a snapshot.
        (self.on_change)(&self.app);
    }

    pub fn public_url(&self, key: &str) -> Option<String> {
        self.entries.lock().unwrap().get(key).and_then(|e| e.public_url.clone())
    }

    /// The command of the current run, if it's running.
    pub fn running_command(&self, key: &str) -> Option<String> {
        self.entries.lock().unwrap().get(key).and_then(|e| Some(e.run.as_ref()?.command.clone()))
    }

    pub fn stats(&self) -> HashMap<String, ServiceStats> {
        self.stats.lock().unwrap().clone()
    }

    /// Every ~2s, sum CPU/memory/ports per running service and send them to the UI.
    fn spawn_stats_loop(weak: std::sync::Weak<Self>) {
        thread::spawn(move || loop {
            thread::sleep(Duration::from_secs(2));
            let Some(me) = weak.upgrade() else { return };
            let runs: Vec<StatsTarget> = me
                .entries
                .lock()
                .unwrap()
                .iter()
                .filter_map(|(k, e)| {
                    let r = e.run.as_ref()?;
                    Some(StatsTarget { key: k.clone(), sid: r.pid, dir: r.dir.clone(), compose: r.compose.clone() })
                })
                .collect();
            if runs.is_empty() && me.stats.lock().unwrap().is_empty() {
                continue;
            }
            let stats = collect_stats(&runs);
            *me.stats.lock().unwrap() = stats.clone();
            let _ = me.app.emit("service-stats", stats);
        });
    }

    /// Every 1.5s, check configured ports and flip Starting <-> Healthy.
    fn spawn_health_loop(weak: std::sync::Weak<Self>) {
        thread::spawn(move || loop {
            thread::sleep(Duration::from_millis(1500));
            let Some(me) = weak.upgrade() else { return };
            let targets: Vec<(String, u16, Option<String>, Status)> = {
                let entries = me.entries.lock().unwrap();
                entries
                    .iter()
                    .filter_map(|(k, e)| {
                        let run = e.run.as_ref()?;
                        Some((k.clone(), run.port?, run.health_path.clone(), e.status.unwrap_or(Status::Starting)))
                    })
                    .collect()
            };
            for (key, port, health_path, old) in targets {
                let new = match health_path {
                    _ if !port_open(port) => Status::Starting,
                    Some(path) if !http_ok(port, &path) => Status::Unhealthy,
                    _ => Status::Healthy,
                };
                if new != old {
                    let changed = {
                        let mut entries = me.entries.lock().unwrap();
                        match entries.get_mut(&key) {
                            Some(e) if e.run.is_some() && e.status.is_some_and(|s| s.is_alive()) => {
                                e.status = Some(new);
                                true
                            }
                            _ => false,
                        }
                    };
                    if changed {
                        me.emit_status(&key);
                    }
                }
            }
        });
    }
}

fn runtime_info(key: &str, e: &Entry) -> RuntimeInfo {
    RuntimeInfo {
        key: key.to_string(),
        status: e.status.unwrap_or(Status::Stopped),
        exit_code: e.exit_code,
        pid: e.run.as_ref().map(|r| r.pid),
        conflict: e.conflict.clone(),
        started_at: e.run.as_ref().map(|r| r.started_at),
        starts: e.starts,
        public_url: e.run.as_ref().and(e.public_url.clone()),
        last_duration_ms: e.last_duration_ms,
    }
}

/// 4s, 2m 14s, 1h 3m.
fn human_duration(ms: u64) -> String {
    let s = ms / 1000;
    match s {
        0..60 => format!("{s}s"),
        60..3600 => format!("{}m {}s", s / 60, s % 60),
        _ => format!("{}h {}m", s / 3600, s % 3600 / 60),
    }
}

fn unix_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

struct StatsTarget {
    key: String,
    sid: u32,
    dir: PathBuf,
    compose: Option<Vec<String>>,
}

fn collect_stats(runs: &[StatsTarget]) -> HashMap<String, ServiceStats> {
    let mut out: HashMap<String, ServiceStats> = runs.iter().map(|r| (r.key.clone(), ServiceStats::default())).collect();
    let by_sid: HashMap<i32, &str> = runs.iter().map(|r| (r.sid as i32, r.key.as_str())).collect();

    // CPU and memory: every process in each service's session (same match as stopping).
    let mut pid_key: HashMap<u32, &str> = HashMap::new();
    if let Ok(o) = std::process::Command::new("ps").args(["-axo", "pid=,pcpu=,rss="]).output() {
        for (pid, cpu, rss_kb) in parse_ps_usage(&String::from_utf8_lossy(&o.stdout)) {
            if let Some(key) = by_sid.get(&unsafe { libc::getsid(pid as i32) }) {
                let s = out.get_mut(*key).unwrap();
                s.cpu += cpu;
                s.mem_bytes += rss_kb * 1024;
                pid_key.insert(pid, key);
            }
        }
    }

    // Listening ports, from one lsof call for all of them.
    if let Ok(o) = std::process::Command::new("lsof").args(["-nP", "-iTCP", "-sTCP:LISTEN", "-Fpn"]).output() {
        for (pid, port) in parse_lsof_ports(&String::from_utf8_lossy(&o.stdout)) {
            if let Some(key) = pid_key.get(&pid) {
                out.get_mut(*key).unwrap().ports.push(port);
            }
        }
    }
    for s in out.values_mut() {
        s.ports.sort_unstable();
        s.ports.dedup();
    }

    // `docker compose up` services: the containers do the work, not the CLI in the terminal.
    let compose: Vec<&StatsTarget> = runs.iter().filter(|r| r.compose.is_some()).collect();
    if !compose.is_empty() {
        let mut ids: Vec<(String, &str)> = Vec::new();
        for c in docker::compose_containers() {
            let owner = compose.iter().find(|r| {
                let names = r.compose.as_ref().unwrap();
                r.dir.to_string_lossy().trim_end_matches('/') == c.working_dir
                    && (names.is_empty() || names.contains(&c.service))
            });
            if let Some(r) = owner {
                if docker::is_orbstack() {
                    out.get_mut(&r.key).unwrap().orb_hosts.push(format!("{}.{}.orb.local", c.service, c.project));
                }
                ids.push((c.id, &r.key));
            }
        }
        let id_list: Vec<String> = ids.iter().map(|i| i.0.clone()).collect();
        for (id, cpu, mem) in docker::container_stats(&id_list) {
            // docker stats prints short ids; ps may too, so match by prefix.
            if let Some((_, key)) = ids.iter().find(|(i, _)| i.starts_with(&id) || id.starts_with(i.as_str())) {
                let s = out.get_mut(*key).unwrap();
                s.cpu += cpu;
                s.mem_bytes += mem;
            }
        }
    }
    out
}

/// A process listening on a TCP port (the Ports view).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Listener {
    pub port: u16,
    pub pid: u32,
    /// Short process name from lsof (e.g. "node").
    pub name: String,
    /// Full command line.
    pub command: String,
    /// Working directory: usually the project folder.
    pub cwd: Option<String>,
    /// The devdock service that started it, if any.
    pub service_key: Option<String>,
    /// System daemons and Mac apps (hidden unless asked for). Docker/OrbStack port forwards aren't.
    pub system: bool,
}

impl Runner {
    /// Every TCP port this user's processes listen on. lsof can't see other users' without sudo.
    pub fn listeners(&self) -> Vec<Listener> {
        let Ok(o) = std::process::Command::new("lsof").args(["-nP", "-iTCP", "-sTCP:LISTEN", "-Fpcn"]).output() else {
            return vec![];
        };
        let mut found = parse_lsof_listen(&String::from_utf8_lossy(&o.stdout));
        found.retain(|(pid, _, _)| *pid != std::process::id());
        found.sort_by_key(|(pid, _, port)| (*port, *pid));
        found.dedup_by_key(|(pid, _, port)| (*port, *pid)); // IPv4 + IPv6 listeners
        if found.is_empty() {
            return vec![];
        }
        let mut pids: Vec<String> = found.iter().map(|f| f.0.to_string()).collect();
        pids.sort();
        pids.dedup();
        let pid_list = pids.join(",");
        let commands: HashMap<u32, String> = std::process::Command::new("ps")
            .args(["-o", "pid=,command=", "-p", &pid_list])
            .output()
            .map(|o| {
                String::from_utf8_lossy(&o.stdout)
                    .lines()
                    .filter_map(|l| {
                        let (pid, cmd) = l.trim_start().split_once(' ')?;
                        Some((pid.parse().ok()?, cmd.trim().to_string()))
                    })
                    .collect()
            })
            .unwrap_or_default();
        let cwds: HashMap<u32, String> = std::process::Command::new("lsof")
            .args(["-a", "-d", "cwd", "-p", &pid_list, "-Fpn"])
            .output()
            .map(|o| {
                let mut map = HashMap::new();
                let mut pid = None;
                for line in String::from_utf8_lossy(&o.stdout).lines() {
                    if let Some(p) = line.strip_prefix('p') {
                        pid = p.parse().ok();
                    } else if let (Some(n), Some(p)) = (line.strip_prefix('n'), pid) {
                        map.insert(p, n.to_string());
                    }
                }
                map
            })
            .unwrap_or_default();
        let sessions: HashMap<i32, String> = self
            .entries
            .lock()
            .unwrap()
            .iter()
            .filter_map(|(k, e)| Some((e.run.as_ref()?.pid as i32, k.clone())))
            .collect();
        found
            .into_iter()
            .map(|(pid, name, port)| {
                let command = commands.get(&pid).cloned().unwrap_or_else(|| name.clone());
                Listener {
                    port,
                    pid,
                    // The executable path, not the command line: Electron helpers rewrite their argv.
                    system: is_system_process(&exe_path(pid).unwrap_or_else(|| command.clone())),
                    service_key: sessions.get(&unsafe { libc::getsid(pid as i32) }).cloned(),
                    cwd: cwds.get(&pid).cloned(),
                    name,
                    command,
                }
            })
            .collect()
    }
}

/// The real executable of a process, from the kernel.
fn exe_path(pid: u32) -> Option<String> {
    let mut buf = vec![0u8; libc::PROC_PIDPATHINFO_MAXSIZE as usize];
    let n = unsafe { libc::proc_pidpath(pid as i32, buf.as_mut_ptr().cast(), buf.len() as u32) };
    (n > 0).then(|| String::from_utf8_lossy(&buf[..n as usize]).into_owned())
}

/// macOS daemons and GUI apps (Spotify, Figma, AirPlay…) rather than dev servers.
fn is_system_process(command: &str) -> bool {
    let lower = command.to_lowercase();
    if ["docker", "orbstack", "vpnkit"].iter().any(|d| lower.contains(d)) {
        return false;
    }
    command.starts_with("/System/")
        || command.starts_with("/usr/libexec/")
        || command.starts_with("/usr/sbin/")
        || command.contains(".app/Contents/")
}

/// lsof -F pcn: `p<pid>`, `c<command>`, then `n<addr>:<port>` lines -> (pid, command, port).
fn parse_lsof_listen(out: &str) -> Vec<(u32, String, u16)> {
    let (mut pid, mut name) = (None, String::new());
    let mut found = Vec::new();
    for line in out.lines() {
        if let Some(p) = line.strip_prefix('p') {
            pid = p.parse().ok();
        } else if let Some(c) = line.strip_prefix('c') {
            name = c.to_string();
        } else if let (Some(addr), Some(p)) = (line.strip_prefix('n'), pid) {
            if let Some(port) = addr.rsplit(':').next().and_then(|x| x.parse().ok()) {
                found.push((p, name.clone(), port));
            }
        }
    }
    found
}

/// `ps -o pid=,pcpu=,rss=` -> (pid, cpu %, rss KB).
fn parse_ps_usage(out: &str) -> Vec<(u32, f32, u64)> {
    out.lines()
        .filter_map(|l| {
            let mut f = l.split_whitespace();
            Some((f.next()?.parse().ok()?, f.next()?.parse().ok()?, f.next()?.parse().ok()?))
        })
        .collect()
}

/// lsof -F pn: `p<pid>` then `n<addr>:<port>` lines for that process.
fn parse_lsof_ports(out: &str) -> Vec<(u32, u16)> {
    let mut pid = None;
    let mut found = Vec::new();
    for line in out.lines() {
        if let Some(p) = line.strip_prefix('p') {
            pid = p.parse().ok();
        } else if let (Some(addr), Some(p)) = (line.strip_prefix('n'), pid) {
            if let Some(port) = addr.rsplit(':').next().and_then(|x| x.parse().ok()) {
                found.push((p, port));
            }
        }
    }
    found
}

/// GET http://localhost:<port><path>; true on a 2xx/3xx status. Plain HTTP/1.1 by hand:
/// one request line doesn't justify an HTTP client dependency.
fn http_ok(port: u16, path: &str) -> bool {
    let path = path.split_whitespace().next().unwrap_or("/");
    let path = if path.starts_with('/') { path.to_string() } else { format!("/{path}") };
    [IpAddr::V4(Ipv4Addr::LOCALHOST), IpAddr::V6(Ipv6Addr::LOCALHOST)].iter().any(|ip| {
        let Ok(mut s) = TcpStream::connect_timeout(&SocketAddr::new(*ip, port), Duration::from_millis(300)) else {
            return false;
        };
        // Generous: frameworks like Next compile a route on its first request.
        let _ = s.set_read_timeout(Some(Duration::from_secs(5)));
        let _ = s.set_write_timeout(Some(Duration::from_secs(2)));
        let req = format!("GET {path} HTTP/1.1\r\nHost: localhost:{port}\r\nUser-Agent: devdock\r\nConnection: close\r\n\r\n");
        if s.write_all(req.as_bytes()).is_err() {
            return false;
        }
        let mut buf = [0u8; 16];
        let mut n = 0;
        while n < 12 {
            match s.read(&mut buf[n..]) {
                Ok(0) | Err(_) => break,
                Ok(k) => n += k,
            }
        }
        String::from_utf8_lossy(&buf[..n])
            .split_whitespace()
            .nth(1)
            .and_then(|c| c.parse::<u16>().ok())
            .is_some_and(|c| (200..400).contains(&c))
    })
}

/// When .nvmrc / .node-version pins a Node version and the service's shell runs
/// another one, say so. Runs the same login shell the service does, in the same dir.
fn node_version_warning(dir: &Path, root: &Path) -> Option<String> {
    let (file, wanted) = [dir, root].iter().flat_map(|d| [d.join(".nvmrc"), d.join(".node-version")]).find_map(|p| {
        let v = std::fs::read_to_string(&p).ok()?.trim().to_string();
        Some((p.file_name()?.to_string_lossy().into_owned(), v))
    })?;
    // Aliases like lts/* or "node" would need nvm itself to resolve; skip them.
    if !wanted.trim_start_matches('v').starts_with(|c: char| c.is_ascii_digit()) {
        return None;
    }
    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".into());
    let mut child = std::process::Command::new(shell)
        .args(["-l", "-i", "-c", "node -v"])
        .current_dir(dir)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .spawn()
        .ok()?;
    let deadline = Instant::now() + Duration::from_secs(10);
    while child.try_wait().ok()?.is_none() {
        if Instant::now() > deadline {
            let _ = child.kill();
            return None;
        }
        thread::sleep(Duration::from_millis(100));
    }
    let mut out = String::new();
    child.stdout.take()?.read_to_string(&mut out).ok()?;
    // Shell startup files may print too; the version is the last v<digit> line.
    let actual = out.lines().map(str::trim).filter(|l| l.starts_with('v') && l[1..].starts_with(|c: char| c.is_ascii_digit())).last()?;
    (!node_matches(&wanted, actual)).then(|| format!("⚠ {file} asks for Node {wanted}, but node here is {actual}"))
}

/// "20" matches v20.11.0, "20.11" matches v20.11.1, "v20.11.0" only itself.
fn node_matches(wanted: &str, actual: &str) -> bool {
    let (w, a) = (wanted.trim_start_matches('v'), actual.trim_start_matches('v'));
    a == w || a.starts_with(&format!("{w}."))
}

/// Dev servers may bind IPv4 or IPv6 localhost (Node 17+ often picks ::1).
pub(crate) fn port_open(port: u16) -> bool {
    let timeout = Duration::from_millis(300);
    [IpAddr::V4(Ipv4Addr::LOCALHOST), IpAddr::V6(Ipv6Addr::LOCALHOST)]
        .iter()
        .any(|ip| TcpStream::connect_timeout(&SocketAddr::new(*ip, port), timeout).is_ok())
}

/// Signal the service's whole session: the shell, the dev server, and anything
/// they forked. Interactive shells may move commands into their own process
/// group, so killing only the group isn't enough; we signal every process in the
/// session. (macOS pkill/pgrep have no `-s`, so we match getsid() ourselves.)
fn signal_session(pid: u32, sig: i32) {
    for p in session_pids(pid) {
        unsafe {
            libc::kill(p, sig);
        }
    }
}

fn session_pids(sid: u32) -> Vec<i32> {
    session_procs(sid).into_iter().map(|p| p.pid).collect()
}

/// Processes whose session id is `sid`. The PTY child is the session leader, so
/// its pid is the sid; orphans reparented to launchd keep it too.
fn session_procs(sid: u32) -> Vec<ProcInfo> {
    if sid == 0 {
        return Vec::new();
    }
    let Ok(out) = std::process::Command::new("ps").args(["-axo", "pid=,command="]).output() else {
        return Vec::new();
    };
    String::from_utf8_lossy(&out.stdout)
        .lines()
        .filter_map(|l| {
            let (pid, command) = l.trim_start().split_once(' ')?;
            Some(ProcInfo { pid: pid.parse().ok()?, command: command.trim().to_string() })
        })
        .filter(|p| unsafe { libc::getsid(p.pid) } == sid as i32)
        .collect()
}

/// (pid, command name) of every process listening on a TCP port, via lsof.
/// lsof only sees our own user's processes without sudo.
fn listeners(port: u16) -> Vec<(u32, String)> {
    let Ok(out) = std::process::Command::new("lsof")
        .args(["-nP", &format!("-iTCP:{port}"), "-sTCP:LISTEN", "-Fpc"])
        .output()
    else {
        return Vec::new();
    };
    parse_lsof(&String::from_utf8_lossy(&out.stdout))
}

/// lsof -F output: a `p<pid>` line, then `c<command>` for that process.
fn parse_lsof(out: &str) -> Vec<(u32, String)> {
    let mut found = Vec::new();
    for line in out.lines() {
        if let Some(pid) = line.strip_prefix('p').and_then(|p| p.parse().ok()) {
            found.push((pid, String::new()));
        } else if let (Some(cmd), Some(last)) = (line.strip_prefix('c'), found.last_mut()) {
            last.1 = cmd.to_string();
        }
    }
    found
}

fn port_holder(port: u16) -> PortHolder {
    let first = listeners(port).into_iter().next();
    PortHolder { port, pid: first.as_ref().map(|f| f.0), command: first.map(|f| f.1) }
}

/// Kill the process holding `port`, but only if `pid` is still the one listening
/// (the UI showed the user that pid; don't kill whatever replaced it). SIGTERM,
/// then SIGKILL if the port is still held after the grace period.
pub fn kill_port_holder(port: u16, pid: u32) -> Result<(), String> {
    if pid == std::process::id() || !listeners(port).iter().any(|l| l.0 == pid) {
        return Ok(()); // no longer holds the port; the next start re-checks anyway
    }
    unsafe { libc::kill(pid as i32, libc::SIGTERM) };
    let deadline = Instant::now() + STOP_GRACE;
    while port_open(port) && Instant::now() < deadline {
        thread::sleep(Duration::from_millis(100));
    }
    if port_open(port) {
        unsafe { libc::kill(pid as i32, libc::SIGKILL) };
        thread::sleep(Duration::from_millis(300));
    }
    if port_open(port) {
        return Err(format!("port {port} is still in use"));
    }
    Ok(())
}

/// Trim old runs, then open a new log file named by start time (sorts oldest first).
fn open_log(dir: &Path) -> Option<RunLog> {
    std::fs::create_dir_all(dir).ok()?;
    trim_logs(dir, LOG_RUNS - 1, LOG_BYTES / 2);
    let millis = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).ok()?.as_millis();
    let file = std::fs::File::create(dir.join(format!("{millis}.log"))).ok()?;
    Some(RunLog { file, bytes: 0, capped: false })
}

/// Delete the oldest `.log` files until at most `keep` remain and they total
/// at most `max_bytes`.
fn trim_logs(dir: &Path, keep: usize, max_bytes: u64) {
    let Ok(read) = std::fs::read_dir(dir) else { return };
    let mut logs: Vec<(PathBuf, u64)> = read
        .filter_map(|e| e.ok())
        .filter(|e| e.path().extension().is_some_and(|x| x == "log"))
        .map(|e| (e.path(), e.metadata().map(|m| m.len()).unwrap_or(0)))
        .collect();
    logs.sort();
    let mut total: u64 = logs.iter().map(|l| l.1).sum();
    let mut i = 0;
    while i < logs.len() && (logs.len() - i > keep || total > max_bytes) {
        let _ = std::fs::remove_file(&logs[i].0);
        total -= logs[i].1;
        i += 1;
    }
}

/// Seconds since epoch when this machine booted (macOS `kern.boottime`).
fn boot_time() -> u64 {
    std::process::Command::new("sysctl")
        .args(["-n", "kern.boottime"])
        .output()
        .ok()
        .and_then(|o| {
            let s = String::from_utf8_lossy(&o.stdout).into_owned();
            s.split("sec = ").nth(1)?.split(',').next()?.trim().parse().ok()
        })
        .unwrap_or(0)
}

/// Records from the last devdock whose sessions still have live processes.
fn find_leftovers(runs_file: &Path, boot: u64) -> Vec<RunRecord> {
    let records: Vec<RunRecord> = std::fs::read_to_string(runs_file)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default();
    records
        .into_iter()
        .filter(|r| r.boot == boot && !session_pids(r.sid).is_empty())
        .collect()
}

/// Decode bytes to UTF-8, holding back an incomplete multi-byte character
/// at the end of a chunk until the next read completes it.
fn decode_utf8(pending: &mut Vec<u8>, chunk: &[u8]) -> String {
    pending.extend_from_slice(chunk);
    let mut out = String::new();
    loop {
        match std::str::from_utf8(pending) {
            Ok(s) => {
                out.push_str(s);
                pending.clear();
                return out;
            }
            Err(e) => {
                let valid = e.valid_up_to();
                out.push_str(std::str::from_utf8(&pending[..valid]).expect("validated prefix"));
                match e.error_len() {
                    Some(bad) => {
                        out.push('\u{FFFD}');
                        pending.drain(..valid + bad);
                    }
                    None => {
                        pending.drain(..valid);
                        return out;
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn utf8_split_across_chunks() {
        let mut pending = Vec::new();
        let bytes = "ok ✓".as_bytes();
        let (a, b) = bytes.split_at(bytes.len() - 1);
        assert_eq!(decode_utf8(&mut pending, a), "ok ");
        assert_eq!(decode_utf8(&mut pending, b), "✓");
        assert!(pending.is_empty());
    }

    #[test]
    fn lsof_output_parsed() {
        let out = "p123\ncnode\np456\ncpython3\n";
        assert_eq!(parse_lsof(out), vec![(123, "node".into()), (456, "python3".into())]);
        assert!(parse_lsof("").is_empty());
    }

    #[test]
    fn usage_and_ports_parsed() {
        assert_eq!(parse_ps_usage("  123  12.5  40960\nbad line\n"), vec![(123, 12.5, 40960)]);
        let lsof = "p100\nn*:5173\nn[::1]:24678\np200\nn127.0.0.1:8000\n";
        assert_eq!(parse_lsof_ports(lsof), vec![(100, 5173), (100, 24678), (200, 8000)]);
    }

    #[test]
    fn listeners_parsed_and_classified() {
        let out = "p100\ncnode\nn*:5173\nn[::1]:5173\np200\ncControlCe\nn*:7000\n";
        assert_eq!(
            parse_lsof_listen(out),
            vec![(100, "node".into(), 5173), (100, "node".into(), 5173), (200, "ControlCe".into(), 7000)]
        );
        assert!(is_system_process("/System/Library/CoreServices/ControlCenter.app/Contents/MacOS/ControlCenter"));
        assert!(is_system_process("/Applications/Spotify.app/Contents/MacOS/Spotify"));
        assert!(!is_system_process("/Applications/OrbStack.app/Contents/MacOS/OrbStack Helper"));
        assert!(!is_system_process("node /Users/me/atlas/node_modules/.bin/vite"));
    }

    #[test]
    fn node_versions_compared() {
        assert!(node_matches("20", "v20.11.0"));
        assert!(node_matches("v20.11.0", "v20.11.0"));
        assert!(node_matches("20.11", "v20.11.1"));
        assert!(!node_matches("20", "v22.3.0"));
        assert!(!node_matches("2", "v20.1.0"));
    }

    #[test]
    fn health_url_checked() {
        use std::net::TcpListener;
        let serve = |status: &'static str| {
            let l = TcpListener::bind("127.0.0.1:0").unwrap();
            let port = l.local_addr().unwrap().port();
            thread::spawn(move || {
                if let Ok((mut s, _)) = l.accept() {
                    let mut buf = [0u8; 512];
                    let _ = s.read(&mut buf);
                    let _ = s.write_all(format!("HTTP/1.1 {status}\r\nContent-Length: 0\r\n\r\n").as_bytes());
                }
            });
            port
        };
        assert!(http_ok(serve("200 OK"), "/health"));
        assert!(!http_ok(serve("500 Internal Server Error"), "health"));
    }

    #[test]
    fn invalid_bytes_replaced() {
        let mut pending = Vec::new();
        assert_eq!(decode_utf8(&mut pending, b"a\xffb"), "a\u{FFFD}b");
    }
}

#[cfg(test)]
mod session_tests {
    use super::*;

    /// Stopping must also kill processes the command forks (e.g. vite's esbuild child).
    #[test]
    fn signal_session_kills_grandchildren() {
        let pair = native_pty_system()
            .openpty(PtySize { rows: 24, cols: 80, pixel_width: 0, pixel_height: 0 })
            .unwrap();
        let mut cmd = CommandBuilder::new("bash");
        cmd.args(["-l", "-i", "-c", "sleep 300 & sleep 301; wait"]);
        let mut child = pair.slave.spawn_command(cmd).unwrap();
        drop(pair.slave);
        // Drain output like the app does: on macOS a process can't finish exiting
        // while its PTY has unread output, so wait() below would hang forever.
        let mut reader = pair.master.try_clone_reader().unwrap();
        thread::spawn(move || std::io::copy(&mut reader, &mut std::io::sink()));
        let pid = child.process_id().unwrap();
        thread::sleep(Duration::from_millis(800));

        let count = || session_pids(pid).len();
        assert!(count() >= 2, "expected shell + sleeps in session");
        signal_session(pid, libc::SIGTERM);
        let _ = child.wait();
        thread::sleep(Duration::from_millis(300));
        assert_eq!(count(), 0, "processes left in session after SIGTERM");
    }
    /// The UI's Kill button must only ever hit the process actually listening on the port.
    #[test]
    fn kill_port_holder_only_kills_the_listener() {
        use std::io::BufRead;
        let script = "import socket,time\ns=socket.socket()\ns.bind(('127.0.0.1',0))\ns.listen()\nprint(s.getsockname()[1],flush=True)\ntime.sleep(60)";
        let mut child = std::process::Command::new("python3")
            .args(["-I", "-c", script])
            .stdout(std::process::Stdio::piped())
            .spawn()
            .unwrap();
        let mut line = String::new();
        std::io::BufReader::new(child.stdout.take().unwrap()).read_line(&mut line).unwrap();
        let port: u16 = line.trim().parse().unwrap();

        assert_eq!(port_holder(port).pid, Some(child.id()));
        kill_port_holder(port, std::process::id()).unwrap(); // not the listener: no-op
        assert!(port_open(port), "killed something that wasn't the listener");
        kill_port_holder(port, child.id()).unwrap();
        assert!(!port_open(port));
        let _ = child.wait();
    }

    #[test]
    fn trim_logs_keeps_newest_within_budget() {
        let dir = std::env::temp_dir().join(format!("devdock-logs-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        for (name, size) in [("1000", 10), ("2000", 10), ("3000", 10), ("4000", 30), ("5000", 5)] {
            std::fs::write(dir.join(format!("{name}.log")), vec![b'x'; size]).unwrap();
        }
        std::fs::write(dir.join("notes.txt"), "not a log").unwrap();
        let names = || {
            let mut v: Vec<String> = std::fs::read_dir(&dir).unwrap().map(|e| e.unwrap().file_name().into_string().unwrap()).collect();
            v.sort();
            v
        };
        trim_logs(&dir, 4, 1000); // count limit: oldest goes
        assert_eq!(names(), ["2000.log", "3000.log", "4000.log", "5000.log", "notes.txt"]);
        trim_logs(&dir, 4, 40); // size limit: 55 bytes -> drop oldest until <= 40
        assert_eq!(names(), ["4000.log", "5000.log", "notes.txt"]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn boot_time_is_read() {
        assert!(boot_time() > 1_000_000_000);
    }
}
