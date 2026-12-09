// The hero window: a sample project boots the way devdock starts one. api and worker
// start together, web waits until api is listening, then the tunnel comes up.
// Clicking a service shows its terminal; Start / Restart run it again.

type State = "stopped" | "starting" | "healthy" | "running";
type Service = {
  label: string;
  cmd: string;
  project: string;
  port?: number;
  publicHost?: string;
  lines: string[]; // HTML, one terminal line each
  state: State;
  shown: string[];
};

const dim = (s: string) => `<span class="d">${s}</span>`;
const green = (s: string) => `<span class="g">${s}</span>`;
const cyan = (s: string) => `<span class="c">${s}</span>`;

const services: Record<string, Service> = {
  api: {
    label: "api",
    project: "atlas",
    cmd: "pnpm --filter api dev",
    port: 4000,
    lines: [dim("&gt; api@0.1.0 dev"), dim("&gt; tsx watch src/server.ts"), "", "[api] connected to postgres on localhost:5432", `[api] listening on ${cyan("http://localhost:4000")}`],
    state: "stopped",
    shown: [],
  },
  web: {
    label: "web",
    project: "atlas",
    cmd: "pnpm --filter web dev",
    port: 5173,
    publicHost: "atlas.example.dev",
    lines: [dim("&gt; web@0.1.0 dev"), dim("&gt; vite"), "", `  ${green("VITE v7.1.4")}  ready in 412 ms`, "", `  ➜  Local:   ${cyan("http://localhost:5173/")}`, dim("  ➜  Network: use --host to expose")],
    state: "stopped",
    shown: [],
  },
  worker: {
    label: "worker",
    project: "atlas",
    cmd: "pnpm --filter worker start",
    lines: [dim("&gt; worker@0.1.0 start"), dim("&gt; node dist/worker.js"), "", '[worker] waiting for jobs on queue "emails"'],
    state: "stopped",
    shown: [],
  },
  blog: {
    label: "astro",
    project: "blog",
    cmd: "pnpm astro dev",
    port: 4321,
    lines: [dim("&gt; astro dev"), "", ` ${green("astro")}  v5.4.0 ready in 690 ms`, "", ` ┃ Local    ${cyan("http://localhost:4321/")}`],
    state: "stopped",
    shown: [],
  },
};

const LABEL: Record<State, string> = { stopped: "Stopped", starting: "Starting", healthy: "Listening", running: "Running" };
const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, reduced ? 0 : ms));
const $ = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel)!;

let selected = "web";
let tunnel: State = "stopped";

function render() {
  for (const [id, s] of Object.entries(services)) {
    document.querySelector(`.dot[data-for="${id}"]`)?.setAttribute("data-state", s.state);
    const btn = document.querySelector<HTMLButtonElement>(`[data-svc="${id}"]`)!;
    btn.setAttribute("aria-pressed", String(id === selected));
    btn.setAttribute("aria-label", `${s.label}, ${LABEL[s.state].toLowerCase()}`);
  }
  document.querySelector('.dot[data-for="tunnel"]')!.setAttribute("data-state", tunnel);

  const s = services[selected];
  $("#w-title").textContent = s.label;
  $(".w-muted").textContent = s.project;
  $("#w-dot").setAttribute("data-state", s.state);
  $("#w-status").textContent = LABEL[s.state];
  $("#w-cmd").textContent = `$ ${s.cmd}`;
  $("#w-restart").textContent = s.state === "stopped" ? "Start" : "Restart";
  const up = s.state === "healthy" || s.state === "running";
  $("#w-links").innerHTML = [
    up && s.port ? `<span>localhost:${s.port}</span>` : "",
    up && s.publicHost && tunnel === "healthy" ? `<span>${s.publicHost}</span>` : "",
  ].join("");
  $("#w-term").innerHTML = s.shown.join("\n");
}

/** Print a service's output line by line; it's "healthy" once the port line appears. */
async function boot(id: string) {
  const s = services[id];
  s.state = "starting";
  render();
  for (const line of s.lines) {
    await sleep(170);
    s.shown.push(line);
    render();
  }
  await sleep(250);
  s.state = s.port ? "healthy" : "running";
  render();
}

async function stop(id: string) {
  const s = services[id];
  s.shown.push("", dim("──── stopped ────"), "");
  s.state = "stopped";
  render();
  await sleep(300);
}

async function bootTunnel() {
  tunnel = "starting";
  render();
  await sleep(600);
  tunnel = "healthy";
  render();
}

async function startAtlas() {
  await sleep(500);
  // web depends on api: devdock waits for api's port before starting web.
  await Promise.all([boot("api"), sleep(300).then(() => boot("worker"))]);
  await boot("web");
  await bootTunnel();
}

let busy = false;
$("#w-restart").addEventListener("click", async () => {
  if (busy) return;
  busy = true;
  const s = services[selected];
  if (s.state !== "stopped") await stop(selected);
  await boot(selected);
  busy = false;
});

document.querySelectorAll<HTMLButtonElement>("[data-svc]").forEach((btn) =>
  btn.addEventListener("click", () => {
    selected = btn.dataset.svc!;
    render();
  }),
);

render();
void startAtlas();
