import { useState } from "react";
import { deleteProject, moveProject, setArchived, setTunnelMode } from "../lib/actions";
import { api } from "../lib/api";
import { popupMenu } from "../lib/menu";
import { usePersisted } from "../lib/persisted";
import { attempt, useStore } from "../lib/store";
import { sizeFor } from "../lib/terminals";
import { isAlive, serviceKey, TUNNEL_KEY, type Project, type RuntimeInfo, type Service, type Status, PORTS_KEY } from "../lib/types";
import { EntityIcon } from "./EntityIcon";
import { GitBadge } from "./GitBadge";
import { Icon } from "./Icon";
import { StatusDot } from "./StatusDot";
import { duration, usageLine } from "../lib/format";
import { WorktreeSheet } from "./WorktreeSheet";

type Props = {
  selected: string | null;
  onSelect: (key: string) => void;
  onAdd: () => void;
  onEdit: (project: Project) => void;
  onTunnelSettings: () => void;
  onSettings: () => void;
};

/** Worst status wins, so one crashed service makes the whole project red. */
function projectStatus(project: Project, runtime: Record<string, RuntimeInfo>): Status {
  const statuses = project.services.map((s) => runtime[serviceKey(project.id, s.id)]?.status ?? "stopped");
  for (const s of ["crashed", "unhealthy", "starting", "healthy", "running"] as const) {
    if (statuses.includes(s)) return s;
  }
  return "stopped";
}

type Drop = { id: string; after: boolean } | null;

