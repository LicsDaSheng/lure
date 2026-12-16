import { lstat, mkdir, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import {
  type ChatProgress,
  type ChatSnapshot,
  chatSnapshot,
  levelsFor,
  type SendInput,
  thinkingCatalog,
} from '../../shared/chat';
import { ModelFailure } from '../models/discovery';
import type { ModelService } from '../models/service';
import type { Projects, Sessions } from '../repositories';
import type { Host } from '../runtime/host';

type Job = {
  runId?: string;
  cancel: AbortController;
  done: Promise<ChatSnapshot>;
};
export class ChatService {
  private readonly jobs = new Map<string, Job>();
  private closed = false;
  private readonly grants = new Map<string, string>();
  private readonly authorizing = new Set<string>();
  constructor(
    private root: string,
    private projects: Projects,
    private sessions: Sessions,
    private models: ModelService,
    private host: Host,
    private notify: (
      frame: ChatProgress & { projectId: string; runId: string },
    ) => void,
    private confirm: (path: string) => Promise<boolean> = async () => false,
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
  async fileAccess(projectId: string, enabled: boolean) {
    if (
      this.closed ||
      this.jobs.has(projectId) ||
      this.authorizing.has(projectId)
    )
      throw new ModelFailure('busy');
    this.grants.delete(projectId);
    if (!enabled) return false;
    this.authorizing.add(projectId);
    try {
      const project = await this.project(projectId);
      if (!(await this.confirm(project.projectRoot)) || this.closed)
        return false;
      if ((await this.project(projectId)).identity !== project.identity)
        throw new ModelFailure('invalid');
      this.grants.set(projectId, project.identity);
      return true;
    } finally {
      this.authorizing.delete(projectId);
    }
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
  async history(projectId: string, sessionId?: string | null) {
    const job = this.jobs.get(projectId);
    if (job && sessionId !== undefined) throw new ModelFailure('busy');
    const snapshot = await (job?.done ??
      this.start(projectId, undefined, sessionId));
    // 授权只存在于本次应用运行期间，不写入 Durable 历史。
    return { ...snapshot, fileAccess: this.grants.has(projectId) };
  }
  send(params: SendInput & { runId: string }) {
    if (
      this.jobs.has(params.projectId) ||
      this.authorizing.has(params.projectId)
    )
      throw new ModelFailure('busy');
    return this.start(params.projectId, params, params.sessionId);
  }
  stop(projectId: string, runId: string) {
    const job = this.jobs.get(projectId);
    if (job?.runId === runId) job.cancel.abort();
  }
  close() {
    this.closed = true;
    for (const job of this.jobs.values()) job.cancel.abort();
  }
  private start(
    projectId: string,
    params?: SendInput & { runId: string },
    sessionId?: string | null,
  ) {
    if (this.closed || !this.projects.list().some((p) => p.id === projectId))
      throw new ModelFailure('invalid');
    const cancel = new AbortController();
    const done = this.execute(
      projectId,
      cancel.signal,
      params,
      sessionId,
    ).finally(() => this.jobs.delete(projectId));
    this.jobs.set(projectId, { runId: params?.runId, done, cancel });
    return done;
  }
  private async execute(
    projectId: string,
    signal: AbortSignal,
    params?: SendInput & { runId: string },
    sessionId?: string | null,
  ): Promise<ChatSnapshot> {
    const previous =
      sessionId === null ? undefined : this.sessions.get(projectId, sessionId);
    if (sessionId && !previous) throw new ModelFailure('invalid');
    if (!previous && !params)
      return { sessionId: null, messages: [], state: 'idle', truncated: false };
    const id = previous ? z.uuid().parse(previous.id) : crypto.randomUUID();
    const dir = join(this.root, 'sessions', id);
    if (previous) {
      if (
        previous.location !== `sessions/${id}` ||
        !(await lstat(dir)).isDirectory() ||
        !(await lstat(join(dir, 'session.sqlite'))).isFile()
      )
        throw new ModelFailure('storage');
    }
    signal.throwIfAborted();
    const requestId = crypto.randomUUID();
    if (!params)
      return {
        ...chatSnapshot.parse(
          await this.host.chat(
            { type: 'chat-history', requestId, dir },
            signal,
          ),
        ),
        sessionId: id,
      };
    const { modelId, thinking, text, runId, providerId } = params;
    const project = await this.project(projectId);
    if (params.fileAccess && this.grants.get(projectId) !== project.identity) {
      this.grants.delete(projectId);
      throw new ModelFailure('invalid');
    }
    const catalog = await this.levels();
    signal.throwIfAborted();
    const provider = await this.models.forChat(providerId, modelId);
    if (!levelsFor(catalog, provider.kind, modelId).includes(thinking))
      throw new ModelFailure('invalid');
    signal.throwIfAborted();
    if (!previous) {
      await mkdir(dir, { mode: 0o700 });
      signal.throwIfAborted();
      this.sessions.create(
        id,
        projectId,
        Array.from(text.trim().replace(/\s+/g, ' ')).slice(0, 60).join(''),
      );
    }
    try {
      const value = await this.host.chat(
        {
          type: 'chat-send',
          project: { ...project, fileAccess: params.fileAccess === true },
          requestId,
          dir,
          existing: !!previous,
          input: { provider, modelId, thinking, text },
        },
        signal,
        (frame) => {
          if (!this.closed && !signal.aborted)
            this.notify({ projectId, runId, ...frame });
        },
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
