// Appearance and terminal preferences. UI-only, so they live in localStorage, not projects.json.
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useSyncExternalStore } from "react";
import { UI_FONTS } from "./termThemes";

export type ThemePref = "system" | "light" | "dark";
export type Prefs = {
  theme: ThemePref;
  accent: string;
  uiFont: string; // UI_FONTS id
  uiSize: number; // px, macOS default 13
  termFont: string; // TERM_FONTS id
  termFontSize: number;
  termLineHeight: number;
  termTheme: string; // "auto" or a TERM_THEMES id
};

/** macOS accent colors (dark-mode variants are slightly brighter, handled in CSS via color-mix). */
export const ACCENTS: { name: string; value: string }[] = [
  { name: "Blue", value: "#0a84ff" },
  { name: "Purple", value: "#bf5af2" },
  { name: "Pink", value: "#ff375f" },
  { name: "Orange", value: "#ff9f0a" },
  { name: "Green", value: "#30d158" },
  { name: "Graphite", value: "#8e8e93" },
];

const KEY = "devdock.prefs";
const defaults: Prefs = {
  theme: "system",
  accent: ACCENTS[0].value,
  uiFont: "system",
  uiSize: 13,
  termFont: "sf-mono",
  termFontSize: 12,
  termLineHeight: 1.2,
  termTheme: "auto",
};

let prefs: Prefs = (() => {
  try {
    return { ...defaults, ...JSON.parse(localStorage.getItem(KEY) ?? "{}") };
  } catch {
    return defaults;
  }
})();
const listeners = new Set<() => void>();
const systemDark = window.matchMedia("(prefers-color-scheme: dark)");

export const resolvedTheme = (): "light" | "dark" =>
  prefs.theme === "system" ? (systemDark.matches ? "dark" : "light") : prefs.theme;

export const getPrefs = () => prefs;

export function setPrefs(patch: Partial<Prefs>) {
  prefs = { ...prefs, ...patch };
  localStorage.setItem(KEY, JSON.stringify(prefs));
  apply();
  listeners.forEach((l) => l());
}

export function usePrefs(): Prefs {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => prefs,
  );
}

/** Push prefs to the page (CSS), the window (so the sidebar material matches) and listeners. */
export function apply() {
  const root = document.documentElement;
  root.dataset.theme = resolvedTheme();
  root.style.setProperty("--brand", prefs.accent);
  root.style.setProperty("--font-ui", (UI_FONTS.find((f) => f.id === prefs.uiFont) ?? UI_FONTS[0]).css);
  root.style.setProperty("--ui-size", `${prefs.uiSize}px`);
  // null = follow the system; the vibrancy material follows the window's appearance.
  void getCurrentWindow()
    .setTheme(prefs.theme === "system" ? null : prefs.theme)
    .catch(() => {});
}

systemDark.addEventListener("change", () => {
  if (prefs.theme !== "system") return;
  prefs = { ...prefs }; // new identity so subscribers re-render with the new resolved theme
  apply();
  listeners.forEach((l) => l());
});
