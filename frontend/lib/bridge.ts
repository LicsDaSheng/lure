import { invoke } from "@tauri-apps/api/core";
import type { ProjectGit } from "./project-git";

export interface Project {
  name: string;
  path: string;
}
let initialization: Promise<void> | undefined;
export const listProjects = () => {
  initialization ??= invoke<void>("initialize_desktop").catch((error) => {
    initialization = undefined;
    throw error;
  });
  return initialization.then(() => invoke<Project[]>("list_projects"));
};
export const setProxyEnabled = (enabled: boolean) =>
  invoke<void>("set_proxy_enabled", { enabled });

export const addProject = (path: string, name: string) =>
  invoke<Project[]>("add_project", { path, name });
export const openLink = (target: string, path: string, kind = "uri") =>
  invoke<void>("open_link", { target, path, kind });
export const readImagePreview = (project: string, file: string) =>
  invoke<string>("read_image_preview", { project, file });

export const queryProjectGit = (path: string) =>
  invoke<Exclude<ProjectGit, { kind: "unavailable" }>>("query_project_git", {
    path,
  });
