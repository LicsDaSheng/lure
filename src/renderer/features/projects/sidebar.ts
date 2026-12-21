import { useEffect, useState } from 'react';
import type { SessionList } from '../../../shared/chat';
import type { Project } from '../../../shared/projects';

export type Sort = 'default' | 'recent' | 'name';
type Preferences = {
  width: number;
  collapsed: boolean;
  expanded: Record<string, boolean>;
  all: Record<string, boolean>;
  sort: Sort;
};
const storageKey = 'lure.sidebar.v1';
const defaults: Preferences = {
  width: 280,
  collapsed: false,
  expanded: {},
  all: {},
  sort: 'default',
};
export function clampWidth(width: number) {
  return Math.max(220, Math.min(420, Math.round(width)));
}
function readPreferences(): Preferences {
  try {
    const value = JSON.parse(localStorage.getItem(storageKey) ?? 'null');
    if (!value) return defaults;
    const flags = (items: unknown) =>
      Object.fromEntries(
        Object.entries(items ?? {}).filter(([, v]) => typeof v === 'boolean'),
      );
    return {
      width: Number.isFinite(value.width)
        ? clampWidth(value.width)
        : defaults.width,
      collapsed: value.collapsed === true,
      expanded: flags(value.expanded),
      all: flags(value.all),
      sort: ['recent', 'name'].includes(value.sort) ? value.sort : 'default',
    };
  } catch {
    return defaults;
  }
}
export function useSidebar() {
  const [prefs, setPrefs] = useState(readPreferences);
  useEffect(() => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(prefs));
    } catch {
      /* 本地存储不可用时仍可使用当前布局。 */
    }
  }, [prefs]);
  function change(patch: Partial<Preferences>) {
    setPrefs((current) => ({ ...current, ...patch }));
  }
  function toggle(key: 'expanded' | 'all', id: string, value: boolean) {
    setPrefs((current) =>
      current[key][id] === value
        ? current
        : { ...current, [key]: { ...current[key], [id]: value } },
    );
  }
  return { ...prefs, change, toggle };
}
export type Sidebar = ReturnType<typeof useSidebar>;

export function relativeTime(updated: number, now: number) {
  const minutes = Math.floor((now - updated) / 60000);
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return `${minutes}分`;
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  if (updated >= today.getTime()) return `${Math.floor(minutes / 60)}小时`;
  today.setDate(today.getDate() - 1);
  if (updated >= today.getTime()) return '昨天';
  const days = Math.max(2, Math.floor(minutes / 1440));
  if (days < 30) return `${days}天`;
  if (days < 365) return `${Math.floor(days / 30)}个月`;
  return `${Math.floor(days / 365)}年`;
}

export function projectGroups(
  projects: Project[],
  sessions: SessionList,
  running: Set<string>,
  term: string,
  runningOnly: boolean,
  sort: Sort,
) {
  const grouped = new Map<string, SessionList>();
  for (const item of sessions) {
    if (runningOnly && !running.has(item.id)) continue;
    const group = grouped.get(item.projectId);
    if (group) group.push(item);
    else grouped.set(item.projectId, [item]);
  }
  const groups = projects.flatMap((project) => {
    const match =
      project.name.toLowerCase().includes(term) ||
      project.path.toLowerCase().includes(term) ||
      !!project.machine?.name.toLowerCase().includes(term);
    const items = grouped.get(project.id) ?? [];
    const matches = match
      ? items
      : items.filter((item) => item.title.toLowerCase().includes(term));
    if (!matches.length && (runningOnly || !match)) return [];
    return [{ project, sessions: matches, match }];
  });
  if (sort === 'name')
    groups.sort((a, b) =>
      a.project.name.localeCompare(b.project.name, 'zh-CN', { numeric: true }),
    );
  if (sort === 'recent')
    groups.sort(
      (a, b) => (b.sessions[0]?.updated ?? 0) - (a.sessions[0]?.updated ?? 0),
    );
  return groups;
}
