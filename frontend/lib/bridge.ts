import { Channel, invoke } from "@tauri-apps/api/core";
import type { Bridge, RunEvent } from "./sessions";
export interface Project {
  name: string;
  path: string;
}
export const bridge: Bridge = {
  start: (id, path, size, receive) => {
    const events = new Channel<RunEvent>();
    events.onmessage = receive;
    return invoke("start_terminal", { id, path, size, events });
  },
  stop: (id) => invoke("stop_terminal", { id }),
  write: (id, bytes) => invoke("write_terminal", { id, bytes }),
  resize: (id, size) => invoke("resize_terminal", { id, size }),
};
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
export interface GridChar {
  ch: string;
  row: number;
  column: number;
  width: number;
}
export interface DetectedLink {
  target: string;
  kind: string;
  range: { start: number; end: number };
}
export const detectLinks = (chars: GridChar[]) =>
  invoke<DetectedLink[]>("detect_links", { chars });
export const saveClipboardImage = (bytes: Uint8Array, mime: string) =>
  invoke<string>("save_clipboard_image", { bytes: Array.from(bytes), mime });
