import {
  BookOpen,
  type LucideIcon,
  NotebookPen,
  TextSelect,
} from 'lucide-react';
import {
  type ComponentProps,
  type ReactNode,
  type Ref,
  useCallback,
  useContext,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { useStore } from 'zustand';
import {
  type LibraryAction,
  type Material,
  normalizeBody,
  type Source,
} from '../../../shared/library';
import type { ModelSnapshot } from '../../../shared/models';
import type { ChatStore } from '../conversation/store';
import { Catalog } from './Catalog';
import { Detail } from './Detail';
import { Editor } from './Editor';

import { LibraryContext } from './References';
import { type Draft, notebook } from './store';
import './library.css';

function AnswerAction({
  icon: Icon,
  label,
  hint,
  ...props
}: ComponentProps<'button'> & {
  icon: LucideIcon;
  label: string;
  hint?: string;
}) {
  const id = useId();
  return (
    <>
      <button
        type="button"
        className="library-link"
        aria-label={label}
        aria-describedby={hint ? id : undefined}
        {...props}
      >
        <Icon size={17} aria-hidden="true" />
      </button>
      <span role="tooltip" id={id}>
        {hint ?? label}
      </span>
    </>
  );
}

export function SaveAnswer({ body, id }: { body: string; id: string }) {
  const library = useContext(LibraryContext);
  const [raw, toggle] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  const [missing, warn] = useState(false);

  if (!library?.save) return null;
  return (
    <div className="library-answer-actions">
      <AnswerAction
        icon={NotebookPen}
        label="保存为笔记"
        hint="保存为笔记（可先选中要保存的文字）"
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
      />
      <AnswerAction
        icon={BookOpen}
        label="提炼为全局知识"
        onClick={() => library.save?.(body, id, true)}
      />
      <AnswerAction
        icon={TextSelect}
        label="选取 Markdown"
        hint={raw ? '收起 Markdown 原文' : '选取 Markdown 原文'}
        aria-expanded={raw}
        onClick={() => {
          toggle(!raw);
          warn(false);
        }}
      />
      {raw && (
        <div className="model-form library-selection">
          <textarea
            readOnly
            aria-label="回答原文"
            rows={6}
            ref={area}
            value={normalizeBody(body)}
          />
          {missing && <p role="alert">请先选中要保存的原文。</p>}
          <button
            className="model-button"
            type="button"
            onClick={() => {
              const input = area.current;
              const text = input?.value.slice(
                input.selectionStart,
                input.selectionEnd,
              );
              if (!text?.trim()) {
                warn(true);
                return;
              }
              toggle(false);
              library.save?.(text, id);
            }}
          >
            保存选段
          </button>
        </div>
      )}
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
  const book = notebook(projectId, kind);
  const state = useStore(book.store);
  const { view, active, drafts, revision } = state;
  const entry = drafts.find((e) => e.draft.operation === active);
  const draft = entry?.draft;
  const global = kind === 'knowledge';
  const [working, setBusy] = useState(false);
  const busy = working || !!entry?.pending;
  const [error, setError] = useState('');
  const [removed, trash] = useState(false);
  const [notice, notify] = useState('');
  const [tags, setTags] = useState<string[]>([]);
  const serial = useRef(0);
  useEffect(
    () => () => {
      serial.current++;
    },
    [],
  );
  const clear = useCallback(() => {
    serial.current++;
    setError('');
    notify('');
  }, []);
  const navigate = useCallback(
    (next: Material['kind'], item?: Material) => {
      clear();
      choose(next);
      trash(false);
      if (item) notebook(projectId, next).select(undefined, item);
    },
    [projectId, clear],
  );
  const read = useCallback(
    async (id: string) => {
      clear();
      const ticket = serial.current;
      book.select();
      notify('正在读取…');
      try {
        const item = (
          await window.lure.library.run({
            projectId,
            kind,
            input: { action: 'read', id },
          })
        ).items[0];
        if (ticket !== serial.current) return;
        if (!item) throw Error('missing');
        book.select(undefined, item);
        notify('');
      } catch (e) {
        if (ticket === serial.current) {
          notify('');
          setError(failure(e));
        }
      }
    },
    [clear, kind, projectId, book],
  );
  useEffect(() => window.lure.library?.subscribe?.(book.refresh), [book]);
  const id = draft?.base?.id ?? view?.id;
  useEffect(() => {
    if (!visible || !id) return;
    let current = true;
    void window.lure.library
      .run({ projectId, kind, input: { action: 'read', id } })
      .then(({ items: [item] }) => {
        if (!current || !item || revision !== book.store.getState().revision)
          return;
        book.store.setState((s) =>
          s.view?.id === id && s.view.version > item.version
            ? s
            : { view: item },
        );
      })
      .catch((e) => {
        if (current && revision === book.store.getState().revision) {
          setError(failure(e));
          book.store.setState({ view: undefined });
        }
      });
    return () => {
      current = false;
    };
  }, [visible, projectId, kind, book, id, revision]);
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
    if (global) navigate('note');
    open();
  }, [open, navigate, global]);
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
      if (event.isComposing || event.defaultPrevented) return;
      if (event.key === 'Escape' && visible) {
        const details =
          event.target instanceof Element
            ? event.target.closest('details[open]')
            : null;
        if (details instanceof HTMLDetailsElement) {
          details.open = false;
          details.querySelector('summary')?.focus();
          return;
        }
        if (
          event.target instanceof HTMLInputElement &&
          event.target.type === 'search' &&
          event.target.value
        )
          return;
        close();
      }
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
    clear();
    if (!value) {
      if (draft) book.finish(draft);
      return;
    }
    if (!draft && value.base) {
      const existing = drafts.find((e) => e.draft.base?.id === value.base?.id);
      if (existing) return book.select(existing.draft.operation, view);
    }
    book.update(value, draft);
  }
  function create(text = '', source?: Source, next: Material['kind'] = kind) {
    open();
    navigate(next);
    const body = normalizeBody(text);
    const title = (body.trim().split('\n')[0] ?? '')
      .replace(/^#{1,6}\s+/, '')
      .slice(0, 80)
      .replace(/[\uD800-\uDBFF]$/, '');
    notebook(projectId, next).update({
      kind: next,
      body,
      title,
      source,
      operation: crypto.randomUUID(),
    });
  }
  async function mutate(input: LibraryAction) {
    const saving =
      draft && (input.action === 'save' || input.action === 'publish')
        ? draft
        : undefined;
    if (saving) {
      if (
        book.store
          .getState()
          .drafts.some(
            (e) => e.draft.operation === saving.operation && e.pending,
          )
      )
        return;
      book.status(saving, true);
    } else setBusy(true);
    clear();
    const ticket = serial.current;
    try {
      const item = (await window.lure.library.run({ projectId, kind, input }))
        .items[0];
      if (saving) {
        if (!item) throw Error();
        book.finish(saving, item);
        if (ticket === serial.current) trash(false);
        return;
      }
      book.refresh();
      if (ticket !== serial.current) return;
      if (input.action === 'export') {
        notify(item ? '已导出 Markdown' : '已取消导出');
        return;
      }
      if (!item && input.action !== 'purge') throw Error();
      if (input.action === 'restore') trash(false);
      book.select(undefined, item?.removed ? undefined : item);
    } catch (e) {
      if (saving) book.status(saving, false, failure(e));
      else if (ticket === serial.current) {
        setError(failure(e));
        book.refresh();
      }
    } finally {
      if (!saving) setBusy(false);
    }
  }
  useImperativeHandle(ref, () => ({
    openKnowledge() {
      if (!global) navigate('knowledge');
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
        visible,
        open: (next) => {
          navigate(next);
          open();
        },
        save,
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
          <div className="library-columns">
            <Catalog
              key={kind}
              projectId={projectId}
              kind={kind}
              visible={visible}
              create={() => create()}
              read={(id) => void read(id)}
              resume={(d) => {
                clear();
                book.refresh();
                book.select(
                  d.operation,
                  view?.id === d.base?.id ? view : d.base,
                );
              }}
              reset={() => {
                clear();
                book.select();
              }}
              tagsChanged={setTags}
              removed={removed}
              trash={trash}
            />
            <div className="library-detail" key={active ?? view?.id ?? 'empty'}>
              {state.warning && <p role="alert">{state.warning}</p>}
              {error && <p role="alert">{error}</p>}
              {(notice || state.notice) && (
                <p role="status">{notice || state.notice}</p>
              )}
              {draft ? (
                <Editor
                  failed={entry?.error}
                  latest={view}
                  tags={tags}
                  visible={visible}
                  draft={draft}
                  change={change}
                  busy={busy}
                  mutate={mutate}
                  projectId={projectId}
                  chat={chat}
                  models={models}
                />
              ) : view ? (
                <Detail
                  view={view}
                  busy={busy}
                  projectId={projectId}
                  chat={chat}
                  close={close}
                  back={() => {
                    clear();
                    book.select();
                  }}
                  edit={() =>
                    change({
                      ...view,
                      base: view,
                      operation: crypto.randomUUID(),
                    })
                  }
                  distill={() =>
                    create(
                      view.body,
                      { id: view.id, version: view.version },
                      'knowledge',
                    )
                  }
                  showNote={(item) => navigate('note', item)}
                  mutate={mutate}
                />
              ) : (
                !notice && (
                  <p className="library-placeholder">
                    从目录选择资料，或新建{global ? '知识' : '笔记'}。
                  </p>
                )
              )}
            </div>
          </div>
        </div>
      </section>
    </LibraryContext.Provider>
  );
}
