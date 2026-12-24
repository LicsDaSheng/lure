import { Info, Play } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { useStore } from 'zustand';
import type { AgentInfo } from '../../../../plugins/subagents/contract';
import { AgentPicker } from '../../../../plugins/subagents/web';
import type { LoadToolDetail } from '../../../../plugins/tools/contract';
import { Expansion } from '../../../../plugins/tools/expansion';
import type { ChatPage, ImageRef } from '../../../shared/chat';
import type { TranscriptDetail } from '../../../shared/ipc';
import { LibraryContext } from '../library/References';
import type { Position } from '../workbench/tabs';
import { AgentHeader } from './AgentHeader';
import { AgentReplies } from './AgentReplies';
import { LoadImage } from './ChatImages';
import { ConversationViews, isTranscriptControl } from './ConversationViews';
import { ConversationModel } from './conversation-model';
import { type ChatStore, emptyThread, mergeLatest } from './store';
import { Timeline } from './Timeline';
import { atBottom } from './useConversationNavigator';
import './agent-detail.css';

// 当前选中的子对话才加载正文。状态栏只需要注册信息、增量和末条记录编号。
export function SubagentView({
  agent,
  agents,
  position,
  chat,
  projectId,
  sessionId,
  detail,
  ready,
  open,
}: {
  agent: AgentInfo;
  agents: AgentInfo[];
  position?: Position;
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
  const [model] = useState(() => new ConversationModel('subagent'));
  const pages = thread.model.agentPages;
  const [page, setPage] = useState<ChatPage | undefined>(() => pages.get(id));
  const paginated = useRef(pages.has(id));
  useLayoutEffect(() => {
    if (page && paginated.current) pages.set(id, page);
  }, [pages, page, id]);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const [loading, setLoading] = useState(false);
  const log = useRef<HTMLDivElement>(null);
  const [reading] = useState<Position>(() => {
    const saved = position?.agents?.get(id);
    if (saved) return saved;
    const next = { expanded: new Map<string, boolean>() };
    if (position) {
      position.agents ??= new Map();
      position.agents.set(id, next);
    }
    return next;
  });
  const restored = useRef(false);
  const anchor = useRef<number | undefined>(undefined);
  const [citeError, setCiteError] = useState('');
  const run = thread.model.run;
  const main = thread.model.layout;
  const { turns } = useSyncExternalStore(main.subscribe, main.read);
  const reported = useMemo(() => {
    const ids = new Set<number>();
    for (const turn of turns) {
      for (const row of turn) {
        const message = row.content.read();
        if (
          message.role === 'assistant' &&
          message.sender?.id === id &&
          message.sender.answerId
        )
          ids.add(message.sender.answerId);
      }
    }
    return ids;
  }, [turns, id]);
  const cite = useCallback(
    (text: string) => {
      const original = chat.store.getState().threads[projectId];
      if (original?.sessionId !== sessionId || original.agentId !== id) return;
      const source = agent.name.replace(/\s+/g, ' ');
      const quote = `> 子代理「${source}」\n> ${text.replace(/\r\n?|\n/g, '\n> ')}\n\n`;
      const draft = original.draft ? `${original.draft}\n\n${quote}` : quote;
      if (draft.length > 64000) {
        setCiteError(
          '引用后将超过 64,000 字符。请先精简主对话草稿，或复制部分回复。',
        );
        return;
      }
      chat.compose(projectId, { draft, agentId: undefined });
    },
    [chat, projectId, sessionId, id, agent.name],
  );
  const replies = useMemo(() => ({ reported, cite }), [reported, cite]);
  useEffect(() => {
    function back(event: KeyboardEvent) {
      if (
        event.key !== 'Escape' ||
        event.isComposing ||
        event.repeat ||
        event.defaultPrevented ||
        !log.current ||
        log.current.closest('[inert],[hidden]') ||
        (event.target instanceof Element &&
          event.target.closest('dialog,[popover]')) ||
        (typeof HTMLElement.prototype.showPopover === 'function' &&
          document.querySelector(':popover-open')) ||
        document.querySelector('dialog[open]')
      )
        return;
      event.preventDefault();
      open(1);
    }
    window.addEventListener('keydown', back);
    return () => window.removeEventListener('keydown', back);
  }, [open]);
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
          setPage((old) => mergeLatest(old, latest));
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
      const box = log.current;
      if (!box) return;
      paginated.current = true;
      anchor.current = box.scrollHeight - box.scrollTop;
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
  }, [model, messages, agent, busy, run, id, through]);
  const layout = useSyncExternalStore(
    model.layout.subscribe,
    model.layout.read,
  );
  useLayoutEffect(() => {
    const box = log.current;
    if (!box || !page || layout !== model.layout.read()) return;
    if (anchor.current !== undefined) {
      box.scrollTop = box.scrollHeight - anchor.current;
      reading.top = box.scrollTop;
      anchor.current = undefined;
    } else if (!restored.current || reading.top === undefined) {
      box.scrollTop = reading.top ?? box.scrollHeight;
    }
    restored.current = true;
  }, [layout, model, page, reading]);
  useEffect(() => {
    const box = log.current;
    if (!box?.firstElementChild || typeof ResizeObserver === 'undefined')
      return;
    const resize = new ResizeObserver(() => {
      if (reading.top === undefined) box.scrollTop = box.scrollHeight;
    });
    resize.observe(box.firstElementChild);
    resize.observe(box);
    return () => resize.disconnect();
  }, [reading]);
  const send = () => {
    if (!canSend) return;
    reading.top = undefined;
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
      <div className="agent-thread">
        <AgentHeader
          agent={agent}
          agents={agents}
          open={open}
          busy={busy}
          disabled={!!disabled}
          control={(action) =>
            void chat.agent(projectId, { mode: 'agent', action, id })
          }
        />
        <div
          className="chat-log"
          ref={log}
          onClickCapture={(event) => {
            if (isTranscriptControl(event.target))
              reading.top = event.currentTarget.scrollTop;
          }}
          onWheel={(event) => {
            if (event.deltaY > 0 && atBottom(event.currentTarget))
              reading.top = undefined;
          }}
          onScroll={(event) => {
            const node = event.currentTarget;
            if (restored.current)
              reading.top = atBottom(node) ? undefined : node.scrollTop;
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
                <AgentReplies.Provider value={replies}>
                  <Expansion.Provider value={reading.expanded}>
                    <Timeline
                      detail={detail}
                      model={model}
                      modelId={agent.modelId}
                      loadDetail={loadDetail}
                    />
                  </Expansion.Provider>
                </AgentReplies.Provider>
              </LibraryContext.Provider>
            </LoadImage.Provider>
          </div>
        </div>
        <div className="chat-compose-area">
          <p className="agent-reply-hint">
            <Info size={14} aria-hidden="true" />
            追问结果默认留在这里。引用只会加入主对话草稿，不会自动发送。
          </p>
          {citeError && <p role="alert">{citeError}</p>}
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
                  ? '发送消息将取消归档并继续执行'
                  : '继续追问或补充要求…'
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
                  !e.nativeEvent.isComposing &&
                  e.nativeEvent.keyCode !== 229
                ) {
                  e.preventDefault();
                  if (!e.repeat) send();
                }
              }}
            />
            <div className="chat-controls">
              <AgentPicker
                agents={agents}
                current={agent}
                open={open}
                recipient
              />
              <span className="agent-model" title={agent.modelId}>
                {agent.modelId}
              </span>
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
      </div>
    </ConversationViews>
  );
}
