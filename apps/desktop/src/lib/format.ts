import type { RuntimeInfo, ServiceStats } from "./types";

const bytes = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.round(n / 1e6)} MB`);

/** 4s, 2m 14s, 1h 3m. */
export const duration = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`;
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
};

const uptime = (since: number) => {
  const s = Math.max(0, Math.floor((Date.now() - since) / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h ${m % 60}m` : `${Math.floor(h / 24)}d ${h % 24}h`;
};

/** "12% CPU · 340 MB · up 2h 3m · also :24678 · started 3×". `port` (the configured one) is left out of the port list. */
export function usageLine(stats: ServiceStats | undefined, info: RuntimeInfo | undefined, port?: number | null): string {
  const extraPorts = stats?.ports.filter((p) => p !== port) ?? [];
  return [
    stats && `${Math.round(stats.cpu)}% CPU`,
    stats && bytes(stats.memBytes),
    info?.startedAt && `up ${uptime(info.startedAt)}`,
    extraPorts.length > 0 && `also :${extraPorts.join(", :")}`,
    info && info.starts > 1 && `started ${info.starts}×`,
  ]
    .filter(Boolean)
    .join(" · ");
}
