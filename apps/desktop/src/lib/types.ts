// Mirrors the Rust types in src-tauri/src/config.rs and runner.rs.

export type Service = {
  id: string;
  name: string;
  command: string;
  cwd?: string | null;
  env: Record<string, string>;
  port?: number | null;
  /** Ids of services in the same project that must be up first. */
  dependsOn: string[];
  /** Public hostname through the shared tunnel (needs a port). */
  publicHost?: string | null;
  /** With a port: healthy only once GET localhost:<port><path> answers 2xx/3xx. */
  healthPath?: string | null;
  /** "server" keeps running (exiting = crash); "task" runs once (exit 0 = success). */
  kind?: "server" | "task" | null;
  /** Public URL without a domain: Cloudflare quick tunnel or ngrok (src-tauri/src/share.rs). */
  share?: "quick" | "ngrok" | null;
  /** "si:<slug>" | "g:<name>" | "svg:<data URL>"; see components/EntityIcon.tsx. */
  icon?: string | null;
};

export type Project = {
  id: string;
  name: string;
  path: string;
  services: Service[];
  archived?: boolean;
  icon?: string | null;
};

export type TunnelSettings = { name: string; domain: string };

/** Tunnel setup checklist (src-tauri/src/cloudflare.rs). */
export type TunnelSetup = {
  cloudflared: boolean;
  loggedIn: boolean;
  tunnelId: string | null;
  tunnelError: string | null;
  tokenSaved: boolean;
};

export type DnsState = "ok" | "missing" | "elsewhere" | "unknown";
export type HostDns = { host: string; state: DnsState; detail: string | null };
export type AppConfig = { projects: Project[]; tunnel: TunnelSettings };

/** Runner key of the shared cloudflared process (see src-tauri/src/tunnel.rs). */
export const TUNNEL_KEY = "devdock/tunnel";

/** Auto = runs while a public service runs; on/off = forced from the UI (until relaunch). */
export type TunnelMode = "auto" | "on" | "off";

export type Status = "stopped" | "starting" | "running" | "healthy" | "unhealthy" | "exited" | "crashed";

export type RuntimeInfo = {
  key: string;
  status: Status;
  exitCode: number | null;
  pid: number | null;
  conflict: PortHolder | null;
  /** Unix ms when the current run started. */
  startedAt: number | null;
  /** Starts since devdock opened. */
  starts: number;
  /** Share processes: the public URL they printed. */
  publicUrl?: string | null;
  /** How long the last finished run took. */
  lastDurationMs?: number | null;
};

/** Live resource use, from the "service-stats" event (src-tauri/src/runner.rs). */
export type ServiceStats = { cpu: number; memBytes: number; ports: number[]; orbHosts: string[] };

export type PortHolder = { port: number; pid: number | null; command: string | null };

export type Leftover = {
  key: string;
  sid: number;
  command: string;
  processes: { pid: number; command: string }[];
};

/** A process listening on a TCP port (src-tauri/src/runner.rs `Listener`). */
export type Listener = {
  port: number;
  pid: number;
  name: string;
  command: string;
  cwd: string | null;
  serviceKey: string | null;
  system: boolean;
};

/** Selection key of the Ports view (not a runner key). */
export const PORTS_KEY = "devdock/ports";
export const portShareKey = (port: number) => `share/port-${port}`;

export type OutputEvent = { key: string; data: string; seq: number };
export type Scrollback = { data: string; seq: number };
/** A package.json script or a docker compose service, offered for import. */
export type DetectedScript = { name: string; command: string; port?: number; icon?: string; kind: "server" | "task" };

export const serviceKey = (projectId: string, serviceId: string) => `${projectId}/${serviceId}`;
/** Runner key of a service's quick tunnel / ngrok process. */
export const shareKey = (projectId: string, serviceId: string) => `share/${projectId}:${serviceId}`;

export const isAlive = (s: Status | undefined) =>
  s === "starting" || s === "running" || s === "healthy" || s === "unhealthy";

export type GitInfo = { branch: string; dirty: boolean };
