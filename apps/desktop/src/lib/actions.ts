// Project actions shared by the sidebar menu and the editor.
import { ask } from "@tauri-apps/plugin-dialog";
import { api } from "./api";
import { attempt, store } from "./store";
import { disposeTerminal } from "./terminals";
import { isAlive, serviceKey, type Project } from "./types";

const running = (p: Project) => p.services.filter((s) => isAlive(store.get().runtime[serviceKey(p.id, s.id)]?.status));

/** Native confirm, then delete. Returns true if deleted. */
export async function deleteProject(project: Project): Promise<boolean> {
  const n = running(project).length;
  const ok = await ask(
    `${n ? `Its ${n} running service${n > 1 ? "s" : ""} will be stopped. ` : ""}Saved logs are kept. This can't be undone.`,
    { title: `Delete “${project.name}”?`, kind: "warning", okLabel: "Delete", cancelLabel: "Cancel" },
  );
  if (!ok) return false;
  const config = await attempt(() => api.deleteProject(project.id));
  if (!config) return false;
  project.services.forEach((s) => disposeTerminal(serviceKey(project.id, s.id)));
  store.setConfig(config);
  return true;
}

export async function setArchived(project: Project, archived: boolean) {
  const n = running(project).length;
  if (archived && n) {
    const ok = await ask(`Its ${n} running service${n > 1 ? "s" : ""} will be stopped.`, {
      title: `Archive “${project.name}”?`,
      kind: "info",
      okLabel: "Stop and archive",
      cancelLabel: "Cancel",
    });
    if (!ok) return;
  }
  const config = await attempt(() => api.setArchived(project.id, archived));
  if (config) store.setConfig(config);
}

/** Move a project to `to` (index in the full list) and save the order. */
export async function moveProject(projectId: string, to: number) {
  const ids = store.get().config.projects.map((p) => p.id);
  const from = ids.indexOf(projectId);
  if (from < 0 || to < 0 || to >= ids.length || from === to) return;
  ids.splice(to, 0, ids.splice(from, 1)[0]);
  const config = await attempt(() => api.reorderProjects(ids));
  if (config) store.setConfig(config);
}

/** Start/stop the tunnel by hand ("on"/"off") or let services drive it ("auto"). */
export async function setTunnelMode(mode: import("./types").TunnelMode) {
  const next = await attempt(() => api.setTunnelMode(mode));
  if (next) store.setTunnelMode(next);
}

/** Smallest multiple of 100 that moves every port clear of all configured ports. */
export function portOffset(ports: number[], taken: Set<number>) {
  for (let off = 100; off < 10_000; off += 100) {
    if (ports.every((p) => !taken.has(p + off) && p + off < 65_536)) return off;
  }
  return 0;
}

/** Check out `branch` in a sibling git worktree and add it as its own project:
 *  same services, ports shifted so both copies can run at once, no public hosts
 *  (those need their own DNS records). */
export async function createWorktree(project: Project, branch: string) {
  const path = await attempt(() => api.createWorktree(project.id, branch));
  if (!path) return false;
  const taken = new Set(store.get().config.projects.flatMap((p) => p.services.flatMap((s) => (s.port ? [s.port] : []))));
  const off = portOffset(project.services.flatMap((s) => (s.port ? [s.port] : [])), taken);
  const copy: Project = {
    ...project,
    id: crypto.randomUUID().slice(0, 8),
    name: `${project.name} · ${branch}`,
    path,
    archived: false,
    services: project.services.map((s) => ({ ...s, port: s.port ? s.port + off : s.port, publicHost: null })),
  };
  const config = await attempt(() => api.saveProject(copy));
  if (config) store.setConfig(config);
  return !!config;
}
