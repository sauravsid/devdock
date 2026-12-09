import type { Status } from "../lib/types";

const label: Record<Status, string> = {
  stopped: "Stopped",
  starting: "Starting",
  running: "Running",
  healthy: "Listening",
  unhealthy: "Unhealthy",
  exited: "Exited",
  crashed: "Crashed",
};

/** Tasks (builds, tests) are meant to finish, so exiting reads as done/failed, not a crash. */
const taskLabel: Partial<Record<Status, string>> = { stopped: "Not run", exited: "Done", crashed: "Failed" };

export const statusLabel = (s: Status, task = false) => (task && taskLabel[s]) || label[s];

export function StatusDot({ status, task = false }: { status: Status; task?: boolean }) {
  const cls = task && status === "exited" ? "done" : status;
  return <span className={`dot dot-${cls}`} title={statusLabel(status, task)} />;
}
