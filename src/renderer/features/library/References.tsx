import { createContext, useContext, useRef, useState } from 'react';
import { useStore } from 'zustand';
import {
  attachmentText,
  excerpt,
  type LibraryPage,
  type Material,
  normalizeBody,
  type Reference,
  referenceBudget,
} from '../../../shared/library';
import type { ChatStore } from '../conversation/store';

export const LibraryContext = createContext<{
  tracing?: boolean;
  open: () => void;
  save?: (body: string, messageId: string, global?: boolean) => void;
  review: (ref: Reference) => void;
} | null>(null);
type Props = { chat: ChatStore; projectId: string };
function Suggestions({ chat, projectId }: Props) {
  const library = useContext(LibraryContext);
  const draft = useStore(chat.store, (s) => s.threads[projectId]?.draft) ?? '';
  const [data, show] = useState<{
    draft: string;
    page?: LibraryPage;
    failed?: boolean;
  }>();
  const serial = useRef(0);
  function close() {
    serial.current++;
    show(undefined);
  }
  async function suggest() {
    const request = ++serial.current;
    show({ draft });
    try {
      const page = await window.lure.library.run({
        projectId,
        kind: 'knowledge',
        input: { action: 'recommend', query: draft },
      });
      if (request === serial.current) show({ draft, page });
    } catch {
      if (request === serial.current) show({ draft, failed: true });
    }
  }
  if (!draft.trim() || draft.length > 2000) return null;
  if (!data || draft !== data.draft)
    return (
      <button
        className="library-link"
        type="button"
        title="仅在本机按消息查询全局知识，不自动发送"
        onClick={() => void suggest()}
      >
        推荐知识
      </button>
    );
  return (
    <div className="library-suggestions">
      <div className="model-actions">
        {data.failed
          ? '推荐不可用，可正常发送'
          : !data.page
            ? '正在本地查找…'
            : data.page.total
              ? '仅供核对，点击预览后手动引用'
              : '暂无合适知识'}
        <button type="button" className="library-link" onClick={close}>
          关闭推荐
        </button>
      </div>
      {data.page?.items.map((item, index) => (
        <button
          className="library-link"
          type="button"
          key={item.id}
          onClick={() => {
            library?.review(excerpt(item));
            close();
          }}
        >
          {item.title} · 匹配 {data.page?.reasons?.[index]} · 适用：
          {item.applicability}
        </button>
      ))}
    </div>
  );
}
export function ReferenceChips({
  chat,
  projectId,
  model,
}: { model?: string } & Props) {
  const library = useContext(LibraryContext);
  const refs = useStore(chat.store, (s) => s.threads[projectId]?.references);
  const session = useStore(chat.store, (s) => s.threads[projectId]?.sessionId);
  if (!library) return null;
  return (
    <div className="reference-chips">
      <button type="button" className="library-link" onClick={library.open}>
        引用资料
      </button>
      <Suggestions key={session} chat={chat} projectId={projectId} />
      {!!refs?.length && (
        <>
          <span>
            随请求发送给 {model ?? '所选模型'} · {attachmentText(refs).length}/
            {referenceBudget}
          </span>
          {refs.map((ref) => (
            <details key={ref.id}>
              <summary>
                {ref.title} · v{ref.version}
              </summary>
              <pre>{attachmentText([ref])}</pre>
              <div className="model-actions">
                <button
                  className="library-link"
                  type="button"
                  onClick={() => library.review(ref)}
                >
                  核对最新版
                </button>
                <button
                  className="library-link"
                  type="button"
                  onClick={() =>
                    chat.patch(projectId, {
                      references: refs.filter((r) => r !== ref),
                      error: undefined,
                    })
                  }
                >
                  移除引用
                </button>
              </div>
            </details>
          ))}{' '}
        </>
      )}
    </div>
  );
}
type Range = [number, number];
function recover(item: Material, prior?: Reference): Range {
  const body = item.body;
  if (!prior) return [0, body.length];
  const selected = normalizeBody(prior.body);
  if (
    item.version === prior.version &&
    body.slice(prior.offset, prior.offset + selected.length) === selected
  )
    return [prior.offset, prior.offset + selected.length];
  const start = body.indexOf(selected);
  if (start < 0 || start !== body.lastIndexOf(selected)) return [0, 0];
  return [start, start + selected.length];
}
export function Cite({
  chat,
  projectId,
  item,
  close,
}: Props & { item: Material; close: () => void }) {
  const refs =
    useStore(chat.store, (s) => s.threads[projectId]?.references) ?? [];
  const draft = useStore(chat.store, (s) => s.threads[projectId]?.draft) ?? '';
  const body = normalizeBody(item.body);
  const prior = refs.find((r) => r.id === item.id);
  const [selection, set] = useState<{
    prior?: Reference;
    ref: Reference;
  }>();
  const selected =
    selection && selection.prior === prior ? selection.ref : prior;
  const range = recover({ ...item, body }, selected);
  const select = ([start, end]: Range) =>
    set({ prior, ref: excerpt({ ...item, body }, start, end) });
  const ref = excerpt({ ...item, body }, ...range);
  const expanded =
    ((prior && prior.body.length < prior.length) ||
      (selected && selected.body.length < selected.length)) &&
    ref.body.length === body.length;

  const other = refs.filter((r) => r.id !== item.id);
  const references = [...other, ref];
  const length = attachmentText(references).length;
  const over =
    length > referenceBudget ||
    length + draft.length > 64000 ||
    references.length > 4;
  return (
    <details className="library-cite">
      <summary>引用到对话</summary>
      <p>仅发送下方预览范围。可在正文中重新选取。</p>
      <textarea
        aria-label="选取正文范围"
        rows={5}
        readOnly
        value={body}
        onSelect={(e) => {
          const { selectionStart: start, selectionEnd: end } = e.currentTarget;
          if (start !== end) select([start, end]);
        }}
      />
      <button
        className="library-link"
        type="button"
        onClick={() => select([0, body.length])}
      >
        选择全文
      </button>
      {!ref.body && (
        <p role="alert">无法唯一定位原引用，请重新选取正文范围。</p>
      )}
      {expanded && <p role="alert">原引用仅含部分正文，本次将发送全文。</p>}
      {ref.body && <pre>{attachmentText([ref])}</pre>}
      <p>
        省略 {body.length - ref.body.length} · 合计 {length}/{referenceBudget} ·{' '}
        {references.length}/4 条
      </p>
      {over && (
        <p role="alert">
          超出预算（含消息最多 64000 字），请缩小选择或移除其他引用。
        </p>
      )}
      <button
        className="model-button"
        type="button"
        disabled={over || !ref.body.trim()}
        onClick={() => {
          if (expanded && !window.confirm('将原局部引用改为全文？')) return;
          chat.patch(projectId, { references, error: undefined });
          close();
        }}
      >
        {refs.length === other.length ? '添加引用' : '更新引用'}
      </button>
    </details>
  );
}
