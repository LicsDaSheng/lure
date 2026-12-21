import { useState } from 'react';
import { useStore } from 'zustand';
import {
  attachmentText,
  excerpt,
  type Material,
  normalizeBody,
  type Reference,
  referenceBudget,
} from '../../../shared/library';
import type { ChatStore } from '../conversation/store';

type Props = {
  chat: ChatStore;
  projectId: string;
  item: Material;
  close: () => void;
};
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
export function Cite(props: Props) {
  return (
    <details className="library-cite">
      <summary>引用到对话</summary>
      <CitationForm {...props} />
    </details>
  );
}

export function CitationForm({ chat, projectId, item, close }: Props) {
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

  const references = prior
    ? refs.map((r) => (r === prior ? ref : r))
    : [...refs, ref];
  const length = attachmentText(references).length;
  const over =
    length > referenceBudget ||
    length + draft.length > 64000 ||
    references.length > 4;
  return (
    <div className="citation-form">
      <p>可拖选部分正文。添加后回到输入框，发送消息时才会附上引用。</p>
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
      <div className="citation-actions">
        <span role="status">
          {ref.body.length === body.length
            ? `已选全文 · ${body.length} 字`
            : ref.body
              ? `已选第 ${range[0] + 1}–${range[1]} 位 · ${ref.body.length} 字`
              : '未选取正文'}
        </span>
        {ref.body.length !== body.length && (
          <button
            className="library-link"
            type="button"
            onClick={() => select([0, body.length])}
          >
            选择全文
          </button>
        )}
      </div>
      {!ref.body && (
        <p role="alert">无法唯一定位原引用，请重新选取正文范围。</p>
      )}
      {expanded && <p role="alert">原引用仅含部分正文，本次将发送全文。</p>}
      {ref.body && ref.body.length < body.length && <pre>{ref.body}</pre>}
      {over && (
        <p role="alert">
          {references.length > 4
            ? '每条消息最多引用 4 条资料，请先移除其他引用。'
            : '超出引用预算（含消息最多 64000 字），请缩小选择或移除其他引用。'}
        </p>
      )}
      <div className="citation-actions">
        <p>
          合计 {references.length}/4 条 · {length}/{referenceBudget} 字
        </p>
        <button
          className="model-button model-primary"
          type="button"
          disabled={over || !ref.body.trim()}
          onClick={() => {
            if (expanded && !window.confirm('将原局部引用改为全文？')) return;
            chat.compose(projectId, { references });
            close();
          }}
        >
          {prior ? '更新引用' : '添加引用'}
        </button>
      </div>
    </div>
  );
}
