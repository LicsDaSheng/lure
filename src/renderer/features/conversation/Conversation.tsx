import { CircleAlert, ListPlus, Play, Square } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from 'react';
import { useStore } from 'zustand';
import { AgentBar } from '../../../../plugins/subagents/web';
import type { LoadToolDetail } from '../../../../plugins/tools/contract';
import { Expansion } from '../../../../plugins/tools/expansion';
import type {
  ChatChoice,
  ChatSnapshot,
  ImageRef,
  QueuedMessage,
} from '../../../shared/chat';
import type { FileScope } from '../../../shared/files';
import type { TranscriptDetail } from '../../../shared/ipc';
import type { ModelSnapshot } from '../../../shared/models';
import { SkillChips } from '../environment/SkillChips';
import { WorkspaceTools } from '../environment/WorkspaceTools';
import { ReferenceChips } from '../library/References';
import { useModelPreferences } from '../models/model-preferences';
import type { Position } from '../workbench/tabs';
import { TaskControls } from './AgentTasks';
import { ChatFiles } from './ChatFiles';
import { DraftImages, LoadImage, pasteImages } from './ChatImages';
import { ContextStatus } from './ContextStatus';
import { ConversationNavigator } from './ConversationNavigator';
import { ConversationViews, isTranscriptControl } from './ConversationViews';
import type { ConversationModel } from './conversation-model';
import { MessageQueue } from './MessageQueue';
import { defaultChoice, ModelPicker, modelGroups } from './ModelPicker';
import { modelFailureMessage, RetryNotice } from './ModelRetry';
import { ProjectStatus } from './ProjectStatus';
import { ProjectWelcome, type ProjectWelcomeProps } from './ProjectWelcome';
import { SubagentView } from './SubagentView';
import { type ChatStore, emptyThread, stopMessages } from './store';
import { Timeline } from './Timeline';
import { atBottom } from './useConversationNavigator';

