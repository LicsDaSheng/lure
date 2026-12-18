import { NotebookPen, X } from 'lucide-react';
import {
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';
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
export function LibraryWorkspace({
  projectId,
  sessionId,
  title,
  children,
  chat,
  models,
}: {
  models?: ModelSnapshot;
  projectId: string;
  sessionId?: string | null;
  title: string;
  children: ReactNode;
  chat: ChatStore;
}) {
  const [visible, show] = useState(false);
  const [draft, setDraft] = useState(() => drafts.get(projectId));
  const [kind, choose] = useState<Material['kind']>(draft?.kind ?? 'note');
  const global = kind === 'knowledge';
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [view, setView] = useState<Material>();
  const [removed, trash] = useState(false);
  const [notice, notify] = useState('');
  const previous = useRef<HTMLElement | null>(null);
  const panel = useRef<HTMLElement>(null);
  const open = useCallback(() => {
    if (!visible && document.activeElement instanceof HTMLElement)
      previous.current = document.activeElement;
    show(true);
  }, [visible]);
  const close = useCallback(() => {
    show(false);
    previous.current?.focus();
  }, []);
  useEffect(() => {
    if (visible) panel.current?.focus();
    function key(event: KeyboardEvent) {
      if (event.key === 'Escape' && visible) close();
      if (
        (event.ctrlKey || event.metaKey) &&
        event.shiftKey &&
        event.key.toLowerCase() === 'n'
      ) {
        event.preventDefault();
        if (!event.repeat) (visible ? close : open)();
      }
    }
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [visible, close, open]);
  function change(value?: Draft) {
    if (value) drafts.set(projectId, value);
    else drafts.delete(projectId);
    setDraft(value);
    setError('');
  }
  function create(body = '', source?: Source, next: Material['kind'] = kind) {
    open();
    if (busy || draft) {
      setError('请先处理当前草稿，再新建笔记。');
      return;
    }
    choose(next);
    trash(false);
    setView(undefined);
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
      if (draft === drafts.get(projectId)) change();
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
  const [query, search] = useState({ text: '' });
  const [page, setPage] = useState(0);
  const [result, setResult] = useState<LibraryPage>();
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
  function navigate(next: Material['kind'], item?: Material) {
    choose(next);
    trash(false);
    setView(item);
    setPage(0);
    setResult(undefined);
    search({ text: '' });
    setError('');
    notify('');
  }
  const save = sessionId
    ? (body: string, messageId: string, global = false) =>
        create(body, { sessionId, messageId }, global ? 'knowledge' : 'note')
    : undefined;
  return (
    <LibraryContext.Provider
      value={{
        open: () => {
          if (!draft) setView(undefined);
          open();
        },
        save,
        review: (ref) => {
          open();
          if (draft || busy) {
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
        <h1 title={title}>{title}</h1>
        <button
          className="library-link"
          type="button"
          title="项目笔记 (Ctrl/⌘ Shift N)"
          aria-expanded={visible}
          onClick={visible ? close : open}
        >
          <NotebookPen size={16} />
          笔记
        </button>
      </header>
      {children}
      {visible && (
        <aside
          ref={panel}
          tabIndex={-1}
          className="library-panel"
          aria-label="项目资料"
        >
          <div className="model-actions">
            <button
              className="model-button"
              type="button"
              aria-pressed={!global}
              disabled={!!draft || busy}
              onClick={() => navigate('note')}
            >
              项目笔记
            </button>
            <button
              type="button"
              className="model-button"
              aria-pressed={global}
              disabled={!!draft || busy}
              onClick={() => navigate('knowledge')}
            >
              全局知识
            </button>
            <button
              type="button"
              className="library-link"
              onClick={close}
              aria-label="关闭资料"
            >
              <X size={18} />
            </button>
          </div>
          {error && <p role="alert">{error}</p>}
          {notice && <p role="status">{notice}</p>}
          {draft ? (
            <Editor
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
        </aside>
      )}
    </LibraryContext.Provider>
  );
}
