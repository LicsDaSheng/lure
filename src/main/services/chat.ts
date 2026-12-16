import { lstat, mkdir, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import {
  type ChatProgress,
  type ChatSnapshot,
  type chatEvent,
  chatSnapshot,
  levelsFor,
  type RecoveryInput,
  type SendInput,
  thinkingCatalog,
} from '../../shared/chat';
import { ModelFailure } from '../models/discovery';
import type { ModelService } from '../models/service';
import type { Projects, Sessions } from '../repositories';
import { type Host, SessionStorageError } from '../runtime/host';

type Operation = (SendInput & { runId: string }) | RecoveryInput;
type Job = {
  projectId: string;
  view?: ChatSnapshot;
  runId?: string;
  cancel: AbortController;
  done: Promise<ChatSnapshot>;
};
export class ChatService {
  private readonly jobs = new Map<string, Job>();
  private closed = false;
  constructor(
    private root: string,
    private projects: Projects,
    private sessions: Sessions,
    private models: ModelService,
    private host: Host,
    private notify: (frame: z.infer<typeof chatEvent>) => void,
  ) {}
  private async project(projectId: string) {
    const projectRoot = this.projects
      .list()
      .find((p) => p.id === projectId)?.path;
    if (!projectRoot || (await realpath(projectRoot)) !== projectRoot)
      throw new ModelFailure('invalid');
    const info = await lstat(projectRoot, { bigint: true });
    if (!info.isDirectory()) throw new ModelFailure('invalid');
    return { projectRoot, identity: `${info.dev}:${info.ino}` };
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
    return this.sessions.summaries();
  }
  isRunning(projectId: string) {
    for (const job of this.jobs.values())
      if (job.projectId === projectId && job.runId) return true;
    return false;
  }
  async history(
    projectId: string,
    sessionId?: string | null,
    waitFor?: string,
  ) {
    return this.start(projectId, sessionId, undefined, waitFor);
  }
  send(params: SendInput & { runId: string }) {
    return this.start(params.projectId, params.sessionId, params);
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
            text: 'text' in params && !params.continueId ? params.text : '',
            action: 'action' in params ? params.action : undefined,
            partial: '',
            sequence: 0,
            stopping: false,
          },
        }
      : undefined;
    const done = this.execute(
      projectId,
      id,
      cancel.signal,
      previous,
      params,
      view,
    ).finally(() => this.jobs.delete(id));
    this.jobs.set(id, { projectId, view, runId: params?.runId, done, cancel });
    return done;
  }
  private async inspect(
    id: string,
    dir: string,
    previous: NonNullable<ReturnType<Sessions['get']>>,
    signal: AbortSignal,
  ) {
    try {
      if (
        previous.location !== `sessions/${id}` ||
        !(await lstat(dir)).isDirectory()
      )
        throw new SessionStorageError();
      const file = await lstat(join(dir, 'session.sqlite'));
      if (!file.isFile() || !file.size) throw new SessionStorageError();
      const value = await this.host.chat(
        { type: 'chat-history', requestId: crypto.randomUUID(), dir },
        signal,
      );
      signal.throwIfAborted();
      const snapshot = chatSnapshot.parse(value);
      if (previous.status !== 'ready') this.sessions.reconcile(id, 'ready');
      return { ...snapshot, sessionId: id };
    } catch (error) {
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
  ) {
    const { projectId, sessionId, recoveryId, action } = params;
    if (snapshot.state !== 'recovery' || snapshot.recoveryId !== recoveryId)
      throw new ModelFailure('invalid');
    const choice = snapshot.choice;
    const resume = action === 'resume';
    if (resume && !choice) throw new ModelFailure('invalid');
    const project = resume ? await this.project(projectId) : undefined;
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
    );
    return { ...chatSnapshot.parse(result), sessionId };
  }
  private async execute(
    projectId: string,
    id: string,
    signal: AbortSignal,
    previous: ReturnType<Sessions['get']>,
    params?: Operation,
    view?: ChatSnapshot,
  ): Promise<ChatSnapshot> {
    const dir = join(this.root, 'sessions', id);
    const requestId = crypto.randomUUID();
    const snapshot = previous
      ? await this.inspect(id, dir, previous, signal)
      : undefined;
    if (snapshot && view) Object.assign(view, snapshot);
    if (!params) {
      if (!snapshot) throw new ModelFailure('invalid');
      return snapshot;
    }
    const progress: (frame: ChatProgress) => void = (frame) => {
      const active = view?.active;
      if (!this.closed && !signal.aborted && active) {
        active.partial = frame.partial;
        if (frame.records) active.records = frame.records;
        this.notify({
          projectId,
          sessionId: id,
          runId: params.runId,
          sequence: ++active.sequence,
          ...frame,
        });
      }
    };
    if ('action' in params) {
      if (!snapshot) throw new ModelFailure('invalid');
      return this.resolvePending(dir, snapshot, params, signal, progress);
    }
    if (snapshot?.state === 'recovery') throw new ModelFailure('recovery');
    const { modelId, thinking, text, providerId, maxTurns, continueId } =
      params;
    if (
      continueId &&
      (!params.sessionId || snapshot?.continueId !== continueId)
    )
      throw new ModelFailure('invalid');
    if (view) view.choice = { modelId, thinking, providerId };
    const project = await this.project(projectId);
    const catalog = await this.levels();
    signal.throwIfAborted();
    const provider = await this.models.forChat(providerId, modelId);
    if (!levelsFor(catalog, provider.kind, modelId).includes(thinking))
      throw new ModelFailure('invalid');
    signal.throwIfAborted();
    if (!previous) {
      // 排他保留目录，不能把无索引的历史目录绑定到新项目。
      await mkdir(dir, { mode: 0o700 });
      signal.throwIfAborted();
      this.sessions.create(
        id,
        projectId,
        Array.from(text.trim().replace(/\s+/g, ' ')).slice(0, 60).join(''),
      );
    }
    try {
      signal.throwIfAborted();
      const value = await this.host.chat(
        {
          type: 'chat-send',
          project,
          requestId,
          dir,
          existing: !!previous,
          input: { provider, modelId, thinking, text, maxTurns, continueId },
        },
        signal,
        progress,
      );
      const snapshot = chatSnapshot.parse(value);
      if (!this.closed) this.sessions.mark(id, 'ready');
      return { ...snapshot, sessionId: id };
    } catch {
      if (!previous && !this.closed) this.sessions.mark(id, 'failed');
      throw new ModelFailure('unavailable');
    }
  }
}
