import {
  BookOpen,
  Cable,
  FileText,
  Folder,
  SquareTerminal,
} from 'lucide-react';
import {
  lazy,
  type RefObject,
  Suspense,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { EnvironmentResult } from '../../../shared/environment';
import type { Project, WorkspaceChoice } from '../../../shared/projects';
import {
  maxSkills,
  type SkillInfo,
  type SkillListing,
} from '../../../shared/skills';
import {
  fileQuery,
  insertFileReference,
  withoutFileQuery,
} from './file-reference';
import { Panel } from './Panel';

const Terminal = lazy(() => import('./Terminal'));
export type Scope = {
  projectId: string;
  sessionId?: string;
  workspaceId?: string;
};
type Entries = NonNullable<EnvironmentResult['entries']>;
const views = [
  { id: 'terminal', title: '工作区终端', Icon: SquareTerminal },
  { id: 'ports', title: '端口转发', Icon: Cable },
] as const;

function useFileSearch(scope: Scope, query: string) {
  const [result, setResult] = useState<EnvironmentResult>();
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    let retry: number | undefined;
    setResult(undefined);
    setError('');
    const request = { ...scope, action: 'search' as const, query };
    const load = () =>
      void window.lure.environment(request).then(
        (next) => {
          if (!active) return;
          setResult(next);
          if (next.partial && !next.entries?.length && retry === undefined)
            retry = window.setTimeout(load, 400);
        },
        () => {
          if (active) setError('无法搜索文件，请检查执行环境与权限。');
        },
      );
    const timer = window.setTimeout(load, 120);
    return () => {
      active = false;
      clearTimeout(timer);
      clearTimeout(retry);
    };
  }, [scope, query]);
  return {
    entries: result?.entries ?? [],
    loading: !result && !error,
    message: error || (result ? '没有匹配的文件' : '加载中…'),
  };
}

function PortForwarding({ scope }: { scope: Scope }) {
  const [port, setPort] = useState('');
  const [forwards, setForwards] = useState<EnvironmentResult['forwards']>();
  const [message, setMessage] = useState('');
  const call = window.lure.environment;
  useEffect(() => {
    let active = true;
    void call({ ...scope, action: 'forwards' }).then(
      (r) => {
        if (active) setForwards(r.forwards);
      },
      () => {
        if (active) setMessage('端口读取失败');
      },
    );
    return () => {
      active = false;
    };
  }, [scope, call]);
  async function forward(handle?: string) {
    try {
      const result = await call(
        handle
          ? { ...scope, action: 'stopForward', handle }
          : { ...scope, action: 'forward', port: Number(port) },
      );
      setForwards(result.forwards);
      setPort('');
      setMessage('');
    } catch {
      setMessage('无法操作转发端口');
    }
  }
  return (
    <fieldset>
      <form
        className="env-port"
        onSubmit={(e) => {
          e.preventDefault();
          void forward();
        }}
      >
        <label>
          远程回环端口
          <input
            type="number"
            min={1}
            max={65535}
            required
            value={port}
            onChange={(e) => setPort(e.target.value)}
            placeholder="3000"
          />
        </label>
        <button type="submit" className="env-primary">
          转发到本机
        </button>
      </form>
      <p>仅监听本机 127.0.0.1，访问时建立 SSH 隧道，退出 Lure 时停止。</p>
      {forwards?.map((f) => (
        <div className="env-actions" key={f.handle}>
          <code>
            127.0.0.1:{f.local} → 远程 :{f.port}
          </code>
          <button type="button" onClick={() => void forward(f.handle)}>
            停止转发
          </button>
        </div>
      ))}
      {message && <p role="status">{message}</p>}
    </fieldset>
  );
}

