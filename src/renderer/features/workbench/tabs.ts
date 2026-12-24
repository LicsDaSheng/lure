import { createStore } from 'zustand/vanilla';

export type ChatTab = { kind: 'chat'; id: string; sessionId: string | null };
export type FileTab = {
  kind: 'file';
  id: string;
  workspaceId: string;
  path: string;
  preview: boolean;
};
export type Tab = ChatTab | FileTab;
export type Group = { items: Tab[]; active?: string; recent: string[] };
const empty: Group = { items: [], recent: [] };
export const chatKey = (id: string | null) => `chat:${id ?? 'blank'}`;

// 标签只保留业务标识。运行任务和草稿仍由对话服务管理。
export type Position = {
  top?: number;
  left?: number;
  raw?: boolean;
  expanded: Map<string, boolean>;
  agents?: Map<number, Position>;
};
export function createTabs() {
  const positions = new Map<string, Position>();
  function position(project: string, id: string) {
    const key = `${project}/${id}`;
    let value = positions.get(key);
    if (!value) {
      value = { expanded: new Map() };
      positions.set(key, value);
    }
    return value;
  }
  const store = createStore<Record<string, Group>>(() => ({}));
  const get = (project: string) => store.getState()[project] ?? empty;
  const set = (project: string, group: Group) =>
    store.setState({ [project]: group });
  function open(project: string, tab: Tab, replace?: string) {
    const group = get(project);
    const existing = group.items.find((x) => x.id === tab.id);
    const prior = existing ? undefined : replace;
    if (prior) positions.delete(`${project}/${prior}`);
    const items = existing
      ? group.items
      : prior && group.items.some((x) => x.id === prior)
        ? group.items.map((x) => (x.id === prior ? tab : x))
        : [...group.items, tab];
    const recent = [
      ...group.recent.filter((x) => x !== tab.id && x !== prior),
      tab.id,
    ];
    set(project, { items, active: tab.id, recent });
  }
  function keep(project: string, id: string) {
    const group = get(project);
    set(project, {
      ...group,
      items: group.items.map((x) =>
        x.id === id && x.kind === 'file' ? { ...x, preview: false } : x,
      ),
    });
  }
  function file(
    project: string,
    workspaceId: string,
    path: string,
    permanent = false,
  ) {
    const id = `file:${workspaceId}:${path}`;
    const preview = get(project).items.find(
      (x) => x.kind === 'file' && x.workspaceId === workspaceId && x.preview,
    );
    open(
      project,
      { kind: 'file', id, path, workspaceId, preview: !permanent },
      permanent ? undefined : preview?.id,
    );
    if (permanent) keep(project, id);
  }
  function chat(project: string, sessionId: string | null, replace?: string) {
    open(project, { kind: 'chat', id: chatKey(sessionId), sessionId }, replace);
  }
  function close(project: string, id: string) {
    // 关闭对话只移除入口，重开时仍能回到原来的阅读位置。
    if (id.startsWith('file:')) positions.delete(`${project}/${id}`);
    const group = get(project);
    const recent = group.recent.filter((x) => x !== id);
    set(project, {
      items: group.items.filter((x) => x.id !== id),
      active: recent.at(-1),
      recent,
    });
  }
  function move(project: string, from: string, to: string) {
    const group = get(project);
    const items = [...group.items];
    const index = items.findIndex((x) => x.id === from);
    const target = items.findIndex((x) => x.id === to);
    if (index === -1 || target === -1 || index === target) return;
    const [tab] = items.splice(index, 1);
    if (tab) items.splice(target, 0, tab);
    set(project, { ...group, items });
  }
  function drop(project: string) {
    for (const key of positions.keys())
      if (key.startsWith(`${project}/`)) positions.delete(key);
    const next = { ...store.getState() };
    delete next[project];
    store.setState(next, true);
  }
  return { store, get, chat, file, open, move, keep, close, drop, position };
}
export type Tabs = ReturnType<typeof createTabs>;
