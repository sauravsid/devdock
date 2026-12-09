# devdock

Run each project's dev services (web, api, workers, tunnel) in real terminals, from one window and the macOS menu bar. Nothing is written into your project repos; config lives in `~/Library/Application Support/dev.saurav.devdock/projects.json`.

![devdock starting a project's web, api and worker services, each in its own terminal](docs/demo.gif)

## Download

With [Homebrew](https://brew.sh) on an Apple Silicon Mac:

```bash
brew install --cask sauravsid/tap/devdock
```

Or [download for Apple Silicon Macs](https://github.com/sauravsid/devdock/releases/latest/download/devdock-macos-arm64.zip), unzip, and move `devdock.app` to Applications. It isn't signed by Apple, so clear the download flag once:

```bash
xattr -dr com.apple.quarantine /Applications/devdock.app
```

devdock checks for updates itself and offers to install them (Update and Relaunch).

Intel Mac, or want the latest `main`? Build it from source (below).

## Layout

| Path | What |
| --- | --- |
| `apps/desktop` | The Mac app (Tauri v2: React UI in `src/`, Rust in `src-tauri/`) |
| `apps/web` | Landing page |
| `packages/mcp` | MCP server that lets Claude Code see and drive devdock |
| `plugin` | Claude Code plugin: the MCP server plus a skill |

## Build and install

```bash
# once
xcode-select --install
curl https://sh.rustup.rs -sSf | sh
pnpm install

pnpm dev          # run the app with hot reload
pnpm build        # build devdock.app
pnpm install:app  # quit devdock (stops its services), copy to /Applications, reopen
```

The build isn't signed by Apple; the first time, macOS asks before opening it.

## Releasing

```bash
pnpm release 0.2.0       # sets the version everywhere, rebuilds the MCP bundle, commits, tags v0.2.0
git push --follow-tags   # the Release workflow builds devdock.app and publishes the GitHub release
```

The release also carries a signed update archive and `latest.json`, which installed copies check for updates. The workflow signs it with the `TAURI_SIGNING_PRIVATE_KEY` repo secret (an empty `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` is fine for a key without a password); its public half is `plugins.updater.pubkey` in `tauri.conf.json`. Keep a backup of the private key: without it, existing installs can't verify any future update. The Homebrew cask in [sauravsid/homebrew-tap](https://github.com/sauravsid/homebrew-tap) always points at the latest release, so it needs no change per release.

Versions follow semver. The landing page deploys to GitHub Pages on every push to `main` that touches `apps/web`.

## Use it from Claude Code

In Claude Code, from anywhere:

```
/plugin marketplace add sauravsid/devdock
/plugin install devdock@devdock
```

Claude gets `devdock_status`, `devdock_start`, `devdock_stop`, `devdock_restart`, `devdock_logs`, `devdock_tunnel`, `devdock_ports`, `devdock_share` and `devdock_unshare`, plus a skill telling it to use your running servers instead of starting its own. The tools reach the app through a Unix socket in the app's config folder that only your user can open; devdock must be running.

Other MCP clients can run the server directly: `node plugin/server/devdock-mcp.mjs` (stdio).

## Landing page

```bash
pnpm web          # http://localhost:4321/devdock/
pnpm --filter @devdock/web build   # static Astro build in apps/web/dist
```

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) and the [code of conduct](CODE_OF_CONDUCT.md). Security issues: [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE)
