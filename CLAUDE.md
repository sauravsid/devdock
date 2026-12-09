# devdock — context for Claude Code

macOS Tauri v2 app (React + TS + Vite frontend, Rust backend) that runs each project's dev services in real PTY terminals, with a sidebar, per-service terminal, and a menu bar (tray) icon. MIT licensed, unsigned, macOS only.

pnpm monorepo:

- `apps/desktop`: the Tauri app (`src/`, `src-tauri/`)
- `apps/web`: landing page (Astro, one static page in `src/pages/index.astro`; dev at localhost:4321/devdock/, base path in `astro.config.mjs`). Hero is an HTML replica of the app window (`src/scripts/demo.ts` plays the boot), kept in sync with the app's tokens by hand. The download button's version is read from `tauri.conf.json` at build time.
- `packages/mcp`: MCP server (stdio, @modelcontextprotocol/sdk). Talks to the app over the control socket; esbuild bundles it into `plugin/server/devdock-mcp.mjs` (committed build output, so the plugin works without node_modules). Rebuild with `pnpm mcp:build` after changing it.
- `plugin/`: Claude Code plugin (`.mcp.json` + `skills/devdock/SKILL.md`); `.claude-plugin/marketplace.json` at the root makes the repo a local marketplace. Check with `claude plugin validate plugin --strict`.

## Settled design decisions (don't relitigate without asking)

- Config lives in the app config dir (`projects.json`), never in user repos. Import services from package.json scripts.
- Each service runs in its own PTY (portable-pty) as `$SHELL -l -i -c "<cmd>"`, shown with xterm.js. Stop = SIGTERM to every process whose `getsid()` is the shell's pid (found via `ps`), then SIGKILL after 3s.
- Quit (⌘Q / tray) stops everything. Closing the window only hides it. Dock icon + tray.
- Statuses: stopped/starting/running/healthy/unhealthy/exited/crashed. Healthy = TCP connect to the configured port succeeds (127.0.0.1 and ::1).
- Output: 512 KB scrollback per service in Rust with seq numbers; the UI replays scrollback, then dedupes live events by seq.
- Tunnel: ONE shared named cloudflared tunnel by default, app-owned ingress config file (never touch ~/.cloudflared/config.yml), per-project hostname, auto start/stop. Env templates `${TUNNEL_HOST}`, `${PORT}`, `${PROJECT_DIR}` + a Vite preset that sets `__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS`.
- Port conflicts: refuse to start, show the holder + a kill button. `dependsOn` waits for healthy. Leftover processes from a previous run are listed on launch (pgids in runs.json); never auto-kill them.
- `.env` files: show key names only, never values.

## Code map (paths under apps/desktop/)

- src-tauri/src/tunnel.rs: cloudflared as hidden runner service `devdock/tunnel`; ingress file is `cloudflared.yml` in the app config dir. Public hostnames are per service (`Service.publicHost`; the old `Project.tunnel` is migrated on load). `${TUNNEL_HOST}` = this service's host, `${TUNNEL_HOST:<name>}` = another service's in the same project. Tunnel mode Auto/On/Off is in memory and resets to Auto on launch.
- src-tauri/src/cloudflare.rs: Cloudflare API token in the Keychain (`keyring`), DNS create/remove from Tunnel settings. Calls the API via system curl with the token on stdin; only deletes CNAMEs pointing at our tunnel.
- Saved logs: ~/Library/Logs/dev.saurav.devdock/<key>/, ANSI kept, 5 runs / 50 MB per service. Global hotkey ⌥⌘D.
- Stats loop: CPU/mem/ports per service session every 2s ("service-stats" event). `healthPath` adds an HTTP check (status `unhealthy`). Error badge is a UI-side regex on output.
- "New worktree…": sibling folder `<repo>-<branch>`, copied project with ports shifted by a multiple of 100, public hosts off.
- src-tauri/src/control.rs: Unix socket `control.sock` in the app config dir (0600) for the MCP server; one JSON line per request. Not a localhost port on purpose: browsers can't reach a Unix socket. Commands: status, start, stop, restart, listening, share, unshare, logs, tunnel.
- Service `kind`: "server" (exit = crash) or "task" (exit 0 = done; skipped by Start all/servers; notifies when finished; a task in `dependsOn` must finish first). Guessed from name/command in config.rs `guess_kind` when missing.
- src-tauri/src/share.rs: per-service public URL without a domain (`Service.share`: "quick" = Cloudflare quick tunnel, "ngrok"). Hidden runner service `share/<project>:<service>`, started before its service (URL parsed from its output, so `${TUNNEL_HOST}` is the real host), stopped when the service stops.
- Ports view (`PORTS_KEY`, components/PortsPane.tsx): `Runner::listeners` (lsof + ps + cwd, owning service via getsid) and share-any-port (`share::share_port`, key `share/port-<n>`). Live share links sit at the top of the tray menu (copy/open/stop). Modeled on Barflare's Quick Share / What's Listening; its account-tunnel browser, remote hosts and backups were skipped on purpose.
- Updates: tauri-plugin-updater checks `releases/latest/download/latest.json` (components/UpdateBanner.tsx, launch + every 6h, skipped in dev). The Release workflow signs the update archive with the `TAURI_SIGNING_PRIVATE_KEY` secret; the public key is in tauri.conf.json. Homebrew cask lives in the separate sauravsid/homebrew-tap repo (`version :latest`, no per-release edits).
- src-tauri/src/docker.rs: docker/OrbStack via the `docker` CLI: compose import, container stats for `docker compose up` services, `*.orb.local` names. `docker`-commands get 15s to stop (compose stops its containers on SIGTERM).
- src-tauri/src/runner.rs: PTY processes, scrollback, status, health loop, session kill, port conflicts (lsof), runs.json leftover tracking (has tests)
- src-tauri/src/lib.rs `start_service_inner`: every start path (pane, project, tray, restart) goes through it; it handles `dependsOn` and blocks, so call it off the main thread
- src-tauri/src/config.rs: project/service types, load/save, package.json script detection
- src-tauri/src/tray.rs: menu bar menu, rebuilt on every status change
- src-tauri/src/lib.rs: Tauri commands + lifecycle (hide on close, stop-all on RunEvent::Exit)
- src/lib/terminals.ts: one xterm per service outside React; store.ts: config + runtime store; api.ts: typed invoke wrappers
- src/lib/prefs.ts + termThemes.ts: appearance prefs; actions.ts: shared UI actions (delete, archive, tunnel mode, worktree); git.ts: polled git status
- UI: shadcn components on Base UI (not Radix) in `src/components/ui/*`, tokens mapped to ours in `src/tailwind.css`; appearance prefs in localStorage.
- styles.css uses `--brand` / `--fg-muted` (not `--accent` / `--muted`, which are shadcn's names); base button/input styles skip `[data-slot]` so shadcn components style themselves

## Commands (from the repo root)

pnpm install · pnpm dev (Tauri dev) · pnpm web (landing page) · pnpm typecheck · pnpm test (MCP tests + cargo test) · pnpm mcp:build · pnpm release <x.y.z> (bump everywhere, commit, tag; push the tag to publish a GitHub release)
Release: `pnpm build` (ad-hoc signed via bundle.macOS.signingIdentity "-"), then `pnpm install:app` (quits devdock, copies to /Applications, reopens; quitting stops running services). Quit the installed app before `pnpm dev`: both use the same config dir (a dev build leaves the control socket to the installed app if it's running).
