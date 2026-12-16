import { Play, Square } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { useStore } from 'zustand';
import {
  type ChatChoice,
  levelsFor,
  type Thinking,
} from '../../../shared/chat';
import type { ModelSnapshot } from '../../../shared/models';
import { ProjectWelcome, type ProjectWelcomeProps } from './ProjectWelcome';
import { type ChatStore, emptyThread } from './store';
import { Timeline } from './Timeline';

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
export function Conversation({
  chat,
  models,
  ready,
  configure,
  ...welcome
}: ProjectWelcomeProps & {
  chat: ChatStore;
  models?: ModelSnapshot;
  ready: boolean;
  configure: () => void;
}) {
  const projectId = welcome.project.id;
  const thread = useStore(
    chat.store,
    (state) => state.threads[projectId] ?? emptyThread,
  );
  const catalog = useStore(chat.store, (state) => state.catalog);
  const { draft, run, snapshot, error, choice } = thread;
  const isBlank =
    thread.sessionId === null &&
    snapshot?.state === 'idle' &&
    !snapshot.messages.length &&
    !run;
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
          {isBlank && <ProjectWelcome {...welcome} />}
          {snapshot?.truncated && (
            <p className="chat-hint">显示最近 100 条记录</p>
          )}
          <Timeline
            messages={snapshot?.messages ?? []}
            run={run}
            modelId={choice?.modelId}
          />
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
        {selected?.kind === 'openai_compatible' && (
          <p className="chat-hint">
            兼容网关的思考档位取决于模型支持；关闭时不发送强度参数。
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
            placeholder={isBlank ? '随心输入' : '和 Lure 一起工作'}
            rows={2}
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
            <div className="chat-picker chat-model">
              <select
                aria-label="模型"
                disabled={!!run || !catalog || !snapshot || !options.length}
                value={selected ? choiceKey(selected) : ''}
                onChange={(event) => {
                  const model = options.find(
                    (option) => choiceKey(option) === event.target.value,
                  );
                  if (!model || !catalog) return;
                  const supported = levelsFor(
                    catalog,
                    model.kind,
                    model.modelId,
                  );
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
            </div>
            <div className="chat-picker chat-thinking">
              <select
                aria-label="思考强度"
                title="思考强度"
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
                    {labels[level]}
                  </option>
                ))}
              </select>
            </div>
            {run ? (
              <button
                aria-label="停止生成"
                className="chat-submit chat-stop"
                type="button"
                disabled={run.stopping || run.action === 'discard'}
                onClick={() => void chat.stop(projectId)}
              >
                <Square size={13} fill="currentColor" aria-hidden="true" />
              </button>
            ) : (
              <button
                aria-label="发送消息"
                className="chat-submit"
                type="submit"
                disabled={!canSend}
              >
                <Play fill="currentColor" size={12} aria-hidden="true" />
              </button>
            )}
          </div>
        </form>
      </div>
    </div>
  );
}
