import { ask, open } from "@tauri-apps/plugin-dialog";
import { useEffect, useMemo, useState } from "react";
import { deleteProject } from "../lib/actions";
import { api } from "../lib/api";
import { attempt, store, useStore } from "../lib/store";
import type { DetectedScript, Project, Service } from "../lib/types";
import { EntityIcon } from "./EntityIcon";
import { Icon } from "./Icon";
import { IconPicker } from "./IconPicker";
import { DotenvKeys } from "./DotenvKeys";
import { Sheet } from "./Sheet";
import { Choice } from "./Choice";

const KIND_CHOICES = [
  { value: "server", label: "Server: keeps running" },
  { value: "task", label: "Task: runs once (build, test…)" },
];

const PUBLIC_CHOICES = [
  { value: "off", label: "Off" },
  { value: "domain", label: "Your domain (Cloudflare tunnel)" },
  { value: "quick", label: "Random URL (Cloudflare quick tunnel)" },
  { value: "ngrok", label: "ngrok" },
];

type Props = {
  initial: Project | null; // null = new project
  initialPath?: string; // folder dropped on the window
  onClose: () => void;
};

const newId = () => crypto.randomUUID().slice(0, 8);

const envToText = (env: Record<string, string>) =>
  Object.entries(env)
    .map(([k, v]) => `${k}=${v}`)
    .join("\n");

const textToEnv = (text: string) =>
  Object.fromEntries(
    text
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith("#") && line.includes("="))
      .map((line) => {
        const i = line.indexOf("=");
        return [line.slice(0, i).trim(), line.slice(i + 1).trim()];
      }),
  );

/** Service form state keeps env as text so typing a half-finished line isn't lost. */
type Draft = Omit<Service, "env" | "port" | "publicHost"> & {
  envText: string;
  portText: string;
  publicHost: string;
};

const toDraft = (s: Service): Draft => ({
  id: s.id,
  name: s.name,
  command: s.command,
  cwd: s.cwd ?? "",
  envText: envToText(s.env),
  portText: s.port ? String(s.port) : "",
  dependsOn: s.dependsOn ?? [],
  publicHost: s.publicHost ?? "",
  healthPath: s.healthPath ?? "",
  share: s.share ?? null,
  kind: s.kind ?? "server",
  icon: s.icon ?? null,
});

const fromDraft = (d: Draft): Service => ({
  id: d.id,
  name: d.name.trim() || "service",
  command: d.command.trim(),
  cwd: d.cwd?.trim() || null,
  env: textToEnv(d.envText),
  port: d.portText.trim() ? Number(d.portText) : null,
  dependsOn: d.dependsOn,
  publicHost: d.publicHost.trim().toLowerCase() || null,
  healthPath: d.healthPath?.trim() || null,
  share: d.kind === "task" || d.publicHost.trim() ? null : (d.share ?? null),
  kind: d.kind ?? "server",
  icon: d.icon || null,
});

const blankService = (): Draft => ({
  id: newId(),
  name: "",
  command: "",
  cwd: "",
  envText: "",
  portText: "",
  dependsOn: [],
  publicHost: "",
  kind: "server",
  icon: null,
});

/** Lets Vite answer requests for the tunnel hostname (Vite rejects unknown Host headers). */
const VITE_PRESET = "__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS=${TUNNEL_HOST}";

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

/** Common dev-server ports, to prefill when importing scripts. */
const guessPort = (script: DetectedScript): string => (/vite|dev$/.test(script.name) && !/api|server/.test(script.name) ? "5173" : "");

type Errors = Record<string, string>; // "name" | "path" | `${serviceId}.command` | `${serviceId}.port` | ...

function validate(name: string, path: string, services: Draft[]): Errors {
  const e: Errors = {};
  if (!name.trim()) e.name = "Give the project a name.";
  if (!path.trim()) e.path = "Choose the project folder.";
  for (const s of services) {
    if (!s.command.trim()) e[`${s.id}.command`] = "Enter the command that starts this service.";
    const port = Number(s.portText);
    if (s.portText && !(port > 0 && port < 65536)) e[`${s.id}.port`] = "1–65535";
    if ((s.publicHost.trim() || s.share) && !s.portText) e[`${s.id}.port`] = "A public URL needs a port.";
  }
  return e;
}