// 一次打开只读一次目录。每次输入只在本地筛选 Skill，文件仍按查询防抖搜索。
function useSkillListing(scope: Scope, enabled: boolean) {
  const [result, setResult] = useState<{
    scope: Scope;
    listing: SkillListing;
  }>();
  useEffect(() => {
    if (!enabled) {
      setResult(undefined);
      return;
    }
    let active = true;
    async function load() {
      const unavailable = {
        status: 'failed',
        reason: '无法读取 Skill 列表',
      } as const;
      try {
        const { skillListing } = await window.lure.environment({
          ...scope,
          action: 'skills',
        });
        if (active) setResult({ scope, listing: skillListing ?? unavailable });
      } catch {
        if (active) setResult({ scope, listing: unavailable });
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [scope, enabled]);
  return result?.scope === scope ? result.listing : undefined;
}

type Candidate = SkillInfo | (Entries[number] & { id: string });
function skillMatches(
  listing: SkillListing | undefined,
  selected: SkillInfo[],
  query: string,
) {
  if (selected.length >= maxSkills)
    return { items: [], message: `每条消息最多选择 ${maxSkills} 个 Skill` };
  if (!listing) return { items: [], message: '正在读取 Skill…' };
  if (listing.status === 'failed')
    return { items: [], message: `Skill 加载失败：${listing.reason}` };
  const term = query.toLowerCase();
  const names: SkillInfo[] = [];
  const descriptions: SkillInfo[] = [];
  for (const item of listing.skills) {
    if (selected.some((s) => s.id === item.id || s.name === item.name))
      continue;
    if (item.name.toLowerCase().includes(term)) names.push(item);
    else if (item.description.toLowerCase().includes(term))
      descriptions.push(item);
  }
  const items = names.concat(descriptions);
  return { items, message: items.length ? '' : '没有匹配的可选 Skill' };
}

function Suggestions({
  scope,
  query,
  input,
  insert,
  listing,
  skills,
}: {
  scope: Scope;
  query: string;
  input: RefObject<HTMLTextAreaElement | null>;
  insert: (item: Candidate) => void;
  listing?: SkillListing;
  skills?: SkillInfo[];
}) {
  const { entries, message, loading } = useFileSearch(scope, query);
  const [hidden, hide] = useState(false);
  const [highlight, setHighlight] = useState<string>();
  const selected = useRef<HTMLButtonElement>(null);
  const groups: { label: string; items: Candidate[] }[] = [];
  const available = skills && skillMatches(listing, skills, query);
  if (available) {
    for (const source of ['project', 'user'] as const) {
      const items = available.items.filter((item) => item.source === source);
      if (items.length)
        groups.push({
          label: source === 'project' ? '项目 Skill' : '用户 Skill',
          items,
        });
    }
  }
  if (entries.length)
    groups.push({
      label: '文件',
      items: entries
        .slice(0, 8)
        .map((entry) => ({ ...entry, id: `file:${entry.path}` })),
    });
  const matches = groups.flatMap((group) => group.items);
  // 两类结果异步到达。按身份而不是下标保持用户当前高亮的项。
  const index = matches.findIndex((item) => item.id === highlight);
  const current = matches[index] ?? matches[0];
  useLayoutEffect(() => {
    if (index < 0) setHighlight(current?.id);
    else selected.current?.scrollIntoView?.({ block: 'nearest' });
  }, [index, current?.id]);
  // 在候选列表显示前接管输入框的按键，不能让同一次回车冒泡为发送消息。
  useLayoutEffect(() => {
    if (hidden) return;
    const key = (e: KeyboardEvent) => {
      if (e.target !== input.current || e.isComposing || e.keyCode === 229)
        return;
      if (e.key === 'Escape') {
        hide(true);
        e.preventDefault();
        return;
      }
      if (
        e.key === 'Enter' &&
        !e.shiftKey &&
        (skills || (loading && !e.altKey))
      )
        e.preventDefault();
      if (!current) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const next = index + (e.key === 'ArrowDown' ? 1 : -1);
        setHighlight(matches[(next + matches.length) % matches.length]?.id);
      } else if (
        (e.key === 'Enter' || e.key === 'Tab') &&
        !e.shiftKey &&
        !e.altKey
      ) {
        e.preventDefault();
        if (!e.repeat) insert(current);
      }
    };
    document.addEventListener('keydown', key, true);
    return () => document.removeEventListener('keydown', key, true);
  }, [input, matches, hidden, index, insert, loading, current, skills]);
  if (hidden) return null;
  return (
    <div
      role="listbox"
      aria-label={skills ? '文件和 Skill 候选' : '文件引用候选'}
      className="env-suggestions"
    >
      {available?.message && <p>{available.message}</p>}
      {groups.map(({ label, items }) => (
        <fieldset key={label} aria-label={label}>
          {skills && <p>{label}</p>}
          {items.map((item) => (
            <button
              ref={item === current ? selected : undefined}
              key={item.id}
              type="button"
              role="option"
              aria-selected={item === current}
              onMouseEnter={() => setHighlight(item.id)}
              onClick={() => insert(item)}
              title={'name' in item ? item.description : item.path}
            >
              {'name' in item ? (
                <>
                  <BookOpen size={14} />
                  <span>
                    {item.name}
                    {item.manual && ' · 仅手动'}
                    <small>{item.description}</small>
                  </span>
                </>
              ) : (
                <>
                  {item.directory ? (
                    <Folder size={14} />
                  ) : (
                    <FileText size={14} />
                  )}
                  {item.path}
                </>
              )}
            </button>
          ))}
        </fieldset>
      ))}
      {!entries.length && <p>{message}</p>}
      {skills && !matches.length && <p>按 Esc 关闭候选后可发送原文</p>}
    </div>
  );
}

export function WorkspaceTools({
  project,
  sessionId,
  workspace,
  input,
  draft,
  change,
  skills,
  selectSkill,
}: {
  project: Project;
  sessionId: string | null | undefined;
  workspace?: WorkspaceChoice;
  input: RefObject<HTMLTextAreaElement | null>;
  draft: string;
  change: (text: string) => void;
  skills?: SkillInfo[];
  selectSkill?: (skill: SkillInfo, text: string) => void;
}) {
  const [viewId, setViewId] = useState<(typeof views)[number]['id']>();
  const tools = views.filter(({ id }) => id !== 'ports' || project.machine);
  const view = tools.find(({ id }) => id === viewId);
  const workspaceId =
    !sessionId && workspace?.kind === 'existing' ? workspace.id : undefined;
  const scope = useMemo(
    () => ({
      projectId: project.id,
      sessionId: sessionId ?? undefined,
      workspaceId,
    }),
    [project.id, sessionId, workspaceId],
  );
  const query = fileQuery(draft);
  const pending = !sessionId && workspace?.kind === 'new';
  const show =
    !pending && sessionId !== undefined && !view && query !== undefined;
  const listing = useSkillListing(
    scope,
    show && !!selectSkill && (skills?.length ?? 0) < maxSkills,
  );
  function insert(item: Candidate) {
    if ('name' in item) selectSkill?.(item, withoutFileQuery(draft));
    else change(insertFileReference(draft, item.path));
    input.current?.focus();
  }
  return (
    <>
      {tools.map((tool) => (
        <button
          key={tool.id}
          type="button"
          className="env-toggle"
          disabled={sessionId === undefined || pending}
          title={pending ? '发送第一条消息后可用' : tool.title}
          aria-label={tool.title}
          onClick={() => setViewId(tool.id)}
        >
          <tool.Icon size={15} />
        </button>
      ))}
      {view && (
        <Panel
          title={`${view.title} · ${project.machine?.name ?? '本机'} / ${project.name}`}
          close={() => setViewId(undefined)}
          wide={view.id === 'terminal'}
        >
          {view.id === 'terminal' ? (
            <Suspense fallback={<p>加载终端…</p>}>
              <Terminal scope={scope} />
            </Suspense>
          ) : (
            <PortForwarding scope={scope} />
          )}
        </Panel>
      )}
      {show && (
        <Suggestions
          key={JSON.stringify([scope, query])}
          scope={scope}
          query={query}
          input={input}
          insert={insert}
          skills={selectSkill ? (skills ?? []) : undefined}
          listing={listing}
        />
      )}
    </>
  );
}
