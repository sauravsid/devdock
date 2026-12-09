import { useGit } from "../lib/git";

/** Branch name, with a dot when there are uncommitted changes. Nothing outside a repo. */
export function GitBadge({ projectId }: { projectId: string }) {
  const git = useGit(projectId);
  if (!git) return null;
  return (
    <span className="git-badge" title={`Branch ${git.branch}${git.dirty ? ", uncommitted changes" : ""}`}>
      <span className="git-branch">{git.branch}</span>
      {git.dirty && <span className="git-dirty" aria-label="uncommitted changes" />}
    </span>
  );
}
