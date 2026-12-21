import {
  Cable,
  ChevronLeft,
  FileText,
  Folder,
  FolderOpen,
  SquareTerminal,
} from 'lucide-react';
import {
  lazy,
  type RefObject,
  Suspense,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
} from 'react';
import type { EnvironmentResult } from '../../../shared/environment';
import type { Project, WorkspaceChoice } from '../../../shared/projects';
import { Panel } from './Panel';

const Terminal = lazy(() => import('./Terminal'));
export type Scope = {
  projectId: string;
  sessionId?: string;
  workspaceId?: string;
};
type Entries = NonNullable<EnvironmentResult['entries']>;
type View = 'files' | 'terminal' | 'services';
const views = {
  files: '工作区文件',
  terminal: '工作区终端',
  services: 'MCP 与端口转发',
};

function useFiles(scope: Scope, path: string, query: string | undefined) {
  const [result, setResult] = useState<EnvironmentResult>();
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    let retry: number | undefined;
    setResult(undefined);
    setError('');
    const request =
      query !== undefined
        ? { ...scope, action: 'search' as const, query }
        : { ...scope, action: 'browse' as const, path: path || undefined };
    const load = () =>
      void window.lure.environment(request).then(
        (next) => {
          if (!active) return;
          setResult(next);
          if (
            query !== undefined &&
            next.partial &&
            !next.entries?.length &&
            retry === undefined
          )
            retry = window.setTimeout(load, 400);
        },
        () => {
          if (active) setError('无法读取目录，请检查执行环境与权限。');
        },
      );
    const timer = window.setTimeout(load, query === undefined ? 0 : 120);
    return () => {
      active = false;
      clearTimeout(timer);
      clearTimeout(retry);
    };
  }, [scope, path, query]);
  return {
    entries: result?.entries ?? [],
    loading: !result && !error,
    message:
      error ||
      (!result
        ? '加载中…'
        : !result.entries?.length
          ? '没有匹配的文件'
          : result.partial
            ? '仅显示部分结果'
            : ''),
  };
}
function Files({
  scope,
  insert,
}: {
  scope: Scope;
  insert: (path: string) => void;
}) {
  const [path, setPath] = useState('');
  const [query, setQuery] = useState('');
  const [file, setFile] = useState('');
  const [content, setContent] = useState<EnvironmentResult>();
  const [error, setError] = useState('');
  const { entries, message } = useFiles(scope, path, query || undefined);
  useEffect(() => {
    let alive = true;
    setContent(undefined);
    setError('');
    if (file)
      void window.lure
        .environment({ action: 'preview', ...scope, path: file })
        .then(
          (result) => {
            if (alive) setContent(result);
          },
          () => {
            if (alive) setError('文件不可读、为二进制或包含符号链接。');
          },
        );
    return () => {
      alive = false;
    };
  }, [file, scope]);
  function browse(value: string) {
    setQuery('');
    setPath(value);
    setFile('');
  }
  return (
    <div className="env-files">
      <aside>
        <input
          type="search"
          placeholder="查找项目文件…"
          aria-label="查找项目文件"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        {path && !query && (
          <button
            type="button"
            title="上一级"
            onClick={() => browse(path.split('/').slice(0, -1).join('/'))}
          >
            <ChevronLeft size={15} />
            {path}
          </button>
        )}
        <div className="env-list">
          {entries.map((entry) => (
            <button
              type="button"
              key={entry.path}
              aria-pressed={entry.path === file}
              title={entry.path}
              onClick={() =>
                entry.directory ? browse(entry.path) : setFile(entry.path)
              }
            >
              {entry.directory ? <Folder size={15} /> : <FileText size={15} />}
              {query ? entry.path : entry.path.split('/').at(-1)}
            </button>
          ))}
          {message && <p>{message}</p>}
        </div>
      </aside>
      <section>
        {file ? (
          <>
            <div className="env-actions">
              <strong>{file}</strong>
              <button
                type="button"
                className="env-primary"
                disabled={!content}
                onClick={() => insert(file)}
              >
                引用路径
              </button>
            </div>
            {error ? (
              <p role="alert">{error}</p>
            ) : content ? (
              <>
                <pre>{content.text}</pre>
                {content.partial && <p>仅预览前 64 KiB。</p>}
              </>
            ) : (
              <p>正在读取…</p>
            )}
          </>
        ) : (
          <p>选择一个文件预览，或在消息里输入 @ 搜索文件。</p>
        )}
      </section>
    </div>
  );
}

