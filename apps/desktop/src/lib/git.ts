// Git branch + dirty flag per project, refreshed every 10s and whenever the window gains focus.
import { useSyncExternalStore } from "react";
import { api } from "./api";
import type { GitInfo } from "./types";

let infos: Record<string, GitInfo> = {};
const listeners = new Set<() => void>();
let timer: number | undefined;

export async function refreshGit() {
  try {
    infos = await api.gitStatuses();
    listeners.forEach((l) => l());
  } catch {
    /* git missing or a folder vanished: keep the last answer */
  }
}

function subscribe(l: () => void) {
  listeners.add(l);
  if (!timer) {
    void refreshGit();
    timer = window.setInterval(() => document.visibilityState === "visible" && void refreshGit(), 10_000);
    window.addEventListener("focus", () => void refreshGit());
  }
  return () => listeners.delete(l);
}

export const useGit = (projectId: string): GitInfo | undefined =>
  useSyncExternalStore(subscribe, () => infos[projectId]);
