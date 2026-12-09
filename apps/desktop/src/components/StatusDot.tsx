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

/** `label` overrides the spoken/tooltip text; `decorative` when the status is already written next to it. */
export function StatusDot({ status, task = false, label, decorative = false }: { status: Status; task?: boolean; label?: string; decorative?: boolean }) {
  const cls = task && status === "exited" ? "done" : status;
  const text = label ?? statusLabel(status, task);
  return decorative ? (
    <span className={`dot dot-${cls}`} aria-hidden />
  ) : (
    <span className={`dot dot-${cls}`} role="img" aria-label={text} title={text} />
  );
}
