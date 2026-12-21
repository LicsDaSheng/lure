import { ArrowLeft, Play } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useStore } from 'zustand';
import type { AgentInfo } from '../../../../plugins/subagents/contract';
import { status } from '../../../../plugins/subagents/web';
import type { LoadToolDetail } from '../../../../plugins/tools/contract';
import type { ChatPage, ImageRef } from '../../../shared/chat';
import type { TranscriptDetail } from '../../../shared/ipc';
import { LibraryContext } from '../library/References';
import { LoadImage } from './ChatImages';
import { ConversationViews } from './ConversationViews';
import { ConversationModel } from './conversation-model';
import { type ChatStore, emptyThread } from './store';
import { Timeline } from './Timeline';

// 当前选中的子对话才加载正文。状态栏只需要注册信息、增量和末条记录编号。
export function SubagentView({
  agent,
  chat,
  projectId,
  sessionId,
  detail,
  ready,
  open,
}: {
  agent: AgentInfo;
  chat: ChatStore;
  projectId: string;
  sessionId: string;
  detail: TranscriptDetail;
  ready: boolean;
  open: (id: number) => void;
}) {
  const thread = useStore(
    chat.store,
    (s) => s.threads[projectId] ?? emptyThread,
  );
  const { id, through, state } = agent;
  const [model] = useState(() => new ConversationModel());
  const [page, setPage] = useState<ChatPage>();
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const [loading, setLoading] = useState(false);
  const log = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const run = thread.model.run;
  const busy = !!run && state === 'working';
  const draft = thread.agentDrafts?.[id] ?? '';
  const disabled =
    !ready ||
    thread.managing ||
    run?.stopping ||
    run?.action === 'compact' ||
    run?.action === 'discard' ||
    (!run && thread.snapshot?.state === 'recovery');
  const canSend = !disabled && !!draft.trim();
  const loadImage = useCallback(
    (ref: ImageRef) => chat.source.image(projectId, sessionId, ref, id),
    [chat, projectId, sessionId, id],
  );
  const loadDetail = useCallback<LoadToolDetail>(
    (request) => chat.source.toolDetail(projectId, sessionId, request, id),
    [chat, projectId, sessionId, id],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: 末条记录变化、运行结算或手动重试时重新拉取持久化分页。
  useEffect(() => {
    let current = true;
    setFailed(false);
    void chat.source
      .older(projectId, sessionId, Number.MAX_SAFE_INTEGER, id)
      .then(
        (latest) => {
          if (!current) return;
          setPage((old) => {
            if (!old || !latest.truncated) return latest;
            const index = old.messages.findIndex(
              (m) => m.id === latest.messages[0]?.id,
            );
            return index < 0
              ? latest
              : {
                  ...old,
                  messages: [
                    ...old.messages.slice(0, index),
                    ...latest.messages,
                  ],
                };
          });
        },
        () => {
          if (current) setFailed(true);
        },
      );
    return () => {
      current = false;
    };
  }, [chat, projectId, sessionId, id, through, state, retry]);
  const loadOlder = async () => {
    if (page?.olderEntryId === undefined || loading) return;
    setLoading(true);
    try {
      const older = await chat.source.older(
        projectId,
        sessionId,
        page.olderEntryId,
        id,
      );
      setPage((latest) =>
        latest && latest.olderEntryId === page.olderEntryId
          ? { ...older, messages: [...older.messages, ...latest.messages] }
          : latest,
      );
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  };
  const messages = useMemo(() => {
    // 历史页尚未收到工具结果时，用实时槽补充状态；绝不改写已经结算的卡片。
    if (!busy || !agent.activeTools) return page?.messages;
    const slots = new Map(agent.activeTools.map((t) => [t.callId, t]));
    return page?.messages.map((message) => {
      if (message.role !== 'tool' || message.status !== 'unconfirmed')
        return message;
      const slot = slots.get(message.id.slice(message.id.indexOf(':') + 1));
      if (!slot || slot.name !== message.name) return message;
      return {
        ...message,
        status: slot.status,
        text: slot.status === 'pending' ? '等待执行' : '正在执行',
      };
    });
  }, [busy, page, agent.activeTools]);
  useLayoutEffect(() => {
    model.update(
      messages,
      busy && run
        ? {
            id: run.id,
            sequence: run.sequence,
            text: '',
            partial: agent.partial ?? '',
            stopping: run.stopping,
            ...(agent.thought && {
              thought: {
                id: `thinking:${id}:${through}`,
                text: agent.thought,
                streaming: true,
                role: 'thought',
              },
            }),
          }
        : undefined,
    );
    const box = log.current;
    if (box && follow.current) box.scrollTop = box.scrollHeight;
  }, [model, messages, agent, busy, run, id, through]);
  const send = () => {
    if (!canSend) return;
    follow.current = true;
    void chat.agent(projectId, {
      mode: 'agent',
      action: 'send',
      id,
      text: draft,
    });
  };
  const older =
    page?.olderEntryId !== undefined
      ? { load: loadOlder, loading, label: '加载更早的消息' }
      : undefined;
  return (
    <ConversationViews
      openAgent={open}
      model={model}
      loadDetail={loadDetail}
      loadImage={loadImage}
      older={older}
    >
      <div
        className="chat-log"
        ref={log}
        onScroll={(event) => {
          const node = event.currentTarget;
          follow.current =
            node.scrollHeight - node.scrollTop - node.clientHeight < 60;
        }}
      >
        <div className="chat-transcript" role="log" aria-label="子代理对话">
          {failed && (
            <button
              className="model-button"
              type="button"
              onClick={() => setRetry(retry + 1)}
            >
              加载失败，重试
            </button>
          )}
          {older && (
            <button
              type="button"
              className="chat-older"
              onClick={loadOlder}
              disabled={loading}
            >
              {older.label}
            </button>
          )}
          <LoadImage.Provider value={loadImage}>
            <LibraryContext.Provider value={null}>
              <Timeline
                detail={detail}
                model={model}
                modelId={agent.modelId}
                loadDetail={loadDetail}
              />
            </LibraryContext.Provider>
          </LoadImage.Provider>
        </div>
      </div>
      <div className="chat-compose-area">
        <div className="agent-heading">
          <button
            type="button"
            className="agent-link"
            aria-label="返回主对话"
            onClick={() => open(1)}
          >
            <ArrowLeft size={15} />
            主对话
          </button>
          <strong>{agent.name}</strong>
          <span>{agent.archived ? '已归档' : status[state]}</span>
          {busy && (
            <button
              type="button"
              className="model-button"
              disabled={disabled}
              onClick={() =>
                void chat.agent(projectId, {
                  mode: 'agent',
                  action: 'stop',
                  id,
                })
              }
            >
              停止子代理
            </button>
          )}
          <button
            type="button"
            className="model-button"
            disabled={disabled}
            onClick={() =>
              void chat.agent(projectId, {
                mode: 'agent',
                action: agent.archived ? 'restore' : 'archive',
                id,
              })
            }
          >
            {agent.archived ? '恢复子代理' : '归档子代理'}
          </button>
        </div>
        <p className="chat-hint">
          {agent.modelId} · {agent.tokens.toLocaleString()} tokens
          {agent.cost > 0 ? ` · $${agent.cost.toFixed(4)}` : ''} ·{' '}
          {agent.workspaceId ? '独立工作区' : '共享工作区'} ·{' '}
          {agent.tools.join('、')}
        </p>
        {thread.error && <p role="alert">{thread.error}</p>}
        {thread.snapshot?.state === 'recovery' && !run && (
          <p role="alert">请先返回主对话确认恢复或放弃任务。</p>
        )}
        <form
          className="chat-composer"
          onSubmit={(e) => {
            e.preventDefault();
            send();
          }}
        >
          <textarea
            aria-label="子代理消息"
            rows={2}
            maxLength={64000}
            placeholder={
              agent.archived
                ? '发送消息将恢复此子代理'
                : `向 ${agent.name} 发送消息`
            }
            value={draft}
            onChange={(e) =>
              chat.patch(projectId, {
                agentDrafts: { ...thread.agentDrafts, [id]: e.target.value },
              })
            }
            onKeyDown={(e) => {
              if (
                e.key === 'Enter' &&
                !e.shiftKey &&
                !e.nativeEvent.isComposing
              ) {
                e.preventDefault();
                if (!e.repeat) send();
              }
            }}
          />
          <div className="chat-controls">
            <button
              type="submit"
              className="chat-submit"
              aria-label="发送给子代理"
              disabled={!canSend}
            >
              <Play size={12} fill="currentColor" />
            </button>
          </div>
        </form>
      </div>
    </ConversationViews>
  );
}
