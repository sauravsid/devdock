// Usage: pnpm release 0.2.0
// Sets the version everywhere it lives, commits, and tags v<version>.
// Push with `git push --follow-tags` to build the GitHub release.
import { readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";

const version = process.argv[2];
if (!/^\d+\.\d+\.\d+$/.test(version ?? "")) {
  console.error("Usage: pnpm release <major.minor.patch>");
  process.exit(1);
}
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
if (git("status", "--porcelain")) {
  console.error("Working tree is not clean; commit or stash first.");
  process.exit(1);
}
if (git("tag", "--list", `v${version}`)) {
  console.error(`Tag v${version} already exists.`);
  process.exit(1);
}

// Each file: a regex whose first group is the old version.
const files = {
  "apps/desktop/package.json": /"version": "([^"]+)"/,
  "apps/web/package.json": /"version": "([^"]+)"/,
  "packages/mcp/package.json": /"version": "([^"]+)"/,
  "apps/desktop/src-tauri/tauri.conf.json": /"version": "([^"]+)"/,
  "plugin/.claude-plugin/plugin.json": /"version": "([^"]+)"/,
  "apps/desktop/src-tauri/Cargo.toml": /^version = "([^"]+)"/m,
  "apps/desktop/src-tauri/Cargo.lock": /name = "devdock"\nversion = "([^"]+)"/,
  "packages/mcp/src/index.ts": /name: "devdock", version: "([^"]+)"/,
};

for (const [file, re] of Object.entries(files)) {
  const text = readFileSync(file, "utf8");
  const m = text.match(re);
  if (!m) {
    console.error(`No version found in ${file}`);
    process.exit(1);
  }
  writeFileSync(file, text.replace(re, m[0].replace(m[1], version)));
  console.log(`${file}: ${m[1]} -> ${version}`);
}

// The plugin ships the bundled MCP server, so rebuild it with the new version string.
execFileSync("pnpm", ["mcp:build"], { stdio: "inherit" });

git("add", ...Object.keys(files), "plugin/server/devdock-mcp.mjs");
git("commit", "-m", `Release v${version}`);
git("tag", "-a", `v${version}`, "-m", `v${version}`);
console.log(`\nTagged v${version}. Push it to build the release:\n  git push --follow-tags`);
