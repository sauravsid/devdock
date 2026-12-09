import { open } from "@tauri-apps/plugin-dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useState } from "react";
import { api } from "../lib/api";
import { arrowSelect } from "../lib/keys";
import { attempt } from "../lib/store";
import { EntityIcon, iconTitle, TechLogo, TECH_ICONS } from "./EntityIcon";
import { GENERIC_ICONS, Icon } from "./Icon";

type Props = { value: string | null | undefined; name: string; onChange: (icon: string | null) => void; size?: number };
type Tab = "tech" | "generic";

/** Icon button that opens a small popover: tech logos, generic icons, or a custom SVG file. */
export function IconPicker({ value, name, onChange, size = 28 }: Props) {
  const [openState, setOpen] = useState(false);
  const [tab, setTab] = useState<Tab>(value?.startsWith("g:") ? "generic" : "tech");
  const [query, setQuery] = useState("");

  const pick = (icon: string | null) => {
    onChange(icon);
    setOpen(false);
  };

  const upload = async () => {
    const file = await open({ multiple: false, filters: [{ name: "SVG", extensions: ["svg"] }] });
    if (typeof file !== "string") return;
    const svg = await attempt(() => api.readSvg(file));
    if (svg) pick(`svg:data:image/svg+xml,${encodeURIComponent(svg)}`);
  };

  const q = query.trim().toLowerCase();
  const tech = q ? TECH_ICONS.filter((t) => t.title.toLowerCase().includes(q) || t.slug.includes(q)) : TECH_ICONS;
  const generic = q ? GENERIC_ICONS.filter((g) => g.includes(q)) : GENERIC_ICONS;

  return (
    // shadcn Popover (Base UI): focus moves in and back, Escape / outside click close it,
    // and inside a sheet it closes before the sheet does.
    <Popover open={openState} onOpenChange={setOpen}>
      <PopoverTrigger
        className="icon-well"
        style={{ width: size + 12, height: size + 12 }}
        title={value ? `Icon: ${iconTitle(value)}. Click to change` : "Choose an icon"}
        aria-label={value ? `Icon: ${iconTitle(value)}` : "Choose an icon"}
      >
        <EntityIcon icon={value} name={name || "?"} size={size} />
      </PopoverTrigger>
      <PopoverContent className="popover" side="bottom" align="start" sideOffset={6} aria-label="Choose icon">
          <div className="popover-head">
            <div className="segmented" role="tablist" aria-label="Icon set" onKeyDown={arrowSelect}>
              {(["tech", "generic"] as const).map((t) => (
                <button
                  key={t}
                  role="tab"
                  aria-selected={tab === t}
                  aria-controls="icon-grid"
                  tabIndex={tab === t ? 0 : -1}
                  className={tab === t ? "on" : ""}
                  onClick={() => setTab(t)}
                >
                  {t === "tech" ? "Tech" : "Generic"}
                </button>
              ))}
            </div>
            <div className="search">
              <Icon name="search" size={12} />
              <input autoFocus aria-label="Search icons" placeholder="Search" value={query} onChange={(e) => setQuery(e.target.value)} />
            </div>
          </div>
          <div className="icon-grid" id="icon-grid" role="tabpanel" aria-label={tab === "tech" ? "Tech logos" : "Generic icons"}>
            {tab === "tech" &&
              tech.map((t) => (
                <button key={t.slug} title={t.title} aria-label={t.title} aria-pressed={value === `si:${t.slug}`} className={value === `si:${t.slug}` ? "on" : ""} onClick={() => pick(`si:${t.slug}`)}>
                  <TechLogo path={t.path} size={16} />
                </button>
              ))}
            {tab === "generic" &&
              generic.map((g) => (
                <button key={g} title={g} aria-label={g} aria-pressed={value === `g:${g}`} className={value === `g:${g}` ? "on" : ""} onClick={() => pick(`g:${g}`)}>
                  <Icon name={g} size={16} />
                </button>
              ))}
            {(tab === "tech" ? tech : generic).length === 0 && <span className="muted small">No match</span>}
          </div>
          <div className="popover-foot">
            <button onClick={upload}>
              <Icon name="upload" size={12} /> Custom SVG…
            </button>
            <span className="spacer" />
            {value && <button onClick={() => pick(null)}>Remove icon</button>}
          </div>
      </PopoverContent>
    </Popover>
  );
}
