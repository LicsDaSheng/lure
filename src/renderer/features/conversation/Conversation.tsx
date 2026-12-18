import { ListPlus, Play, Square } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
} from 'react';
import { useStore } from 'zustand';
import type { LoadToolDetail } from '../../../../plugins/tools/contract';
import {
  type ChatChoice,
  type ChatSnapshot,
  type ImageRef,
  levelsFor,
  type QueuedMessage,
  supportsImages,
  type Thinking,
} from '../../../shared/chat';
import type { TranscriptDetail } from '../../../shared/ipc';
import type { ModelSnapshot } from '../../../shared/models';
import { ReferenceChips } from '../library/References';
import { DraftImages, LoadImage, pasteImages } from './ChatImages';
import { ContextStatus } from './ContextStatus';
import { ConversationNavigator } from './ConversationNavigator';
import { ConversationViews } from './ConversationViews';
import type { ConversationModel } from './conversation-model';
import { MessageQueue } from './MessageQueue';
import { ProjectStatus } from './ProjectStatus';
import { ProjectWelcome, type ProjectWelcomeProps } from './ProjectWelcome';
import { type ChatStore, emptyThread, stopMessages } from './store';
import { Timeline } from './Timeline';
import { atBottom } from './useConversationNavigator';

function failureMessage({ failure, turns }: ChatSnapshot) {
  if (!failure) return '任务未完成，未收到具体失败原因。';
  return {
    turn_limit: `已达到工具调用上限${turns ? `（${turns} 轮）` : ''}。可从已有结果继续。`,
    model_error: '模型服务请求失败，未能完成回复。',
    context_overflow:
      '请求超出模型上下文限制。请尝试手动压缩、切换到更大窗口的模型，或新建对话。',
    no_model: '所选模型不可用，请重新选择模型。',
    reset: '对话已重置，任务已结束。',
    faulted: '任务执行出错，请核查已执行的操作。',
    orphaned: '无法加载任务，请核查已执行的操作。',
    interrupted: '任务执行中断，请核查已执行的操作。',
    restart_limit: '已达到任务重启次数上限。',
    nothing_to_answer: '当前对话没有待回复的内容。',
  }[failure];
}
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
function LiveQueue({
  model,
  disabled,
  withdraw,
}: {
  model: ConversationModel;
  disabled: boolean;
  withdraw: (id: string) => void;
}) {
  const items = useSyncExternalStore(model.queue.subscribe, model.queue.read);
  return items?.length ? (
    <MessageQueue items={items} disabled={disabled} withdraw={withdraw} />
  ) : null;
}

