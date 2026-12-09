import { getCurrentWebview } from "@tauri-apps/api/webview";
import { useEffect, useState, type CSSProperties } from "react";
import { Icon } from "./components/Icon";
import { Leftovers } from "./components/Leftovers";
import { Settings, type SettingsTab } from "./components/Settings";
import { ProjectEditor } from "./components/ProjectEditor";
import { ServicePane } from "./components/ServicePane";
import { PortsPane } from "./components/PortsPane";
import { Sidebar } from "./components/Sidebar";
import { SidebarResizer } from "./components/SidebarResizer";
import { UpdateBanner } from "./components/UpdateBanner";
import { api } from "./lib/api";
import { attempt, store, useStore } from "./lib/store";
import { usePersisted } from "./lib/persisted";
import { usePrefs } from "./lib/prefs";
import { applyTerminalPrefs, clearTerminal, sizeFor } from "./lib/terminals";
import { isAlive, PORTS_KEY, serviceKey, TUNNEL_KEY, type Project, type Service } from "./lib/types";

type Editing = { project: Project | null; path?: string } | null;

// The tunnel isn't a configured service; this lets ServicePane show its log.
const tunnelProject: Project = { id: "devdock", name: "devdock", path: "", services: [] };
const tunnelService: Service = { id: "tunnel", name: "tunnel", command: "cloudflared tunnel run", env: {}, dependsOn: [] };

