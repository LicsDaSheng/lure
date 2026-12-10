export type ProjectGit =
  | { kind: "noRepo" }
  | { kind: "unavailable" }
  | {
      kind: "worktree";
      head:
        | { kind: "branch"; name: string; unborn: boolean }
        | { kind: "detached"; commit: string };
      upstream:
        | { kind: "none" }
        | { kind: "unknown"; name: string }
        | { kind: "tracked"; name: string; ahead: number; behind: number };
      changes: {
        total: number;
        staged: number;
        unstaged: number;
        untracked: number;
        conflicts: number;
      };
    };
