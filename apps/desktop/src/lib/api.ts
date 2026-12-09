// Typed wrappers around the Rust commands in src-tauri/src/lib.rs.
import { invoke } from "@tauri-apps/api/core";
import type {
  AppConfig,
  DetectedScript,
  HostDns,
  Leftover,
  Project,
  RuntimeInfo,
  Scrollback,
  TunnelSettings,
  GitInfo,
  Listener,
  TunnelMode,
  TunnelSetup,
} from "./types";

type Size = { cols: number; rows: number };

export const api = {
  getConfig: () => invoke<AppConfig>("get_config"),
  takeStartupWarning: () => invoke<string | null>("take_startup_warning"),
  saveProject: (project: Project) => invoke<AppConfig>("save_project", { project }),
  deleteProject: (projectId: string) => invoke<AppConfig>("delete_project", { projectId }),
  reorderProjects: (ids: string[]) => invoke<AppConfig>("reorder_projects", { ids }),
  setArchived: (projectId: string, archived: boolean) => invoke<AppConfig>("set_archived", { projectId, archived }),
  openProjectFolder: (projectId: string, appName: "finder" | "terminal") =>
    invoke<void>("open_project_folder", { projectId, appName }),
  readSvg: (path: string) => invoke<string>("read_svg", { path }),
  detectScripts: (path: string) => invoke<DetectedScript[]>("detect_scripts", { path }),

  startService: (projectId: string, serviceId: string, size: Size) =>
    invoke<void>("start_service", { projectId, serviceId, ...size }),
  stopService: (projectId: string, serviceId: string) =>
    invoke<void>("stop_service", { projectId, serviceId }),
  restartService: (projectId: string, serviceId: string, size: Size) =>
    invoke<void>("restart_service", { projectId, serviceId, ...size }),
  startProject: (projectId: string, size: Size) => invoke<void>("start_project", { projectId, ...size }),
  stopProject: (projectId: string) => invoke<void>("stop_project", { projectId }),

  write: (key: string, data: string) => invoke<void>("write_to_service", { key, data }),
  resize: (key: string, cols: number, rows: number) => invoke<void>("resize_service", { key, cols, rows }),
  getRuntime: () => invoke<RuntimeInfo[]>("get_runtime"),
  getScrollback: (key: string) => invoke<Scrollback>("get_scrollback", { key }),
  clearScrollback: (key: string) => invoke<void>("clear_scrollback", { key }),
  openUrl: (url: string) => invoke<void>("open_url", { url }),
  openPort: (port: number) => invoke<void>("open_port", { port }),
  killPortHolder: (port: number, pid: number) => invoke<void>("kill_port_holder", { port, pid }),
  getLeftovers: () => invoke<Leftover[]>("get_leftovers"),
  resolveLeftover: (sid: number, kill: boolean) => invoke<void>("resolve_leftover", { sid, kill }),
  saveTunnelSettings: (tunnel: TunnelSettings) => invoke<AppConfig>("save_tunnel_settings", { tunnel }),
  openTunnel: (projectId: string, serviceId: string) => invoke<void>("open_tunnel", { projectId, serviceId }),
  createWorktree: (projectId: string, branch: string) => invoke<string>("create_worktree", { projectId, branch }),
  readDotenv: (dir: string) => invoke<{ file: string; keys: string[] }[]>("read_dotenv", { dir }),
  gitStatuses: () => invoke<Record<string, GitInfo>>("git_statuses"),
  getTunnelMode: () => invoke<TunnelMode>("get_tunnel_mode"),
  setTunnelMode: (mode: TunnelMode) => invoke<TunnelMode>("set_tunnel_mode", { mode }),
  tunnelSetup: () => invoke<TunnelSetup>("tunnel_setup"),
  saveCfToken: (token: string) => invoke<void>("save_cf_token", { token }),
  deleteCfToken: () => invoke<void>("delete_cf_token"),
  dnsStatus: () => invoke<HostDns[]>("dns_status"),
  dnsCreate: (host: string) => invoke<void>("dns_create", { host }),
  dnsRemove: (host: string) => invoke<void>("dns_remove", { host }),
  openLogs: (key: string) => invoke<void>("open_logs", { key }),
  listListeners: () => invoke<Listener[]>("list_listeners"),
  sharePort: (port: number, kind: "quick" | "ngrok") => invoke<string>("share_port", { port, kind }),
  stopShare: (key: string) => invoke<void>("stop_share", { key }),
};
