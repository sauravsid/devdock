# Contributing

Thanks for looking. devdock is a small, macOS-only app maintained by one person, so open an issue before a big change: it saves you building something that won't be merged.

## Setup

You need macOS, Xcode command line tools, Rust (via rustup), Node 24+ and pnpm.

```bash
pnpm install
pnpm dev        # app with hot reload
```

Quit an installed devdock before `pnpm dev`: both use the same config folder.

## Before you open a PR

```bash
pnpm typecheck
pnpm test       # MCP server tests + cargo test
```

If you changed `packages/mcp`, run `pnpm mcp:build` and commit `plugin/server/devdock-mcp.mjs` too: the plugin ships that bundle so it works without `node_modules`. CI fails if it's stale.

## Ground rules

- devdock never writes into the projects it runs. Config lives in the app's own folder.
- No new dependency for something a few lines can do.
- Anything that kills processes or touches Cloudflare DNS needs a test or a clear note on how you checked it by hand.
- Keep PRs to one change. Describe how you tested it, including which flows you clicked through in the app.

## Layout

See the table in [README.md](README.md). The code map in [CLAUDE.md](CLAUDE.md) says which file does what.
