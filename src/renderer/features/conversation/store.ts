import { createStore } from 'zustand/vanilla';
import type { AgentControl } from '../../../../plugins/subagents/contract';
import type {
  ActiveRun,
  ChatChoice,
  ChatImage,
  ChatPage,
  ChatSnapshot,
  ExecutionOptions,
  ImageRef,
  QueueOperation,
  RecoveryInput,
  SessionList,
  ThinkingCatalog,
} from '../../../shared/chat';
import { interruption, sessionTitle } from '../../../shared/chat';
import { attachmentText, type Reference } from '../../../shared/library';
import type { WorkspaceChoice } from '../../../shared/projects';
import {
  maxSkillTotalBytes,
  type SkillInfo,
  type SkillRef,
  skillError,
} from '../../../shared/skills';
import {
  ConversationModel,
  type ConversationSource,
} from './conversation-model';

export const stopMessages: Record<
  NonNullable<ChatSnapshot['stopReason']>,
  string
> = {
  manual: '已停止生成。',
  idle_timeout: '任务长时间无进展，已超时停止。',
  heartbeat_timeout: 'Agent 失去响应，任务已中断。',
  worker_crashed: 'Agent 异常退出，任务已中断。',
  stop_timeout: '停止请求未获确认，任务可能仍在执行，请核查。',
};

function referenceError(error: unknown) {
  if (!(error instanceof Error)) return;
  if (error.message === 'skill_budget')
    return `所选 Skill 文件合计超过 ${maxSkillTotalBytes / 1024} KiB，未发送。请减少选择后重试。`;
  if (error.message === 'skill')
    return 'Skill 已变更或失效，未发送。请移除后重新选择。';
  if (error.message === 'budget') return '引用超出预算，请缩小范围或移除。';
  if (error.message === 'conflict' || error.message === 'missing')
    return '引用已变更或不可用，未发送。请重新预览、更新或移除引用。';
}
function interruptionReason(error: unknown) {
  return interruption.safeParse(
    error && typeof error === 'object' && 'message' in error
      ? error.message
      : undefined,
  ).data;
}

export type Attachment = { id: string; file?: File; image?: ChatImage };
type Draft = Pick<
  Thread,
  | 'draft'
  | 'agentDrafts'
  | 'references'
  | 'skills'
  | 'attachments'
  | 'choice'
  | 'error'
  | 'unsaved'
  | 'workspace'
>;
// 说明和路径仅供选择时查看；所有发送入口都只交给主进程核验身份。
function selectedSkills(skills?: SkillInfo[]): SkillRef[] | undefined {
  return skills?.length
    ? skills.map(({ id, name, source }) => ({ id, name, source }))
    : undefined;
}
function readyImages(attachments: Attachment[]) {
  return attachments.flatMap(({ image }) => (image ? [image] : []));
}
type Thread = {
  agentId?: number;
  agentDrafts?: Record<number, string>;
  managing?: boolean;
  sessionId?: string | null;
  hasBlank?: boolean;
  workspace?: WorkspaceChoice;
  unsaved?: boolean;
  focusRequest?: number;
  sourceMessage?: string;
  snapshot?: ChatSnapshot;
  choice?: ChatChoice;
  pendingDefault?: boolean;
  draft: string;
  references?: Reference[];
  skills?: SkillInfo[];
  attachments: Attachment[];
  attachmentError?: string;
  error?: string;
  loading?: boolean;
  olderStatus?: 'loading' | 'failed';
  queueing?: boolean;
  model: ConversationModel;
};
function saveDraft(thread: Thread): Draft {
  return {
    draft: thread.draft,
    agentDrafts: thread.agentDrafts,
    attachments: thread.attachments,
    references: thread.references,
    skills: thread.skills,
    error: thread.error,
    unsaved: thread.unsaved,
    workspace: thread.workspace,
    choice: thread.choice,
  };
}
type Patch = Partial<Thread> & { run?: ActiveRun };
const loadError =
  '无法加载对话，请检查 Agent 连接。若会话库缺失或损坏，请从备份恢复，不要覆盖原文件。';
