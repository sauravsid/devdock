// Tiny global store: config + live service status, kept in sync with Rust events.
import { listen } from "@tauri-apps/api/event";
import { useSyncExternalStore } from "react";
import { api } from "./api";
import type { AppConfig, OutputEvent, RuntimeInfo, ServiceStats, TunnelMode } from "./types";

type State = {
  config: AppConfig;
  runtime: Record<string, RuntimeInfo>;
  loaded: boolean;
  error: string | null;
  /** Errors that stay until clicked (e.g. the config was moved aside), not auto-dismissed. */
  errorSticky: boolean;
  tunnelMode: TunnelMode;
  stats: Record<string, ServiceStats>;
  /** Services that printed an error while you were looking at another one. */
  errors: Record<string, true>;
  selected: string | null;
};

let state: State = { config: { projects: [], tunnel: { name: "devdock", domain: "" } }, runtime: {}, loaded: false, error: null, errorSticky: false, tunnelMode: "auto", stats: {}, errors: {}, selected: null };
const listeners = new Set<() => void>();

const set = (patch: Partial<State>) => {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
};

export const store = {
  get: () => state,
  subscribe: (l: () => void) => {
    listeners.add(l);
    return () => listeners.delete(l);
  },
  setConfig: (config: AppConfig) => set({ config }),
  setError: (error: string | null) => set({ error, errorSticky: false }),
  setTunnelMode: (tunnelMode: TunnelMode) => set({ tunnelMode }),
  setSelected: (selected: string | null) => {
    const { [selected ?? ""]: _seen, ...errors } = state.errors;
    set({ selected, errors });
  },
};

// ponytail: a word match, so "Found 0 errors" stays quiet but "console.error" counts.
const ERROR_RE = /\b(error|exception|fatal)\b|ERR!/i;
const ANSI_RE = /\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07]*\x07/g;

export function useStore<T>(select: (s: State) => T): T {
  return useSyncExternalStore(store.subscribe, () => select(state));
}

/** Show a command error in the UI instead of failing silently. */
export async function attempt<T>(fn: () => Promise<T>): Promise<T | undefined> {
  try {
    return await fn();
  } catch (e) {
    store.setError(String(e));
    return undefined;
  }
}

export async function initStore() {
  // Tunnel mode can also change from the MCP server (control socket).
  await listen<TunnelMode>("tunnel-mode", (e) => set({ tunnelMode: e.payload }));
  await listen<Record<string, ServiceStats>>("service-stats", (e) => set({ stats: e.payload }));
  await listen<OutputEvent>("service-output", ({ payload: { key, data } }) => {
    if (key !== state.selected && !state.errors[key] && ERROR_RE.test(data.replace(ANSI_RE, ""))) {
      set({ errors: { ...state.errors, [key]: true } });
    }
  });
  await listen<RuntimeInfo>("service-status", (e) => {
    set({ runtime: { ...state.runtime, [e.payload.key]: e.payload } });
  });
  const [config, runtime, warning, tunnelMode] = await Promise.all([
    api.getConfig(),
    api.getRuntime(),
    api.takeStartupWarning(),
    api.getTunnelMode(),
  ]);
  set({
    config,
    runtime: Object.fromEntries(runtime.map((r) => [r.key, r])),
    loaded: true,
    tunnelMode,
    ...(warning ? { error: warning, errorSticky: true } : {}),
  });
}
