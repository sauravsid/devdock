//! Menu bar (tray) icon: per-project status and quick start/stop.

use crate::runner::{key, Status};
use crate::AppState;
use tauri::image::Image;
use tauri::menu::{Menu, MenuBuilder, MenuItemBuilder, SubmenuBuilder};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Manager, Wry};

const TRAY_ID: &str = "devdock-tray";

pub fn create(app: &AppHandle) -> tauri::Result<()> {
    let icon = Image::from_bytes(include_bytes!("../icons/tray.png"))?;
    TrayIconBuilder::with_id(TRAY_ID)
        // Template icons adapt to light/dark menu bars on macOS.
        .icon_templated(icon)
        .tooltip("devdock")
        .menu(&build_menu(app)?)
        .show_menu_on_left_click(true)
        .on_menu_event(|app, event| handle_menu(app, event.id().as_ref()))
        .build(app)?;
    Ok(())
}

/// Rebuild the menu and title from current state. Cheap enough to call on every status change.
pub fn refresh(app: &AppHandle) {
    let Some(tray) = app.tray_by_id(TRAY_ID) else { return };
    if let Ok(menu) = build_menu(app) {
        let _ = tray.set_menu(Some(menu));
    }
    let alive = app
        .try_state::<AppState>()
        .map(|s| {
            let tunnel = crate::tunnel::tunnel_key();
            s.runner
                .snapshot()
                .iter()
                .filter(|r| r.status.is_alive() && r.key != tunnel && !crate::share::is_share_key(&r.key))
                .count()
        })
        .unwrap_or(0);
    // Show how many services are running next to the icon; nothing when idle.
    let _ = tray.set_title(if alive > 0 { Some(alive.to_string()) } else { None });
}

fn glyph(status: Status) -> &'static str {
    match status {
        Status::Healthy | Status::Running => "🟢",
        Status::Starting => "🟡",
        Status::Unhealthy => "🟠",
        Status::Crashed => "🔴",
        Status::Stopped | Status::Exited => "⚪️",
    }
}

fn build_menu(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let mut menu = MenuBuilder::new(app);
    if let Some(state) = app.try_state::<AppState>() {
        let config = state.config.lock().unwrap().clone();
        // Live public links first, like a clipboard shelf: copy, open, or stop each one.
        let shares: Vec<(String, String)> = state
            .runner
            .snapshot()
            .into_iter()
            .filter(|r| crate::share::is_share_key(&r.key) && r.status.is_alive())
            .filter_map(|r| Some((r.key, r.public_url?)))
            .collect();
        for (k, url) in &shares {
            let label = crate::share::label_for(&config, k);
            let sub = SubmenuBuilder::new(app, format!("🔗  {label} — {}", url.trim_start_matches("https://")))
                .item(&MenuItemBuilder::with_id(format!("copy-url:{url}"), "Copy link").build(app)?)
                .item(&MenuItemBuilder::with_id(format!("open-url:{url}"), "Open").build(app)?)
                .item(&MenuItemBuilder::with_id(format!("stop-share:{k}"), "Stop sharing").build(app)?)
                .build()?;
            menu = menu.item(&sub);
        }
        if !shares.is_empty() {
            menu = menu.separator();
        }
        if config.projects.is_empty() {
            menu = menu.item(&MenuItemBuilder::new("No projects yet").enabled(false).build(app)?);
        }
        for project in config.projects.iter().filter(|p| !p.archived) {
            let statuses: Vec<Status> = project
                .services
                .iter()
                .map(|s| state.runner.status(&key(&project.id, &s.id)))
                .collect();
            let any_alive = statuses.iter().any(|s| s.is_alive());
            let project_glyph = if statuses.contains(&Status::Crashed) {
                "🔴"
            } else if statuses.contains(&Status::Unhealthy) {
                "🟠"
            } else if statuses.contains(&Status::Starting) {
                "🟡"
            } else if any_alive {
                "🟢"
            } else {
                "⚪️"
            };

            let mut sub = SubmenuBuilder::new(app, format!("{project_glyph}  {}", project.name));
            sub = if any_alive {
                sub.item(&MenuItemBuilder::with_id(format!("stop-project:{}", project.id), "Stop all").build(app)?)
            } else {
                sub.item(&MenuItemBuilder::with_id(format!("start-project:{}", project.id), "Start servers").build(app)?)
            };
            sub = sub.separator();
            for (service, status) in project.services.iter().zip(statuses) {
                let verb = match (status.is_alive(), service.is_task()) {
                    (true, _) => "Stop",
                    (false, true) => "Run",
                    (false, false) => "Start",
                };
                sub = sub.item(
                    &MenuItemBuilder::with_id(
                        format!("toggle:{}", key(&project.id, &service.id)),
                        format!("{}  {} — {verb}", glyph(status), service.name),
                    )
                    .build(app)?,
                );
            }
            menu = menu.item(&sub.build()?);
        }
    }
    menu.separator()
        .item(&MenuItemBuilder::with_id("open", "Open devdock").build(app)?)
        .item(&MenuItemBuilder::with_id("quit", "Quit devdock (stops all)").build(app)?)
        .build()
}

fn handle_menu(app: &AppHandle, id: &str) {
    match id {
        "open" => crate::show_main_window(app),
        "quit" => app.exit(0),
        _ => {
            let Some(state) = app.try_state::<AppState>() else { return };
            // Starts may wait on dependencies, so they run off the main (menu) thread.
            // Failures like port conflicts show up in the window via the service's status.
            let in_background = |f: Box<dyn FnOnce(&AppState) + Send>| {
                let app = app.clone();
                std::thread::spawn(move || f(&app.state::<AppState>()));
            };
            if let Some(project_id) = id.strip_prefix("start-project:") {
                let project_id = project_id.to_string();
                in_background(Box::new(move |s| {
                    let _ = crate::start_project_inner(s, &project_id, 120, 32);
                }));
            } else if let Some(project_id) = id.strip_prefix("stop-project:") {
                crate::stop_project_inner(&state, project_id);
            } else if let Some(url) = id.strip_prefix("copy-url:") {
                copy_to_clipboard(url);
            } else if let Some(url) = id.strip_prefix("open-url:") {
                let _ = std::process::Command::new("open").arg("--").arg(url).status();
            } else if let Some(k) = id.strip_prefix("stop-share:") {
                if crate::share::is_share_key(k) {
                    let _ = state.runner.stop(k);
                }
            } else if let Some(k) = id.strip_prefix("toggle:") {
                if let Some((project_id, service_id)) = k.split_once('/') {
                    if state.runner.status(k).is_alive() {
                        let _ = state.runner.stop(k);
                    } else {
                        let (p, s) = (project_id.to_string(), service_id.to_string());
                        in_background(Box::new(move |st| {
                            let _ = crate::start_service_inner(st, &p, &s, 120, 32);
                        }));
                    }
                }
            }
        }
    }
}

fn copy_to_clipboard(text: &str) {
    use std::io::Write;
    if let Ok(mut child) = std::process::Command::new("pbcopy").stdin(std::process::Stdio::piped()).spawn() {
        if let Some(mut stdin) = child.stdin.take() {
            let _ = stdin.write_all(text.as_bytes());
        }
        let _ = child.wait();
    }
}
