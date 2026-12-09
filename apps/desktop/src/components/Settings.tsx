import type { ReactNode } from "react";
import { Choice } from "./Choice";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { arrowSelect } from "../lib/keys";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ACCENTS, setPrefs, usePrefs, type ThemePref } from "../lib/prefs";
import { TERM_FONTS, TERM_THEMES, UI_FONTS } from "../lib/termThemes";
import { currentTermTheme } from "../lib/terminals";
import { Icon } from "./Icon";
import { Sheet } from "./Sheet";
import { TunnelSettings } from "./TunnelSettings";

export type SettingsTab = "general" | "terminal" | "tunnel";

const TABS: { id: SettingsTab; label: string }[] = [
  { id: "general", label: "General" },
  { id: "terminal", label: "Terminal" },
  { id: "tunnel", label: "Tunnel" },
];

const THEMES: { id: ThemePref; label: string }[] = [
  { id: "system", label: "System" },
  { id: "light", label: "Light" },
  { id: "dark", label: "Dark" },
];

const UI_SIZES = [
  { value: "12", label: "Small" },
  { value: "13", label: "Default" },
  { value: "14", label: "Large" },
];

type Props = { tab: SettingsTab; onTab: (t: SettingsTab) => void; onClose: () => void };

/** One labelled row: text on the left, the control on the right. */
function Setting({ label, hint, id, children }: { label: string; hint?: string; id?: string; children?: ReactNode }) {
  return (
    <div className="setting">
      <div>
        <div id={id}>{label}</div>
        {hint && <div className="hint">{hint}</div>}
      </div>
      {children}
    </div>
  );
}

