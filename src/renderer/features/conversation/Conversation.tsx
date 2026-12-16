import { ArrowUp, MessageSquare, Square } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { useStore } from 'zustand';
import {
  type ChatChoice,
  type ChatSnapshot,
  levelsFor,
  type Thinking,
} from '../../../shared/chat';
import type { ModelSnapshot } from '../../../shared/models';
import { type ChatStore, emptyThread } from './store';

const labels: Record<Thinking, string> = {
  off: '关闭',
  minimal: '最低',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '极高',
  max: '最高',
};
function choiceKey(choice: Pick<ChatChoice, 'providerId' | 'modelId'>) {
  return JSON.stringify([choice.providerId, choice.modelId]);
}
function Message({ message }: { message: ChatSnapshot['messages'][number] }) {
  if (message.role !== 'tool')
    return (
      <article className={`chat-message ${message.role}`}>
        <h3>{message.role === 'user' ? '你' : (message.modelId ?? '助手')}</h3>
        <div>{message.text}</div>
      </article>
    );
  const title = (
    <>
      <strong>
        {
          { read: '读取', edit: '修改', write: '写入', bash: '执行' }[
            message.name
          ]
        }
      </strong>{' '}
      <code>{message.path}</code>{' '}
      <span>
        {message.status === 'failed' ? '失败：' : ''}
        {message.text}
      </span>
    </>
  );
  return (
    <article className="file-record" data-status={message.status}>
      {message.preview !== undefined ? (
        <details>
          <summary>{title}</summary>
          <pre>{message.preview || '（空内容）'}</pre>
        </details>
      ) : (
        title
      )}
    </article>
  );
}
export function Conversation({
  projectId,
  chat,
  models,
  ready,
  configure,
}: {
  projectId: string;
  chat: ChatStore;
  models?: ModelSnapshot;
  ready: boolean;
  configure: () => void;
}) {
  const thread = useStore(
    chat.store,
    (state) => state.threads[projectId] ?? emptyThread,
  );
  const catalog = useStore(chat.store, (state) => state.catalog);
  const { draft, run, snapshot, error, choice } = thread;
  const input = useRef<HTMLTextAreaElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  useEffect(() => {
    if (thread.focusRequest && thread.sessionId === null)
      input.current?.focus();
  }, [thread.focusRequest, thread.sessionId]);
  useEffect(() => {
    if (thread.sessionId !== undefined) {
      follow.current = true;
      const box = log.current;
      if (box) box.scrollTop = box.scrollHeight;
    }
  }, [thread.sessionId]);
  useEffect(() => {
    void chat.load(projectId);
  }, [chat, projectId]);
  useEffect(() => {
    const box = log.current;
    if (!box || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (follow.current) box.scrollTop = box.scrollHeight;
    });
    if (box.firstElementChild) observer.observe(box.firstElementChild);
    return () => observer.disconnect();
  }, []);
  const options = (models?.providers ?? []).flatMap((provider) => {
    if (
      !provider.enabled ||
      !['saved', 'expired'].includes(provider.credential)
    )
      return [];
    return provider.models
      .filter((m) => m.enabled && (m.manual || !m.missing))
      .map((m) => ({
        providerId: provider.id,
        modelId: m.id,
        kind: provider.kind,
        label: `${provider.name} · ${m.id}`,
      }));
  });
  const selected = choice
    ? options.find((o) => choiceKey(o) === choiceKey(choice))
    : undefined;
  const levels =
    selected && catalog
      ? levelsFor(catalog, selected.kind, selected.modelId)
      : [];
  const active = !!choice && levels.includes(choice.thinking);
  const canSend =
    ready &&
    snapshot &&
    snapshot.state !== 'recovery' &&
    !run &&
    active &&
    !!draft.trim();
  function send() {
    if (!canSend || !choice) return;
    follow.current = true;
    void chat.send(projectId, choice);
  }
  return (
    <div className="conversation-body">
      <div
        ref={log}
        className="chat-log"
        onScroll={(event) => {
          const box = event.currentTarget;
          follow.current =
            box.scrollHeight - box.clientHeight - box.scrollTop < 60;
        }}
      >
        <div
          className="chat-transcript"
          role="log"
          aria-label="对话消息"
          aria-live="polite"
        >
          {thread.loading && <p role="status">正在加载对话…</p>}
          {snapshot && !snapshot.messages.length && !run && (
            <div className="conversation-empty">
              <MessageSquare size={28} aria-hidden="true" />
              <h2>开始对话</h2>
              <p>选择模型，输入你想讨论的内容。</p>
            </div>
          )}
          {snapshot?.truncated && (
            <p className="chat-hint">显示最近 100 条记录</p>
          )}
          {snapshot?.messages.map((message) => (
            <Message key={message.id} message={message} />
          ))}
          {run && (
            <>
              {!run.action && (
                <article className="chat-message user">
                  <h3>你</h3>
                  <div>{run.text}</div>
                </article>
              )}
              {run.records?.map((message) => (
                <Message key={message.id} message={message} />
              ))}
              <article className="chat-message assistant">
                <h3>{choice?.modelId}</h3>
                <div>
                  {run.partial ||
                    (run.stopping
                      ? '正在停止…'
                      : run.action === 'discard'
                        ? '正在放弃任务…'
                        : run.action === 'resume'
                          ? '正在恢复…'
                          : '正在生成…')}
                </div>
              </article>
            </>
          )}
        </div>
      </div>
      <div className="chat-compose-area">
        {error && (
          <div className="model-actions">
            <p role="alert">{error}</p>
            {!snapshot && (
              <button
                className="model-button"
                type="button"
                onClick={() => void chat.load(projectId)}
              >
                重新加载
              </button>
            )}
          </div>
        )}
        {!run && snapshot?.state === 'failed' && (
          <p role="alert">模型未能完成回复，请检查模型权限、思考强度和网络。</p>
        )}
        {!run && snapshot?.state === 'aborted' && (
          <p role="status">已停止生成。</p>
        )}
        {!run && snapshot?.state === 'recovery' && (
          <div className="model-actions">
            <p role="alert">
              任务意外中断。请先核查文件和命令结果，恢复可能重复执行操作。放弃不会撤销已有更改。
            </p>
            <button
              type="button"
              className="model-button"
              disabled={!snapshot.choice || !snapshot.recoveryId}
              onClick={() => void chat.recover(projectId, 'resume')}
            >
              恢复任务{snapshot.choice ? `（${snapshot.choice.modelId}）` : ''}
            </button>
            <button
              type="button"
              className="model-button"
              disabled={!snapshot.recoveryId}
              onClick={() => void chat.recover(projectId, 'discard')}
            >
              放弃任务
            </button>
          </div>
        )}
        {!options.length ? (
          <button className="chat-configure" type="button" onClick={configure}>
            暂无可用模型，前往模型设置
          </button>
        ) : (
          choice &&
          !active &&
          catalog && <p role="alert">原模型或思考强度不可用，请重新选择。</p>
        )}
        {snapshot?.choice &&
          selected &&
          snapshot.choice.providerId !== selected.providerId && (
            <p className="chat-hint">
              发送后，本次对话的上下文也会提供给新选的模型服务商。
            </p>
          )}
        <form
          className="chat-composer"
          onSubmit={(event) => {
            event.preventDefault();
            send();
          }}
        >
          <textarea
            ref={input}
            aria-label="消息"
            placeholder="输入消息，Enter 发送，Shift + Enter 换行"
            rows={3}
            maxLength={64000}
            value={draft}
            readOnly={!!run}
            onChange={(event) =>
              chat.patch(projectId, { draft: event.target.value })
            }
            onKeyDown={(event) => {
              if (
                event.key === 'Enter' &&
                !event.shiftKey &&
                !event.nativeEvent.isComposing &&
                event.nativeEvent.keyCode !== 229
              ) {
                event.preventDefault();
                if (!event.repeat) send();
              }
            }}
          />
          <div className="chat-controls">
            <select
              aria-label="模型"
              className="chat-model"
              disabled={!!run || !catalog || !snapshot || !options.length}
              value={selected ? choiceKey(selected) : ''}
              onChange={(event) => {
                const model = options.find(
                  (option) => choiceKey(option) === event.target.value,
                );
                if (!model || !catalog) return;
                const supported = levelsFor(catalog, model.kind, model.modelId);
                const thinking =
                  choice && supported.includes(choice.thinking)
                    ? choice.thinking
                    : (supported[0] ?? 'off');
                chat.patch(projectId, {
                  choice: {
                    providerId: model.providerId,
                    modelId: model.modelId,
                    thinking,
                  },
                  error: undefined,
                });
              }}
            >
              <option value="" disabled>
                选择模型
              </option>
              {options.map((option) => (
                <option key={choiceKey(option)} value={choiceKey(option)}>
                  {option.label}
                </option>
              ))}
            </select>
            <select
              aria-label="思考强度"
              disabled={
                !!run ||
                !choice ||
                !levels.length ||
                (levels.length === 1 && active)
              }
              value={active ? choice?.thinking : ''}
              onChange={(event) => {
                const level = levels.find(
                  (value) => value === event.target.value,
                );
                if (level && choice)
                  chat.patch(projectId, {
                    choice: { ...choice, thinking: level },
                  });
              }}
            >
              {!active && (
                <option value="" disabled>
                  思考强度
                </option>
              )}
              {levels.map((level) => (
                <option key={level} value={level}>
                  思考：{labels[level]}
                </option>
              ))}
            </select>
            {run ? (
              <button
                aria-label="停止生成"
                className="chat-submit"
                type="button"
                disabled={run.stopping || run.action === 'discard'}
                onClick={() => void chat.stop(projectId)}
              >
                <Square size={16} aria-hidden="true" />
              </button>
            ) : (
              <button
                aria-label="发送消息"
                className="chat-submit"
                type="submit"
                disabled={!canSend}
              >
                <ArrowUp size={19} aria-hidden="true" />
              </button>
            )}
          </div>
        </form>
        {selected?.kind === 'openai_compatible' && (
          <p className="chat-hint">
            兼容网关的思考档位取决于模型支持；关闭时不发送强度参数。
          </p>
        )}
      </div>
    </div>
  );
}
