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
          disabled={state === '核对中…' || state === '定位中…'}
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
            set('定位中…');
            await chat.selectSession(projectId, source.sessionId);
            const thread = () => chat.store.getState().threads[projectId];
            let current = thread();
            while (
              current?.sessionId === source.sessionId &&
              current.snapshot
            ) {
              if (
                current.snapshot.messages.some(
                  (m) => m.role === 'assistant' && m.id === source.messageId,
                )
              ) {
                chat.patch(projectId, { sourceMessage: source.messageId });
                set('来源可用');
                close();
                return;
              }
              const cursor = current.snapshot.olderEntryId;
              if (cursor === undefined) break;
              await chat.loadOlder(projectId);
              current = thread();
              if ((current?.snapshot?.olderEntryId ?? -1) >= cursor) break;
            }
            set('来源不可用');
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
// Show the changed block without a quadratic diff on long Markdown documents.
function Change({ before, after }: { before: string; after: string }) {
  if (before === after) return <p>正文相同</p>;
  const left = before.split('\n'),
    right = after.split('\n');
  let start = 0,
    end = 0;
  const limit = Math.min(left.length, right.length);
  while (start < limit && left[start] === right[start]) start++;
  while (end < limit - start && left.at(-1 - end) === right.at(-1 - end)) end++;
  const removed = left.slice(start, left.length - end);
  const added = right.slice(start, right.length - end);
  return (
    <div className="library-change">
      <p>第 {start + 1} 行起的变更范围</p>
      {removed.length > 0 && (
        <pre>
          <del>{removed.join('\n')}</del>
        </pre>
      )}
      {added.length > 0 && (
        <pre>
          <ins>{added.join('\n')}</ins>
        </pre>
      )}
    </div>
  );
}
export function Revisions({
  action = 'history',
  item,
  projectId,
  mutate,
  busy,
}: {
  action?: 'history' | 'citations';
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
        input: { action, id: item.id, page },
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
  }, [projectId, item.id, page, active, action]);
  return (
    <details onToggle={(e) => open(e.currentTarget.open)}>
      <summary>{action === 'history' ? '修改历史' : '引用记录'}</summary>
      {data?.citations && (
        <>
          <p>
            {data.total
              ? '仅记录对话提交和入队，入队后可能撤回。'
              : '暂无引用记录'}
          </p>
          {data.citations.map((entry, index) => (
            <p key={[entry.sessionId, entry.created, index].join(':')}>
              {new Date(entry.created).toLocaleString()} ·{' '}
              {entry.queued ? '入队' : '对话提交'} · v{entry.version} · 第{' '}
              {entry.offset + 1}–{entry.offset + entry.size} 位 · 会话{' '}
              {entry.sessionId}
            </p>
          ))}
        </>
      )}

      {active && !failed && !data && <p role="status">正在加载历史…</p>}
      {!!data?.skipped && <p role="alert">部分版本损坏，已跳过。</p>}
      {failed && <p role="alert">历史读取失败</p>}
      {data?.items.map((old) => (
        <details key={old.version} className="model-card">
          <summary>
            v{old.version} · {old.author === 'agent' ? 'Agent' : '用户'} ·{' '}
            {new Date(old.updated).toLocaleString()}
            {old.removed ? ' · 已删除' : ''}
          </summary>
          {old.agentSession && <p>Agent 会话 · {old.agentSession}</p>}
          <p>
            此版 · {old.title} · {old.tags}
          </p>
          <pre>{old.body}</pre>
          {old.version < item.version && (
            <>
              <p>
                当前 · {item.title} · {item.tags}
              </p>
              <Change before={old.body} after={item.body} />
              <details>
                <summary>查看当前全文</summary>
                <pre>{item.body}</pre>
              </details>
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