function failureMessage(snapshot: ChatSnapshot) {
  const { failure, turns } = snapshot;
  if (!failure) return '任务未完成，未收到具体失败原因。';
  return {
    turn_limit: `已达到工具调用上限${turns ? `（${turns} 轮）` : ''}。可从已有结果继续。`,
    model_error: modelFailureMessage(snapshot),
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
  position,
  fileScope,
  workspaceRoot,
  ...welcome
}: ProjectWelcomeProps & {
  position?: Position;
  fileScope?: FileScope;
  workspaceRoot?: string;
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
  const { draft, attachments, model, snapshot, error, sessionId } = thread;
  const { run } = model;
  const skills = thread.skills ?? [];
  const agents = run?.agents ?? snapshot?.agents ?? [];
  const selectedAgent = agents.find((a) => a.id === thread.agentId);
  const openAgent = useCallback(
    (id: number) =>
      chat.patch(projectId, { agentId: id === 1 ? undefined : id }),
    [projectId, chat],
  );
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
  const pendingWorkspace =
    (isBlank || thread.unsaved) && thread.workspace?.kind === 'new';
  const pickerId = useId();
  const input = useRef<HTMLTextAreaElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const autoTop = useRef<number | undefined>(undefined);
  const followBottom = useCallback((box: HTMLElement) => {
    box.scrollTop = box.scrollHeight;
    // 记录浏览器实际停留的位置。下一帧内容可能早于本次 scroll 事件到达。
    autoTop.current = box.scrollTop;
  }, []);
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
  const restored = useRef<Position | undefined>(undefined);
  useLayoutEffect(() => {
    const box = log.current;
    const saved = anchor.current;
    anchor.current = null;
    if (!box || !snapshot) return;
    if (position && restored.current !== position) {
      restored.current = position;
      if (position.top !== undefined) {
        follow.current = false;
        box.scrollTop = position.top;
        return;
      }
    }
    if (!saved) {
      // A committed answer can add an entire action row before ResizeObserver
      // runs. Follow it before the previous scroll event observes the new gap.
      if (follow.current) followBottom(box);
      return;
    }
    // 只补偿原首条消息上方新增的高度，不计入加载期间底部流式输出的增长。
    // 工具摘要可能占用多条记录，不能再按消息下标查找 DOM。
    const entry = Array.from(
      box.querySelectorAll<HTMLElement>('.chat-turn > article'),
    ).find((item) => item.dataset.messageId === saved.id);
    if (entry) box.scrollTop += entry.offsetTop - saved.top;
  }, [snapshot, position, followBottom]);
  useEffect(() => {
    if (thread.focusRequest) input.current?.focus();
  }, [thread.focusRequest]);
  const visibleSession = selectedAgent ? undefined : sessionId;
  useLayoutEffect(() => {
    if (visibleSession !== undefined) {
      follow.current = position?.top === undefined;
      const box = log.current;
      if (box) {
        if (position?.top !== undefined) box.scrollTop = position.top;
        else followBottom(box);
      }
    }
    return () => {
      anchor.current = null;
      autoTop.current = undefined;
      jumping.current = false;
      highlight.current?.();
    };
  }, [visibleSession, position, followBottom]);
  useEffect(() => {
    void chat.load(projectId);
  }, [chat, projectId]);
  useEffect(() => {
    const box = log.current;
    if (selectedAgent?.id || !box || typeof ResizeObserver === 'undefined')
      return;
    const observer = new ResizeObserver(() => {
      if (follow.current) followBottom(box);
    });
    observer.observe(box);
    if (box.firstElementChild) observer.observe(box.firstElementChild);
    return () => observer.disconnect();
  }, [selectedAgent?.id, followBottom]);
  useLayoutEffect(() => {
    const id = thread.sourceMessage;
    if (!id) return;
    const answer = Array.from(
      log.current?.querySelectorAll<HTMLElement>('.chat-answer') ?? [],
    ).find((el) => el.dataset.messageId === id);
    if (!answer) return;
    follow.current = false;
    const frame = requestAnimationFrame(() => {
      answer.scrollIntoView({ block: 'center' });
      answer.dataset.source = 'true';
    });
    const timeout = window.setTimeout(
      () => chat.patch(projectId, { sourceMessage: undefined }),
      3000,
    );
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timeout);
      delete answer.dataset.source;
    };
  }, [thread.sourceMessage, chat, projectId]);
  const { isDefault, isFavorite } = useModelPreferences();
  const groups = useMemo(
    () => modelGroups(models, catalog, isFavorite),
    [models, catalog, isFavorite],
  );
  const preferred =
    isBlank && thread.pendingDefault
      ? defaultChoice(groups, isDefault)
      : undefined;
  const choice = preferred ?? thread.choice;
  useLayoutEffect(() => {
    if (preferred && chat.store.getState().threads[projectId] === thread)
      chat.patch(projectId, { choice: preferred });
  }, [chat, projectId, thread, preferred]);
  const selected = groups
    .find((group) => group.id === choice?.providerId)
    ?.models.find((model) => model.modelId === choice?.modelId);
  const active =
    !!choice &&
    !!selected &&
    selected.levels.includes(choice.thinking) &&
    (!choice.fastMode || selected.fast);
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
  const taskControls = useMemo(
    () => ({
      agents: new Map(agents.map((agent) => [agent.id, agent])),
      stop:
        canQueue && !thread.managing
          ? (id: number) =>
              void chat.agent(projectId, { mode: 'agent', action: 'stop', id })
          : undefined,
    }),
    [agents, canQueue, thread.managing, chat, projectId],
  );
  const vision = selected?.vision;
  const canSend =
    ready &&
    (!attachments.length || vision === true) &&
    attachments.every((item) => item.image) &&
    (!pendingWorkspace || !skills.length) &&
    (!!draft.trim() || attachments.length > 0 || skills.length > 0) &&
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
  if (selectedAgent && sessionId)
    return (
      <SubagentView
        key={`${sessionId}:${selectedAgent.id}`}
        agent={selectedAgent}
        agents={agents}
        position={position}
        chat={chat}
        sessionId={sessionId}
        projectId={projectId}
        detail={detail}
        ready={ready}
        open={openAgent}
      />
    );
  const collaborative = !!run && agents.some((row) => row.state === 'working');
  const modelFailure =
    !run && snapshot?.state === 'failed' && snapshot.failure === 'model_error';
  const canSwitch = groups.some((group) =>
    group.models.some((item) => item !== selected),
  );
  return (
    <ConversationViews
      openAgent={openAgent}
      model={model}
      modelFailure={modelFailure ? modelFailureMessage(snapshot) : undefined}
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
          if (!isTranscriptControl(event.target)) return;
          follow.current = false;
          if (position) position.top = event.currentTarget.scrollTop;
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
          const automatic = autoTop.current === box.scrollTop;
          autoTop.current = undefined;
          follow.current =
            atBottom(box) ||
            (follow.current &&
              (automatic ||
                box.scrollHeight - box.clientHeight - box.scrollTop < 60));
          if (position && snapshot)
            position.top = follow.current ? undefined : box.scrollTop;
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
            <Expansion.Provider value={position?.expanded}>
              <TaskControls.Provider value={taskControls}>
                <Timeline
                  key={sessionId}
                  loadDetail={loadDetail}
                  detail={detail}
                  model={model}
                  modelId={choice?.modelId}
                />
              </TaskControls.Provider>
            </Expansion.Provider>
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
        <RetryNotice
          key={`retry:${sessionId}`}
          model={model}
          completed={
            !error && snapshot?.state === 'idle' && !snapshot.stopReason
          }
        />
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
          <div
            className={modelFailure ? 'chat-model-failure' : 'model-actions'}
          >
            <p role="alert">
              {modelFailure && <CircleAlert size={15} aria-hidden="true" />}
              {failureMessage(snapshot)}
            </p>
            {modelFailure && snapshot.continueId && (
              <p>可以从已有结果继续，无需重新发送消息。</p>
            )}
            <div className="model-actions">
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
                  {modelFailure ? '重试并继续' : '继续执行'}
                </button>
              )}
              {modelFailure && canSwitch && (
                <button
                  type="button"
                  className="model-button"
                  popoverTarget={pickerId}
                  aria-haspopup="dialog"
                  disabled={!catalog}
                >
                  切换模型
                </button>
              )}
              {modelFailure &&
                !!groups.length &&
                (!canSwitch || snapshot.modelError === 'auth') && (
                  <button
                    type="button"
                    className="model-button"
                    onClick={configure}
                  >
                    前往模型设置
                  </button>
                )}
            </div>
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
              恢复任务
              {snapshot.choice ? `（${snapshot.choice.modelId}）` : ''}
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
        {!groups.length ? (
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
        {selected?.fast && choice?.fastMode && (
          <p className="chat-hint" role="status">
            快速模式会消耗更多额度，实际速度取决于模型和账号权限。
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
        {!!agents.length && <AgentBar agents={agents} open={openAgent} />}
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
          <WorkspaceTools
            key={`${sessionId}:${thread.workspace?.kind === 'existing' ? thread.workspace.id : thread.workspace?.kind}`}
            project={welcome.project}
            sessionId={thread.unsaved ? null : sessionId}
            workspace={thread.workspace}
            input={input}
            draft={draft}
            change={(draft) => chat.patch(projectId, { draft })}
            skills={skills}
            selectSkill={(skill, draft) =>
              chat.compose(projectId, {
                draft,
                skills: [...skills, { ...skill }],
              })
            }
          />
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
        {pendingWorkspace && (
          <p className="chat-hint">
            首次发送时创建独立分支，不包含未提交的修改。
          </p>
        )}
        {thread.attachmentError && <p role="alert">{thread.attachmentError}</p>}
        {attachments.length > 0 && selected && catalog && vision !== true && (
          <p role="alert">
            {vision === undefined
              ? '当前 Agent 未返回图片能力信息，请完全退出并重新启动 Lure。'
              : selected.kind === 'openai_compatible'
                ? '当前模型未开启图片输入。如果模型支持视觉，请在「模型设置」中打开网关，点击模型右侧的「···」开启图片输入。'
                : '当前模型不支持图片输入，请切换至支持视觉的模型。'}
          </p>
        )}
        {collaborative && run.mainIdle && !run.stopping && (
          <p className="sr-only" role="status">
            子代理在后台运行，可继续向主对话发送消息。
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
            key={sessionId}
            chat={chat}
            projectId={projectId}
            model={selected?.label}
          />
          {skills.length > 0 && (
            <SkillChips
              key={`skills:${sessionId}`}
              skills={skills}
              remove={(skill) =>
                chat.compose(projectId, {
                  skills: skills.filter((item) => item !== skill),
                })
              }
            />
          )}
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
                ? run.mainIdle
                  ? '继续主对话'
                  : `Enter 补充当前任务，${shortcut} 后续执行`
                : thread.references?.length
                  ? '你想让 Lure 根据引用的资料做什么？'
                  : pendingWorkspace
                    ? '首次发送后可用 @ 选择文件或 Skill'
                    : isBlank
                      ? '随心输入，@ 选择文件或 Skill'
                      : '和 Lure 一起工作，@ 选择文件或 Skill'
            }
            rows={2}
            maxLength={64000}
            value={draft}
            onChange={(event) =>
              chat.patch(projectId, {
                draft: event.target.value,
                attachmentError: undefined,
              })
            }
            onKeyDown={(event) => {
              if (
                !event.defaultPrevented &&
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
            <ChatFiles
              key={`${projectId}:${sessionId}:${fileScope?.workspaceId}`}
              chat={chat}
              input={input}
              scope={
                sessionId === undefined || thread.loading
                  ? undefined
                  : fileScope
              }
              root={workspaceRoot}
              remote={welcome.project.machine?.name}
            />
            <ModelPicker
              key={sessionId}
              id={pickerId}
              groups={groups}
              selected={selected}
              choice={choice}
              recovery={snapshot?.state === 'recovery'}
              disabled={!!run || !catalog || !snapshot || !groups.length}
              change={(choice) =>
                chat.patch(projectId, {
                  choice,
                  error: undefined,
                })
              }
            />
            {collaborative && !run.mainIdle && (
              <button
                type="button"
                className="agent-stop-main"
                disabled={run.stopping || thread.managing}
                onClick={() =>
                  void chat.agent(projectId, {
                    mode: 'agent',
                    action: 'stopMain',
                  })
                }
              >
                仅停主任务
              </button>
            )}
            {run && (
              <button
                aria-label={
                  collaborative
                    ? '停止全部'
                    : run.action === 'compact'
                      ? '停止压缩'
                      : '停止生成'
                }
                title={
                  run.action === 'compact'
                    ? '停止压缩上下文'
                    : collaborative
                      ? '停止全部代理并撤回待处理消息'
                      : '停止当前任务并撤回待处理消息'
                }
                className={
                  collaborative ? 'agent-stop-all' : 'chat-submit chat-stop'
                }
                type="button"
                disabled={run.stopping || run.action === 'discard'}
                onClick={() => void chat.stop(projectId)}
              >
                <Square
                  size={collaborative ? 10 : 13}
                  fill="currentColor"
                  aria-hidden="true"
                />
                {collaborative && '停止全部'}
              </button>
            )}
            {run && !run.mainIdle && run.action !== 'compact' && (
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
              aria-label={run && !run.mainIdle ? '发送补充消息' : '发送消息'}
              title={
                run && !run.mainIdle ? '补充当前任务（Enter）' : '发送消息'
              }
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
