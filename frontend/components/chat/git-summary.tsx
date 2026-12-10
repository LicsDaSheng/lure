import { useEffect, useId, useState } from "react";
import { GitBranch } from "lucide-react";
import type { ProjectGit } from "../../lib/project-git";

type Marker = { text: string; tone: "success" | "error" | "warning" | "muted" };
const markerColor: Record<Marker["tone"], string> = {
  success: "text-success",
  error: "text-error",
  warning: "text-warning",
  muted: "text-muted-foreground",
};

function formatGit(git?: ProjectGit) {
  if (!git) return { label: "…", detail: "Checking Git status" };
  if (git.kind === "noRepo")
    return { label: "No Git repo", error: true, detail: "Not a Git worktree" };
  if (git.kind === "unavailable")
    return {
      label: "Git status unavailable",
      error: true,
      detail: "Could not read local Git status",
    };

  const { head, upstream, changes } = git;
  const detached = head.kind === "detached";
  const label = detached ? "Detached HEAD" : head.name;
  const markers: Marker[] = [];
  if (changes.conflicts)
    markers.push({ text: `!${changes.conflicts}`, tone: "warning" });
  const detail = [
    detached ? `Detached HEAD ${head.commit}` : `Branch: ${head.name}`,
  ];
  if (head.kind === "branch") {
    if (head.unborn) detail.push("No commits yet");
    if (upstream.kind === "none") {
      markers.push({ text: "↑–", tone: "muted" });
      detail.push("No upstream");
    } else {
      detail.push(`Upstream: ${upstream.name} (local refs)`);
      if (upstream.kind === "unknown") {
        markers.push({ text: "↑?", tone: "warning" });
        detail.push("Upstream status unknown");
      } else {
        if (upstream.ahead)
          markers.push({ text: `↑${upstream.ahead}`, tone: "success" });
        if (upstream.behind)
          markers.push({ text: `↓${upstream.behind}`, tone: "error" });
        detail.push(`Ahead ${upstream.ahead}`, `Behind ${upstream.behind}`);
      }
    }
  }
  if (changes.total) {
    detail.push(
      `Changed files ${changes.total}`,
      `Staged ${changes.staged}`,
      `Unstaged ${changes.unstaged}`,
      `Untracked ${changes.untracked}`,
      `Conflicts ${changes.conflicts}`,
    );
  } else {
    detail.push("Clean worktree");
  }
  return {
    label,
    isBranch: !detached,
    commit: detached ? head.commit : undefined,
    markers,
    changed: changes.total,
    error: detached,
    detail: detail.join(" · "),
  };
}

export function GitSummary({ git }: { git?: ProjectGit }) {
  const id = useId();
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const show = (hovered || focused) && !dismissed;
  const { label, isBranch, commit, markers, changed, error, detail } =
    formatGit(git);
  useEffect(() => {
    if (!show || focused) return;
    const dismiss = (event: KeyboardEvent) => {
      if (event.key === "Escape") setDismissed(true);
    };
    window.addEventListener("keydown", dismiss);
    return () => window.removeEventListener("keydown", dismiss);
  }, [focused, show]);
  return (
    <span
      className="chat-git-summary"
      role="group"
      lang="en"
      tabIndex={0}
      aria-label="Git status"
      aria-describedby={id}
      data-chat-git-tooltip-open={show ? "" : undefined}
      onMouseEnter={() => {
        setHovered(true);
        setDismissed(false);
      }}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => {
        setFocused(true);
        setDismissed(false);
      }}
      onBlur={() => setFocused(false)}
      onKeyDown={(event) => {
        if (event.key === "Escape" && show) {
          event.stopPropagation();
          setDismissed(true);
        }
      }}
    >
      <span aria-hidden="true" className="chat-git-label">
        {isBranch && <GitBranch size={12} className="shrink-0 text-info" />}
        <span
          className={`truncate${error ? " text-error" : isBranch ? " text-info" : ""}`}
        >
          {label}
        </span>
        {commit && <span className="shrink-0">{commit}</span>}
        {changed !== undefined && (
          <span className="chat-git-indicators">
            {!!markers?.length && (
              <span>
                {"["}
                {markers.map(({ text, tone }) => (
                  <span key={text} className={markerColor[tone]}>
                    {text}
                  </span>
                ))}
                {"]"}
              </span>
            )}
            <span>
              {"("}
              <span className={changed ? "text-warning" : "text-success"}>
                {changed ? `Δ${changed}` : "✓"}
              </span>
              {")"}
            </span>
          </span>
        )}
      </span>
      <span id={id} role="tooltip" className="chat-git-tooltip" hidden={!show}>
        {detail}
      </span>
    </span>
  );
}
