import { useState } from "react";
import { createWorktree } from "../lib/actions";
import type { Project } from "../lib/types";
import { Sheet } from "./Sheet";

/** Ask for a branch, then run it in its own git worktree as a separate project. */
export function WorktreeSheet({ project, onClose }: { project: Project; onClose: () => void }) {
  const [branch, setBranch] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (!branch.trim() || busy) return;
    setBusy(true);
    if (await createWorktree(project, branch.trim())) onClose();
    setBusy(false);
  };
  return (
    <Sheet title={`New worktree of ${project.name}`} onClose={onClose}>
      <form
        className="sheet-body"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <label className="field">
          <span>Branch</span>
          <input className="mono" autoFocus value={branch} onChange={(e) => setBranch(e.target.value)} placeholder="feature/login" />
          <span className="hint">
            Checked out next to the repo as its own folder (a new branch is made from the current one if it doesn't exist). It's added as a
            new project with ports shifted so both can run at once; services pick that up only if their command uses <code>$PORT</code>.
            Public URLs are left off. Remove later with <code>git worktree remove</code>.
          </span>
        </label>
      </form>
      <footer className="sheet-footer">
        <span className="spacer" />
        <button onClick={onClose}>Cancel</button>
        <button className="primary" disabled={!branch.trim() || busy} onClick={() => void submit()}>
          {busy ? "Creating…" : "Create worktree"}
        </button>
      </footer>
    </Sheet>
  );
}
