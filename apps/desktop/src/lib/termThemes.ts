// Terminal color schemes and fonts offered in Settings › Terminal.
import type { ITheme } from "@xterm/xterm";

const ansi = (c: string[]) => ({
  black: c[0], red: c[1], green: c[2], yellow: c[3], blue: c[4], magenta: c[5], cyan: c[6], white: c[7],
  brightBlack: c[8], brightRed: c[9], brightGreen: c[10], brightYellow: c[11],
  brightBlue: c[12], brightMagenta: c[13], brightCyan: c[14], brightWhite: c[15],
});

const solarized = ansi([
  "#073642", "#dc322f", "#859900", "#b58900", "#268bd2", "#d33682", "#2aa198", "#eee8d5",
  "#586e75", "#cb4b16", "#586e75", "#657b83", "#839496", "#6c71c4", "#93a1a1", "#fdf6e3",
]);

/** "auto" follows the app theme with devdock's own dark/light schemes. */
export const TERM_THEMES: { id: string; label: string; dark: boolean; theme: ITheme }[] = [
  {
    id: "devdock-dark", label: "devdock Dark", dark: true,
    theme: { background: "#1e1e1e", foreground: "#e6e6e6", cursor: "#e6e6e6", selectionBackground: "#3a3d41",
      ...ansi(["#1e2127", "#e06c75", "#98c379", "#e5c07b", "#61afef", "#c678dd", "#56b6c2", "#d7dae0",
        "#5c6370", "#e06c75", "#98c379", "#e5c07b", "#61afef", "#c678dd", "#56b6c2", "#ffffff"]) },
  },
  {
    id: "devdock-light", label: "devdock Light", dark: false,
    theme: { background: "#ffffff", foreground: "#1d1d1f", cursor: "#1d1d1f", selectionBackground: "#b4d5fe",
      ...ansi(["#1d1d1f", "#c4302b", "#2e7d32", "#8a6d00", "#0058d0", "#9c27b0", "#00838f", "#6e6e73",
        "#8e8e93", "#d63a35", "#388e3c", "#a07c00", "#0a6cff", "#ab47bc", "#0097a7", "#3a3a3c"]) },
  },
  {
    id: "tokyo-night", label: "Tokyo Night", dark: true,
    theme: { background: "#1a1b26", foreground: "#c0caf5", cursor: "#c0caf5", selectionBackground: "#33467c",
      ...ansi(["#15161e", "#f7768e", "#9ece6a", "#e0af68", "#7aa2f7", "#bb9af7", "#7dcfff", "#a9b1d6",
        "#414868", "#f7768e", "#9ece6a", "#e0af68", "#7aa2f7", "#bb9af7", "#7dcfff", "#c0caf5"]) },
  },
  {
    id: "catppuccin-mocha", label: "Catppuccin Mocha", dark: true,
    theme: { background: "#1e1e2e", foreground: "#cdd6f4", cursor: "#f5e0dc", selectionBackground: "#585b70",
      ...ansi(["#45475a", "#f38ba8", "#a6e3a1", "#f9e2af", "#89b4fa", "#f5c2e7", "#94e2d5", "#bac2de",
        "#585b70", "#f38ba8", "#a6e3a1", "#f9e2af", "#89b4fa", "#f5c2e7", "#94e2d5", "#a6adc8"]) },
  },
  {
    id: "dracula", label: "Dracula", dark: true,
    theme: { background: "#282a36", foreground: "#f8f8f2", cursor: "#f8f8f2", selectionBackground: "#44475a",
      ...ansi(["#21222c", "#ff5555", "#50fa7b", "#f1fa8c", "#bd93f9", "#ff79c6", "#8be9fd", "#f8f8f2",
        "#6272a4", "#ff6e6e", "#69ff94", "#ffffa5", "#d6acff", "#ff92df", "#a4ffff", "#ffffff"]) },
  },
  {
    id: "solarized-dark", label: "Solarized Dark", dark: true,
    theme: { background: "#002b36", foreground: "#839496", cursor: "#93a1a1", selectionBackground: "#073642", ...solarized },
  },
  {
    id: "solarized-light", label: "Solarized Light", dark: false,
    theme: { background: "#fdf6e3", foreground: "#657b83", cursor: "#586e75", selectionBackground: "#eee8d5", ...solarized },
  },
  {
    id: "github-light", label: "GitHub Light", dark: false,
    theme: { background: "#ffffff", foreground: "#24292f", cursor: "#24292f", selectionBackground: "#b6d7ff",
      ...ansi(["#24292f", "#cf222e", "#116329", "#4d2d00", "#0969da", "#8250df", "#1b7c83", "#6e7781",
        "#57606a", "#a40e26", "#1a7f37", "#633c01", "#218bff", "#a475f9", "#3192aa", "#8c959f"]) },
  },
];

export const TERM_FONTS = [
  { id: "sf-mono", label: "SF Mono", css: '"SF Mono", Menlo, monospace', load: null },
  { id: "menlo", label: "Menlo", css: "Menlo, monospace", load: null },
  { id: "geist-mono", label: "Geist Mono", css: '"Geist Mono Variable", Menlo, monospace', load: "Geist Mono Variable" },
  { id: "jetbrains-mono", label: "JetBrains Mono", css: '"JetBrains Mono Variable", Menlo, monospace', load: "JetBrains Mono Variable" },
] as const;

export const UI_FONTS = [
  { id: "system", label: "San Francisco (system)", css: '-apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif' },
  { id: "geist", label: "Geist", css: '"Geist Variable", -apple-system, sans-serif' },
] as const;
