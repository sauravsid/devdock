---
name: devdock
description: Use when working on a project whose dev servers run in devdock (the macOS app that runs each project's services in terminals). Triggers - "is the api up", "start the frontend", "restart the server", "why is localhost:5173 failing", "check the logs", "what's the public URL", "open the tunnel", a build or runtime error in a running dev server, or before starting a dev server yourself.
---

# devdock

devdock runs the user's dev services (web, api, workers, cloudflared) in its own terminals. The `devdock_*` tools read and drive those services. Use them instead of starting servers in your own shell: a second `pnpm dev` fights devdock's copy for the port, and its output never reaches the user's window.

## First: find out what's there

Call `devdock_status`. It lists every project and service with:
- `status`: `stopped`, `starting` (process alive, port not answering yet), `running` (no port configured), `healthy` (port answers), `unhealthy` (port answers but `healthUrl` doesn't return 2xx/3xx: read the logs), `exited` (code 0), `crashed`
- `localUrl`, `publicUrl` (through the Cloudflare tunnel), `dependsOn`, `portConflict` (another process holds the port: shows its pid and command)
- While running: `cpuPercent` (100 = one core), `memoryMB`, `listeningPorts` (all of them, e.g. Vite's HMR port), `uptimeSeconds`, `startsThisSession`. For `docker compose up` services these include the containers, and `orbstackHosts` lists OrbStack's `*.orb.local` names.
- Asked why the Mac is slow or hot: check `cpuPercent` and `memoryMB` across running services before guessing. A watcher stuck at ~100% CPU or a dev server past a few GB is the usual cause; tell the user which one and suggest a restart rather than restarting it yourself.

Match the current working directory to a project's `path` to know which project the user means. If the project isn't in devdock, work as usual; don't add it.

If a tool says devdock isn't running, tell the user to open it. Don't try to start their servers another way.

## Debugging a running app

1. `devdock_logs` with `filter: "error"` for a quick scan, then without a filter and more `lines` for context around it.
2. Fix the code. Most dev servers hot-reload; read the logs again to confirm the error is gone.
3. `devdock_restart` only when the change is read at startup: env vars, `.env` files, config files (vite/next/tsconfig paths), new dependencies, or after a crash.

For the tunnel, read `devdock_logs` with project `tunnel`.

## Servers and tasks

Each service has a `kind`. A `server` (dev server, API, watcher, Metro) keeps running; exiting means it crashed. A `task` (build, test, lint, deploy, codegen) runs once: `exited` means it succeeded, `crashed` means it failed, `lastRunSeconds` is how long it took. Starting a project starts only its servers.

When the user asks to build or test something that's set up as a task, run it with `devdock_start` (raise `waitSeconds` for builds) rather than in your own shell, so the output lands in devdock where they can see it. On failure, read `devdock_logs` with filter "error" and fix from there.

## Starting and stopping

- `devdock_start` with a project and service starts it (dependencies first) and waits until its port answers. Without `service` it starts the whole project. Read the returned statuses: `crashed` means read the logs; `timedOut: true` means it's still starting.
- `devdock_stop` stops a service or project. Only stop what the user asked for, or what you started yourself in this session: other services may be in use.
- If a start reports a port conflict, show the user the pid and command holding the port. Don't kill it unless they say so.

## Public URLs

`publicVia` says how a service is public:
- `cloudflare named tunnel`: a fixed hostname on the user's domain. `publicUrl` works only while the shared tunnel runs. `devdock_tunnel` shows it; mode `auto` runs it while a public service runs, `on` keeps it up, `off` keeps it down.
- `cloudflare quick tunnel`: a random `*.trycloudflare.com` URL that changes every time the service starts. `publicUrl` is null until it's up.
- `ngrok`: the account's `*.ngrok-free.dev` (or paid) address. If `publicUrl` stays null, read the service's logs: devdock prints why there (often a missing `ngrok config add-authtoken`).

Any port, not just devdock services, can get a temporary public URL with `devdock_share` (and `devdock_unshare` to end it); the link also appears in devdock's menu bar menu. `devdock_ports` lists everything listening, including servers started outside devdock.

Ask before starting a public service or changing the tunnel mode: a public URL exposes the user's local server to the internet. The kind of public URL is set per service in the app, not through these tools.

## Don't

- Edit devdock's config file (`~/Library/Application Support/dev.saurav.devdock/projects.json`) while the app runs; it would be overwritten. Ask the user to change projects in the app.
- Paste secrets from logs back to the user unless they ask; dev server output often contains tokens and database URLs.