export const emptyThread: Thread = {
  pendingDefault: true,
  draft: '',
  attachments: [],
  model: new ConversationModel(),
};
// 终态快照只含最新一页。有重叠时保留已加载的前缀；没有重叠时不能跨缺口拼接。
export function mergeLatest<T extends ChatPage>(
  previous: ChatPage | undefined,
  latest: T,
): T {
  if (!previous || !latest.truncated) return latest;
  const first = latest.messages[0]?.id;
  const overlap = previous.messages.findIndex((m) => m.id === first);
  if (overlap < 0) return latest;
  return {
    ...latest,
    messages: [...previous.messages.slice(0, overlap), ...latest.messages],
    truncated: previous.truncated,
    olderEntryId: previous.olderEntryId,
  };
}
function isRetrying(run?: ActiveRun) {
  return !!run?.retry && !run.stopping && !run.mainIdle;
}
export function createChatStore(source: ConversationSource = window.lure.chat) {
  const store = createStore<{
    threads: Record<string, Thread>;
    sessions: SessionList;
    running: string[];
    retrying: Set<string>;
    unread: Set<string>;
    listFailed?: boolean;
    catalog?: ThinkingCatalog;
  }>(() => ({
    threads: {},
    sessions: [],
    running: [],
    retrying: new Set(),
    unread: new Set(),
  }));
  function markRead(id: string) {
    if (!store.getState().unread.has(id)) return;
    const unread = new Set(store.getState().unread);
    unread.delete(id);
    store.setState({ unread });
  }
  const drafts = new Map<string, Draft>();
  // 只保留在途会话的完整视图；终态释放后台消息和增量记录。
  const jobs = new Map<
    string,
    { projectId: string; thread: Thread; images?: ChatImage[] }
  >();
  async function readImage(
    projectId: string,
    sessionId: string,
    ref: ImageRef,
  ) {
    // Use the local submission immediately. A reattached window reads the same image from the main process.
    const job = ref.kind === 'active' ? jobs.get(ref.id) : undefined;
    const localImage =
      job?.projectId === projectId &&
      job.thread.sessionId === sessionId &&
      job.images?.[ref.index];
    return localImage || source.image(projectId, sessionId, ref);
  }
  const local = new Map<string, SessionList[number]>();
  let revision = 0;
  function retryingSessions() {
    const previous = store.getState().retrying;
    const ids: string[] = [];
    for (const { thread } of jobs.values())
      if (thread.sessionId && isRetrying(thread.model.run))
        ids.push(thread.sessionId);
    return ids.length === previous.size && ids.every((id) => previous.has(id))
      ? previous
      : new Set(ids);
  }
  function publish(sessions = store.getState().sessions) {
    const ids = new Set(sessions.map((s) => s.id));
    store.setState({
      sessions: [
        ...[...local.values()].filter((s) => !ids.has(s.id)),
        ...sessions,
      ],
      running: [...jobs.values()].map((j) => j.thread.sessionId ?? ''),
      retrying: retryingSessions(),
    });
  }
  async function refresh() {
    const request = ++revision;
    try {
      const sessions = await window.lure.chat.list();
      if (request === revision) {
        const state = store.getState();
        const background = new Set(
          state.sessions
            .filter(
              (s) => s.activity === 'running' && !state.running.includes(s.id),
            )
            .map((s) => s.id),
        );
        const unread = new Set(state.unread);
        for (const session of sessions) {
          local.delete(session.id);
          if (background.has(session.id) && session.activity === 'completed')
            unread.add(session.id);
        }
        publish(sessions);
        store.setState({ listFailed: false, unread });
      }
    } catch {
      if (request === revision) store.setState({ listFailed: true });
    }
  }
  function current(id: string) {
    return store.getState().threads[id] ?? emptyThread;
  }
  function apply(before: Thread, changes: Patch): Thread {
    const { run, ...fields } = changes;
    const thread = { ...before, ...fields };
    // 选择或开始编辑后即不再预选，避免返回设置、模型迟到或清空输入时切换服务商。
    if (
      thread.pendingDefault &&
      (thread.sessionId ||
        (changes.choice && !changes.pendingDefault) ||
        thread.draft ||
        thread.attachments.length ||
        thread.references?.length ||
        thread.skills?.length ||
        thread.workspace)
    )
      thread.pendingDefault = false;
    if (
      !changes.model &&
      (before === emptyThread || thread.sessionId !== before.sessionId)
    )
      thread.model = new ConversationModel();
    if (
      'run' in changes ||
      'snapshot' in changes ||
      thread.model !== before.model
    )
      thread.model.update(
        thread.snapshot?.messages,
        'run' in changes ? run : thread.model.run,
      );
    return thread;
  }
  function patch(id: string, changes: Patch) {
    // 切换草稿的工作区后必须在新目录重新选择；切换会话则显式恢复该会话的选择。
    if ('workspace' in changes && !('skills' in changes))
      changes = { ...changes, skills: undefined };
    const thread = apply(current(id), changes);
    // 运行中的草稿也属于该会话，切换回来时从同一个 job 还原。
    const job = thread.model.run && jobs.get(thread.model.run.id);
    if (job) job.thread = thread;
    store.setState((state) => ({
      threads: { ...state.threads, [id]: thread },
    }));
  }
  // 从资料预览返回时只更新指定的草稿字段，等对话重新可见再聚焦输入框。
  function compose(
    projectId: string,
    changes: Pick<Patch, 'draft' | 'references' | 'skills' | 'agentId'>,
  ) {
    patch(projectId, {
      ...changes,
      focusRequest: (current(projectId).focusRequest ?? 0) + 1,
      ...((changes.references || changes.skills) && { error: undefined }),
    });
  }
  async function load(projectId: string) {
    const thread = current(projectId);
    if (thread.loading || thread.model.run || thread.snapshot) return;
    patch(projectId, { loading: true, error: undefined });
    const pending = current(projectId).model;
    try {
      const [snapshot, catalog] = await Promise.all([
        source.history(projectId, thread.sessionId),
        store.getState().catalog ?? window.lure.chat.levels(),
      ]);
      if (current(projectId).model !== pending) return;
      store.setState({ catalog });
      const { active, ...history } = snapshot;
      patch(projectId, {
        snapshot: history,
        run: active,
        sessionId: snapshot.sessionId ?? thread.sessionId ?? null,
        choice: thread.choice ?? snapshot.choice,
        loading: false,
        error:
          thread.error === loadError ||
          (snapshot.stopReason &&
            thread.error === stopMessages[snapshot.stopReason])
            ? undefined
            : thread.error,
      });
      if (
        !active &&
        snapshot.sessionId &&
        (snapshot.state === 'failed' || snapshot.state === 'recovery')
      ) {
        const activity = snapshot.state;
        store.setState((state) => ({
          sessions: state.sessions.map((s) =>
            s.id === snapshot.sessionId ? { ...s, activity } : s,
          ),
        }));
      }
      if (active && snapshot.sessionId) {
        const id = snapshot.sessionId;
        jobs.set(active.id, { projectId, thread: current(projectId) });
        publish();
        void track(projectId, id, active.id, () =>
          source.history(projectId, id, active.id),
        );
      }
    } catch (error) {
      if (current(projectId).model !== pending) return;
      const reason = interruptionReason(error);
      patch(projectId, {
        loading: false,
        error: reason ? stopMessages[reason] : loadError,
      });
    }
  }
  async function loadOlder(projectId: string) {
    const { sessionId, snapshot, olderStatus } = current(projectId);
    const cursor = snapshot?.olderEntryId;
    if (
      !sessionId ||
      !snapshot ||
      cursor === undefined ||
      olderStatus === 'loading'
    )
      return;
    patch(projectId, { olderStatus: 'loading' });
    // 生成增量不替换 snapshot；换会话或收到终态快照后丢弃迟到的分页响应。
    const isCurrent = () =>
      current(projectId).sessionId === sessionId &&
      current(projectId).snapshot === snapshot;
    try {
      const page = await source.older(projectId, sessionId, cursor);
      if (!isCurrent()) return;
      patch(projectId, {
        snapshot: {
          ...snapshot,
          messages: [...page.messages, ...snapshot.messages],
          truncated: page.truncated,
          olderEntryId: page.olderEntryId,
        },
        olderStatus: undefined,
      });
    } catch {
      if (isCurrent()) patch(projectId, { olderStatus: 'failed' });
    }
  }
  async function selectSession(projectId: string, sessionId: string | null) {
    let thread = current(projectId);
    if (thread.loading && thread.sessionId === sessionId) return;
    // 从未打开过的项目直接点加号时，先取回其最近使用的模型和权限。
    if (
      sessionId === null &&
      thread.sessionId === undefined &&
      !thread.snapshot
    ) {
      await load(projectId);
      thread = current(projectId);
    }
    if (thread.sessionId === sessionId && thread.snapshot) {
      if (sessionId === null)
        patch(projectId, {
          hasBlank: true,
          focusRequest: (thread.focusRequest ?? 0) + 1,
        });
      return;
    }
    const blank = `blank:${projectId}`;
    if (!thread.model.run && thread.sessionId !== undefined)
      drafts.set(thread.sessionId ?? blank, saveDraft(thread));
    const active = [...jobs.values()].find(
      (j) => j.projectId === projectId && j.thread.sessionId === sessionId,
    )?.thread;
    const saved = drafts.get(sessionId ?? blank);
    // 新对话沿用模型和思考强度，但不自动开启额外消耗额度的快速模式。
    const initialChoice = thread.choice?.fastMode
      ? { ...thread.choice, fastMode: false }
      : thread.choice;
    drafts.delete(sessionId ?? blank);
    patch(projectId, {
      sessionId,
      sourceMessage: undefined,
      loading: false,
      agentId: undefined,
      agentDrafts: saved?.agentDrafts,
      managing: false,
      focusRequest:
        sessionId === null ? (thread.focusRequest ?? 0) + 1 : undefined,
      model: active?.model ?? new ConversationModel(),
      queueing: false,
      unsaved: saved?.unsaved,
      workspace: saved?.workspace,
      draft: saved?.draft ?? '',
      attachments: saved?.attachments ?? [],
      references: saved?.references,
      skills: saved?.skills,
      attachmentError: undefined,
      choice: saved?.choice ?? (sessionId === null ? initialChoice : undefined),
      // 仅新建时允许有效默认模型优先于继承值，切回空白草稿不重新预选。
      pendingDefault: sessionId === null && !saved,
      error: saved?.error,
      snapshot:
        (sessionId === null || saved?.unsaved) && store.getState().catalog
          ? { messages: [], state: 'idle', truncated: false }
          : undefined,
      ...active,
      olderStatus: undefined,
      hasBlank: sessionId === null || drafts.has(blank),
    });
    await load(projectId);
  }
  function update(runId: string, changes: Patch) {
    const job = jobs.get(runId);
    if (!job) return;
    const visible = current(job.projectId).model === job.thread.model;
    const before = job.thread.model.run;
    job.thread = apply(job.thread, changes);
    // Token, queue and tool frames are model-local. The sidebar only needs retry transitions.
    const retryChanged =
      isRetrying(before) !== isRetrying(job.thread.model.run);
    const localOnly =
      changes.run &&
      Object.keys(changes).length === 1 &&
      before?.stopping === changes.run.stopping &&
      before?.mainIdle === changes.run.mainIdle &&
      before?.agents === changes.run.agents;
    const publishThread = visible && !localOnly;
    if (!publishThread && !retryChanged) return;
    store.setState((state) => ({
      ...(retryChanged && { retrying: retryingSessions() }),
      ...(publishThread && {
        threads: { ...state.threads, [job.projectId]: job.thread },
      }),
    }));
  }
  async function reconcileProgress(
    projectId: string,
    sessionId: string,
    runId: string,
  ) {
    try {
      const { active } = await source.history(projectId, sessionId);
      const run = jobs.get(runId)?.thread.model.run;
      if (
        run &&
        !run.stopping &&
        active?.id === runId &&
        active.sequence >= run.sequence
      )
        update(runId, { run: active });
    } catch {
      /* 终态请求独立处理断线，补帧失败不能触发重发。 */
    }
  }
  function subscribe() {
    return source.subscribe(
      ({
        projectId,
        sessionId,
        runId,
        sequence,
        partial,
        thought,
        retry,
        records,
        replacements,
        agents,
        mainIdle,
        context,
        queued,
        stopping,
      }) => {
        const job = jobs.get(runId);
        const run = job?.thread.model.run;
        if (
          job?.projectId === projectId &&
          job.thread.sessionId === sessionId &&
          run &&
          sequence > run.sequence &&
          !run.stopping
        ) {
          let next = records ?? run.records;
          if (replacements) {
            if (
              sequence !== run.sequence + 1 ||
              !next ||
              replacements.some(([i, item]) => next?.[i]?.id !== item.id)
            ) {
              void reconcileProgress(projectId, sessionId, runId);
              return;
            }
            next = next.slice();
            for (const [i, item] of replacements) next[i] = item;
          }
          const nextRetry = retry === undefined ? run.retry : retry;
          update(runId, {
            run: {
              ...run,
              sequence,
              stopping: !!stopping,
              partial,
              thought: thought === undefined ? run.thought : thought,
              retry: stopping || mainIdle ? null : nextRetry,
              records: next,
              agents: agents ?? run.agents,
              mainIdle: mainIdle ?? run.mainIdle,
              queued: queued ?? run.queued,
              context: context ?? run.context,
            },
          });
          if (
            !stopping &&
            sequence > run.sequence + 1 &&
            (!records ||
              !queued ||
              thought === undefined ||
              retry === undefined)
          )
            void reconcileProgress(projectId, sessionId, runId);
        }
      },
    );
  }
  async function execute(
    projectId: string,
    choice?: ChatChoice,
    action?: ActiveRun['action'],
    options: ExecutionOptions = {},
  ) {
    const before = current(projectId);
    const { sessionId, snapshot } = before;
    const target = options.target;
    const draft = target ? (before.agentDrafts?.[target] ?? '') : before.draft;
    const attachments = target ? [] : before.attachments;
    if (!snapshot || before.model.run || before.managing) return;
    const continuing = !!options.continueId;
    if (
      continuing &&
      (!sessionId ||
        before.unsaved ||
        options.continueId !== snapshot.continueId)
    )
      return;
    const sendingDraft = !action && !continuing && !target;
    const images = sendingDraft ? readyImages(attachments) : [];
    const skills = sendingDraft ? selectedSkills(before.skills) : undefined;
    const recoveryId = snapshot.recoveryId;
    const runId = crypto.randomUUID();
    const fresh = !sessionId || before.unsaved;
    let request: () => Promise<ChatSnapshot>;
    if (action === 'compact') {
      if (
        !sessionId ||
        before.unsaved ||
        snapshot.state === 'recovery' ||
        !choice ||
        snapshot.choice?.providerId !== choice.providerId ||
        snapshot.choice.modelId !== choice.modelId
      )
        return;
      request = () =>
        window.lure.chat.compact({
          projectId,
          sessionId,
          runId,
          providerId: choice.providerId,
          modelId: choice.modelId,
        });
    } else if (action) {
      if (!sessionId || !recoveryId || snapshot.state !== 'recovery') return;
      request = () =>
        window.lure.chat.recover({
          projectId,
          sessionId,
          runId,
          action,
          recoveryId,
        });
    } else {
      if (
        !choice ||
        snapshot.state === 'recovery' ||
        (!continuing &&
          ((!draft.trim() && !images.length && !skills) ||
            (skills && fresh && before.workspace?.kind === 'new') ||
            images.length !== attachments.length))
      )
        return;
      request = () =>
        window.lure.chat.send({
          projectId,
          sessionId: fresh ? null : sessionId,
          ...(fresh && before.workspace && { workspace: before.workspace }),
          runId,
          ...choice,
          ...options,
          text: continuing ? '继续执行' : draft,
          ...(sendingDraft &&
            before.references?.length && { references: before.references }),
          ...(skills && { skills }),
          ...(images.length && { images }),
        });
    }
    const id = fresh ? runId : sessionId;
    if (fresh) {
      if (sessionId) {
        local.delete(sessionId);
        store.setState((state) => ({
          sessions: state.sessions.filter((s) => s.id !== sessionId),
        }));
      }
      local.set(id, {
        id,
        projectId,
        title: sessionTitle(draft, skills),
        updated: Date.now(),
      });
    }
    patch(projectId, {
      sessionId: id,
      unsaved: false,
      hasBlank: sessionId === null ? false : before.hasBlank,
      choice: target ? before.choice : (choice ?? snapshot.choice),
      draft: sendingDraft ? '' : before.draft,
      attachments: sendingDraft ? [] : before.attachments,
      references: sendingDraft ? undefined : before.references,
      skills: sendingDraft ? undefined : before.skills,
      ...(target && { agentDrafts: { ...before.agentDrafts, [target]: '' } }),
      attachmentError: undefined,
      error: undefined,
      run: {
        id: runId,
        sequence: 0,
        action,
        text: sendingDraft
          ? draft + attachmentText(before.references ?? [])
          : '',
        ...(skills && { skills }),
        ...(images.length && { imageCount: images.length }),
        partial: '',
        stopping: false,
      },
    });
    markRead(id);
    jobs.set(runId, { projectId, thread: current(projectId), images });
    publish();
    // 失败也只恢复本次真正消费掉的草稿，子代理与主对话的输入相互独立。
    return track(
      projectId,
      id,
      runId,
      request,
      sendingDraft ? before : undefined,
      target ? { target, draft } : undefined,
    );
  }
  async function track(
    projectId: string,
    id: string,
    runId: string,
    request: () => Promise<ChatSnapshot>,
    before?: Thread,
    agentDraft?: { target: number; draft: string },
  ) {
    try {
      const result = await request();
      const action = jobs.get(runId)?.thread.model.run?.action;
      if (
        result.state === 'idle' &&
        action !== 'compact' &&
        action !== 'discard'
      ) {
        store.setState((state) => ({ unread: new Set(state.unread).add(id) }));
      }
      update(runId, {
        snapshot: mergeLatest(jobs.get(runId)?.thread.snapshot, result),
        olderStatus: undefined,
        sessionId: result.sessionId ?? id,
        run: undefined,
        queueing: false,
      });
    } catch (error) {
      const reason = interruptionReason(error);
      // 断线后只能按本次会话核查；绝不回退到项目最近会话或自动重发。
      let unsaved = false;
      let history: ChatSnapshot | undefined;
      try {
        // Skill 在写入会话前核验。明确拒绝时保留已加载的历史页，新草稿仍未落库。
        const rejected =
          !!before &&
          error instanceof Error &&
          skillError.safeParse(error.message).success;
        unsaved =
          !!before &&
          (!before.sessionId || !!before.unsaved) &&
          (rejected ||
            !(await window.lure.chat.list()).some((s) => s.id === id));
        history =
          unsaved || rejected
            ? before?.snapshot
            : await source.history(projectId, id);
      } catch {
        /* 保留重载入口 */
      }
      const currentDraft = jobs.get(runId)?.thread;
      const restore =
        !currentDraft?.draft &&
        !currentDraft?.attachments.length &&
        !currentDraft?.references?.length &&
        !currentDraft?.skills?.length &&
        history?.state !== 'recovery';
      update(runId, {
        run: undefined,
        queueing: false,
        unsaved,
        snapshot: history,
        olderStatus: undefined,
        ...(restore &&
          before && {
            draft: before.draft,
            attachments: before.attachments,
            references: before.references,
            skills: before.skills,
          }),
        ...(agentDraft &&
          !currentDraft?.agentDrafts?.[agentDraft.target] && {
            agentDrafts: {
              ...currentDraft?.agentDrafts,
              [agentDraft.target]: agentDraft.draft,
            },
          }),
        error:
          referenceError(error) ??
          (error &&
          typeof error === 'object' &&
          'message' in error &&
          error.message === 'workspace'
            ? '无法打开工作区，请检查 Git 仓库、基准分支和目录是否可用。新建 Worktree 需要至少一次提交。'
            : reason
              ? history?.stopReason === reason
                ? undefined
                : stopMessages[reason]
              : '操作未确认，请核对历史、文件和命令执行结果，检查模型配置与连接后再试。'),
      });
    } finally {
      const finished = jobs.get(runId)?.thread;
      if (finished && current(projectId).sessionId !== id)
        drafts.set(id, saveDraft(finished));
      jobs.delete(runId);
      const status = finished?.snapshot?.state;
      const activity =
        status === 'recovery'
          ? 'recovery'
          : status === 'failed' || finished?.error
            ? 'failed'
            : undefined;
      publish(
        store
          .getState()
          .sessions.map((s) =>
            s.id === id ? { ...s, activity, retrying: undefined } : s,
          ),
      );
      void refresh();
    }
  }
  function send(
    projectId: string,
    choice: ChatChoice,
    options?: ExecutionOptions,
  ) {
    return execute(projectId, choice, undefined, options);
  }
  async function queue(projectId: string, operation: QueueOperation) {
    const {
      model: { run },
      sessionId,
      draft,
      attachments,
      references,
      skills,
      queueing,
    } = current(projectId);
    if (
      !run ||
      !sessionId ||
      run.stopping ||
      run.action === 'discard' ||
      run.action === 'compact' ||
      queueing
    )
      return;
    let request = operation;
    if (operation.mode === 'withdraw') {
      if (!run.queued?.some((item) => item.id === operation.id)) return;
    } else {
      const images = readyImages(attachments);
      const refs = selectedSkills(skills);
      if (
        (!draft.trim() && !images.length && !refs) ||
        draft !== operation.text ||
        images.length !== attachments.length
      )
        return;
      request = {
        mode: operation.mode,
        text: draft,
        ...(refs && { skills: refs }),
        ...(images.length && { images }),
        ...(references?.length && { references }),
      };
    }
    const runId = run.id;
    update(runId, { queueing: true, error: undefined });
    try {
      await window.lure.chat.queue({
        projectId,
        sessionId,
        runId,
        operation: request,
      });
      const latest = jobs.get(runId)?.thread;
      update(runId, {
        queueing: false,
        ...(operation.mode !== 'withdraw' &&
          latest && {
            ...(latest.draft === draft && { draft: '' }),
            skills: latest.skills?.filter((item) => !skills?.includes(item)),
            references: latest.references?.filter(
              (item) => !references?.includes(item),
            ),
            attachments: latest.attachments.filter(
              (item) => !attachments.includes(item),
            ),
            attachmentError: undefined,
          }),
      });
    } catch (error) {
      update(runId, {
        queueing: false,
        error:
          referenceError(error) ??
          (operation.mode === 'withdraw'
            ? '撤回未确认，消息可能已开始处理，请核对对话。'
            : `${operation.mode === 'steer' ? '补充' : '后续'}消息未确认，请核对对话后再试。`),
      });
    }
  }
  async function agent(projectId: string, operation: AgentControl) {
    const thread = current(projectId);
    const { sessionId, model, snapshot } = thread;
    if (
      !sessionId ||
      !snapshot ||
      thread.managing ||
      (!model.run && snapshot.state === 'recovery')
    )
      return;
    const run = model.run;
    if (!run && operation.action === 'send') {
      const info = snapshot.agents?.find((a) => a.id === operation.id);
      if (!info || !snapshot.choice) return;
      return execute(projectId, snapshot.choice, undefined, {
        target: operation.id,
      });
    }
    const active = () =>
      current(projectId).sessionId === sessionId &&
      current(projectId).model === model;
    patch(projectId, { managing: true, error: undefined });
    try {
      if (run) {
        await window.lure.chat.queue({
          projectId,
          sessionId,
          runId: run.id,
          operation,
        });
        if (operation.action === 'send' && active()) {
          const drafts = current(projectId).agentDrafts;
          if (drafts?.[operation.id] === operation.text)
            patch(projectId, {
              agentDrafts: { ...drafts, [operation.id]: '' },
            });
        }
      } else if (
        operation.action === 'archive' ||
        operation.action === 'restore'
      ) {
        const latest = await window.lure.chat.manage(projectId, sessionId, {
          id: operation.id,
          action: operation.action,
        });
        if (active())
          patch(projectId, { snapshot: mergeLatest(snapshot, latest) });
      }
    } catch {
      if (active())
        patch(projectId, {
          error: '子代理操作未确认，请核对状态、工作区和名称后重试。',
        });
    } finally {
      if (active()) patch(projectId, { managing: false });
      else if (run) update(run.id, { managing: false });
    }
  }
  function recover(projectId: string, action: RecoveryInput['action']) {
    return execute(projectId, undefined, action);
  }
  async function stop(projectId: string) {
    const {
      model: { run },
      sessionId,
    } = current(projectId);
    if (!run || !sessionId || run.stopping) return;
    update(run.id, { run: { ...run, stopping: true, retry: null } });
    try {
      await window.lure.chat.stop(projectId, run.id, sessionId);
    } catch {
      update(run.id, { run, error: '停止请求未确认，请检查连接。' });
    }
  }
  return {
    store,
    source,
    readImage,
    patch,
    compose,
    load,
    loadOlder,
    subscribe,
    markRead,
    send,
    compact: (projectId: string) =>
      execute(projectId, current(projectId).choice, 'compact'),
    queue,
    recover,
    agent,
    stop,
    selectSession,
    refresh,
  };
}
export type ChatStore = ReturnType<typeof createChatStore>;