export function Sidebar({ selected, onSelect, onAdd, onEdit, onTunnelSettings, onSettings }: Props) {
  const projects = useStore((s) => s.config.projects);
  const tunnelName = useStore((s) => s.config.tunnel.name);
  const runtime = useStore((s) => s.runtime);
  const stats = useStore((s) => s.stats);
  const sharedCount = Object.values(runtime).filter((r) => r.key.startsWith("share/") && r.publicUrl && isAlive(r.status)).length;
  const errors = useStore((s) => s.errors);
  const tunnelMode = useStore((s) => s.tunnelMode);
  const [worktreeOf, setWorktreeOf] = useState<Project | null>(null);
  const tunnelAlive = isAlive(runtime[TUNNEL_KEY]?.status ?? "stopped");
  const [collapsed, setCollapsed] = usePersisted<string[]>("collapsed", []);
  const [archiveOpen, setArchiveOpen] = usePersisted("archiveOpen", false);
  const [dragging, setDragging] = useState<string | null>(null);
  const [drop, setDrop] = useState<Drop>(null);

  const active = projects.filter((p) => !p.archived);
  const archived = projects.filter((p) => p.archived);
  const toggle = (id: string) => setCollapsed(collapsed.includes(id) ? collapsed.filter((c) => c !== id) : [...collapsed, id]);
  const size = () => (selected ? sizeFor(selected) : { cols: 120, rows: 32 });
  const status = (p: Project, s: Service) => runtime[serviceKey(p.id, s.id)]?.status ?? "stopped";

  const projectMenu = (project: Project) => {
    const alive = project.services.some((s) => isAlive(status(project, s)));
    const i = active.indexOf(project);
    void popupMenu(
      project.archived
        ? [
            { text: "Unarchive", action: () => void setArchived(project, false) },
            { text: "Show in Finder", action: () => void attempt(() => api.openProjectFolder(project.id, "finder")) },
            "-",
            { text: "Delete…", action: () => void deleteProject(project) },
          ]
        : [
            alive
              ? { text: "Stop all", action: () => void attempt(() => api.stopProject(project.id)) }
              : { text: "Start servers", action: () => void attempt(() => api.startProject(project.id, size())), enabled: project.services.length > 0 },
            { text: "Edit…", action: () => onEdit(project) },
            "-",
            { text: "Show in Finder", action: () => void attempt(() => api.openProjectFolder(project.id, "finder")) },
            { text: "Open in Terminal", action: () => void attempt(() => api.openProjectFolder(project.id, "terminal")) },
            { text: "New worktree…", action: () => setWorktreeOf(project) },
            "-",
            { text: "Move up", enabled: i > 0, action: () => void moveProject(project.id, projects.indexOf(active[i - 1])) },
            { text: "Move down", enabled: i < active.length - 1, action: () => void moveProject(project.id, projects.indexOf(active[i + 1])) },
            "-",
            { text: "Archive", action: () => void setArchived(project, true) },
            { text: "Delete…", action: () => void deleteProject(project) },
          ],
    );
  };

  const serviceMenu = (project: Project, service: Service) => {
    const key = serviceKey(project.id, service.id);
    const alive = isAlive(status(project, service));
    onSelect(key);
    void popupMenu([
      alive
        ? { text: "Stop", action: () => void attempt(() => api.stopService(project.id, service.id)) }
        : { text: "Start", action: () => void attempt(() => api.startService(project.id, service.id, sizeFor(key))) },
      { text: "Restart", enabled: alive, action: () => void attempt(() => api.restartService(project.id, service.id, sizeFor(key))) },
      "-",
      { text: `Open localhost:${service.port ?? ""}`, enabled: alive && !!service.port, action: () => void attempt(() => api.openPort(service.port!)) },
      { text: `Open ${service.publicHost ?? "public URL"}`, enabled: alive && !!service.publicHost, action: () => void attempt(() => api.openTunnel(project.id, service.id)) },
      { text: "Show saved logs", action: () => void attempt(() => api.openLogs(key)) },
      "-",
      { text: "Edit project…", action: () => onEdit(project) },
    ]);
  };

  const onDragOver = (e: React.DragEvent, id: string) => {
    if (!dragging || dragging === id) return;
    e.preventDefault();
    const r = e.currentTarget.getBoundingClientRect();
    setDrop({ id, after: e.clientY > r.top + r.height / 2 });
  };

  const onDrop = () => {
    if (dragging && drop) {
      const from = projects.findIndex((p) => p.id === dragging);
      let to = projects.findIndex((p) => p.id === drop.id) + (drop.after ? 1 : 0);
      if (from < to) to -= 1;
      void moveProject(dragging, to);
    }
    setDragging(null);
    setDrop(null);
  };

  return (
    <nav className="sidebar" aria-label="Projects">
      <div className="sidebar-titlebar" data-tauri-drag-region />
      <div className="sidebar-header" data-tauri-drag-region>
        <span>Projects</span>
        <span className="row">
          <button className="icon-btn" title="Settings (⌘,)" aria-label="Settings" onClick={onSettings}>
            <Icon name="gear" />
          </button>
          <button className="icon-btn" title="Add project (⌘N)" aria-label="Add project" onClick={onAdd}>
            <Icon name="plus" />
          </button>
        </span>
      </div>

      <div className="sidebar-list">
        {active.map((project) => {
          const isCollapsed = collapsed.includes(project.id);
          const anyAlive = project.services.some((s) => isAlive(status(project, s)));
          const dropClass = drop?.id === project.id ? (drop.after ? " drop-after" : " drop-before") : "";
          return (
            <section
              key={project.id}
              className={`project${dragging === project.id ? " dragging" : ""}${dropClass}`}
              onDragOver={(e) => onDragOver(e, project.id)}
              onDrop={onDrop}
            >
              <div
                className="project-row"
                draggable
                onDragStart={(e) => {
                  e.dataTransfer.effectAllowed = "move";
                  setDragging(project.id);
                }}
                onDragEnd={() => {
                  setDragging(null);
                  setDrop(null);
                }}
                onClick={() => toggle(project.id)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  projectMenu(project);
                }}
                title={project.path}
              >
                <span className={`chevron${isCollapsed ? "" : " open"}`}>
                  <Icon name="chevron" size={10} />
                </span>
                <EntityIcon icon={project.icon} name={project.name} size={16} />
                <span className="project-name">{project.name}</span>
                <GitBadge projectId={project.id} />
                {isCollapsed && <StatusDot status={projectStatus(project, runtime)} />}
                <span className="row-actions">
                  {anyAlive ? (
                    <button
                      className="icon-btn"
                      title="Stop all"
                      aria-label="Stop all"
                      onClick={(e) => {
                        e.stopPropagation();
                        void attempt(() => api.stopProject(project.id));
                      }}
                    >
                      <Icon name="stop" size={12} />
                    </button>
                  ) : (
                    <button
                      className="icon-btn"
                      title="Start servers (tasks like builds run only when you run them)"
                      aria-label="Start servers"
                      disabled={project.services.length === 0}
                      onClick={(e) => {
                        e.stopPropagation();
                        void attempt(() => api.startProject(project.id, size()));
                      }}
                    >
                      <Icon name="play" size={12} />
                    </button>
                  )}
                  <button
                    className="icon-btn"
                    title="More"
                    aria-label="More"
                    onClick={(e) => {
                      e.stopPropagation();
                      projectMenu(project);
                    }}
                  >
                    <Icon name="more" />
                  </button>
                </span>
              </div>

              {!isCollapsed &&
                project.services.map((service) => {
                  const key = serviceKey(project.id, service.id);
                  const st = status(project, service);
                  const task = service.kind === "task";
                  const took = runtime[key]?.lastDurationMs;
                  return (
                    <div
                      key={service.id}
                      className={`service-row${selected === key ? " selected" : ""}`}
                      aria-current={selected === key ? "true" : undefined}
                      title={isAlive(st) ? usageLine(stats[key], runtime[key]) || undefined : undefined}
                      onClick={() => onSelect(key)}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        serviceMenu(project, service);
                      }}
                    >
                      <StatusDot status={st} task={task} />
                      {service.icon && <EntityIcon icon={service.icon} name={service.name} size={14} />}
                      <span className="service-name">{service.name}</span>
                      {errors[key] && <span className="error-badge" role="img" aria-label="New error output" />}
                      {task ? (
                        !isAlive(st) && took != null && st !== "stopped" ? <span className="service-port">{duration(took)}</span> : null
                      ) : service.port ? (
                        <span className="service-port">{service.port}</span>
                      ) : null}
                      <span className="row-actions">
                        {isAlive(st) ? (
                          <button
                            className="icon-btn"
                            title="Stop"
                            aria-label={`Stop ${service.name}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              void attempt(() => api.stopService(project.id, service.id));
                            }}
                          >
                            <Icon name="stop" size={12} />
                          </button>
                        ) : (
                          <button
                            className="icon-btn"
                            title={task ? "Run" : "Start"}
                            aria-label={`${task ? "Run" : "Start"} ${service.name}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              onSelect(key);
                              void attempt(() => api.startService(project.id, service.id, sizeFor(key)));
                            }}
                          >
                            <Icon name="play" size={12} />
                          </button>
                        )}
                      </span>
                    </div>
                  );
                })}
              {!isCollapsed && project.services.length === 0 && (
                <button className="service-empty" onClick={() => onEdit(project)}>
                  Add a service…
                </button>
              )}
            </section>
          );
        })}

        {active.length === 0 && (
          <button className="service-empty" onClick={onAdd}>
            Add a project…
          </button>
        )}

        {archived.length > 0 && (
          <section className="archived">
            <div className="group-row" onClick={() => setArchiveOpen(!archiveOpen)}>
              <span className={`chevron${archiveOpen ? " open" : ""}`}>
                <Icon name="chevron" size={10} />
              </span>
              <span>Archived</span>
              <span className="count">{archived.length}</span>
            </div>
            {archiveOpen &&
              archived.map((project) => (
                <div
                  key={project.id}
                  className="project-row archived-row"
                  title={`${project.path}\nRight-click to unarchive`}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    projectMenu(project);
                  }}
                  onDoubleClick={() => void setArchived(project, false)}
                >
                  <EntityIcon icon={project.icon} name={project.name} size={16} />
                  <span className="project-name">{project.name}</span>
                  <span className="row-actions">
                    <button
                      className="icon-btn"
                      title="More"
                      aria-label="More"
                      onClick={(e) => {
                        e.stopPropagation();
                        projectMenu(project);
                      }}
                    >
                      <Icon name="more" />
                    </button>
                  </span>
                </div>
              ))}
          </section>
        )}
      </div>

      <div className="sidebar-footer">
        <div
          className={`service-row${selected === PORTS_KEY ? " selected" : ""}`}
          title="Everything listening on a port, with one-click public links"
          onClick={() => onSelect(PORTS_KEY)}
        >
          <span className="row-icon">
            <Icon name="ports" />
          </span>
          <span className="service-name">Ports</span>
          {sharedCount > 0 && (
            <span className="badge" title={`${sharedCount} public link${sharedCount > 1 ? "s" : ""} open`}>
              {sharedCount} shared
            </span>
          )}
        </div>
        <div
          className={`service-row${selected === TUNNEL_KEY ? " selected" : ""}`}
          title={
            tunnelMode === "auto"
              ? "Automatic: starts with a public service, stops after the last one."
              : tunnelMode === "on"
                ? "Kept running by hand. Right-click › Automatic to hand it back."
                : "Kept stopped by hand. Right-click › Automatic to hand it back."
          }
          onClick={() => onSelect(TUNNEL_KEY)}
          onContextMenu={(e) => {
            e.preventDefault();
            void popupMenu([
              tunnelAlive
                ? { text: "Stop tunnel", action: () => void setTunnelMode("off") }
                : { text: "Start tunnel", action: () => void setTunnelMode("on") },
              { text: tunnelMode === "auto" ? "✓ Automatic" : "Automatic", enabled: tunnelMode !== "auto", action: () => void setTunnelMode("auto") },
              "-",
              { text: "Tunnel settings…", action: onTunnelSettings },
            ]);
          }}
        >
          <span className="row-icon">
            <Icon name="globe" />
          </span>
          <span className="service-name">Tunnel</span>
          <span className="service-port">{tunnelName}</span>
          <StatusDot status={runtime[TUNNEL_KEY]?.status ?? "stopped"} />
          {tunnelMode !== "auto" && <span className="badge">{tunnelMode === "on" ? "On" : "Off"}</span>}
          <span className="row-actions">
            <button
              className="icon-btn"
              title={tunnelAlive ? "Stop tunnel" : "Start tunnel"}
              aria-label={tunnelAlive ? "Stop tunnel" : "Start tunnel"}
              onClick={(e) => {
                e.stopPropagation();
                void setTunnelMode(tunnelAlive ? "off" : "on");
              }}
            >
              <Icon name={tunnelAlive ? "stop" : "play"} />
            </button>
            <button
              className="icon-btn"
              title="Tunnel settings"
              aria-label="Tunnel settings"
              onClick={(e) => {
                e.stopPropagation();
                onTunnelSettings();
              }}
            >
              <Icon name="gear" />
            </button>
          </span>
        </div>
      </div>
      {worktreeOf && <WorktreeSheet project={worktreeOf} onClose={() => setWorktreeOf(null)} />}
    </nav>
  );
}
