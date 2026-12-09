import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { initStore, store } from "./lib/store";
import { apply as applyPrefs } from "./lib/prefs";
import { initTerminals } from "./lib/terminals";
import "@fontsource-variable/geist-mono";
import "@fontsource-variable/jetbrains-mono";
import "./tailwind.css";
import "./styles.css";

applyPrefs(); // before first paint, so there is no flash of the wrong theme

// A dev tool doesn't want macOS text help: no autocorrect, spelling underlines, inline
// predictions or capitalisation in any field, including the terminal's hidden textarea.
const quiet = (el: Element) => {
  el.setAttribute("spellcheck", "false");
  el.setAttribute("autocorrect", "off");
  el.setAttribute("autocapitalize", "off");
  el.setAttribute("autocomplete", "off");
  el.setAttribute("writingsuggestions", "false");
};
document.addEventListener("focusin", (e) => {
  if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) quiet(e.target);
});
// WebKit's own right-click menu (Look Up, Translate, Writing Tools, Speech…) only in text fields;
// everything else either has a native menu of ours or none.
document.addEventListener("contextmenu", (e) => {
  const t = e.target;
  const field = (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement) && !t.classList.contains("xterm-helper-textarea");
  if (!field) e.preventDefault();
});

// Subscribe to Rust events before rendering so no early output is missed.
Promise.all([initTerminals(), initStore()])
  .catch((e) => store.setError(`Failed to load: ${e}`))
  .finally(() => {
    createRoot(document.getElementById("root")!).render(
      <StrictMode>
        <App />
      </StrictMode>,
    );
  });
