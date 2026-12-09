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
  /** xterm's screen reader mode: output goes to the accessibility tree. Off by default (it costs speed). */
  termScreenReader: boolean;
};

/** Accent choices. "system" follows macOS. Green, orange and pink/red are left out on purpose:
 *  they're the status colors, and an accent that matches one makes a color mean two things. */
export const ACCENTS: { name: string; value: string; swatch?: string }[] = [
  { name: "System", value: "system", swatch: "conic-gradient(#ff453a, #ff9f0a, #ffd60a, #30d158, #0a84ff, #bf5af2, #ff453a)" },
  { name: "Blue", value: "#0a84ff" },
  { name: "Purple", value: "#bf5af2" },
  { name: "Graphite", value: "#8e8e93" },
];

const KEY = "devdock.prefs";
const defaults: Prefs = {
  theme: "system",
  accent: "system",
  uiFont: "system",
  uiSize: 13,
  termFont: "sf-mono",
  termFontSize: 12,
  termLineHeight: 1.2,
  termTheme: "auto",
  termScreenReader: false,
};

let prefs: Prefs = (() => {
  try {
    const saved: Prefs = { ...defaults, ...JSON.parse(localStorage.getItem(KEY) ?? "{}") };
    // An accent that's no longer offered (green, orange, pink) falls back to the system one.
    if (!ACCENTS.some((a) => a.value === saved.accent)) saved.accent = "system";
    return saved;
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

// WCAG contrast, so any accent stays readable: as text and focus rings on the panel,
// and as a fill behind white button text.
const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const luminance = (hex: string) => {
  const [r, g, b] = rgb(hex).map((c) => ((c /= 255) <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
export const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
/** `hex` mixed toward `to` just enough to reach `ratio` against `bg`. */
export function withContrast(hex: string, bg: string, ratio: number, to: string): string {
  const [a, b] = [rgb(hex), rgb(to)];
  for (let t = 0; t <= 1; t += 0.02) {
    const c = "#" + a.map((v, i) => Math.round(v + (b[i] - v) * t).toString(16).padStart(2, "0")).join("");
    if (contrast(c, bg) >= ratio) return c;
  }
  return to;
}

/** macOS's accent color, through WebKit's system color keyword; blue where it isn't exposed. */
function systemAccent(): string {
  const probe = document.createElement("span");
  document.documentElement.append(probe);
  try {
    for (const keyword of ["-apple-system-control-accent", "AccentColor"]) {
      probe.style.color = keyword;
      if (!probe.style.color) continue; // keyword not supported here
      const [r, g, b] = getComputedStyle(probe).color.match(/\d+/g)!.map(Number);
      return "#" + [r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("");
    }
    return "#0a84ff";
  } finally {
    probe.remove();
  }
}

/** Push prefs to the page (CSS), the window (so the sidebar material matches) and listeners. */
export function apply() {
  const root = document.documentElement;
  root.dataset.theme = resolvedTheme();
  const dark = root.dataset.theme === "dark";
  const accent = prefs.accent === "system" ? systemAccent() : prefs.accent;
  // Panel colors from styles.css: #1e1e1e dark, #ffffff light.
  root.style.setProperty("--brand", dark ? withContrast(accent, "#1e1e1e", 4.5, "#ffffff") : withContrast(accent, "#ffffff", 4.5, "#000000"));
  root.style.setProperty("--brand-fill", withContrast(accent, "#ffffff", 4.5, "#000000"));
  root.style.setProperty("--font-ui", (UI_FONTS.find((f) => f.id === prefs.uiFont) ?? UI_FONTS[0]).css);
  root.style.setProperty("--ui-size", `${prefs.uiSize}px`);
  // null = follow the system; the vibrancy material follows the window's appearance.
  void getCurrentWindow()
    .setTheme(prefs.theme === "system" ? null : prefs.theme)
    .catch(() => {});
}

// macOS sends no event when the accent changes; pick it up when the window comes back.
window.addEventListener("focus", () => prefs.accent === "system" && apply());

systemDark.addEventListener("change", () => {
  if (prefs.theme !== "system") return;
  prefs = { ...prefs }; // new identity so subscribers re-render with the new resolved theme
  apply();
  listeners.forEach((l) => l());
});