export function Settings({ tab, onTab, onClose }: Props) {
  const prefs = usePrefs();
  const term = currentTermTheme();
  const termFont = TERM_FONTS.find((f) => f.id === prefs.termFont) ?? TERM_FONTS[0];

  return (
    <Tabs value={tab} onValueChange={(v) => onTab(v as SettingsTab)}>
      <Sheet
        title="Settings"
        showTitle={false}
        className="editor settings"
        onClose={onClose}
        head={
          <>
            {/* shadcn Tabs: arrow keys move between tabs, roles and selection are announced. */}
            <TabsList aria-label="Settings sections">
              {TABS.map((t) => (
                <TabsTrigger key={t.id} value={t.id}>
                  {t.label}
                </TabsTrigger>
              ))}
            </TabsList>
            <span className="spacer" />
            <button className="icon-btn" aria-label="Close" title="Close (Esc)" onClick={onClose}>
              <Icon name="close" />
            </button>
          </>
        }
      >
        <div className="sheet-body">
          <TabsContent value="general" className="settings-section">
            <Setting label="Appearance" hint="System follows macOS, including the sidebar material." id="s-theme">
              <div className="segmented" role="radiogroup" aria-labelledby="s-theme" onKeyDown={arrowSelect}>
                {THEMES.map((t) => (
                  <button key={t.id} role="radio" aria-checked={prefs.theme === t.id} tabIndex={prefs.theme === t.id ? 0 : -1} className={prefs.theme === t.id ? "on" : ""} onClick={() => setPrefs({ theme: t.id })}>
                    {t.label}
                  </button>
                ))}
              </div>
            </Setting>
            <Setting label="Accent color" hint="Buttons, focus rings and selection markers. System follows macOS." id="s-accent">
              <div className="swatches" role="radiogroup" aria-labelledby="s-accent" onKeyDown={arrowSelect}>
                {ACCENTS.map((a) => (
                  <button
                    key={a.value}
                    role="radio"
                    aria-checked={prefs.accent === a.value}
                    tabIndex={prefs.accent === a.value ? 0 : -1}
                    aria-label={a.name}
                    title={a.name}
                    className={`swatch${prefs.accent === a.value ? " on" : ""}`}
                    style={{ background: a.swatch ?? a.value }}
                    onClick={() => setPrefs({ accent: a.value })}
                  />
                ))}
              </div>
            </Setting>
            <Setting label="Font" hint="Geist is bundled; San Francisco matches other Mac apps." id="s-uifont">
              <Choice labelledBy="s-uifont" value={prefs.uiFont} items={UI_FONTS.map((f) => ({ value: f.id, label: f.label }))} onChange={(v) => setPrefs({ uiFont: v })} />
            </Setting>
            <Setting label="Text size" hint="⌘+ and ⌘− zoom the whole window, ⌘0 resets." id="s-uisize">
              <Choice labelledBy="s-uisize" value={String(prefs.uiSize)} items={UI_SIZES} onChange={(v) => setPrefs({ uiSize: Number(v) })} width={120} />
            </Setting>
            <Setting label="Show or hide devdock" hint="Global shortcut, works from any app.">
              <kbd>⌥⌘D</kbd>
            </Setting>
          </TabsContent>

          <TabsContent value="terminal" className="settings-section">
            <pre
              className="term-preview"
              role="img"
              aria-label="Terminal preview"
              style={{
                fontFamily: termFont.css,
                fontSize: prefs.termFontSize,
                lineHeight: prefs.termLineHeight,
                background: term.background,
                color: term.foreground,
              }}
            >
              <span style={{ color: term.green }}>  VITE v7.3.7</span>  ready in 412 ms{"\n"}
              {"  ➜  Local:   "}
              <span style={{ color: term.cyan }}>http://localhost:5173/</span>
              {"\n"}
              <span style={{ color: term.yellow }}>warn</span> Port 8000 is busy, <span style={{ color: term.red }}>exited 1</span>
            </pre>
            <Setting label="Theme" hint="Automatic follows the app's light or dark appearance." id="s-ttheme">
              <Choice
                labelledBy="s-ttheme"
                value={prefs.termTheme}
                items={[{ value: "auto", label: "Automatic" }, ...TERM_THEMES.map((t) => ({ value: t.id, label: t.label }))]}
                onChange={(v) => setPrefs({ termTheme: v })}
              />
            </Setting>
            <Setting label="Font" hint="Geist Mono and JetBrains Mono are bundled." id="s-tfont">
              <Choice labelledBy="s-tfont" value={prefs.termFont} items={TERM_FONTS.map((f) => ({ value: f.id, label: f.label }))} onChange={(v) => setPrefs({ termFont: v })} />
            </Setting>
            <Setting label="Font size" id="s-tsize">
              <div className="stepper" role="group" aria-labelledby="s-tsize">
                <button aria-label="Smaller" disabled={prefs.termFontSize <= 10} onClick={() => setPrefs({ termFontSize: prefs.termFontSize - 1 })}>
                  −
                </button>
                <span aria-live="polite">{prefs.termFontSize} pt</span>
                <button aria-label="Larger" disabled={prefs.termFontSize >= 20} onClick={() => setPrefs({ termFontSize: prefs.termFontSize + 1 })}>
                  +
                </button>
              </div>
            </Setting>
            <Setting label="Line height" id="s-tline">
              <div className="slider-row">
                <Slider
                  aria-labelledby="s-tline"
                  min={1}
                  max={1.6}
                  step={0.05}
                  value={prefs.termLineHeight}
                  onValueChange={(v) => setPrefs({ termLineHeight: Math.round((Array.isArray(v) ? v[0] : v) * 100) / 100 })}
                />
                <span className="tabular">{prefs.termLineHeight.toFixed(2)}</span>
              </div>
            </Setting>
            <Setting label="Screen reader support" hint="Lets VoiceOver read terminal output. Slower with very chatty services." id="s-tsr">
              <Switch aria-labelledby="s-tsr" checked={prefs.termScreenReader} onCheckedChange={(on) => setPrefs({ termScreenReader: on })} />
            </Setting>
            <Setting label="Text help" hint="Autocorrect, inline predictions, spelling and Look Up are always off in devdock." />
          </TabsContent>

          <TabsContent value="tunnel">
            <TunnelSettings />
          </TabsContent>
        </div>

        <footer className="sheet-footer">
          <span className="spacer" />
          <button className="primary" onClick={onClose}>
            Done
          </button>
        </footer>
      </Sheet>
    </Tabs>
  );
}
