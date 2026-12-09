import { useEffect, useRef, useState } from "react";
import { api } from "../lib/api";
import { attempt, useStore } from "../lib/store";
import { popupMenu } from "../lib/menu";
import { attach, clearFind, clearTerminal, findInTerminal, focusTerminal, selectAllTerminal, sizeFor } from "../lib/terminals";
import { isAlive, shareKey, type Project, type Service } from "../lib/types";
import { EntityIcon } from "./EntityIcon";
import { GitBadge } from "./GitBadge";
import { Icon } from "./Icon";
import { StatusDot, statusLabel } from "./StatusDot";
import { duration, usageLine } from "../lib/format";
import { ShareLink } from "./ShareLink";

/** controls=false: a read-only log view (the tunnel's cloudflared process). */
type Props = { project: Project; service: Service; serviceKey: string; controls?: boolean };

export function ServicePane({ project, service, serviceKey, controls = true }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const findRef = useRef<HTMLInputElement>(null);
  const [find, setFind] = useState<string | null>(null); // null = find bar closed
  const [found, setFound] = useState(true);

  // ⌘F opens find (or refocuses it); the bar handles Enter / ⇧Enter / Escape.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey && e.key === "f" && !document.querySelector(".sheet")) {
        e.preventDefault();
        setFind((f) => f ?? "");
        requestAnimationFrame(() => findRef.current?.select());
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const closeFind = () => {
    setFind(null);
    clearFind(serviceKey);
  };
  const info = useStore((s) => s.runtime[serviceKey]);
  const usage = useStore((s) => s.stats[serviceKey]);
  const shared = useStore((s) => s.runtime[shareKey(project.id, service.id)]);
  const shareUrl = service.share && isAlive(shared?.status) ? shared?.publicUrl : null;
  const status = info?.status ?? "stopped";
  const alive = isAlive(status);
  const task = service.kind === "task";
  const took = info?.lastDurationMs;

  useEffect(() => {
    if (!hostRef.current) return;
    return attach(serviceKey, hostRef.current);
  }, [serviceKey]);

  const start = () => attempt(() => api.startService(project.id, service.id, sizeFor(serviceKey)));
  const stop = () => attempt(() => api.stopService(project.id, service.id));
  const restart = () => attempt(() => api.restartService(project.id, service.id, sizeFor(serviceKey)));
  const conflict = controls && !alive ? info?.conflict : null;
  const publicHost = service.publicHost;
  const killAndStart = (port: number, pid: number) =>
    attempt(async () => {
      await api.killPortHolder(port, pid);
      await api.startService(project.id, service.id, sizeFor(serviceKey));
    });

  return (
    <div className="pane">
      <header className="pane-toolbar" data-tauri-drag-region>
        <div className="pane-title" data-tauri-drag-region>
          {service.icon && <EntityIcon icon={service.icon} name={service.name} size={16} />}
          <h1 className="pane-name">{service.name}</h1>
          <span className="muted">{project.name}</span>
          <GitBadge projectId={project.id} />
          <span
            className={`status-pill status-${status}`}
            title={status === "unhealthy" ? `Port ${service.port} answers, but ${service.healthPath} doesn't return 2xx/3xx` : info?.pid ? `pid ${info.pid}` : undefined}
          >
            <StatusDot status={status} task={task} decorative />
            {statusLabel(status, task)}
            {status === "crashed" && info?.exitCode != null && ` · code ${info.exitCode}`}
            {task && (status === "exited" || status === "crashed") && took != null && ` · ${duration(took)}`}
          </span>
        </div>
        <span className="spacer" data-tauri-drag-region />
        {controls && (
          <div className="pane-actions">
            <button className="icon-btn" title="Clear output" aria-label="Clear output" onClick={() => attempt(() => clearTerminal(serviceKey))}>
              <Icon name="clear" />
            </button>
            <button className="icon-btn" title="Saved logs of the last 5 runs, in Finder" aria-label="Show saved logs" onClick={() => attempt(() => api.openLogs(serviceKey))}>
              <Icon name="logs" />
            </button>
            {alive ? (
              <>
                {!task && (
                  <button onClick={restart}>
                    <Icon name="restart" /> Restart
                  </button>
                )}
                <button onClick={stop}>
                  <Icon name="stop" size={12} /> Stop
                </button>
              </>
            ) : (
              <button className="primary" onClick={start}>
                <Icon name="play" size={12} /> {task ? (status === "stopped" ? "Run" : "Run again") : "Start"}
              </button>
            )}
          </div>
        )}
      </header>
      <div className="pane-subbar">
        <div className="pane-command mono" title={service.command}>
          <span className="prompt">$</span> {service.command}
        </div>
        {alive && <span className="pane-stats">{usageLine(usage, info, service.port)}</span>}
        <div className="pane-links">
          {alive && service.port ? (
            <button className="pill" title={`Open http://localhost:${service.port}`} onClick={() => attempt(() => api.openPort(service.port!))}>
              <span className="pill-text">localhost:{service.port}</span>
              <Icon name="external" size={12} />
            </button>
          ) : null}
          {alive && publicHost ? (
            <button className="pill" title={`Open https://${publicHost}`} onClick={() => attempt(() => api.openTunnel(project.id, service.id))}>
              <span className="pill-text">{publicHost}</span>
              <Icon name="external" size={12} />
            </button>
          ) : null}
          {alive && shareUrl ? <ShareLink url={shareUrl} /> : null}
          {alive &&
            usage?.orbHosts.map((host) => (
              <button key={host} className="pill" title={`Open http://${host} (OrbStack)`} onClick={() => attempt(() => api.openUrl(`http://${host}`))}>
                <span className="pill-text">{host}</span>
                <Icon name="external" size={12} />
              </button>
            ))}
        </div>
      </div>
      {conflict && (
        <div className="banner" role="alert">
          <span>
            Port {conflict.port} is in use by{" "}
            {conflict.pid != null ? (
              <>
                <code>{conflict.command}</code> (pid {conflict.pid})
              </>
            ) : (
              "a process devdock can't see"
            )}
            .
          </span>
          {conflict.pid != null && (
            <button className="danger" onClick={() => killAndStart(conflict.port, conflict.pid!)}>
              Kill it and start
            </button>
          )}
        </div>
      )}
      {find !== null && (
        <div className="find-bar" role="search">
          <Icon name="search" size={12} />
          <input
            ref={findRef}
            autoFocus
            aria-label="Find in output"
            placeholder="Find"
            value={find}
            aria-invalid={!found && find !== ""}
            onChange={(e) => {
              setFind(e.target.value);
              setFound(findInTerminal(serviceKey, e.target.value, "typing"));
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") setFound(findInTerminal(serviceKey, find, e.shiftKey ? "prev" : "next"));
              else if (e.key === "Escape") {
                e.stopPropagation();
                closeFind();
              }
            }}
          />
          <span className="muted small" role="status">
            {!found && find !== "" ? "No match" : ""}
          </span>
          <button className="icon-btn" aria-label="Previous match" title="Previous (⇧↩)" onClick={() => setFound(findInTerminal(serviceKey, find, "prev"))}>
            <span className="flip-up">
              <Icon name="chevron" size={10} />
            </span>
          </button>
          <button className="icon-btn" aria-label="Next match" title="Next (↩)" onClick={() => setFound(findInTerminal(serviceKey, find, "next"))}>
            <span className="flip-down">
              <Icon name="chevron" size={10} />
            </span>
          </button>
          <button className="icon-btn" aria-label="Close find" title="Close (Esc)" onClick={closeFind}>
            <Icon name="close" size={12} />
          </button>
        </div>
      )}
      <div
        className="terminal-host"
        ref={hostRef}
        onContextMenu={(e) => {
          e.preventDefault();
          focusTerminal(serviceKey); // Copy/Paste act on the focused terminal
          void popupMenu([
            { native: "Copy" },
            { native: "Paste" },
            { text: "Find…", accelerator: "CmdOrCtrl+F", action: () => setFind((f) => f ?? "") },
            { text: "Select All", action: () => selectAllTerminal(serviceKey) },
            "-",
            { text: "Clear", accelerator: "CmdOrCtrl+K", action: () => void attempt(() => clearTerminal(serviceKey)) },
            ...(controls ? (["-", { text: "Show saved logs", action: () => void attempt(() => api.openLogs(serviceKey)) }] as const) : []),
          ]);
        }}
      />
    </div>
  );
}
