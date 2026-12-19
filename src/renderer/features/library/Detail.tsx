import { Markdown } from '../../../../plugins/markdown/web';
import type { LibraryAction, Material } from '../../../shared/library';
import type { ChatStore } from '../conversation/store';
import { Revisions, SourceLink } from './Organization';
import { Cite } from './References';
export function Detail({
  view,
  busy,
  projectId,
  chat,
  close,
  back,
  edit,
  distill,
  showNote,
  mutate,
}: {
  view: Material;
  busy: boolean;
  projectId: string;
  chat: ChatStore;
  close: () => void;
  back: () => void;
  edit: () => void;
  distill: () => void;
  showNote: (item: Material) => void;
  mutate: (input: LibraryAction) => void;
}) {
  const global = view.kind === 'knowledge';
  function remove() {
    const prompt = global
      ? '确定将此知识标记失效？所有项目均不再检索和引用。'
      : view.removed
        ? '永久删除此笔记及其全部历史和引用记录？无法撤销。本地草稿和已发送的对话内容将保留。'
        : '移入回收站？全部历史正文仍保存在本机。';
    if (window.confirm(prompt))
      mutate({
        action: view.removed ? 'purge' : 'remove',
        id: view.id,
        version: view.version,
      });
  }
  return (
    <>
      <div className="model-actions">
        <button
          className="library-link"
          type="button"
          disabled={busy}
          onClick={back}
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
          <button
            type="button"
            className="model-button"
            disabled={busy}
            onClick={edit}
          >
            编辑
          </button>
        )}
        {global ? (
          <button
            className="model-button model-danger"
            disabled={busy}
            type="button"
            onClick={remove}
          >
            标记失效
          </button>
        ) : (
          <details className="library-more">
            <summary>更多操作</summary>
            <div className="model-actions">
              <button
                type="button"
                className="library-link"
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
                  disabled={busy}
                  onClick={distill}
                >
                  提炼为全局知识
                </button>
              )}
              <button
                className="model-button model-danger"
                disabled={busy}
                type="button"
                onClick={remove}
              >
                {view.removed ? '永久删除' : '删除'}
              </button>
            </div>
          </details>
        )}
      </div>
      <h2>{view.title}</h2>
      <p>
        {view.author === 'agent' ? 'Agent' : '用户'} · v{view.version} · 创建于{' '}
        {new Date(view.created).toLocaleString()} · 更新于{' '}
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
      <Markdown text={view.body} />
      {view.source && (
        <SourceLink
          key={view.id}
          source={view.source}
          chat={chat}
          projectId={projectId}
          close={close}
          showNote={showNote}
        />
      )}
      {!global && (
        <>
          <Revisions
            action="citations"
            item={view}
            projectId={projectId}
            mutate={mutate}
            busy={busy}
          />
          <Revisions
            key={`history:${view.id}:${view.version}`}
            item={view}
            projectId={projectId}
            mutate={mutate}
            busy={busy}
          />
        </>
      )}
      {!view.removed && (
        <Cite
          key={['cite', view.id].join(':')}
          item={view}
          chat={chat}
          projectId={projectId}
          close={close}
        />
      )}
    </>
  );
}
