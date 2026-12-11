import { useSyncExternalStore } from "react";
import { discardDraft, loadDraft } from "./local-drafts";

// 切换视图不会中断保存；只有尚未落盘的最新输入留在内存中。
export const unsaved = new Map<string, string>();
export const writes = new Map<string, Promise<void>>();
let operations: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();
const subscribe = (notify: () => void) => {
  listeners.add(notify);
  return () => listeners.delete(notify);
};
const snapshot = () => operations;
export const useDraftOperations = () =>
  useSyncExternalStore(subscribe, snapshot);
export const draftOperationInProgress = (id: string) => operations.has(id);

function publish(next: ReadonlySet<string>) {
  operations = next;
  for (const notify of listeners) notify();
}

export async function runDraftOperation(id: string, task: () => Promise<void>) {
  if (draftOperationInProgress(id)) return;
  publish(new Set([...operations, id]));
  try {
    await task();
  } finally {
    const next = new Set(operations);
    next.delete(id);
    publish(next);
  }
}

export async function discardEditingDraft(path: string, id: string) {
  // 放弃草稿允许丢弃保存失败的输入，但不能与仍在进行的写入竞争。
  await writes.get(id)?.catch(() => {});
  const draft = await loadDraft(path, id);
  if (draft.status !== "editing") throw new Error("此草稿当前不能放弃。");
  await discardDraft(path, id, draft.version);
  unsaved.delete(id);
}
