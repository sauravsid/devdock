#!/usr/bin/env node
// devdock MCP server (stdio). Lets Claude see and drive the dev services devdock runs:
// status, start/stop/restart, terminal output, and the Cloudflare tunnel.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { call, DevdockError, plainText, tail } from "./devdock.ts";

type Service = { name: string; status: string; kind?: "server" | "task"; exitCode: number | null; localUrl: string | null; publicUrl: string | null; portConflict: unknown };
type Status = { projects: { name: string; id: string; archived: boolean; services: (Service & { id: string })[] }[]; tunnel: { mode: string; status: string } };

const server = new McpServer({ name: "devdock", version: "0.1.0" });

const json = (value: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }] });

/** Run a tool body; devdock errors (not running, unknown service…) come back as tool errors Claude can read. */
async function run(fn: () => Promise<ReturnType<typeof json>>) {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof DevdockError) return { content: [{ type: "text" as const, text: e.message }], isError: true };
    throw e;
  }
}

const target = {
  project: z.string().describe("Project name or id, as listed by devdock_status"),
  service: z.string().optional().describe("Service name or id. Omit to act on every service in the project"),
};

server.registerTool(
  "devdock_status",
  {
    title: "List devdock services",
    description:
      "Every project and dev service devdock knows about, with status (stopped, starting, running, healthy = port answers, unhealthy = port answers but the health URL fails, exited, crashed), local and public URLs (publicVia: Cloudflare named tunnel, Cloudflare quick tunnel or ngrok), dependencies, port conflicts, CPU %, memory, every listening port, uptime, and the tunnel. Call this first to learn project and service names.",
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  () => run(async () => json(await call<Status>({ cmd: "status" }))),
);

/** After a start, poll until each service is up or has failed, so Claude gets a real answer. */
async function waitUntilSettled(project: string, service: string | undefined, seconds: number) {
  const deadline = Date.now() + seconds * 1000;
  for (;;) {
    const status = await call<Status>({ cmd: "status" });
    const is = (x: { name: string; id: string }, want: string) => x.id === want || x.name.toLowerCase() === want.toLowerCase();
    const p = status.projects.find((x) => is(x, project));
    const services = p?.services.filter((s) => !service || is(s, service)) ?? [];
    // Servers settle once listening (or dead); tasks once they finish.
    const pending = services.some((s) => s.status === "starting" || (s.kind === "task" && s.status === "running"));
    if (!pending || Date.now() > deadline) return { services, timedOut: pending };
    await new Promise((r) => setTimeout(r, 1000));
  }
}

server.registerTool(
  "devdock_start",
  {
    title: "Start a service",
    description:
      "Start one service, or a whole project's servers, in devdock (its own terminal; dependencies start first). Servers: waits until listening on their port, crashed, or the wait runs out. Tasks (kind \"task\": builds, tests) only run when named, and it waits until they finish: status exited = succeeded, crashed = failed (read devdock_logs). Prefer this over running dev servers or project scripts yourself.",
    inputSchema: {
      ...target,
      waitSeconds: z.number().int().min(0).max(1800).default(60).describe("How long to wait for a server's port to answer, or a task to finish (builds can need 600+)"),
    },
    annotations: { openWorldHint: false, idempotentHint: true },
  },
  ({ project, service, waitSeconds }) =>
    run(async () => {
      await call({ cmd: "start", project, service });
      return json(await waitUntilSettled(project, service, waitSeconds));
    }),
);

server.registerTool(
  "devdock_ports",
  {
    title: "What's listening",
    description:
      "Every TCP port a process of this user listens on (system daemons and Mac apps left out): port, pid, process name, full command, working folder, and serviceKey when devdock started it. Use it to find what holds a port or to see servers running outside devdock.",
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  () => run(async () => json(await call({ cmd: "listening" }))),
);

server.registerTool(
  "devdock_share",
  {
    title: "Share a port publicly",
    description:
      "Give a local port a temporary public https URL: via \"quick\" (Cloudflare quick tunnel, random *.trycloudflare.com, no account) or \"ngrok\". Anyone with the URL can reach that server until it's unshared or devdock quits. Only do this when the user asked for a public link (e.g. to test a webhook or open it on a phone).",
    inputSchema: {
      port: z.number().int().min(1).max(65535),
      via: z.enum(["quick", "ngrok"]).default("quick"),
    },
    annotations: { openWorldHint: true, destructiveHint: false },
  },
  ({ port, via }) => run(async () => json(await call({ cmd: "share", port, via }))),
);

server.registerTool(
  "devdock_unshare",
  {
    title: "Stop sharing a port",
    description: "Stop a public URL made with devdock_share.",
    inputSchema: { port: z.number().int().min(1).max(65535) },
    annotations: { openWorldHint: false, idempotentHint: true },
  },
  ({ port }) => run(async () => json(await call({ cmd: "unshare", port }))),
);

server.registerTool(
  "devdock_stop",
  {
    title: "Stop a service",
    description: "Stop one service, or every service in a project. Sends SIGTERM to its whole process group, then SIGKILL after 3 s.",
    inputSchema: target,
    annotations: { destructiveHint: true, idempotentHint: true, openWorldHint: false },
  },
  ({ project, service }) => run(async () => json(await call({ cmd: "stop", project, service }))),
);

server.registerTool(
  "devdock_restart",
  {
    title: "Restart a service",
    description: "Stop a service, wait for it to free its port, and start it again. Use after changing config or env the dev server only reads at startup.",
    inputSchema: {
      project: target.project,
      service: z.string().describe("Service name or id"),
      waitSeconds: z.number().int().min(0).max(300).default(60),
    },
    annotations: { destructiveHint: true, openWorldHint: false },
  },
  ({ project, service, waitSeconds }) =>
    run(async () => {
      await call({ cmd: "restart", project, service });
      return json(await waitUntilSettled(project, service, waitSeconds));
    }),
);

server.registerTool(
  "devdock_logs",
  {
    title: "Read a service's terminal output",
    description:
      "Recent terminal output of a service as plain text (colors stripped; up to the last 512 KB devdock keeps). Use project \"tunnel\" for cloudflared. Read this to debug build errors, crashes and failing requests instead of starting a second dev server.",
    inputSchema: {
      project: z.string().describe('Project name or id, or "tunnel"'),
      service: z.string().optional().describe("Service name or id (not needed for the tunnel)"),
      lines: z.number().int().min(1).max(2000).default(150).describe("How many lines from the end"),
      filter: z.string().optional().describe("Only lines containing this text, case-insensitive (e.g. error)"),
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  ({ project, service, lines, filter }) =>
    run(async () => {
      const { output, status } = await call<{ output: string; status: string }>({ cmd: "logs", project, service });
      const text = tail(plainText(output), lines, filter);
      return { content: [{ type: "text" as const, text: `status: ${status}\n\n${text || "(no output)"}` }] };
    }),
);

server.registerTool(
  "devdock_tunnel",
  {
    title: "Tunnel status and mode",
    description:
      'Show the Cloudflare tunnel, or set its mode: "auto" (runs while a public service runs), "on" (keep it running), "off" (keep it stopped). On/off last until devdock restarts.',
    inputSchema: { mode: z.enum(["auto", "on", "off"]).optional().describe("Omit to only read the status") },
    annotations: { openWorldHint: false, idempotentHint: true },
  },
  ({ mode }) => run(async () => json(await call({ cmd: "tunnel", mode }))),
);

await server.connect(new StdioServerTransport());
