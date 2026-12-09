// Project/service icons. Stored as a string on the config:
//   "si:<slug>"  tech logo from simple-icons (drawn in one color, like the rest of the UI)
//   "g:<name>"   generic icon from Icon.tsx
//   "svg:<url>"  custom SVG as a data: URL, shown through <img> so its scripts never run
// No icon: the first letter of the name.
import {
  siAngular, siAnthropic, siApachekafka, siAstro, siBun, siCloudflare, siDeno, siDjango, siDocker, siDotnet,
  siElasticsearch, siElectron, siElixir, siExpo, siExpress, siFastapi, siFirebase, siFlask, siFlutter, siGo,
  siGraphql, siHono, siJupyter, siKotlin, siKubernetes, siLaravel, siMongodb, siMysql, siNestjs, siNextdotjs,
  siNginx, siNodedotjs, siNuxt, siOllama, siPhp, siPostgresql, siPrisma, siPython, siRabbitmq, siReact,
  siRedis, siRemix, siRuby, siRubyonrails, siRust, siSolana, siSpring, siSqlite, siStorybook, siStripe,
  siSupabase, siSvelte, siSwift, siTailwindcss, siTauri, siTypescript, siVercel, siVite, siVuedotjs,
} from "simple-icons";
import { Icon, isIconName } from "./Icon";

type Tech = { slug: string; title: string; path: string };

export const TECH_ICONS: Tech[] = [
  siReact, siNextdotjs, siVite, siVuedotjs, siNuxt, siSvelte, siAngular, siAstro, siRemix, siTailwindcss,
  siNodedotjs, siTypescript, siBun, siDeno, siExpress, siNestjs, siHono, siGraphql, siPrisma,
  siPython, siDjango, siFastapi, siFlask, siJupyter, siGo, siRust, siRuby, siRubyonrails, siPhp, siLaravel,
  siSpring, siKotlin, siDotnet, siElixir, siSwift, siFlutter, siExpo, siTauri, siElectron,
  siPostgresql, siMysql, siSqlite, siMongodb, siRedis, siElasticsearch, siRabbitmq, siApachekafka, siSupabase, siFirebase,
  siDocker, siKubernetes, siNginx, siCloudflare, siVercel, siStripe, siStorybook, siSolana, siOllama, siAnthropic,
].map(({ slug, title, path }) => ({ slug, title, path }));

const techBySlug = new Map(TECH_ICONS.map((t) => [t.slug, t]));

export function TechLogo({ path, size }: { path: string; size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden>
      <path d={path} />
    </svg>
  );
}

/** Title for the picker / tooltips. */
export function iconTitle(icon: string): string {
  if (icon.startsWith("si:")) return techBySlug.get(icon.slice(3))?.title ?? "Logo";
  if (icon.startsWith("g:")) return icon.slice(2);
  return "Custom icon";
}

export function EntityIcon({ icon, name, size = 16 }: { icon?: string | null; name: string; size?: number }) {
  const box = { width: size, height: size };
  if (icon?.startsWith("si:")) {
    const tech = techBySlug.get(icon.slice(3));
    if (tech)
      return (
        <span className="entity-icon" style={box}>
          <TechLogo path={tech.path} size={Math.round(size * 0.8)} />
        </span>
      );
  }
  if (icon?.startsWith("g:") && isIconName(icon.slice(2))) {
    return (
      <span className="entity-icon" style={box}>
        <Icon name={icon.slice(2) as never} size={size} />
      </span>
    );
  }
  if (icon?.startsWith("svg:data:image/svg+xml")) {
    return (
      <span className="entity-icon" style={box}>
        <img src={icon.slice(4)} width={size} height={size} alt="" draggable={false} />
      </span>
    );
  }
  return (
    <span className="entity-icon letter" aria-hidden style={{ ...box, fontSize: Math.round(size * 0.62) }}>
      {(name.trim()[0] ?? "?").toUpperCase()}
    </span>
  );
}
