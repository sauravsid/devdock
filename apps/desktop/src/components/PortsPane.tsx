import { useEffect, useState } from "react";
import { api } from "../lib/api";
import { popupMenu } from "../lib/menu";
import { attempt, useStore } from "../lib/store";
import { isAlive, portShareKey, serviceKey, type Listener } from "../lib/types";
import { Icon } from "./Icon";
import { ShareLink } from "./ShareLink";

/** Everything listening on a port, including servers devdock didn't start, with one-click public links. */
export function PortsPane() {
  const [list, setList] = useState<Listener[] | null>(null);
  const [showSystem, setShowSystem] = useState(false);
  const [query, setQuery] = useState("");
  const [sharing, setSharing] = useState<Set<number>>(new Set());
  const runtime = useStore((s) => s.runtime);
  const projects = useStore((s) => s.config.projects);

  useEffect(() => {
    let live = true;
    const load = async () => {
      const l = await attempt(() => api.listListeners());
      if (live && l) setList(l);
    };
    void load();
    const t = setInterval(load, 3000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, []);

  const serviceName = (key: string | null) => {
    for (const p of projects) for (const s of p.services) if (key === serviceKey(p.id, s.id)) return `${p.name} › ${s.name}`;
    return null;
  };

  const share = (port: number, anchor: Element) =>
    void popupMenu(
      [
        { text: "Random URL (Cloudflare quick tunnel)", action: () => void start(port, "quick") },
        { text: "ngrok", action: () => void start(port, "ngrok") },
      ],
      anchor,
    );
  const start = async (port: number, kind: "quick" | "ngrok") => {
    setSharing((s) => new Set(s).add(port));
    await attempt(() => api.sharePort(port, kind));
    setSharing((s) => {
      const next = new Set(s);
      next.delete(port);
      return next;
    });
  };

  const q = query.trim().toLowerCase();
  const rows = (list ?? []).filter(
    (l) => (showSystem || !l.system) && (!q || String(l.port).includes(q) || `${l.name} ${l.command} ${l.cwd ?? ""}`.toLowerCase().includes(q)),
  );

  return (
    <div className="pane ports-pane">
      <header className="pane-toolbar" data-tauri-drag-region>
        <div className="pane-title" data-tauri-drag-region>
          <Icon name="ports" size={16} />
          <h1 className="pane-name">Ports</h1>
          <span className="muted">what's listening on this Mac</span>
        </div>
        <span className="spacer" data-tauri-drag-region />
        <div className="search">
          <Icon name="search" size={12} />
          <input placeholder="Port, name or folder" aria-label="Filter ports" value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>
        <label className="toggle small">
          <input type="checkbox" checked={showSystem} onChange={(e) => setShowSystem(e.target.checked)} />
          <span>Show Mac apps</span>
        </label>
      </header>
      <div className="ports-list" role="table" aria-label="Listening ports">
        <div className="sr-only" role="row">
          <span role="columnheader">Port</span>
          <span role="columnheader">Process</span>
          <span role="columnheader">Public link</span>
        </div>
        {list === null ? null : rows.length === 0 ? (
          <p className="muted empty-note">{q ? "Nothing matches." : "Nothing is listening. Start a dev server and it shows up here."}</p>
        ) : (
          rows.map((l) => {
            const key = portShareKey(l.port);
            const info = runtime[key];
            const up = isAlive(info?.status);
            const owner = serviceName(l.serviceKey);
            const folder = l.cwd?.split("/").filter(Boolean).pop();
            return (
              <div className="port-row" role="row" key={`${l.port}-${l.pid}`}>
                <span className="port-num mono" role="cell">
                  {l.port}
                </span>
                <span className="port-what" role="cell" title={`${l.command}\npid ${l.pid}${l.cwd ? `\n${l.cwd}` : ""}`}>
                  <span className="port-name">
                    {l.name}
                    {folder && <span className="muted"> · {folder}</span>}
                    {owner && <span className="badge">{owner}</span>}
                  </span>
                  <span className="port-cmd mono">{l.command}</span>
                </span>
                <span className="port-share" role="cell">
                  {up && info?.publicUrl ? (
                    <ShareLink url={info.publicUrl} onStop={() => void attempt(() => api.stopShare(key))} />
                  ) : up || sharing.has(l.port) ? (
                    <span className="muted small">Getting a public URL…</span>
                  ) : (
                    <>
                      {info?.status === "crashed" && <span className="small error-text">Sharing failed</span>}
                      <button
                        className="small-btn"
                        title="Give it a temporary public URL"
                        aria-label={`Share port ${l.port}`}
                        onClick={(e) => share(l.port, e.currentTarget)}
                      >
                        <Icon name="share" size={12} /> Share
                      </button>
                    </>
                  )}
                </span>
              </div>
            );
          })
        )}
      </div>
      <p className="ports-note muted small">Anyone with a shared link can reach that server until you stop it or quit devdock.</p>
    </div>
  );
}
