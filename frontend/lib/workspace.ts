import type { Project } from "./bridge";

export type SavedView = {
  kind: "session";
  project: Project;
  reference: string;
  title?: string;
};
export type DraftView = { kind: "draft"; project: Project; id: string };
export type WorkspaceView =
  | { kind: "start" }
  | { kind: "project"; project: Project }
  | SavedView
  | DraftView;

type Destination = Exclude<WorkspaceView, { kind: "start" }>;
export type Workspace = { view: WorkspaceView; expanded: string | null };
type WorkspaceAction =
  | { type: "browse"; project: Project }
  | { type: "open"; view: Destination }
  | { type: "close"; session: SavedView }
  | { type: "discard"; draft: DraftView }
  | { type: "confirm"; draft: DraftView; session: SavedView };

function sameDraft(view: WorkspaceView, draft: DraftView) {
  return (
    view.kind === "draft" &&
    view.project.path === draft.project.path &&
    view.id === draft.id
  );
}

export function navigate(state: Workspace, action: WorkspaceAction): Workspace {
  const { view } = state;
  switch (action.type) {
    case "browse": {
      const { project } = action;
      if (state.expanded === project.path) return { view, expanded: null };
      return {
        view:
          view.kind === "start" || view.kind === "project"
            ? { kind: "project", project }
            : view,
        expanded: project.path,
      };
    }
    case "open":
      return { view: action.view, expanded: action.view.project.path };
    case "close":
      return view.kind === "session" &&
        view.project.path === action.session.project.path &&
        view.reference === action.session.reference
        ? { ...state, view: { kind: "project", project: view.project } }
        : state;
    case "discard":
      return sameDraft(view, action.draft)
        ? { ...state, view: { kind: "project", project: action.draft.project } }
        : state;
    case "confirm":
      return sameDraft(view, action.draft)
        ? { ...state, view: action.session }
        : state;
  }
}

export function sessionTitle(title?: string, summary?: string) {
  return (title?.trim() || summary?.trim() || "未命名对话").slice(0, 160);
}
