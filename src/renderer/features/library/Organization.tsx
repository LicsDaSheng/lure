import { useEffect, useState } from 'react';
import {
  type LibraryAction,
  type LibraryPage,
  type Material,
  pageSize,
  type Source,
} from '../../../shared/library';
import type { ChatStore } from '../conversation/store';

export function SourceLink({
  source,
  chat,
  projectId,
  close,
  showNote,
}: {
  source: Source;
  chat: ChatStore;
  projectId: string;
  close: () => void;
  showNote: (item: Material) => void;
}) {
  const [state, set] = useState('');
  const [note, found] = useState<Material>();
  const session = 'sessionId' in source;
  async function verify() {
    set('核对中…');
    try {
      if (session) {
        const page = await chat.source.older(
          projectId,
          source.sessionId,
          Number(source.messageId.split(':')[0]),
        );
        if (
          !page.messages.some(
            (m) => m.role === 'assistant' && m.id === source.messageId,
          )
        )
          throw Error();
      } else {
        const {
          items: [item],
        } = await window.lure.library.run({
          projectId,
          kind: 'note',
          input: { action: 'read', id: source.id },
        });
        if (!item || item.removed) throw Error();
        found(item);
      }
      set('来源可用');
    } catch {
      set('来源不可用');
    }
  }
  return (
    <div className="model-card">
      <p>
        来源：
        {session
          ? `会话 ${source.sessionId} · 消息 ${source.messageId}`
          : `项目笔记 v${source.version}`}
      </p>
      {state && <p>{state}</p>}
      {state !== '来源可用' ? (
        <button
          type="button"
          disabled={state === '核对中…'}
          className="library-link"
          onClick={() => void verify()}
        >
          核对来源
        </button>
      ) : session ? (
        <button
          type="button"
          className="library-link"
          onClick={async () => {
            await chat.selectSession(projectId, source.sessionId);
            const current = chat.store.getState().threads[projectId];
            if (current?.sessionId !== source.sessionId || !current.snapshot) {
              set('来源不可用');
              return;
            }
            close();
          }}
        >
          跳转来源会话
        </button>
      ) : (
        note && (
          <button
            type="button"
            className="library-link"
            onClick={() => showNote(note)}
          >
            {note.title} · 当前 v{note.version}
            {note.version !== source.version ? '（已变更）' : ''}
          </button>
        )
      )}
    </div>
  );
}
export function Revisions({
  item,
  projectId,
  mutate,
  busy,
}: {
  item: Material;
  projectId: string;
  mutate: (input: LibraryAction) => void;
  busy: boolean;
}) {
  const [page, setPage] = useState(0);
  const [data, set] = useState<LibraryPage>();
  const [failed, fail] = useState(false);
  const [active, open] = useState(false);
  useEffect(() => {
    if (!active) return;
    let valid = true;
    fail(false);
    set(undefined);
    void window.lure.library
      .run({
        projectId,
        kind: 'note',
        input: { action: 'history', id: item.id, page },
      })
      .then((page) => {
        if (valid) set(page);
      })
      .catch(() => {
        if (valid) fail(true);
      });
    return () => {
      valid = false;
    };
  }, [projectId, item.id, page, active]);
  return (
    <details onToggle={(e) => open(e.currentTarget.open)}>
      <summary>修改历史</summary>
      {failed && <p role="alert">历史读取失败</p>}
      {data?.items.map((old) => (
        <details key={old.version} className="model-card">
          <summary>
            v{old.version} · {old.author === 'agent' ? 'Agent' : '用户'} ·{' '}
            {new Date(old.updated).toLocaleString()}
            {old.removed ? ' · 已删除' : ''}
          </summary>
          <p>
            此版 · {old.title} · {old.tags}
          </p>
          <pre>{old.body}</pre>
          {old.version < item.version && (
            <>
              <p>
                当前 · {item.title} · {item.tags}
              </p>
              <pre>{item.body}</pre>
              <button
                type="button"
                className="model-button"
                disabled={busy}
                onClick={() => {
                  if (window.confirm(`将 v${old.version} 恢复为新版本？`))
                    mutate({
                      action: 'restore',
                      from: old.version,
                      id: item.id,
                      version: item.version,
                    });
                }}
              >
                恢复此版
              </button>
            </>
          )}
        </details>
      ))}
      {data && data.total > pageSize && (
        <div className="model-actions">
          <button
            type="button"
            disabled={!page}
            onClick={() => setPage(page - 1)}
          >
            较新
          </button>
          <button
            type="button"
            disabled={(page + 1) * pageSize >= data.total}
            onClick={() => setPage(page + 1)}
          >
            较早
          </button>
        </div>
      )}
    </details>
  );
}