export function Conversation({
  chat,
  detail,
  models,
  ready,
  configure,
  ...welcome
}: ProjectWelcomeProps & {
  chat: ChatStore;
  detail: TranscriptDetail;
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
  const { draft, attachments, model, snapshot, error, choice, sessionId } =
    thread;
  const { run } = model;
  const loadImage = useCallback(
    async (ref: ImageRef) => {
      if (!sessionId) throw Error('会话不存在');
      return chat.readImage(projectId, sessionId, ref);
    },
    [chat, projectId, sessionId],
  );
  const loadDetail = useCallback<LoadToolDetail>(
    async (request) => {
      if (!sessionId) throw Error('会话不存在');
      return chat.source.toolDetail(projectId, sessionId, request);
    },
    [chat.source, projectId, sessionId],
  );
  const isBlank =
    thread.sessionId === null &&
    snapshot?.state === 'idle' &&
    !snapshot.messages.length &&
    !run;
  const input = useRef<HTMLTextAreaElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const jumping = useRef(false);
  const highlight = useRef<() => void>(undefined);
  const anchor = useRef<{ id: string; top: number } | null>(null);
  const jumpTo = useCallback((id: string) => {
    const box = log.current;
    if (!box) return;
    const turn = Array.from(
      box.querySelectorAll<HTMLElement>('.chat-turn'),
    ).find((item) => item.dataset.turnId === id);
    if (!turn) return;
    highlight.current?.();
    follow.current = false;
    const top = Math.max(
      0,
      Math.min(turn.offsetTop, box.scrollHeight - box.clientHeight),
    );
    jumping.current = Math.abs(top - box.scrollTop) >= 1;
    turn.dataset.highlighted = 'true';
    // Let a long smooth scroll finish before timing the highlight. A no-op scroll
    // has no scrollend, and an interrupted scroll may never reach its target.
    const clear = () => {
      window.clearTimeout(timeout);
      box.removeEventListener('scrollend', arrived);
      jumping.current = false;
      delete turn.dataset.highlighted;
      highlight.current = undefined;
    };
    const arrived = () => {
      jumping.current = false;
      window.clearTimeout(timeout);
      timeout = window.setTimeout(clear, 1200);
    };
    let timeout = window.setTimeout(clear, jumping.current ? 3000 : 1200);
    highlight.current = clear;
    if (jumping.current)
      box.addEventListener('scrollend', arrived, { once: true });
    box.scrollTo({
      top,
      behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
        ? 'instant'
        : 'smooth',
    });
  }, []);
  function loadOlder() {
    if (
      snapshot?.olderEntryId === undefined ||
      thread.olderStatus === 'loading'
    )
      return;
    follow.current = false;
    // Prefer a complete turn: pagination may regroup the truncated first one.
    const first =
      log.current?.querySelector<HTMLElement>('.chat-user-message') ??
      log.current?.querySelector<HTMLElement>('.chat-turn > article');
    anchor.current = first?.dataset.messageId
      ? { id: first.dataset.messageId, top: first.offsetTop }
      : null;
    void chat.loadOlder(projectId);
  }
  useLayoutEffect(() => {
    const box = log.current;
    const saved = anchor.current;
    anchor.current = null;
    if (!box || !snapshot) return;
    if (!saved) {
      // A committed answer can add an entire action row before ResizeObserver
      // runs. Follow it before the previous scroll event observes the new gap.
      if (follow.current) box.scrollTop = box.scrollHeight;
      return;
    }
    // 只补偿原首条消息上方新增的高度，不计入加载期间底部流式输出的增长。
    // 工具摘要可能占用多条记录，不能再按消息下标查找 DOM。
    const entry = Array.from(
      box.querySelectorAll<HTMLElement>('.chat-turn > article'),
    ).find((item) => item.dataset.messageId === saved.id);
    if (entry) box.scrollTop += entry.offsetTop - saved.top;
  }, [snapshot]);
  useEffect(() => {
    if (thread.focusRequest && thread.sessionId === null)
      input.current?.focus();
  }, [thread.focusRequest, thread.sessionId]);
  useLayoutEffect(() => {
    if (sessionId !== undefined) {
      follow.current = true;
      const box = log.current;
      if (box) box.scrollTop = box.scrollHeight;
    }
    return () => {
      anchor.current = null;
      jumping.current = false;
      highlight.current?.();
    };
  }, [sessionId]);
  useEffect(() => {
    void chat.load(projectId);
  }, [chat, projectId]);
  useEffect(() => {
    const box = log.current;
    if (!box || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (follow.current) box.scrollTop = box.scrollHeight;
    });
    observer.observe(box);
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
  const shortcut = navigator.platform.startsWith('Mac')
    ? '⌥ Enter'
    : 'Alt + Enter';
  const canQueue =
    ready &&
    !!run &&
    !run.stopping &&
    run.action !== 'discard' &&
    run.action !== 'compact' &&
    !thread.queueing;
  const vision =
    selected && catalog
      ? supportsImages(catalog, selected.kind, selected.modelId)
      : undefined;
  const canSend =
    ready &&
    (!attachments.length || vision === true) &&
    attachments.every((item) => item.image) &&
    (!!draft.trim() || attachments.length > 0) &&
    (run ? canQueue : snapshot && snapshot.state !== 'recovery' && active);
  function send(mode: QueuedMessage['mode'] = 'steer') {
    if (!canSend || (!run && mode === 'followUp')) return;
    follow.current = true;
    if (run) void chat.queue(projectId, { mode, text: draft });
    else if (choice) void chat.send(projectId, choice);
    input.current?.focus();
  }
  const olderLabel =
    thread.olderStatus === 'loading'
      ? '正在加载更早的消息…'
      : thread.olderStatus === 'failed'
        ? '加载失败，点击重试'
        : '加载更早的消息';
  return (
    <ConversationViews
      model={model}
      loadDetail={loadDetail}
      loadImage={loadImage}
      older={
        snapshot?.olderEntryId !== undefined
          ? {
              label: olderLabel,
              loading: thread.olderStatus === 'loading',
              load: loadOlder,
            }
          : undefined
      }
    >
      <div
        ref={log}
        className="chat-log"
        onClickCapture={(event) => {
          if (
            event.target instanceof Element &&
            event.target.closest(
              '.work-entry,.work-activity,.chat-thought,.chat-compaction',
            )
          )
            follow.current = false;
        }}
        onWheel={(event) => {
          if (
            !jumping.current &&
            event.deltaY > 0 &&
            atBottom(event.currentTarget)
          )
            follow.current = true;
        }}
        onScroll={(event) => {
          if (jumping.current) return;
          const box = event.currentTarget;
          follow.current =
            atBottom(box) ||
            (follow.current &&
              box.scrollHeight - box.clientHeight - box.scrollTop < 60);
          if (box.scrollTop <= 100 && !follow.current && !thread.olderStatus)
            loadOlder();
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
          {snapshot?.olderEntryId !== undefined && (
            <button
              type="button"
              className="chat-older"
              disabled={thread.olderStatus === 'loading'}
              onClick={loadOlder}
            >
              {olderLabel}
            </button>
          )}
          <LoadImage.Provider value={loadImage}>
            <Timeline
              key={sessionId}
              loadDetail={loadDetail}
              detail={detail}
              model={model}
              modelId={choice?.modelId}
            />
          </LoadImage.Provider>
        </div>
      </div>
      <ConversationNavigator
        key={sessionId}
        log={log}
        model={model}
        onJump={jumpTo}
      />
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
        {!run && snapshot?.context?.failed && (
          <p role="alert">
            上次上下文压缩失败，未应用该摘要。请检查模型连接后重试。
          </p>
        )}
        {!run &&
          snapshot?.compactResult === 'failed' &&
          !snapshot.context?.failed && (
            <p role="alert">压缩未完成，请核对历史后重试。</p>
          )}
        {!run && snapshot?.compactResult === 'skipped' && (
          <p role="status">保留近期消息后，没有可压缩的早期内容。</p>
        )}
        {!run && snapshot?.compactResult === 'aborted' && (
          <p role="status">已停止压缩上下文。</p>
        )}
        {!run && snapshot?.state === 'failed' && (
          <div className="model-actions">
            <p role="alert">{failureMessage(snapshot)}</p>
            {snapshot.continueId && (
              <button
                type="button"
                className="model-button model-retry"
                disabled={!ready || !active}
                onClick={() => {
                  if (!choice || !snapshot.continueId) return;
                  follow.current = true;
                  void chat.send(projectId, choice, {
                    continueId: snapshot.continueId,
                  });
                }}
              >
                继续执行
              </button>
            )}
          </div>
        )}
        {!run &&
          snapshot?.state !== 'recovery' &&
          !snapshot?.compactResult &&
          (snapshot?.stopReason || snapshot?.state === 'aborted') && (
            <p
              role={
                snapshot.stopReason && snapshot.stopReason !== 'manual'
                  ? 'alert'
                  : 'status'
              }
            >
              {stopMessages[snapshot.stopReason ?? 'manual']}
            </p>
          )}
        {!run && snapshot?.skippedFollowUps && (
          <p role="status">{snapshot.skippedFollowUps} 条后续消息未执行。</p>
        )}
        {!run && snapshot?.state === 'recovery' && (
          <div className="model-actions">
            <p role="alert">
              {snapshot.stopReason
                ? stopMessages[snapshot.stopReason]
                : '任务意外中断。'}
              {snapshot.pendingFollowUps &&
                `尚有 ${snapshot.pendingFollowUps} 条后续消息，恢复后将按顺序执行，放弃则撤回。`}
              请先核查文件和命令结果，恢复可能重复执行操作。放弃不会撤销已有更改。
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
        {run ? (
          <LoadImage.Provider value={loadImage}>
            <LiveQueue
              key={run.id}
              model={model}
              disabled={!canQueue}
              withdraw={(id) =>
                void chat.queue(projectId, { mode: 'withdraw', id })
              }
            />
          </LoadImage.Provider>
        ) : null}
        <ProjectStatus
          key={thread.unsaved ? 'blank' : (sessionId ?? 'blank')}
          project={welcome.project}
          sessionId={thread.unsaved ? null : (sessionId ?? null)}
          workspace={thread.workspace}
          selectWorkspace={
            isBlank || thread.unsaved
              ? (workspace) =>
                  chat.patch(projectId, { workspace, error: undefined })
              : undefined
          }
          running={!!run}
          provider={selected}
        >
          {selected && snapshot && (
            <ContextStatus
              key={sessionId}
              model={model}
              snapshot={snapshot}
              windowSize={
                catalog?.levels.find(
                  (item) =>
                    item.kind === selected.kind &&
                    item.modelId === selected.modelId,
                )?.contextWindow
              }
              sameModel={
                !!snapshot.choice &&
                choiceKey(snapshot.choice) === choiceKey(selected)
              }
              disabled={
                !ready ||
                !active ||
                !sessionId ||
                !!run ||
                snapshot.state === 'recovery'
              }
              compact={() => void chat.compact(projectId)}
            />
          )}
        </ProjectStatus>
        {(isBlank || thread.unsaved) && thread.workspace?.kind === 'new' && (
          <p className="chat-hint">
            首次发送时创建独立分支，不包含未提交的修改。
          </p>
        )}
        {thread.imageError && <p role="alert">{thread.imageError}</p>}
        {attachments.length > 0 && selected && catalog && vision !== true && (
          <p role="alert">
            {vision === undefined
              ? '当前 Agent 未返回图片能力信息，请完全退出并重新启动 Lure。'
              : '当前模型不支持图片输入，请切换至支持视觉的模型。'}
          </p>
        )}
        <form
          className="chat-composer"
          onSubmit={(event) => {
            event.preventDefault();
            send();
          }}
        >
          <ReferenceChips
            chat={chat}
            projectId={projectId}
            model={selected?.label}
          />
          <DraftImages items={attachments} chat={chat} projectId={projectId} />
          <textarea
            ref={input}
            onPaste={(event) => pasteImages(event, chat, projectId)}
            aria-label="消息"
            placeholder={
              run &&
              !run.stopping &&
              run.action !== 'discard' &&
              run.action !== 'compact'
                ? `Enter 补充当前任务，${shortcut} 后续执行`
                : isBlank
                  ? '随心输入'
                  : '和 Lure 一起工作'
            }
            rows={2}
            maxLength={64000}
            value={draft}
            onChange={(event) =>
              chat.patch(projectId, {
                draft: event.target.value,
                imageError: undefined,
              })
            }
            onKeyDown={(event) => {
              if (
                event.key === 'Enter' &&
                !event.shiftKey &&
                !event.nativeEvent.isComposing &&
                event.nativeEvent.keyCode !== 229
              ) {
                event.preventDefault();
                if (!event.repeat) send(event.altKey ? 'followUp' : 'steer');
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
            {run && (
              <button
                aria-label={run.action === 'compact' ? '停止压缩' : '停止生成'}
                title={
                  run.action === 'compact'
                    ? '停止压缩上下文'
                    : '停止当前任务并撤回待处理消息'
                }
                className="chat-submit chat-stop"
                type="button"
                disabled={run.stopping || run.action === 'discard'}
                onClick={() => void chat.stop(projectId)}
              >
                <Square size={13} fill="currentColor" aria-hidden="true" />
              </button>
            )}
            {run && run.action !== 'compact' && (
              <button
                aria-label="后续执行"
                aria-keyshortcuts="Alt+Enter"
                title={`添加到后续任务（${shortcut}）`}
                className="chat-submit chat-follow-up"
                type="button"
                disabled={!canSend}
                onClick={() => send('followUp')}
              >
                <ListPlus size={17} aria-hidden="true" />
              </button>
            )}
            <button
              aria-label={run ? '发送补充消息' : '发送消息'}
              title={run ? '补充当前任务（Enter）' : '发送消息'}
              className="chat-submit"
              type="submit"
              disabled={!canSend}
            >
              <Play fill="currentColor" size={12} aria-hidden="true" />
            </button>
          </div>
        </form>
      </div>
    </ConversationViews>
  );
}
