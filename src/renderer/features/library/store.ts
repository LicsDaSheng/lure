import { createStore } from 'zustand/vanilla';
import { type Material, material, type Source } from '../../../shared/library';

export type Draft = {
  kind: Material['kind'];
  tags?: string;
  pinned?: boolean;
  title: string;
  body: string;
  applicability?: string;
  abstract?: string;
  merge?: Material;
  source?: Source;
  base?: Material;
  operation: string;
};
type Entry = { draft: Draft; pending?: boolean; error?: string };
type Notebook = {
  drafts: Entry[];
  active?: string;
  view?: Material;
  warning?: string;
  notice?: string;
  revision: number;
};
export function createNotebook(projectId: string, kind: Material['kind']) {
  const prefix = `lure.draft.v1:${projectId}:${kind}:`;
  const drafts: Entry[] = [];
  let warning: string | undefined;
  try {
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith(prefix)) continue;
      try {
        const value = JSON.parse(localStorage.getItem(key) ?? 'null');
        if (
          value.kind !== kind ||
          typeof value.title !== 'string' ||
          typeof value.body !== 'string' ||
          typeof value.operation !== 'string' ||
          key !== prefix + value.operation ||
          (value.base && !material.safeParse(value.base).success)
        )
          throw Error();
        drafts.push({ draft: value });
      } catch {
        warning = '有本地草稿无法读取。';
      }
    }
  } catch {
    warning = '本地草稿存储不可用。';
  }
  const store = createStore<Notebook>(() => ({
    drafts,
    warning,
    active: drafts[0]?.draft.operation,
    revision: 0,
  }));
  const { setState: set } = store;
  function persist(draft: Draft, remove = false) {
    try {
      if (remove) localStorage.removeItem(prefix + draft.operation);
      else
        localStorage.setItem(prefix + draft.operation, JSON.stringify(draft));
      return true;
    } catch {
      set({
        warning: remove
          ? '无法清除本地草稿，请核对。'
          : '草稿仅在内存中，请及时保存。',
      });
    }
  }
  function select(active?: string, view?: Material) {
    set({ active, view, notice: undefined });
  }
  function update(draft: Draft, previous?: Draft) {
    if (previous && previous.operation !== draft.operation) {
      if (persist(draft)) persist(previous, true);
    } else persist(draft);
    set((s) => ({
      drafts: [
        { draft },
        ...s.drafts.filter(
          (e) => e.draft.operation !== (previous ?? draft).operation,
        ),
      ],
      active: draft.operation,
      view: draft.base
        ? s.view?.id === draft.base.id
          ? s.view
          : draft.base
        : undefined,
      notice: undefined,
    }));
  }
  function finish(draft: Draft, saved?: Material) {
    persist(draft, true);
    set((s) => ({
      drafts: s.drafts.filter((e) => e.draft.operation !== draft.operation),
      revision: s.revision + 1,
      ...(s.active === draft.operation && {
        active: undefined,
        view: saved ?? s.view,
        notice: saved ? `已保存 · v${saved.version}` : undefined,
      }),
    }));
  }
  function status(draft: Draft, pending: boolean, error?: string) {
    set((s) => ({
      drafts: s.drafts.map((e) =>
        e.draft.operation === draft.operation ? { draft, pending, error } : e,
      ),
      revision: s.revision + Number(!pending),
    }));
  }
  function refresh() {
    set((s) => ({ revision: s.revision + 1 }));
  }
  return { store, select, update, finish, status, refresh };
}
const notebooks = new Map<string, ReturnType<typeof createNotebook>>();
export function notebook(projectId: string, kind: Material['kind']) {
  const key = [projectId, kind].join(':');
  let book = notebooks.get(key);
  if (!book) {
    book = createNotebook(projectId, kind);
    notebooks.set(key, book);
  }
  return book;
}
