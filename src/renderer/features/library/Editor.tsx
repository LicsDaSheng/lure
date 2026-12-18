import { useEffect, useState } from 'react';
import { useStore } from 'zustand';
import type { LibraryAction, Material, Source } from '../../../shared/library';
import type { ModelSnapshot } from '../../../shared/models';
import type { ChatStore } from '../conversation/store';

export type Draft = {
  kind: Material['kind'];
  tags?: string;
  pinned?: boolean;
  title: string;
  body: string;
  applicability?: string;
  abstract?: string;
  merge?: Material;
  source?: Source;
  base?: Material;
  operation: string;
};
type Props = {
  draft: Draft;
  change: (draft?: Draft) => void;
  projectId: string;
  chat: ChatStore;
  models?: ModelSnapshot;
  busy: boolean;
  mutate: (action: LibraryAction) => void;
};
function target(item?: Material) {
  return item && { id: item.id, version: item.version };
}
function useSimilar(draft: Draft, projectId: string) {
  const [result, set] = useState<{
    title: string;
    body: string;
    exclude?: string;
    items?: Material[];
  }>();
  const { title, body, base, kind } = draft;
  const exclude = base?.id;
  useEffect(() => {
    if (
      kind !== 'knowledge' ||
      !title.trim() ||
      !body.trim() ||
      body.length > 128000
    )
      return;
    let current = true;
    const timer = setTimeout(() => {
      void window.lure.library
        .run({
          kind: 'knowledge',
          projectId,
          input: { action: 'similar', title, body, exclude },
        })
        .then((page) => {
          if (current) set({ title, body, exclude, items: page.items });
        })
        .catch(() => {
          if (current) set({ title, body, exclude });
        });
    }, 250);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [projectId, title, body, exclude, kind]);
  return result?.title === title &&
    result.body === body &&
    result.exclude === exclude
    ? result
    : undefined;
}
function Similar({
  draft,
  change,
  result,
}: Pick<Props, 'draft' | 'change'> & {
  result: ReturnType<typeof useSimilar>;
}) {
  const items = result?.items;
  const failed = result && !items;
  return (
    <>
      {failed ? (
        <p role="alert">重复检查不可用，请手动核对。</p>
      ) : (
        !!items?.length && (
          <p>
            可能重复或冲突（按文本相似度，最多 5 条）。请手动决定保留的结论。
          </p>
        )
      )}
      {!failed &&
        items?.map((item) => (
          <details key={item.id} className="model-card">
            <summary>
              {item.title} · v{item.version}
            </summary>
            {item.abstract && <p>摘要：{item.abstract}</p>}
            <p>适用：{item.applicability}</p>
            <pre>{item.body}</pre>
            <button
              type="button"
              className="model-button"
              onClick={() => change({ ...draft, merge: item })}
            >
              选择合并此条
            </button>
          </details>
        ))}
      {draft.merge && (
        <div className="model-card">
          <p>
            确认时「{draft.merge.title}」v{draft.merge.version}{' '}
            将失效，仅保留上方审核的内容。请先编辑整合。
          </p>
          <pre>{draft.merge.body}</pre>
          <button
            type="button"
            className="library-link"
            onClick={() => change({ ...draft, merge: undefined })}
          >
            取消合并
          </button>
        </div>
      )}
    </>
  );
}
function Assist({
  draft,
  change,
  projectId,
  chat,
  models,
}: Pick<Props, 'draft' | 'change' | 'projectId' | 'chat' | 'models'>) {
  const choice = useStore(chat.store, (s) => s.threads[projectId]?.choice);
  const provider = models?.providers.find((p) => p.id === choice?.providerId);
  const [result, set] = useState('');
  const [pending, loading] = useState(false);
  const [failed, fail] = useState(false);
  if (!choice || !provider)
    return <p>可手动提炼，选择对话模型后可使用模型辅助。</p>;
  return (
    <details className="model-card">
      <summary>模型辅助提炼</summary>
      <p>
        仅将以下正文发送给 {provider.name} · {choice.modelId}
        ，不含来源、工具或会话历史。请先移除敏感信息。
      </p>
      <pre>{draft.body}</pre>
      {draft.body.length > 16000 && (
        <p role="alert">请先缩短至 16000 字以内。</p>
      )}
      <button
        type="button"
        className="model-button"
        disabled={pending || !draft.body.trim() || draft.body.length > 16000}
        onClick={async () => {
          loading(true);
          fail(false);
          set('');
          try {
            const { suggestion } = await window.lure.library.distill({
              providerId: provider.id,
              modelId: choice.modelId,
              projectId,
              confirmed: true,
              body: draft.body,
            });
            set(suggestion);
          } catch {
            fail(true);
          } finally {
            loading(false);
          }
        }}
      >
        {pending ? '正在提炼…' : '同意发送以上正文'}
      </button>
      {failed && <p role="alert">提炼失败，原草稿未变。</p>}
      {result && (
        <>
          <pre>{result}</pre>
          <button
            className="model-button"
            type="button"
            onClick={() => {
              change({ ...draft, body: result });
              set('');
            }}
          >
            用建议替换草稿正文
          </button>
        </>
      )}
    </details>
  );
}
export function Editor(props: Props) {
  const { draft, change, busy, mutate } = props;
  const { title, body, source, operation, applicability = '', base } = draft;
  const global = draft.kind === 'knowledge';
  const similar = useSimilar(draft, props.projectId);
  function save() {
    const fields = { title, body, source, operation, base: target(base) };
    if (!global)
      return mutate({
        ...fields,
        action: 'save',
        tags: draft.tags,
        pinned: draft.pinned,
      });
    if (
      !window.confirm(
        `确认向所有项目发布「${title}」？${draft.merge ? `同时使「${draft.merge.title}」失效。` : ''}请确认已核对适用条件、重复、冲突并移除敏感信息。`,
      )
    )
      return;
    mutate({
      ...fields,
      action: 'publish',
      approved: true,
      abstract: draft.abstract,
      applicability,
      merge: target(draft.merge),
    });
  }
  return (
    <fieldset className="model-form" disabled={busy}>
      <h3>
        {global ? '全局知识候选 · 待审核' : '未保存草稿'}{' '}
        {base && `· 基于 v${base.version}`}
      </h3>
      {global && (
        <>
          <p>
            所有项目的 Agent
            默认可检索知识并将结果发送给模型。请先移除路径、客户标识、凭据和无关原文。
          </p>
          <p>
            来源：
            {source
              ? 'sessionId' in source
                ? `会话 ${source.sessionId} · ${source.messageId}`
                : `项目笔记 ${source.id} v${source.version}`
              : base?.protectedSource
                ? '仅原项目可核对'
                : '手动创建'}
          </p>
        </>
      )}
      <input
        aria-label="资料标题"
        placeholder="标题"
        maxLength={160}
        value={title}
        onChange={(e) => change({ ...draft, title: e.target.value })}
      />
      <textarea
        aria-label="Markdown 正文"
        placeholder="Markdown 正文"
        rows={12}
        maxLength={128000}
        value={body}
        onChange={(e) => change({ ...draft, body: e.target.value })}
      />
      {body.length > 128000 && (
        <p role="alert">正文超过 128000 字，请缩小范围。</p>
      )}
      {global ? (
        <>
          <input
            aria-label="知识摘要"
            placeholder="知识摘要（可选，供检索时判断）"
            maxLength={160}
            value={draft.abstract ?? ''}
            onChange={(e) => change({ ...draft, abstract: e.target.value })}
          />
          <input
            aria-label="适用条件"
            placeholder="适用条件（必填）"
            maxLength={512}
            value={applicability}
            onChange={(e) =>
              change({ ...draft, applicability: e.target.value })
            }
          />
          <Assist {...props} />
          <Similar {...props} result={similar} />
        </>
      ) : (
        <>
          <input
            aria-label="标签"
            placeholder="标签（逗号分隔）"
            maxLength={256}
            value={draft.tags ?? ''}
            onChange={(e) => change({ ...draft, tags: e.target.value })}
          />
          <button
            type="button"
            className="model-button"
            aria-pressed={!!draft.pinned}
            onClick={() => change({ ...draft, pinned: !draft.pinned })}
          >
            置顶
          </button>
        </>
      )}
      <div className="model-actions">
        <button
          type="button"
          className="model-button model-primary"
          disabled={
            !title.trim() ||
            !body.trim() ||
            body.length > 128000 ||
            (global && (!applicability.trim() || !similar))
          }
          onClick={save}
        >
          {global ? '审核并确认发布' : '保存笔记'}
        </button>
        {base && (
          <button
            type="button"
            className="model-button"
            onClick={() =>
              change({
                ...draft,
                base: undefined,
                source: undefined,
                merge: undefined,
                operation: crypto.randomUUID(),
              })
            }
          >
            {global ? '转为新候选' : '转为新笔记'}
          </button>
        )}
        <button type="button" className="model-button" onClick={() => change()}>
          {global ? '取消发布' : '放弃草稿'}
        </button>
      </div>
    </fieldset>
  );
}
