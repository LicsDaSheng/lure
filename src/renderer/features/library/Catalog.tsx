import { useEffect, useRef, useState } from 'react';
import { useStore } from 'zustand';
import {
  type LibraryPage,
  type Material,
  pageSize,
} from '../../../shared/library';
import { type Draft, notebook } from './store';

function Highlight({ text, query }: { text: string; query: string }) {
  const index = text.toLowerCase().indexOf(query.toLowerCase());
  if (index < 0 || !query) return <>{text}</>;
  return (
    <>
      {text.slice(0, index)}
      <mark>{text.slice(index, index + query.length)}</mark>
      {text.slice(index + query.length)}
    </>
  );
}
export function Catalog({
  projectId,
  kind,
  visible,
  create,
  read,
  resume,
  reset,
  tagsChanged,
  removed,
  trash,
}: {
  projectId: string;
  kind: Material['kind'];
  visible: boolean;
  create: () => void;
  read: (id: string) => void;
  resume: (draft: Draft) => void;
  reset: () => void;
  tagsChanged: (tags: string[]) => void;
  removed: boolean;
  trash: (value: boolean) => void;
}) {
  const global = kind === 'knowledge';
  const book = notebook(projectId, kind);
  const { active, view, drafts, revision } = useStore(book.store);
  const [query, search] = useState('');
  const [tag, filter] = useState('');
  const [page, setPage] = useState(0);
  const [result, set] = useState<LibraryPage>();
  const [loading, load] = useState(true);
  const [error, fail] = useState('');
  const [pending, wait] = useState(false);
  const last = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (!visible) return;
    let current = true;
    load(true);
    fail('');
    const timer = setTimeout(() => {
      void window.lure.library
        .run({
          projectId,
          kind,
          input: {
            action: 'search',
            compact: true,
            query,
            tag: tag || undefined,
            removed,
            page,
          },
        })
        .then((data) => {
          if (!current || revision !== book.store.getState().revision) return;
          if (page && last.current !== data.revision) {
            setPage(0);
            return;
          }
          last.current = data.revision;
          set(data);
          tagsChanged(data.tags ?? []);
          load(false);
        })
        .catch(() => {
          if (current) {
            load(false);
            fail('搜索失败，请刷新重试。');
          }
        });
    }, 100);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [
    visible,
    projectId,
    kind,
    query,
    page,
    removed,
    revision,
    tag,
    tagsChanged,
    book,
  ]);
  return (
    <aside className="library-catalog" aria-label="资料目录">
      <div className="model-actions">
        <button
          className="model-button model-primary"
          type="button"
          onClick={create}
        >
          {global ? '新建知识' : '新建笔记'}
        </button>
        {!global && (
          <button
            className="model-button"
            aria-pressed={removed}
            type="button"
            onClick={() => {
              reset();
              trash(!removed);
              set(undefined);
              search('');
              filter('');
              setPage(0);
            }}
          >
            回收站
          </button>
        )}
        <button type="button" className="library-link" onClick={book.refresh}>
          刷新
        </button>
      </div>
      <div className="model-form">
        <input
          type="search"
          aria-label="搜索资料"
          placeholder={global ? '搜索全局知识' : '搜索标题、正文或标签'}
          maxLength={256}
          value={query}
          onChange={(e) => {
            search(e.target.value);
            setPage(0);
          }}
        />
        {(tag || !!result?.tags?.length) && (
          <select
            aria-label="按标签筛选"
            value={tag}
            onChange={(e) => {
              filter(e.target.value);
              setPage(0);
            }}
          >
            <option value="">全部标签</option>
            {result?.tags?.map((t) => (
              <option key={t}>{t}</option>
            ))}
          </select>
        )}
      </div>
      {drafts.length > 0 && (
        <section>
          <h3>草稿 · {drafts.length}</h3>
          {drafts.map(({ draft, pending, error }) => (
            <button
              type="button"
              className="library-draft"
              aria-current={active === draft.operation}
              key={draft.operation}
              onClick={() => resume(draft)}
            >
              {draft.title || '未命名'}
              {pending ? ' · 提交中' : error ? ' · 未保存' : ''}
            </button>
          ))}
        </section>
      )}
      {error && <p role="alert">{error}</p>}
      {loading && <p role="status">正在加载…</p>}
      {result && (
        <>
          <p>
            {result.total
              ? `共 ${result.total} 条`
              : query || tag
                ? '没有匹配的资料'
                : removed
                  ? '回收站为空'
                  : global
                    ? '暂无全局知识'
                    : '还没有笔记'}
          </p>
          {!!result.skipped && (
            <p role="alert">有 {result.skipped} 条资料损坏，已跳过。</p>
          )}
          {result.items.map((item, i) => (
            <div key={item.id}>
              {!global &&
                (i === 0 || result.items[i - 1]?.pinned !== item.pinned) && (
                  <h3>{item.pinned ? '置顶' : '最近更新'}</h3>
                )}
              <button
                type="button"
                className="library-item"
                aria-current={!active && item.id === view?.id}
                onClick={() => read(item.id)}
              >
                <strong>
                  <Highlight text={item.title} query={query.trim()} />
                </strong>
                <small>
                  <Highlight text={item.body} query={query.trim()} />
                </small>
                {item.tags && (
                  <small>
                    <Highlight text={item.tags} query={query.trim()} />
                  </small>
                )}
                <small>
                  {item.author === 'agent' ? 'Agent' : '用户'} · v{item.version}{' '}
                  · {new Date(item.updated).toLocaleDateString()}
                  {drafts.some((e) => e.draft.base?.id === item.id) &&
                    ' · 有草稿'}
                </small>
              </button>
            </div>
          ))}
          {result.total > pageSize && (
            <div className="model-actions">
              <button
                type="button"
                disabled={!page || loading}
                onClick={() => setPage(page - 1)}
              >
                上一页
              </button>
              {page + 1}
              <button
                type="button"
                disabled={(page + 1) * pageSize >= result.total || loading}
                onClick={() => setPage(page + 1)}
              >
                下一页
              </button>
            </div>
          )}
          {!global && (
            <details className="library-settings">
              <summary>笔记设置</summary>
              <label>
                Agent 访问项目笔记
                <select
                  value={result.access ?? 'write'}
                  disabled={pending}
                  onChange={async (e) => {
                    const mode = e.target.value as NonNullable<
                      LibraryPage['access']
                    >;
                    wait(true);
                    try {
                      await window.lure.library.run({
                        kind,
                        projectId,
                        input: { action: 'access', mode },
                      });
                      book.refresh();
                    } catch {
                      fail('权限保存失败，请刷新核对。');
                    } finally {
                      wait(false);
                    }
                  }}
                >
                  <option value="off">禁止访问</option>
                  <option value="read">仅读取</option>
                  <option value="create">读取和新建</option>
                  <option value="write">读取、新建和修改</option>
                </select>
              </label>
              <p>
                全部版本正文共 {Math.ceil((result.bytes ?? 0) / 1024)}{' '}
                KB，含回收站。
              </p>
            </details>
          )}
        </>
      )}
    </aside>
  );
}
