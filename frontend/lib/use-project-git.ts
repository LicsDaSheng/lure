import { useEffect, useRef, useState } from "react";
import { queryProjectGit } from "./bridge";
import type { ProjectGit } from "./project-git";

export function useProjectGit(
  path: string,
  active: boolean,
  completedTurns: number,
) {
  const [snapshot, setSnapshot] = useState<{ path: string; git: ProjectGit }>();
  const refresh = useRef<() => void>(undefined);
  const previousTurns = useRef(completedTurns);

  useEffect(() => {
    if (!active) return;
    let disposed = false;
    let pending = false;
    let rerun = false;

    const query = async () => {
      if (pending) {
        rerun = true;
        return;
      }
      pending = true;
      let git: ProjectGit;
      try {
        git = await queryProjectGit(path);
      } catch {
        git = { kind: "unavailable" };
      }
      pending = false;
      if (disposed) return;
      setSnapshot({ path, git });
      if (rerun) {
        rerun = false;
        void query();
      }
    };
    const request = () => void query();
    const poll = () => {
      if (document.visibilityState === "visible" && document.hasFocus())
        request();
    };
    refresh.current = request;
    request();
    window.addEventListener("focus", request);
    const timer = window.setInterval(poll, 15_000);
    return () => {
      disposed = true;
      refresh.current = undefined;
      window.removeEventListener("focus", request);
      window.clearInterval(timer);
    };
  }, [path, active]);

  useEffect(() => {
    if (completedTurns > 0 && completedTurns !== previousTurns.current)
      refresh.current?.();
    previousTurns.current = completedTurns;
  }, [completedTurns]);

  return snapshot?.path === path ? snapshot.git : undefined;
}
