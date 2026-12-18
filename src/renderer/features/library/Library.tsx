import {
  type ReactNode,
  type Ref,
  useCallback,
  useContext,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { useStore } from 'zustand';
import { Markdown } from '../../../../plugins/markdown/web';
import {
  type LibraryAction,
  type LibraryPage,
  type Material,
  pageSize,
  type Source,
} from '../../../shared/library';
import type { ModelSnapshot } from '../../../shared/models';
import type { ChatStore } from '../conversation/store';
import { type Draft, Editor } from './Editor';
import { Revisions, SourceLink } from './Organization';
import { Cite, LibraryContext } from './References';
import './library.css';

const drafts = new Map<string, Draft>();
export function SaveAnswer({ body, id }: { body: string; id: string }) {
  const library = useContext(LibraryContext);
  if (!library?.save) return null;
  return (
    <div className="model-actions">
      <button
        className="library-link"
        title="选中回答中的一段可只保存选区"
        type="button"
        onMouseDown={(e) => e.preventDefault()}
        onClick={(e) => {
          const selection = window.getSelection();
          const answer = e.currentTarget
            .closest('.chat-answer')
            ?.querySelector('.chat-markdown');
          const selected =
            selection &&
            answer?.contains(selection.anchorNode) &&
            answer.contains(selection.focusNode)
              ? selection.toString()
              : '';
          library.save?.(selected.trim() ? selected : body, id);
        }}
      >
        保存为笔记
      </button>
      <button
        className="library-link"
        type="button"
        onClick={() => library.save?.(body, id, true)}
      >
        提炼为全局知识
      </button>
    </div>
  );
}
function failure(error: unknown) {
  const message = error instanceof Error ? error.message : '';
  if (message === 'missing') return '资料或来源不可用，请刷新核对。';
  if (message === 'conflict')
    return '版本冲突，未覆盖最新内容。可保留草稿并另存。';
  return '操作未确认，请刷新核对后再试。';
}
export type LibraryNavigation = { openKnowledge: () => void };
export function LibraryWorkspace({
  ref,
  visible,
  show,
  projectId,
  sessionId,
  title,
  children,
  chat,
  models,
}: {
  ref?: Ref<LibraryNavigation>;
  visible: boolean;
  show: (visible: boolean) => void;
  models?: ModelSnapshot;
  projectId: string;
  sessionId?: string | null;
  title: string;
  children: ReactNode;
  chat: ChatStore;
}) {
  const [kind, choose] = useState<Material['kind']>('note');
  const [draft, setDraft] = useState(() => drafts.get(`${projectId}:note`));
  const global = kind === 'knowledge';
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [view, setView] = useState<Material>();
  const [removed, trash] = useState(false);
  const [notice, notify] = useState('');
  const [query, search] = useState({ text: '' });
  const [page, setPage] = useState(0);
  const [result, setResult] = useState<LibraryPage>();
  const navigate = useCallback(
    (next: Material['kind'], item?: Material) => {
      choose(next);
      setDraft(drafts.get(`${projectId}:${next}`));
      trash(false);
      setView(item);
      setPage(0);
      setResult(undefined);
      search({ text: '' });
      setError('');
      notify('');
    },
    [projectId],
  );
  const [traceSession, selectTrace] = useState<string>();
  const loaded = useStore(
    chat.store,
    (state) => !!state.threads[projectId]?.snapshot,
  );
  const canTrace = !!sessionId && loaded;
  const tracing = canTrace && traceSession === sessionId && !visible;
  if (traceSession && !tracing) selectTrace(undefined);
  const previous = useRef<HTMLElement | null>(null);
  const chatTab = useRef<HTMLButtonElement>(null);
  const notesTab = useRef<HTMLButtonElement>(null);
  const open = useCallback(() => {
    if (visible) return;
    const active = document.activeElement;
    previous.current =
      active instanceof HTMLElement && active.closest('#chat-panel')
        ? active
        : chatTab.current;
    notesTab.current?.focus();
    show(true);
  }, [visible, show]);
  const openNotes = useCallback(() => {
    if (global && !busy) navigate('note');
    open();
  }, [open, navigate, global, busy]);
  const close = useCallback(() => show(false), [show]);
  const back = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (visible && global) back.current?.focus();
  }, [visible, global]);
  useLayoutEffect(() => {
    if (visible || !previous.current) return;
    // 等对话重新可见后再还原焦点，不抢走侧栏或标签上的焦点。
    const active = document.activeElement;
    if (
      active === document.body ||
      active === notesTab.current ||
      active?.closest('#notes-panel')
    ) {
      const target = previous.current.isConnected
        ? previous.current
        : chatTab.current;
      target?.focus();
    }
    previous.current = null;
  }, [visible]);
  useEffect(() => {
    function key(event: KeyboardEvent) {
      if (event.key === 'Escape' && visible) close();
      if (
        (event.ctrlKey || event.metaKey) &&
        event.shiftKey &&
        event.key.toLowerCase() === 'n'
      ) {
        event.preventDefault();
        if (!event.repeat) (visible ? close : openNotes)();
      }
    }
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [visible, close, openNotes]);
  function change(value?: Draft) {
    if (value) drafts.set(`${projectId}:${value.kind}`, value);
    else drafts.delete(`${projectId}:${kind}`);
    setDraft(value);
    setError('');
  }
  function create(body = '', source?: Source, next: Material['kind'] = kind) {
    open();
    if (busy) return;
    if (drafts.has(`${projectId}:${next}`)) {
      if (next !== kind) navigate(next);
      setError('请先处理当前草稿，再新建资料。');
      return;
    }
    navigate(next);
    change({
      kind: next,
      body,
      title: body.trim().split('\n')[0]?.slice(0, 80) ?? '',
      source,
      operation: crypto.randomUUID(),
    });
  }
  function run(input: LibraryAction) {
    return window.lure.library.run({ projectId, kind, input });
  }
  async function mutate(input: LibraryAction) {
    setBusy(true);
    setError('');
    try {
      const item = (await run(input)).items[0];
      if (input.action === 'export') {
        notify(item ? '已导出 Markdown' : '已取消导出');
        return;
      }
      if (!item) throw Error();
      if (draft === drafts.get(`${projectId}:${kind}`)) change();
      trash(false);
      setPage(0);
      setView(item.removed ? undefined : item);
      setResult(undefined);
    } catch (e) {
      setError(failure(e));
    } finally {
      setBusy(false);
    }
  }
  const revision = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (!visible || draft || view) return;
    let current = true;
    setResult(undefined);
    const timer = setTimeout(() => {
      void window.lure.library
        .run({
          projectId,
          kind,
          input: { action: 'search', query: query.text, page, removed },
        })
        .then((data) => {
          if (!current) return;
          if (page && revision.current !== data.revision) {
            notify('资料已变更，已从第一页重新加载。');
            setPage(0);
            return;
          }
          revision.current = data.revision;
          setResult(data);
        })
        .catch((e) => {
          if (current) setError(failure(e));
        });
    }, 100);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [projectId, visible, draft, view, query, page, removed, kind]);
  useImperativeHandle(ref, () => ({
    openKnowledge() {
      if (!busy && !global) navigate('knowledge');
      open();
    },
  }));
  const save = sessionId
    ? (body: string, messageId: string, global = false) =>
        create(body, { sessionId, messageId }, global ? 'knowledge' : 'note')
    : undefined;
  return (
    <LibraryContext.Provider
      value={{
        tracing,
        open: () => {
          if (!draft) setView(undefined);
          open();
        },
        save,
        review: (ref) => {
          open();
          if (drafts.has(`${projectId}:${ref.kind}`) || busy) {
            if (!busy && kind !== ref.kind) navigate(ref.kind);
            setError('请先处理草稿。');
            return;
          }
          navigate(ref.kind);
          setBusy(true);
          void window.lure.library
            .run({
              projectId,
              kind: ref.kind,
              input: { action: 'read', id: ref.id },
            })
            .then(({ items: [item] }) => {
              if (!item || item.removed) {
                setError('引用不可用，请移除。');
                return;
              }
              setView(item);
              if (item.version !== ref.version)
                setError('版本已变更，请核对后更新引用。');
            })
            .catch((e) => setError(failure(e)))
            .finally(() => setBusy(false));
        },
      }}
    >
      <header className="workspace-conversation-header">
        <h1
          id="workspace-title"
          title={visible && global ? '全局知识' : title}
          data-knowledge={visible && global}
        >
          {visible && global ? '全局知识' : title}
        </h1>
        <div
          className="workspace-tabs"
          hidden={visible && global}
          role="tablist"
          aria-label="工作区视图"
          onKeyDown={(event) => {
            const key = event.key;
            if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(key))
              return;
            event.preventDefault();
            const tabs = Array.from(
              event.currentTarget.querySelectorAll<HTMLButtonElement>(
                '[role="tab"]',
              ),
            );
            const index = tabs.indexOf(event.target as HTMLButtonElement);
            const step = key === 'ArrowLeft' ? -1 : 1;
            const target =
              key === 'Home'
                ? tabs[0]
                : key === 'End'
                  ? tabs.at(-1)
                  : tabs[(index + step + tabs.length) % tabs.length];
            target?.focus();
            target?.click();
          }}
        >
          <button
            ref={chatTab}
            type="button"
            role="tab"
            id="chat-tab"
            aria-controls="chat-panel"
            aria-selected={!visible && !tracing}
            tabIndex={visible || tracing ? -1 : 0}
            onClick={() => {
              selectTrace(undefined);
              close();
            }}
          >
            对话
          </button>
          {canTrace && (
            <button
              type="button"
              role="tab"
              id="trace-tab"
              aria-controls="trace-panel"
              aria-selected={tracing}
              tabIndex={tracing ? 0 : -1}
              onClick={() => {
                selectTrace(sessionId);
                close();
              }}
            >
              轨迹
            </button>
          )}
          <button
            ref={notesTab}
            type="button"
            role="tab"
            id="notes-tab"
            aria-controls="notes-panel"
            aria-selected={visible}
            tabIndex={visible ? 0 : -1}
            title="项目笔记 (Ctrl/⌘ Shift N)"
            onClick={openNotes}
          >
            笔记
          </button>
        </div>
      </header>
      <div className="workspace-thread" hidden={visible}>
        {children}
      </div>
      <section
        role={global ? 'region' : 'tabpanel'}
        id="notes-panel"
        aria-labelledby={global ? 'workspace-title' : 'notes-tab'}
        hidden={!visible}
      >
        <div className="library-panel">
          {global && (
            <div className="model-actions">
              <button
                ref={back}
                className="library-link"
                type="button"
                onClick={close}
              >
                返回对话
              </button>
              <button
                className="library-link"
                type="button"
                disabled={busy}
                onClick={openNotes}
              >
                项目笔记
              </button>
              <p>跨项目共享 · 当前对话：{title}</p>
            </div>
          )}
          {error && <p role="alert">{error}</p>}
          {notice && <p role="status">{notice}</p>}
          {draft ? (
            <Editor
              key={kind}
              draft={draft}
              change={change}
              busy={busy}
              mutate={mutate}
              projectId={projectId}
              chat={chat}
              models={models}
            />
          ) : view ? (
            <>
              <div className="model-actions">
                <button
                  className="library-link"
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setView(undefined);
                    setError('');
                  }}
                >
                  返回列表
                </button>
                {view.removed ? (
                  <button
                    type="button"
                    className="model-button"
                    disabled={busy}
                    onClick={() =>
                      void mutate({
                        action: 'restore',
                        id: view.id,
                        version: view.version,
                      })
                    }
                  >
                    恢复笔记
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      className="model-button"
                      disabled={busy}
                      onClick={() =>
                        change({
                          ...view,
                          base: view,
                          operation: crypto.randomUUID(),
                        })
                      }
                    >
                      编辑
                    </button>
                    <button
                      type="button"
                      className="model-button model-danger"
                      disabled={busy}
                      onClick={() => {
                        if (
                          window.confirm(
                            global
                              ? '确定将此知识标记失效？所有项目均不再检索和引用。'
                              : '确定将这条笔记移入回收站？',
                          )
                        )
                          void mutate({
                            action: 'remove',
                            id: view.id,
                            version: view.version,
                          });
                      }}
                    >
                      {global ? '标记失效' : '删除'}
                    </button>
                  </>
                )}
                {!global && (
                  <>
                    <button
                      className="library-link"
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        void mutate({
                          action: 'export',
                          id: view.id,
                          version: view.version,
                        })
                      }
                    >
                      导出 Markdown
                    </button>
                    {!view.removed && (
                      <button
                        type="button"
                        className="library-link"
                        onClick={() =>
                          create(
                            view.body,
                            { id: view.id, version: view.version },
                            'knowledge',
                          )
                        }
                      >
                        提炼为全局知识
                      </button>
                    )}
                  </>
                )}
              </div>
              <h2>{view.title}</h2>
              <p>
                {view.author === 'agent' ? 'Agent' : '用户'} · v{view.version} ·
                创建于 {new Date(view.created).toLocaleString()} · 更新于{' '}
                {new Date(view.updated).toLocaleString()}
              </p>
              {global && view.abstract && <p>摘要：{view.abstract}</p>}
              {global && (
                <p>
                  适用条件：{view.applicability} · 最后验证：
                  {new Date(view.updated).toLocaleString()}
                </p>
              )}
              {view.protectedSource && <p>来源仅原项目可核对</p>}
              {view.tags && <p>标签：{view.tags}</p>}
              {view.source && (
                <SourceLink
                  key={view.id}
                  source={view.source}
                  chat={chat}
                  projectId={projectId}
                  close={close}
                  showNote={(item) => navigate('note', item)}
                />
              )}
              {!global && (
                <Revisions
                  key={`${view.id}:${view.version}`}
                  item={view}
                  projectId={projectId}
                  mutate={mutate}
                  busy={busy}
                />
              )}
              {!view.removed && (
                <Cite
                  key={`${view.id}:${view.version}`}
                  item={view}
                  chat={chat}
                  projectId={projectId}
                  close={close}
                />
              )}
              <Markdown text={view.body} />
            </>
          ) : (
            <>
              <div className="model-actions">
                <button
                  className="model-button model-primary"
                  type="button"
                  onClick={() => create()}
                >
                  {global ? '新建知识' : '新建笔记'}
                </button>
                {!global && (
                  <button
                    className="model-button"
                    aria-pressed={removed}
                    type="button"
                    onClick={() => {
                      trash(!removed);
                      search({ text: '' });
                      setPage(0);
                    }}
                  >
                    回收站
                  </button>
                )}
                <button
                  className="library-link"
                  type="button"
                  onClick={() => {
                    setError('');
                    search({ ...query });
                  }}
                >
                  刷新
                </button>
              </div>
              <div className="model-form">
                <input
                  type="search"
                  aria-label="搜索资料"
                  placeholder={
                    global
                      ? '搜索标题、摘要、正文或适用条件'
                      : '搜索标题、正文或标签'
                  }
                  maxLength={256}
                  value={query.text}
                  onChange={(e) => {
                    search({ text: e.target.value });
                    setPage(0);
                  }}
                />
              </div>
              {result && (
                <>
                  <p>
                    {result.total ? `共 ${result.total} 条` : '没有匹配的资料'}
                  </p>
                  {result.items.map((item) => (
                    <button
                      key={item.id}
                      className="library-item"
                      type="button"
                      onClick={() => {
                        setView(item);
                        notify('');
                      }}
                    >
                      {item.pinned ? '置顶 · ' : ''}
                      {item.title}
                      <small>
                        v{item.version} ·{' '}
                        {new Date(item.updated).toLocaleString()}
                      </small>
                    </button>
                  ))}
                  {result.total > pageSize && (
                    <div className="model-actions">
                      <button
                        type="button"
                        disabled={!page}
                        onClick={() => setPage(page - 1)}
                      >
                        上一页
                      </button>
                      {page + 1}
                      <button
                        type="button"
                        disabled={(page + 1) * pageSize >= result.total}
                        onClick={() => setPage(page + 1)}
                      >
                        下一页
                      </button>
                    </div>
                  )}
                </>
              )}
            </>
          )}
        </div>
      </section>
    </LibraryContext.Provider>
  );
}
