// Talks to the running devdock app over its control socket (see
// apps/desktop/src-tauri/src/control.rs): one JSON line out, one JSON line back.
import { createConnection } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";

export const SOCKET =
  process.env.DEVDOCK_SOCKET ?? join(homedir(), "Library/Application Support/dev.saurav.devdock/control.sock");

export class DevdockError extends Error {}

export function call<T = unknown>(request: Record<string, unknown>, timeoutMs = 120_000): Promise<T> {
  return new Promise((resolve, reject) => {
    const sock = createConnection(SOCKET);
    let buf = "";
    const done = (fn: () => void) => {
      clearTimeout(timer);
      sock.destroy();
      fn();
    };
    // Starts wait for dependencies to come up, so this is generous.
    const timer = setTimeout(() => done(() => reject(new DevdockError("devdock didn't answer in time"))), timeoutMs);
    sock.on("connect", () => sock.write(JSON.stringify(request) + "\n"));
    sock.on("data", (chunk) => {
      buf += chunk;
      const nl = buf.indexOf("\n");
      if (nl < 0) return;
      const reply = JSON.parse(buf.slice(0, nl)) as { ok: boolean; result?: T; error?: string };
      done(() => (reply.ok ? resolve(reply.result as T) : reject(new DevdockError(reply.error ?? "request failed"))));
    });
    sock.on("error", (e: NodeJS.ErrnoException) =>
      done(() =>
        reject(
          e.code === "ENOENT" || e.code === "ECONNREFUSED"
            ? new DevdockError("devdock isn't running. Ask the user to open it (open -a devdock), then try again.")
            : e,
        ),
      ),
    );
  });
}

// ---------- output formatting (pure, tested in devdock.test.ts) ----------

// CSI / OSC escape sequences and other control characters xterm would interpret.
const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/g;

/** Terminal output as plain text: no colors, carriage-return redraws collapsed to their last state. */
export function plainText(raw: string): string {
  return raw
    .replace(ANSI, "")
    .split("\n")
    .map((line) => {
      const parts = line.replace(/\r$/, "").split("\r");
      return parts[parts.length - 1];
    })
    .join("\n")
    .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "");
}

/** The last `lines` lines, optionally only those containing `filter` (case-insensitive). */
export function tail(text: string, lines: number, filter?: string): string {
  let all = text.split("\n");
  if (filter) {
    const f = filter.toLowerCase();
    all = all.filter((l) => l.toLowerCase().includes(f));
  }
  return all.slice(-lines).join("\n").trim();
}
