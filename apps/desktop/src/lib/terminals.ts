// One xterm.js instance per service, kept alive outside React so switching
// services in the sidebar doesn't lose scroll position or re-render output.
//
// Output arrives as "service-output" events with a per-service sequence number.
// When a terminal is first created we load Rust's scrollback (which says which
// seq it ends at) and drop any queued events already included in it.

import { listen } from "@tauri-apps/api/event";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { api } from "./api";
import { getPrefs, resolvedTheme } from "./prefs";
import { TERM_FONTS, TERM_THEMES } from "./termThemes";
import type { OutputEvent } from "./types";

type Entry = {
  term: Terminal;
  fit: FitAddon;
  search: SearchAddon;
  el: HTMLDivElement;
  lastSeq: number;
  ready: boolean;
  queue: OutputEvent[];
};

const terms = new Map<string, Entry>();
let listening = false;

/** The terminal colors for the current prefs: "auto" follows the app's light/dark theme. */
export function currentTermTheme() {
  const id = getPrefs().termTheme;
  const auto = resolvedTheme() === "light" ? "devdock-light" : "devdock-dark";
  return (TERM_THEMES.find((t) => t.id === (id === "auto" ? auto : id)) ?? TERM_THEMES[0]).theme;
}

const termFont = () => TERM_FONTS.find((f) => f.id === getPrefs().termFont) ?? TERM_FONTS[0];

/** Re-apply theme, font and size to every open terminal after a preference change. */
export async function applyTerminalPrefs() {
  const font = termFont();
  // A web font must be loaded before xterm measures its cells, or the grid comes out wrong.
  if (font.load) await document.fonts.load(`${getPrefs().termFontSize}px "${font.load}"`).catch(() => {});
  document.documentElement.style.setProperty("--term-bg", currentTermTheme().background ?? "");
  for (const { term, fit } of terms.values()) {
    term.options.theme = currentTermTheme();
    term.options.fontFamily = font.css;
    term.options.fontSize = getPrefs().termFontSize;
    term.options.lineHeight = getPrefs().termLineHeight;
    term.options.screenReaderMode = getPrefs().termScreenReader;
    try {
      fit.fit();
    } catch {
      /* not attached */
    }
  }
}

export async function initTerminals() {
  if (listening) return;
  listening = true;
  await listen<OutputEvent>("service-output", ({ payload }) => {
    const entry = terms.get(payload.key);
    if (!entry) return; // not opened yet; its scrollback will be loaded on open
    if (!entry.ready) {
      entry.queue.push(payload);
    } else if (payload.seq > entry.lastSeq) {
      entry.lastSeq = payload.seq;
      entry.term.write(payload.data);
    }
  });
}

function create(key: string): Entry {
  const term = new Terminal({
    fontFamily: termFont().css,
    fontSize: getPrefs().termFontSize,
    lineHeight: getPrefs().termLineHeight,
    scrollback: 10_000,
    cursorBlink: false,
    convertEol: false,
    macOptionIsMeta: true,
    allowProposedApi: false,
    theme: currentTermTheme(),
    screenReaderMode: getPrefs().termScreenReader,
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  const search = new SearchAddon();
  term.loadAddon(search);
  // ⌘-click a URL in the output to open it in the browser (plain click would select text).
  term.loadAddon(
    new WebLinksAddon((event, uri) => {
      if (event.metaKey) void api.openUrl(uri).catch(() => {});
    }),
  );
  const el = document.createElement("div");
  el.className = "xterm-host";
  term.open(el);
  // No autocorrect / inline predictions / spelling on what you type into a process.
  for (const [k, v] of Object.entries({ spellcheck: "false", autocorrect: "off", autocapitalize: "off", autocomplete: "off", writingsuggestions: "false" }))
    term.textarea?.setAttribute(k, v);

  const entry: Entry = { term, fit, search, el, lastSeq: 0, ready: false, queue: [] };
  terms.set(key, entry);

  // Keystrokes go to the PTY. Errors mean the service isn't running; ignore them.
  term.onData((data) => void api.write(key, data).catch(() => {}));
  term.onResize(({ cols, rows }) => void api.resize(key, cols, rows).catch(() => {}));

  void api.getScrollback(key).then((sb) => {
    term.write(sb.data);
    entry.lastSeq = sb.seq;
    for (const ev of entry.queue) {
      if (ev.seq > entry.lastSeq) {
        entry.lastSeq = ev.seq;
        term.write(ev.data);
      }
    }
    entry.queue = [];
    entry.ready = true;
  });
  return entry;
}

const get = (key: string) => terms.get(key) ?? create(key);

/** Move the service's terminal into `container` and size it to fit. Returns a detach function. */
export function attach(key: string, container: HTMLElement): () => void {
  const entry = get(key);
  container.appendChild(entry.el);
  const refit = () => {
    if (container.clientWidth > 0 && container.clientHeight > 0) {
      try {
        entry.fit.fit();
      } catch {
        /* xterm not measured yet */
      }
    }
  };
  requestAnimationFrame(refit);
  const ro = new ResizeObserver(refit);
  ro.observe(container);
  entry.term.focus();
  return () => {
    ro.disconnect();
    if (entry.el.parentElement === container) container.removeChild(entry.el);
  };
}

/** Terminal size to start a process with, so its first output is laid out correctly. */
export function sizeFor(key: string): { cols: number; rows: number } {
  const entry = terms.get(key);
  return entry ? { cols: entry.term.cols, rows: entry.term.rows } : { cols: 120, rows: 32 };
}

export async function clearTerminal(key: string) {
  terms.get(key)?.term.clear();
  await api.clearScrollback(key);
}

/** Find in a terminal's output. Returns whether there was a match. */
export function findInTerminal(key: string, query: string, mode: "typing" | "next" | "prev"): boolean {
  const entry = terms.get(key);
  if (!entry || !query) return false;
  if (mode === "prev") return entry.search.findPrevious(query, { caseSensitive: false });
  // While typing, extend the current match instead of jumping to the next one.
  return entry.search.findNext(query, { caseSensitive: false, incremental: mode === "typing" });
}

export function clearFind(key: string) {
  const entry = terms.get(key);
  entry?.search.clearDecorations();
  entry?.term.clearSelection();
  entry?.term.focus();
}

export function selectAllTerminal(key: string) {
  terms.get(key)?.term.selectAll();
}

export function focusTerminal(key: string) {
  terms.get(key)?.term.focus();
}

export function disposeTerminal(key: string) {
  terms.get(key)?.term.dispose();
  terms.delete(key);
}
