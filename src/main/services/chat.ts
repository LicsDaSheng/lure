import { lstat, rmdir } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import type { ArchiveChange } from '../../../plugins/subagents/contract';
import { type ToolRequest, toolChunk } from '../../../plugins/tools/contract';
import {
  type ChatProgress,
  type ChatSnapshot,
  type CompactInput,
  type chatEvent,
  chatImage,
  chatPage,
  chatSnapshot,
  type ImageRef,
  levelsFor,
  type QueueInput,
  type RecoveryInput,
  type SendInput,
  sessionTitle,
  stopReason,
  supportsFastMode,
  supportsImages,
  thinkingCatalog,
} from '../../shared/chat';
import { SkillFailure } from '../../shared/skills';
import { ModelFailure } from '../models/discovery';
import type { ModelService } from '../models/service';
import type { Projects, Sessions } from '../repositories';
import type { Library } from '../repositories/library';
import {
  ChatInterrupted,
  type Host,
  SessionStorageError,
} from '../runtime/host';
import { WorkspaceService } from './workspaces';

type Operation =
  | (SendInput & { runId: string; title: string })
  | RecoveryInput
  | (CompactInput & { action: 'compact' });
type Job = {
  projectId: string;
  view?: ChatSnapshot;
  images?: SendInput['images'];
  runId?: string;
  ready: Promise<string | undefined>;
  cancel: AbortController;
  done: Promise<ChatSnapshot>;
};
export class ChatService {
  private readonly jobs = new Map<string, Job>();
  // 只展示已确认的任务状态，不为绘制侧栏逐一打开会话库。
  private readonly activity = new Map<
    string,
    'failed' | 'recovery' | 'completed'
  >();
  private closed = false;
  readonly workspaces: WorkspaceService;
  constructor(
    private root: string,
    private projects: Projects,
    private sessions: Sessions,
    private models: ModelService,
    private host: Host,
    private notify: (frame: z.infer<typeof chatEvent>) => void,
    private finish?: (runId: string) => void,
    private library?: Library,
  ) {
    this.workspaces = new WorkspaceService(
      root,
      projects,
      sessions,
      host.environment,
    );
  }
  async levels() {
    return thinkingCatalog.parse(
      await this.host.chat({
        type: 'chat-levels',
        requestId: crypto.randomUUID(),
      }),
    );
  }
  list() {
    return this.sessions.summaries().map((item) => {
      const id = String(item.id);
      const job = this.jobs.get(id);
      if (job?.runId)
        return {
          ...item,
          activity: 'running' as const,
          ...(job.view?.active?.retry &&
            !job.cancel.signal.aborted && { retrying: true }),
        };
      const activity = this.activity.get(id);
      return activity ? { ...item, activity } : item;
    });
  }
  async gitStatus(projectId: string, sessionId: string) {
    // The renderer allocates its optimistic session ID before the first checkout exists.
    const job = this.jobs.get(sessionId);
    if (
      job?.projectId === projectId &&
      !this.sessions.get(projectId, sessionId)
    )
      await job.ready;
    return this.workspaces.status(projectId, sessionId);
  }
  isRunning(projectId: string) {
    for (const job of this.jobs.values())
      if (job.projectId === projectId && job.runId) return true;
    return this.sessions
      .list(projectId)
      .some(({ id }) =>
        this.host.isDraining(join(this.root, 'sessions', String(id))),
      );
  }
  async history(
    projectId: string,
    sessionId?: string | null,
    waitFor?: string,
  ) {
    return this.start(projectId, sessionId, undefined, waitFor);
  }
  manage(projectId: string, sessionId: string, change: ArchiveChange) {
    if (this.jobs.has(sessionId)) throw new ModelFailure('busy');
    return this.start(projectId, sessionId, undefined, undefined, change);
  }
  private async agentResources(projectId: string, providerId: string) {
    return {
      agentModels: this.models.enabledModelIds(providerId),
      agentWorktrees: await this.workspaces.forAgents(projectId),
    };
  }
  private async historyDir(projectId: string, sessionId: string) {
    const previous = this.sessions.get(projectId, sessionId);
    if (
      this.closed ||
      !previous ||
      !this.projects.list().some((p) => p.id === projectId)
    )
      throw new ModelFailure('invalid');
    // 只读分页独立于运行中的任务，不替换在途快照或修改会话状态。
    const dir = join(this.root, 'sessions', sessionId);
    await this.checkStorage(sessionId, dir, previous.location);
    return dir;
  }
  async image(
    projectId: string,
    sessionId: string,
    ref: ImageRef,
    agentId?: number,
  ) {
    if (ref.kind === 'active') {
      if (agentId !== undefined) throw new ModelFailure('invalid');
      const job = this.jobs.get(sessionId);
      if (this.closed || job?.projectId !== projectId || job.runId !== ref.id)
        throw new ModelFailure('invalid');
      return chatImage.parse(job.images?.[ref.index]);
    }
    const dir = await this.historyDir(projectId, sessionId);
    return chatImage.parse(
      await this.host.chat({
        type: 'chat-image',
        requestId: crypto.randomUUID(),
        dir,
        ...(agentId !== undefined && { agentId }),
        ref,
      }),
    );
  }
  async toolDetail(
    projectId: string,
    sessionId: string,
    request: ToolRequest,
    agentId?: number,
  ) {
    const dir = await this.historyDir(projectId, sessionId);
    return toolChunk.parse(
      await this.host.chat({
        type: 'chat-tool-detail',
        requestId: crypto.randomUUID(),
        dir,
        ...(agentId !== undefined && { agentId }),
        request,
      }),
    );
  }
  async older(
    projectId: string,
    sessionId: string,
    maxEntryId: number,
    agentId?: number,
  ) {
    const dir = await this.historyDir(projectId, sessionId);
    return chatPage.parse(
      await this.host.chat({
        type: 'chat-older',
        requestId: crypto.randomUUID(),
        dir,
        ...(agentId !== undefined && { agentId }),
        maxEntryId,
      }),
    );
  }
  private freeze<
    T extends { text: string; references?: SendInput['references'] },
  >(projectId: string, input: T) {
    if (!input.references) return input;
    if (!this.library) throw new ModelFailure('invalid');
    return {
      ...input,
      references: undefined,
      text: this.library.submit(projectId, input.text, input.references),
    };
  }
  send(params: SendInput & { runId: string }) {
    if (params.continueId && params.references)
      throw new ModelFailure('invalid');
    return this.start(params.projectId, params.sessionId, {
      ...this.freeze(params.projectId, params),
      title: sessionTitle(params.text, params.skills),
    }).then((result) => {
      if (params.references && result.sessionId)
        this.library?.recordCitations(
          params.projectId,
          result.sessionId,
          params.references,
          false,
        );
      return result;
    });
  }
  compact(params: CompactInput) {
    return this.start(params.projectId, params.sessionId, {
      ...params,
      action: 'compact',
    });
  }
  async queue({ projectId, sessionId, runId, operation }: QueueInput) {
    const job = this.jobs.get(sessionId);
    if (
      !job ||
      job.projectId !== projectId ||
      job.runId !== runId ||
      job.view?.active?.action === 'discard' ||
      job.view?.active?.action === 'compact' ||
      job.cancel.signal.aborted
    )
      throw new ModelFailure('invalid');
    // 首条消息可能还在准备模型或打开会话；只等待这一次运行就绪。
    const frozen =
      operation.mode === 'withdraw' || operation.mode === 'agent'
        ? operation
        : this.freeze(projectId, operation);
    const targetId = await job.ready;
    if (
      !targetId ||
      this.jobs.get(sessionId) !== job ||
      job.cancel.signal.aborted
    )
      throw new ModelFailure('invalid');
    try {
      await this.host.chat({
        type: 'chat-queue',
        requestId: crypto.randomUUID(),
        targetId,
        operation: frozen,
        ...('skills' in frozen &&
          frozen.skills && {
            skillPolicy: this.projects.skills(projectId).effective,
          }),
      });
      if (
        operation.mode !== 'withdraw' &&
        operation.mode !== 'agent' &&
        operation.references
      )
        this.library?.recordCitations(
          projectId,
          sessionId,
          operation.references,
          true,
        );
    } catch (error) {
      if (error instanceof SkillFailure) throw error;
      throw new ModelFailure('unavailable');
    }
  }
  recover(params: RecoveryInput) {
    return this.start(params.projectId, params.sessionId, params);
  }
  stop(projectId: string, runId: string, sessionId?: string) {
    for (const [id, job] of this.jobs)
      if (
        (!sessionId || sessionId === id) &&
        job.projectId === projectId &&
        job.runId === runId
      )
        job.cancel.abort();
  }
  close() {
    this.closed = true;
    for (const job of this.jobs.values()) job.cancel.abort();
  }
  private start(
    projectId: string,
    sessionId?: string | null,
    params?: Operation,
    waitFor?: string,
    change?: ArchiveChange,
  ): Promise<ChatSnapshot> {
    if (this.closed || !this.projects.list().some((p) => p.id === projectId))
      throw new ModelFailure('invalid');
    const previous =
      sessionId === null ? undefined : this.sessions.get(projectId, sessionId);
    if (sessionId && !previous) throw new ModelFailure('invalid');
    if (!previous && !params)
      return Promise.resolve({
        sessionId: null,
        messages: [],
        state: 'idle',
        truncated: false,
      });
    // 首次发送沿用已通过协议校验的运行 UUID，界面在首次增量前即可切换回来。
    const id = z.uuid().parse(previous?.id ?? params?.runId);
    const job = this.jobs.get(id);
    if (job && !params && job.projectId === projectId) {
      if (!job.view?.active || waitFor === job.runId) return job.done;
      return Promise.resolve({
        ...job.view,
        active: { ...job.view.active, stopping: job.cancel.signal.aborted },
      });
    }
    if (
      job ||
      (params && [...this.jobs.values()].some((j) => j.runId === params.runId))
    )
      throw new ModelFailure('busy');
    const cancel = new AbortController();
    const view: ChatSnapshot | undefined = params
      ? {
          sessionId: id,
          messages: [],
          state: 'idle',
          truncated: false,
          active: {
            id: params.runId,
            text:
              'text' in params && !params.continueId && !params.target
                ? params.text
                : '',
            ...('skills' in params &&
              params.skills && { skills: params.skills }),
            ...('images' in params &&
              params.images && { imageCount: params.images.length }),
            action: 'action' in params ? params.action : undefined,
            partial: '',
            sequence: 0,
            stopping: false,
          },
        }
      : undefined;
    // 停止后 Host 不再转发进度；同时清除快照和订阅副本中的重试状态。
    if (view)
      cancel.signal.addEventListener(
        'abort',
        () => {
          const active = view.active;
          if (this.closed || !active) return;
          active.retry = null;
          this.notify({
            projectId,
            sessionId: id,
            runId: active.id,
            sequence: ++active.sequence,
            partial: active.partial,
            stopping: true,
            retry: null,
          });
        },
        { once: true },
      );
    let markReady!: (targetId?: string) => void;
    const ready = new Promise<string | undefined>((resolve) => {
      markReady = resolve;
    });
    const done = this.execute(
      projectId,
      id,
      cancel.signal,
      previous,
      (targetId) => {
        markReady(targetId);
        if (!this.closed && previous?.stopReason)
          this.sessions.setStopReason(id, undefined);
      },
      () => cancel.abort('idle_timeout'),
      params,
      view,
      change,
    )
      .then(
        (result) => {
          if (result.state === 'failed' || result.state === 'recovery')
            this.activity.set(id, result.state);
          else if (params) {
            if (
              result.state === 'idle' &&
              (!('action' in params) || params.action === 'resume')
            )
              this.activity.set(id, 'completed');
            else this.activity.delete(id);
          }
          if (
            !this.closed &&
            params &&
            (result.stopReason || previous?.stopReason)
          )
            this.sessions.setStopReason(id, result.stopReason);
          return result;
        },
        (error) => {
          if (!this.closed && params && error instanceof ChatInterrupted) {
            this.activity.set(id, 'failed');
            this.sessions.setStopReason(id, error.reason);
          }
          throw error;
        },
      )
      .finally(() => {
        markReady();
        this.jobs.delete(id);
        if (params) this.finish?.(params.runId);
      });
    this.jobs.set(id, {
      projectId,
      view,
      runId: params?.runId,
      images: params && 'images' in params ? params.images : undefined,
      done,
      cancel,
      ready,
    });
    return done;
  }
  private async checkStorage(id: string, dir: string, location: unknown) {
    if (location !== `sessions/${id}` || !(await lstat(dir)).isDirectory())
      throw new SessionStorageError();
    const file = await lstat(join(dir, 'session.sqlite'));
    if (!file.isFile() || !file.size) throw new SessionStorageError();
  }
  private async inspect(
    id: string,
    dir: string,
    previous: NonNullable<ReturnType<Sessions['get']>>,
    signal: AbortSignal,
  ) {
    try {
      await this.checkStorage(id, dir, previous.location);
      const value = await this.host.chat(
        { type: 'chat-history', requestId: crypto.randomUUID(), dir },
        signal,
      );
      signal.throwIfAborted();
      const snapshot = chatSnapshot.parse(value);
      if (previous.status !== 'ready') this.sessions.reconcile(id, 'ready');
      const reason = stopReason.safeParse(previous.stopReason).data;
      return {
        ...snapshot,
        sessionId: id,
        ...(reason && { stopReason: reason }),
      };
    } catch (error) {
      if (error instanceof ChatInterrupted) throw error;
      // 握手或传输失败不能推断会话库损坏。
      if (
        error instanceof SessionStorageError ||
        (error instanceof Error && 'code' in error)
      ) {
        if (!this.closed && !signal.aborted)
          this.sessions.reconcile(id, 'failed');
        throw new ModelFailure('storage');
      }
      throw new ModelFailure('unavailable');
    }
  }
  private async resolvePending(
    dir: string,
    snapshot: ChatSnapshot,
    params: RecoveryInput,
    signal: AbortSignal,
    progress: (frame: ChatProgress) => void,
    markReady: (targetId: string) => void,
    onIdleTimeout: () => void,
  ) {
    const { projectId, sessionId, recoveryId, action } = params;
    if (snapshot.state !== 'recovery' || snapshot.recoveryId !== recoveryId)
      throw new ModelFailure('invalid');
    const choice = snapshot.choice;
    const resume = action === 'resume';
    if (resume && !choice) throw new ModelFailure('invalid');
    const tools = resume
      ? this.library?.forRun(projectId, sessionId)
      : undefined;
    const project =
      resume && choice
        ? {
            machine: this.projects.machine(projectId),
            mcp: this.projects.program(projectId),
            agentKnowledge: tools?.agentKnowledge,
            skillPolicy: this.projects.skills(projectId).effective,
            ...(await this.agentResources(projectId, choice.providerId)),
            projectRoot: (await this.workspaces.resolve(projectId, sessionId))
              .path,
          }
        : undefined;
    if (
      project &&
      snapshot.agents?.some(
        (agent) =>
          agent.state === 'interrupted' &&
          (!project.agentModels.includes(agent.modelId) ||
            (agent.workspaceId &&
              !project.agentWorktrees.some(
                (tree) => tree.id === agent.workspaceId,
              ))),
      )
    )
      throw new ModelFailure('invalid');
    const provider =
      resume && choice
        ? await this.models.forChat(choice.providerId, choice.modelId)
        : undefined;
    const result = await this.host.chat(
      {
        type: 'chat-recover',
        requestId: crypto.randomUUID(),
        dir,
        action,
        recoveryId,
        project,
        provider,
      },
      signal,
      progress,
      markReady,
      onIdleTimeout,
      tools?.access,
    );
    const resolved = chatSnapshot.parse(result);
    if (!this.closed) this.sessions.mark(sessionId, 'ready');
    return { ...resolved, sessionId };
  }
  private async execute(
    projectId: string,
    id: string,
    signal: AbortSignal,
    previous: ReturnType<Sessions['get']>,
    markReady: (targetId: string) => void,
    onIdleTimeout: () => void,
    params?: Operation,
    view?: ChatSnapshot,
    change?: ArchiveChange,
  ): Promise<ChatSnapshot> {
    const dir = join(this.root, 'sessions', id);
    const requestId = crypto.randomUUID();
    const snapshot = previous
      ? await this.inspect(id, dir, previous, signal)
      : undefined;
    if (change) {
      if (
        !snapshot?.agents?.some((row) => row.id === change.id) ||
        snapshot.state === 'recovery'
      )
        throw new ModelFailure('invalid');
      const value = await this.host.chat(
        { type: 'chat-manage', requestId, dir, change },
        signal,
      );
      return {
        ...chatSnapshot.parse(value),
        sessionId: id,
        stopReason: snapshot.stopReason,
      };
    }
    if (snapshot && view) Object.assign(view, snapshot);
    if (!params) {
      if (!snapshot) throw new ModelFailure('invalid');
      return snapshot;
    }
    const progress: (frame: ChatProgress) => void = (frame) => {
      const active = view?.active;
      if (!this.closed && !signal.aborted && active) {
        active.partial = frame.partial;
        if (frame.thought !== undefined) active.thought = frame.thought;
        if (frame.retry !== undefined) active.retry = frame.retry;
        if (frame.records) active.records = frame.records;
        if (frame.queued) active.queued = frame.queued;
        if (frame.context) active.context = frame.context;
        if (frame.agents) active.agents = frame.agents;
        if (frame.mainIdle !== undefined) active.mainIdle = frame.mainIdle;
        // 主代理已结束时，子代理仍可能继续运行，不能保留上轮的退避状态。
        const clearRetry = active.mainIdle && active.retry;
        if (clearRetry) active.retry = null;
        this.notify({
          projectId,
          sessionId: id,
          runId: params.runId,
          sequence: ++active.sequence,
          ...frame,
          ...(clearRetry && { retry: null }),
        });
      }
    };
    if ('action' in params) {
      if (!snapshot) throw new ModelFailure('invalid');
      if (params.action === 'compact') {
        if (snapshot.state === 'recovery') throw new ModelFailure('recovery');
        const { choice } = snapshot;
        // 手动压缩只允许原模型，切换选择不能将整段历史静默发送给另一服务商。
        if (
          !choice ||
          choice.providerId !== params.providerId ||
          choice.modelId !== params.modelId
        )
          throw new ModelFailure('invalid');
        const provider = await this.models.forChat(
          choice.providerId,
          choice.modelId,
        );
        signal.throwIfAborted();
        const result = await this.host.chat(
          { type: 'chat-compact', requestId, dir, choice, provider },
          signal,
          progress,
          markReady,
          onIdleTimeout,
        );
        return {
          ...chatSnapshot.parse(result),
          sessionId: id,
          stopReason: snapshot.stopReason,
        };
      }
      return this.resolvePending(
        dir,
        snapshot,
        params,
        signal,
        progress,
        markReady,
        onIdleTimeout,
      );
    }
    if (snapshot?.state === 'recovery') throw new ModelFailure('recovery');
    const {
      modelId,
      thinking,
      fastMode,
      text,
      images,
      providerId,
      maxTurns,
      continueId,
      target,
    } = params;
    if (
      target &&
      (!snapshot?.agents?.some((row) => row.id === target) ||
        snapshot.choice?.providerId !== providerId ||
        snapshot.choice.modelId !== modelId)
    )
      throw new ModelFailure('invalid');
    if (
      continueId &&
      (!params.sessionId || snapshot?.continueId !== continueId)
    )
      throw new ModelFailure('invalid');
    if (view) view.choice = { modelId, thinking, providerId, fastMode };
    if (params.workspace && params.sessionId !== null)
      throw new ModelFailure('invalid');
    const catalog = await this.levels();
    signal.throwIfAborted();
    const provider = await this.models.forChat(providerId, modelId);
    if (
      !levelsFor(catalog, provider.kind, modelId).includes(thinking) ||
      (fastMode && !supportsFastMode(catalog, provider.kind, modelId)) ||
      (images &&
        !supportsImages(
          catalog,
          provider.kind,
          modelId,
          provider.visionModels?.includes(modelId),
        ))
    )
      throw new ModelFailure('invalid');
    signal.throwIfAborted();
    const extra = await this.agentResources(projectId, providerId);
    const workspace = previous
      ? await this.workspaces.resolve(projectId, id)
      : await this.workspaces.createSession(
          projectId,
          id,
          params.title,
          signal,
          params.workspace,
        );
    const tools = this.library?.forRun(projectId, id);
    const project = {
      projectRoot: workspace.path,
      ...extra,
      machine: this.projects.machine(projectId),
      mcp: this.projects.program(projectId),
      agentKnowledge: tools?.agentKnowledge,
      skillPolicy: this.projects.skills(projectId).effective,
    };
    try {
      signal.throwIfAborted();
      const value = await this.host.chat(
        {
          type: 'chat-send',
          project,
          requestId,
          dir,
          existing: !!previous,
          input: {
            provider,
            modelId,
            thinking,
            fastMode,
            text,
            skills: params.skills,
            images,
            maxTurns,
            continueId,
            target,
          },
        },
        signal,
        progress,
        markReady,
        onIdleTimeout,
        tools?.access,
      );
      const snapshot = chatSnapshot.parse(value);
      if (!this.closed) this.sessions.mark(id, 'ready');
      return { ...snapshot, sessionId: id };
    } catch (error) {
      // Skill 校验在 Agent 打开会话库之前完成。只撤销本次预留的空目录，不删除任何已有文件。
      if (error instanceof SkillFailure) {
        if (!previous && !this.closed) {
          this.sessions.cancelCreation(id);
          await rmdir(dir).catch(() => {});
        }
        throw error;
      }
      if (!previous && !this.closed) this.sessions.mark(id, 'failed');
      if (error instanceof ChatInterrupted) throw error;
      throw new ModelFailure('unavailable');
    }
  }
}