function Services({ scope, remote }: { scope: Scope; remote: boolean }) {
  const [argv, setArgv] = useState('');
  const [port, setPort] = useState('');
  const [forwards, setForwards] = useState<EnvironmentResult['forwards']>();
  const [message, setMessage] = useState('');
  const call = window.lure.environment;
  const projectId = scope.projectId;
  useEffect(() => {
    let active = true;
    void call({ action: 'program', projectId }).then(
      (r) => {
        if (active && r.argv) setArgv(JSON.stringify(r.argv));
      },
      () => {
        if (active) setMessage('配置读取失败');
      },
    );
    if (remote)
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
  }, [scope, projectId, call, remote]);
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
        onSubmit={async (e) => {
          e.preventDefault();
          try {
            const value: string[] | null = argv.trim()
              ? JSON.parse(argv)
              : null;
            const saved = await call({ action: 'mcp', projectId, argv: value });
            setArgv(saved.argv ? JSON.stringify(saved.argv) : '');
            setMessage(
              saved.cancelled
                ? '已取消，配置未更改。'
                : saved.argv
                  ? '已保存，下一次运行生效。'
                  : value
                    ? '未启用服务。'
                    : 'MCP 已停用。',
            );
          } catch {
            setMessage('保存失败。请填写命令及参数的 JSON 字符串数组。');
          }
        }}
      >
        <label>
          项目 MCP 服务 · 标准输入输出
          <textarea
            rows={3}
            placeholder={'["node", "server.js"]'}
            value={argv}
            onChange={(e) => setArgv(e.target.value)}
          />
        </label>
        <p>
          在项目所在机器启动，留空保存以停用。参数保存在本机，请勿填写密码或令牌。
        </p>
        <button type="submit" className="env-primary">
          保存 MCP 配置
        </button>
      </form>
      {remote && (
        <>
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
            <button type="submit">转发到本机</button>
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
        </>
      )}
      {message && <p role="status">{message}</p>}
    </fieldset>
  );
}

function Suggestions({
  scope,
  query,
  input,
  insert,
  hide,
}: {
  scope: Scope;
  query: string;
  input: RefObject<HTMLTextAreaElement | null>;
  insert: (path: string) => void;
  hide: () => void;
}) {
  const { entries, message, loading } = useFiles(scope, '', query);
  const [index, setIndex] = useState(0);
  const matches: Entries = entries.slice(0, 8);
  // 在候选列表显示前接管输入框的按键，不能让同一次回车冒泡为发送消息。
  useLayoutEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.target !== input.current || e.isComposing || e.keyCode === 229)
        return;
      if (e.key === 'Escape') {
        hide();
        e.preventDefault();
        return;
      }
      if (!matches.length) {
        if (loading && e.key === 'Enter' && !e.shiftKey && !e.altKey)
          e.preventDefault();
        return;
      }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        setIndex(
          (i) =>
            (i + (e.key === 'ArrowDown' ? 1 : -1) + matches.length) %
            matches.length,
        );
      } else if (
        (e.key === 'Enter' || e.key === 'Tab') &&
        !e.shiftKey &&
        !e.altKey
      ) {
        e.preventDefault();
        const match = matches[index] ?? matches[0];
        if (match) insert(match.path);
      }
    };
    document.addEventListener('keydown', key, true);
    return () => document.removeEventListener('keydown', key, true);
  }, [input, matches, hide, index, insert, loading]);
  return (
    <div role="listbox" aria-label="文件引用候选" className="env-suggestions">
      {matches.map((entry, i) => (
        <button
          key={entry.path}
          type="button"
          role="option"
          aria-selected={i === index}
          onMouseEnter={() => setIndex(i)}
          onClick={() => insert(entry.path)}
        >
          {entry.directory ? <Folder size={14} /> : <FileText size={14} />}
          {entry.path}
        </button>
      ))}
      {!matches.length && <p>{message}</p>}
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
}: {
  project: Project;
  sessionId: string | null | undefined;
  workspace?: WorkspaceChoice;
  input: RefObject<HTMLTextAreaElement | null>;
  draft: string;
  change: (text: string) => void;
}) {
  const [view, setView] = useState<View>();
  const [hidden, hide] = useState<string>();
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
  const query = draft.match(/(?:^|\s)@([^\s@"]{0,256})$/)?.[1];
  const pending = !sessionId && workspace?.kind === 'new';
  function insert(path: string) {
    const prefix =
      query === undefined
        ? draft + (!draft || /\s$/.test(draft) ? '' : ' ')
        : draft.slice(0, -1 - query.length);
    change(`${prefix}@${JSON.stringify(path)} `);
    setView(undefined);
    requestAnimationFrame(() => input.current?.focus());
  }
  return (
    <>
      {(['files', 'terminal', 'services'] as const).map((key) => {
        const Icon =
          key === 'files'
            ? FolderOpen
            : key === 'terminal'
              ? SquareTerminal
              : Cable;
        return (
          <button
            key={key}
            type="button"
            className="env-toggle"
            disabled={sessionId === undefined || pending}
            title={pending ? '发送第一条消息后可用' : views[key]}
            aria-label={views[key]}
            onClick={() => setView(key)}
          >
            <Icon size={15} />
          </button>
        );
      })}
      {view && (
        <Panel
          title={`${views[view]} · ${project.machine?.name ?? '本机'} / ${project.name}`}
          close={() => setView(undefined)}
          wide={view !== 'services'}
        >
          {view === 'files' ? (
            <Files scope={scope} insert={insert} />
          ) : view === 'terminal' ? (
            <Suspense fallback={<p>加载终端…</p>}>
              <Terminal scope={scope} />
            </Suspense>
          ) : (
            <Services scope={scope} remote={!!project.machine} />
          )}
        </Panel>
      )}
      {query !== undefined &&
        hidden !== draft &&
        !pending &&
        sessionId !== undefined &&
        !view && (
          <Suggestions
            key={query}
            scope={scope}
            query={query}
            input={input}
            insert={insert}
            hide={() => hide(draft)}
          />
        )}
    </>
  );
}
