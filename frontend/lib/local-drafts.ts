import { invoke } from "@tauri-apps/api/core";

export type DraftStatus = "editing" | "pending" | "saved";
export type DraftImage = { id: string; name: string; size: number };
export type DraftSummary = { id: string; title: string; status: DraftStatus };
export type LocalDraft = {
  id: string;
  version: number;
  text: string;
  images: DraftImage[];
  status: DraftStatus;
};
export const listDrafts = (path: string) =>
  invoke<DraftSummary[]>("list_drafts", { path });
export const loadDraft = (path: string, id: string) =>
  invoke<LocalDraft>("load_draft", { path, id });
export const saveDraft = (
  path: string,
  id: string,
  version: number,
  text: string,
) => invoke<LocalDraft>("save_draft", { path, id, version, text });
export const sendDraft = (path: string, id: string, version: number) =>
  invoke<void>("send_draft", { path, id, version });
export const inspectDraft = (path: string, id: string) =>
  invoke<string | null>("inspect_draft", { path, id });
export const discardDraft = (path: string, id: string, version: number) =>
  invoke<void>("discard_draft", { path, id, version });
export const attachDraft = (
  path: string,
  id: string,
  version: number,
  image: DraftImage,
) => invoke<LocalDraft>("attach_draft_image", { path, id, version, image });
export const removeDraftImage = (
  path: string,
  id: string,
  version: number,
  image: string,
) => invoke<LocalDraft>("remove_draft_image", { path, id, version, image });