export function App() {
  const [sidebarW, setSidebarW] = usePersisted("sidebarWidth", 240);
  const [sidebarHidden, setSidebarHidden] = usePersisted("sidebarHidden", false);
  const toggleSidebar = () => setSidebarHidden(!sidebarHidden);
  const projects = useStore((s) => s.config.projects);
  const loaded = useStore((s) => s.loaded);
  const error = useStore((s) => s.error);
  const errorSticky = useStore((s) => s.errorSticky);
  const announcement = useStore((s) => s.announcement);
  const [holdError, setHoldError] = useState(false); // hovered or focused: don't auto-dismiss
  const [selected, setSelected] = useState<string | null>(null);
  const [editing, setEditing] = useState<Editing>(null);
  const [settings, setSettings] = useState<SettingsTab | null>(null);
  const tunnelOpen = settings !== null;
  const setTunnelOpen = (open: boolean) => setSettings(open ? "tunnel" : null);
  const prefs = usePrefs();
  useEffect(() => void applyTerminalPrefs(), [prefs]);
  const [dropping, setDropping] = useState(false);

  // Selectable rows, in sidebar order: active projects' services, then the tunnel.
  const all = [
    ...projects
      .filter((p) => !p.archived)
      .flatMap((p) => p.services.map((s) => ({ project: p, service: s, key: serviceKey(p.id, s.id) }))),
    { project: tunnelProject, service: tunnelService, key: TUNNEL_KEY },
  ];
  const current = all.find((x) => x.key === selected) ?? null;
  const portsOpen = selected === PORTS_KEY;
  useEffect(() => store.setSelected(portsOpen ? PORTS_KEY : (current?.key ?? null)), [current?.key, portsOpen]);
  useEffect(() => {
    if (!current && !portsOpen && all.length > 1) setSelected(all[0].key);
  }, [current, all.length]); // eslint-disable-line react-hooks/exhaustive-deps

  // Keyboard: ⌃⌘S sidebar, ⌘N add, ⌘, settings, ⌘↩ start, ⌘R restart, ⌘. stop, ⌘K clear, ⌘↑/⌘↓ move. (Sheets handle Escape themselves.)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const sheetOpen = !!editing || tunnelOpen;
      // ⌃⌘S: macOS's standard Show/Hide Sidebar shortcut.
      if (e.metaKey && e.ctrlKey && !e.altKey && e.key.toLowerCase() === "s") {
        e.preventDefault();
        return toggleSidebar();
      }
      if (!e.metaKey || e.altKey || e.ctrlKey) return;
      const run = (fn: () => void) => {
        e.preventDefault();
        fn();
      };
      if (e.key === "n") return run(() => setEditing({ project: null }));
      if (e.key === ",") return run(() => setSettings("general"));
      if (sheetOpen) return;
      // Sidebar order: services, then Ports, then the tunnel.
      if (e.key === "ArrowUp" || e.key === "ArrowDown") {
        const order = [...all.slice(0, -1).map((x) => x.key), PORTS_KEY, TUNNEL_KEY];
        const next = order[order.indexOf(portsOpen ? PORTS_KEY : (current?.key ?? "")) + (e.key === "ArrowUp" ? -1 : 1)];
        if (next) run(() => setSelected(next));
        return;
      }
      if (!current) return;
      const { project, service, key } = current;
      const controls = key !== TUNNEL_KEY;
      const alive = isAlive(store.get().runtime[key]?.status);
      if (e.key === "Enter" && controls && !alive)
        return run(() => void attempt(() => api.startService(project.id, service.id, sizeFor(key))));
      if (e.key === "r" && controls && alive)
        return run(() => void attempt(() => api.restartService(project.id, service.id, sizeFor(key))));
      if (e.key === "." && controls && alive) return run(() => void attempt(() => api.stopService(project.id, service.id)));
      if (e.key === "k") return run(() => clearTerminal(key));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // Drop a folder on the window to add it as a project.
  useEffect(() => {
    const off = getCurrentWebview().onDragDropEvent(({ payload }) => {
      if (payload.type === "enter") setDropping(payload.paths.length > 0);
      else if (payload.type === "leave") setDropping(false);
      else if (payload.type === "drop") {
        setDropping(false);
        if (payload.paths[0]) setEditing({ project: null, path: payload.paths[0] });
      }
    });
    return () => void off.then((f) => f());
  }, []);

  useEffect(() => {
    if (!error || errorSticky || holdError) return;
    const t = setTimeout(() => store.setError(null), 8000);
    return () => clearTimeout(t);
  }, [error, errorSticky, holdError]);

  return (
    <div
      className={`app${sidebarHidden ? " sidebar-hidden" : ""}`}
      style={{ "--sidebar-w": `${sidebarW}px` } as CSSProperties}
    >
      <button
        className="icon-btn sidebar-toggle"
        aria-label={sidebarHidden ? "Show sidebar" : "Hide sidebar"}
        aria-expanded={!sidebarHidden}
        aria-controls="sidebar"
        title={`${sidebarHidden ? "Show" : "Hide"} Sidebar (⌃⌘S)`}
        onClick={toggleSidebar}
      >
        <Icon name="sidebar" />
      </button>
      <Sidebar
        selected={portsOpen ? PORTS_KEY : (current?.key ?? null)}
        onSelect={setSelected}
        onAdd={() => setEditing({ project: null })}
        onEdit={(project) => setEditing({ project })}
        onTunnelSettings={() => setTunnelOpen(true)}
        onSettings={() => setSettings("general")}
      />

      <SidebarResizer width={sidebarW} onWidth={setSidebarW} />

      <main className="main">
        <UpdateBanner />
        {error && (
          <div
            className="banner error-banner"
            role="alert"
            onMouseEnter={() => setHoldError(true)}
            onMouseLeave={() => setHoldError(false)}
            onFocus={() => setHoldError(true)}
            onBlur={() => setHoldError(false)}
          >
            <span>{error}</span>
            <button
              className="icon-btn"
              aria-label="Dismiss error"
              title="Dismiss"
              onClick={() => {
                setHoldError(false);
                store.setError(null);
              }}
            >
              <Icon name="close" size={12} />
            </button>
          </div>
        )}
        {portsOpen ? (
          <PortsPane />
        ) : current && current.key !== TUNNEL_KEY ? (
          <ServicePane key={current.key} project={current.project} service={current.service} serviceKey={current.key} />
        ) : current && projects.some((p) => !p.archived) ? (
          <ServicePane key={current.key} project={current.project} service={current.service} serviceKey={current.key} controls={false} />
        ) : (
          <div className="empty" data-tauri-drag-region>
            {loaded && (
              <>
                <h1>No projects yet</h1>
                <p className="muted">Drop a project folder here, or add one. devdock reads its package.json scripts.</p>
                <button className="primary" onClick={() => setEditing({ project: null })}>
                  Add project
                </button>
              </>
            )}
          </div>
        )}
      </main>

      {dropping && (
        <div className="drop-overlay">
          <span>Drop folder to add a project</span>
        </div>
      )}

      <div className="sr-only" role="status" aria-live="polite">
        {announcement}
      </div>

      {loaded && <Leftovers />}

      {settings && <Settings tab={settings} onTab={setSettings} onClose={() => setSettings(null)} />}

      {editing && <ProjectEditor initial={editing.project} initialPath={editing.path} onClose={() => setEditing(null)} />}
    </div>
  );
}