export function ProjectEditor({ initial, initialPath, onClose }: Props) {
  const fallbackName = initialPath?.split("/").filter(Boolean).pop() ?? "";
  const [name, setName] = useState(initial?.name ?? fallbackName);
  const [path, setPath] = useState(initial?.path ?? initialPath ?? "");
  const [icon, setIcon] = useState<string | null>(initial?.icon ?? null);
  const [services, setServices] = useState<Draft[]>(initial?.services.map(toDraft) ?? []);
  const [open_, setOpen] = useState<string[]>([]); // expanded service cards
  const [scripts, setScripts] = useState<DetectedScript[] | null>(null);
  const [errors, setErrors] = useState<Errors>({});
  const [saving, setSaving] = useState(false);
  const tunnel = useStore((s) => s.config.tunnel);
  const [id] = useState(() => initial?.id ?? newId());

  const snapshot = useMemo(
    () => JSON.stringify([initial?.name ?? fallbackName, initial?.path ?? initialPath ?? "", initial?.icon ?? null, initial?.services.map(toDraft) ?? []]),
    [], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const dirty = JSON.stringify([name, path, icon, services]) !== snapshot;

  const loadScripts = async (dir: string) => setScripts((await attempt(() => api.detectScripts(dir))) ?? []);
  useEffect(() => {
    if (!initial && path) void loadScripts(path); // new project: offer its scripts right away
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const close = async () => {
    if (
      dirty &&
      !(await ask("Your changes to this project will be lost.", {
        title: "Discard changes?",
        kind: "warning",
        okLabel: "Discard",
        cancelLabel: "Keep editing",
      }))
    )
      return;
    onClose();
  };

  const chooseFolder = async () => {
    const dir = await open({
      directory: true,
      multiple: false,
      defaultPath: path || undefined,
    });
    if (typeof dir !== "string") return;
    setPath(dir);
    if (!name) setName(dir.split("/").filter(Boolean).pop() ?? "");
    void loadScripts(dir);
  };

  const update = (sid: string, patch: Partial<Draft>) => setServices((list) => list.map((s) => (s.id === sid ? { ...s, ...patch } : s)));
  const toggle = (sid: string) => setOpen((o) => (o.includes(sid) ? o.filter((x) => x !== sid) : [...o, sid]));
  const add = (draft: Draft) => {
    setServices((list) => [...list, draft]);
    setOpen((o) => [...o, draft.id]);
  };
  const move = (i: number, d: -1 | 1) =>
    setServices((list) => {
      const next = [...list];
      [next[i], next[i + d]] = [next[i + d], next[i]];
      return next;
    });

  /** First public service gets <project>.<domain>, later ones <project>-<service>.<domain>.
   *  (One level only: Cloudflare's free certificate doesn't cover a.b.<domain>.) */
  const suggestHost = (sid: string) => {
    const base = slug(name) || "app";
    const taken = services.some((o) => o.id !== sid && o.publicHost);
    const svc = services.find((s) => s.id === sid);
    const sub = taken ? `${base}-${slug(svc?.name ?? "") || "service"}` : base;
    return `${sub}.${tunnel.domain || "dev.example.com"}`;
  };

  const imported = new Set(services.map((s) => s.command));

  const save = async () => {
    const e = validate(name, path, services);
    setErrors(e);
    if (Object.keys(e).length) {
      // Open the cards that have errors so they're visible.
      setOpen((o) => [
        ...new Set([
          ...o,
          ...Object.keys(e)
            .filter((k) => k.includes("."))
            .map((k) => k.split(".")[0]),
        ]),
      ]);
      // After the cards open: move focus to the first problem so it's seen and read out.
      requestAnimationFrame(() => document.querySelector<HTMLElement>('.sheet [aria-invalid="true"]')?.focus());
      return;
    }
    const ids = new Set(services.map((s) => s.id));
    const project: Project = {
      id,
      name: name.trim(),
      path: path.trim(),
      icon,
      archived: initial?.archived,
      // Drop dependencies on services removed in this edit.
      services: services.map(fromDraft).map((s) => ({
        ...s,
        dependsOn: s.dependsOn.filter((d) => d !== s.id && ids.has(d)),
      })),
    };
    setSaving(true);
    const config = await attempt(() => api.saveProject(project));
    setSaving(false);
    if (config) {
      store.setConfig(config);
      onClose();
    }
  };

  // ⌘S / ⌘↩ save. (Escape goes through the Sheet, with the unsaved-changes check.)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey && (e.key === "s" || e.key === "Enter")) {
        e.preventDefault();
        void save();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // Fields are named by their label text alone; the error and hint are read as the description
  // (wrapped in the <label>, they'd otherwise become part of the name).
  const fid = (key: string, part: "l" | "e" | "h") => `pe-${key}-${part}`;
  const field = (key: string, hint = false) => ({
    "aria-labelledby": fid(key, "l"),
    "aria-describedby": [errors[key] && fid(key, "e"), hint && fid(key, "h")].filter(Boolean).join(" ") || undefined,
    ...(errors[key] ? { "aria-invalid": true as const } : {}),
  });
  const err = (key: string) =>
    errors[key] && (
      <span className="field-error" id={fid(key, "e")}>
        {errors[key]}
      </span>
    );

  return (
    <Sheet
      title={initial ? "Edit project" : "New project"}
      className="editor"
      onClose={onClose}
      onEscape={() => void close()}
      head={
        <button className="icon-btn" aria-label="Close" title="Close (Esc)" onClick={() => void close()}>
          <Icon name="close" />
        </button>
      }
    >
      <div className="sheet-body">
        <section className="identity">
          <IconPicker value={icon} name={name} onChange={setIcon} size={24} />
          <div className="identity-fields">
            <label className="field">
              <span id={fid("name", "l")}>Name</span>
              <input value={name} onChange={(e) => setName(e.target.value)} placeholder="my-app" {...field("name")} />
              {err("name")}
            </label>
            <label className="field">
              <span id={fid("path", "l")}>Folder</span>
              <div className="input-group">
                <input className="mono" value={path} onChange={(e) => setPath(e.target.value)} placeholder="/path/to/project" {...field("path")} />
                <button onClick={chooseFolder}>Choose…</button>
              </div>
              {err("path")}
            </label>
          </div>
        </section>

        <section>
          <div className="section-head">
            <h3>
              Services <span className="count">{services.length}</span>
            </h3>
            <div className="row">
              {path && !scripts && <button onClick={() => loadScripts(path)}>Import scripts</button>}
              <button onClick={() => add(blankService())}>
                <Icon name="plus" size={12} /> Add service
              </button>
            </div>
          </div>

          {scripts && (
            <div className="scripts">
              <span className="muted small">From package.json and docker compose:</span>
              {scripts.length === 0 ? (
                <span className="muted small">nothing found</span>
              ) : (
                scripts.map((s) => (
                  <button
                    key={s.name}
                    className="chip"
                    title={s.command}
                    disabled={imported.has(s.command)}
                    onClick={() =>
                      add({
                        ...blankService(),
                        name: s.name,
                        command: s.command,
                        portText: s.kind === "task" ? "" : s.port ? String(s.port) : guessPort(s),
                        icon: s.icon ?? null,
                        kind: s.kind,
                      })
                    }
                  >
                    {imported.has(s.command) ? "✓" : "+"} {s.name}
                  </button>
                ))
              )}
            </div>
          )}

          {services.length === 0 && <p className="muted small empty-note">No services yet. Import a script or add one.</p>}

          <ol className="service-cards">
            {services.map((s, i) => {
              const expanded = open_.includes(s.id);
              const hasError = Object.keys(errors).some((k) => k.startsWith(`${s.id}.`));
              return (
                <li key={s.id} className={`service-card${expanded ? " open" : ""}${hasError ? " invalid" : ""}`}>
                  <div className="card-head" onClick={() => toggle(s.id)}>
                    {/* The click bubbles to the head's toggle; the button makes it reachable by keyboard. */}
                    <button type="button" className="row-main" aria-expanded={expanded}>
                      <span className={`chevron${expanded ? " open" : ""}`}>
                        <Icon name="chevron" size={10} />
                      </span>
                      <EntityIcon icon={s.icon} name={s.name || "?"} size={16} />
                      <span className="card-name">{s.name || <span className="muted">Unnamed service</span>}</span>
                      <code className="card-command">{s.command}</code>
                      {s.kind === "task" && <span className="badge">task</span>}
                      {s.portText && <span className="badge">{s.portText}</span>}
                      {(s.publicHost || s.share) && (
                        <span className="badge" title={s.publicHost || (s.share === "ngrok" ? "ngrok" : "Cloudflare quick tunnel")}>
                          <Icon name="globe" size={11} /> public
                        </span>
                      )}
                      {hasError && <span className="sr-only">, has errors</span>}
                    </button>
                    <span className="card-tools" onClick={(e) => e.stopPropagation()}>
                      <button className="icon-btn" aria-label={`Move ${s.name || "service"} up`} title="Move up" disabled={i === 0} onClick={() => move(i, -1)}>
                        <Icon name="chevron" size={10} />
                      </button>
                      <button
                        className="icon-btn flip"
                        aria-label={`Move ${s.name || "service"} down`}
                        title="Move down"
                        disabled={i === services.length - 1}
                        onClick={() => move(i, 1)}
                      >
                        <Icon name="chevron" size={10} />
                      </button>
                      <button
                        className="icon-btn danger"
                        aria-label={`Remove ${s.name || "service"}`}
                        title="Remove service"
                        onClick={() => setServices((l) => l.filter((x) => x.id !== s.id))}
                      >
                        <Icon name="trash" size={13} />
                      </button>
                    </span>
                  </div>

                  {expanded && (
                    <div className="card-body">
                      <div className="form-grid">
                        {/* A div, not a label: a label would forward every click to the icon button. */}
                        <div className="field">
                          <span>Name</span>
                          <div className="input-group">
                            <IconPicker value={s.icon} name={s.name} onChange={(icon) => update(s.id, { icon })} size={14} />
                            <input aria-label="Service name" value={s.name} onChange={(e) => update(s.id, { name: e.target.value })} placeholder="web" />
                          </div>
                        </div>
                        <div className="field">
                          <span id={`${s.id}-kind`}>Kind</span>
                          <Choice
                            labelledBy={`${s.id}-kind`}
                            value={s.kind ?? "server"}
                            items={KIND_CHOICES}
                            onChange={(v) =>
                              update(
                                s.id,
                                v === "task"
                                  ? {
                                      kind: "task",
                                      portText: "",
                                      healthPath: "",
                                      publicHost: "",
                                      share: null,
                                    }
                                  : { kind: "server" },
                              )
                            }
                          />
                          <span className="hint">
                            {s.kind === "task" ? "Left out of Start servers. You get a notification when it finishes." : "Exiting counts as a crash."}
                          </span>
                        </div>
                        {s.kind !== "task" && (
                          <>
                            <label className="field">
                              <span id={fid(`${s.id}.port`, "l")}>Port</span>
                              <input
                                inputMode="numeric"
                                value={s.portText}
                                onChange={(e) =>
                                  update(s.id, {
                                    portText: e.target.value.replace(/\D/g, ""),
                                  })
                                }
                                placeholder="5173"
                                {...field(`${s.id}.port`, true)}
                              />
                              {err(`${s.id}.port`) ?? <span className="hint" id={fid(`${s.id}.port`, "h")}>Marks it healthy once this port accepts connections.</span>}
                            </label>
                            <label className="field">
                              <span id={fid(`${s.id}.health`, "l")}>Health check path</span>
                              <input
                                {...field(`${s.id}.health`, true)}
                                className="mono"
                                value={s.healthPath ?? ""}
                                disabled={!s.portText}
                                onChange={(e) => update(s.id, { healthPath: e.target.value })}
                                placeholder="/health"
                              />
                              <span className="hint" id={fid(`${s.id}.health`, "h")}>Optional. Healthy only once this path answers with a 2xx or 3xx.</span>
                            </label>
                          </>
                        )}
                        <label className="field wide">
                          <span id={fid(`${s.id}.command`, "l")}>Command</span>
                          <input
                            className="mono"
                            value={s.command}
                            onChange={(e) => update(s.id, { command: e.target.value })}
                            placeholder="npm run dev"
                            {...field(`${s.id}.command`)}
                          />
                          {err(`${s.id}.command`)}
                        </label>
                        <label className="field wide">
                          <span id={fid(`${s.id}.cwd`, "l")}>Run in subfolder</span>
                          <input
                            {...field(`${s.id}.cwd`)}
                            className="mono"
                            value={s.cwd ?? ""}
                            onChange={(e) => update(s.id, { cwd: e.target.value })}
                            placeholder="optional, e.g. apps/api"
                          />
                        </label>
                        <label className="field wide">
                          <span id={fid(`${s.id}.env`, "l")}>Environment</span>
                          <textarea
                            {...field(`${s.id}.env`, true)}
                            className="mono"
                            rows={Math.max(2, s.envText.split("\n").length)}
                            value={s.envText}
                            onChange={(e) => update(s.id, { envText: e.target.value })}
                            placeholder="KEY=value"
                            spellCheck={false}
                          />
                          <span className="hint" id={fid(`${s.id}.env`, "h")}>
                            One <code>KEY=value</code> per line. Templates: <code>${"{PORT}"}</code> <code>${"{PROJECT_DIR}"}</code>{" "}
                            <code>${"{TUNNEL_HOST}"}</code> <code>${"{TUNNEL_HOST:service}"}</code>
                            {!s.envText.includes("__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS") && (
                              <>
                                {" · "}
                                <button
                                  className="link"
                                  onClick={() =>
                                    update(s.id, {
                                      envText: [s.envText.trim(), VITE_PRESET].filter(Boolean).join("\n"),
                                    })
                                  }
                                >
                                  Add Vite tunnel preset
                                </button>
                              </>
                            )}
                          </span>
                          <DotenvKeys dir={s.cwd?.trim() ? `${path.replace(/\/$/, "")}/${s.cwd.trim()}` : path} envText={s.envText} />
                        </label>
                      </div>

                      {services.length > 1 && (
                        <div className="field">
                          <span id={fid(`${s.id}.deps`, "l")}>Start after</span>
                          <div className="deps" role="group" aria-labelledby={fid(`${s.id}.deps`, "l")}>
                            {services
                              .filter((o) => o.id !== s.id)
                              .map((o) => {
                                const on = s.dependsOn.includes(o.id);
                                return (
                                  <button
                                    key={o.id}
                                    className={on ? "chip on" : "chip"}
                                    aria-pressed={on}
                                    title="Start that one first and wait until it's healthy"
                                    onClick={() =>
                                      update(s.id, {
                                        dependsOn: on ? s.dependsOn.filter((d) => d !== o.id) : [...s.dependsOn, o.id],
                                      })
                                    }
                                  >
                                    {o.name || "unnamed"}
                                  </button>
                                );
                              })}
                          </div>
                        </div>
                      )}

                      {s.kind !== "task" && (
                        <div className="field">
                          <span id={`${s.id}-public`}>Public URL</span>
                          <Choice
                            labelledBy={`${s.id}-public`}
                            width={300}
                            value={s.share ?? (s.publicHost !== "" ? "domain" : "off")}
                            items={PUBLIC_CHOICES}
                            onChange={(v) =>
                              update(s.id, {
                                publicHost: v === "domain" ? s.publicHost || suggestHost(s.id) : "",
                                share: v === "quick" || v === "ngrok" ? v : null,
                              })
                            }
                          />
                          {s.publicHost !== "" && (
                            <>
                              <input
                                className="mono"
                                aria-label="Public hostname"
                                value={s.publicHost}
                                onChange={(e) => update(s.id, { publicHost: e.target.value })}
                              />
                              <span className="hint">After saving, create its DNS record in Settings › Tunnel (⌘,).</span>
                            </>
                          )}
                          {s.share === "quick" && (
                            <span className="hint">
                              A random https://….trycloudflare.com address, new each time it starts. Needs cloudflared, no Cloudflare account.
                            </span>
                          )}
                          {s.share === "ngrok" && (
                            <span className="hint">
                              Needs ngrok and <code>ngrok config add-authtoken</code> run once. Free accounts get one fixed *.ngrok-free.dev address, and
                              visitors see an ngrok notice page first.
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ol>
        </section>
      </div>

      <footer className="sheet-footer">
        {initial && (
          <button className="danger" onClick={async () => (await deleteProject(initial)) && onClose()}>
            Delete project…
          </button>
        )}
        <span className="spacer" />
        <button onClick={() => void close()}>Cancel</button>
        <button className="primary" disabled={saving} onClick={() => void save()} title="Save (⌘S)">
          {initial ? "Save" : "Add project"}
        </button>
      </footer>
    </Sheet>
  );
}
