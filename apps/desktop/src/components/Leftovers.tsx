import { useEffect, useState } from "react";
import { api } from "../lib/api";
import { attempt, useStore } from "../lib/store";
import type { Leftover } from "../lib/types";
import { Sheet } from "./Sheet";

/** On launch: services from a previous devdock run that are still alive. Never killed without asking. */
export function Leftovers() {
  const projects = useStore((s) => s.config.projects);
  const [items, setItems] = useState<Leftover[]>([]);

  useEffect(() => {
    void attempt(api.getLeftovers).then((l) => l && setItems(l));
  }, []);

  if (items.length === 0) return null;

  const label = (key: string) => {
    const [projectId, serviceId] = key.split("/");
    const project = projects.find((p) => p.id === projectId);
    const service = project?.services.find((s) => s.id === serviceId);
    return service ? `${project!.name} › ${service.name}` : key;
  };

  const resolve = async (sid: number, kill: boolean) => {
    await attempt(() => api.resolveLeftover(sid, kill));
    setItems((list) => list.filter((l) => l.sid !== sid));
  };

  return (
    <Sheet title="Still running from last time" onClose={() => setItems([])}>
      <div className="sheet-body">
        <p className="muted">devdock quit without stopping these. Nothing is killed unless you say so.</p>
        {items.map((l) => (
          <fieldset key={l.sid} className="service-form">
            <strong>{label(l.key)}</strong>
            <pre className="mono procs">{l.processes.map((p) => `${p.pid}  ${p.command}`).join("\n")}</pre>
            <div className="row">
              <span className="spacer" />
              <button onClick={() => resolve(l.sid, false)}>Leave running</button>
              <button className="danger" onClick={() => resolve(l.sid, true)}>
                Kill
              </button>
            </div>
          </fieldset>
        ))}
      </div>
    </Sheet>
  );
}
