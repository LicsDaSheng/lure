import { lstat, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import {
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
  constructor(
    private root: string,
    private projects: Projects,
    private sessions: Sessions,
    private models: ModelService,
    private host: Host,
    private notify: (frame: {
      projectId: string;
      runId: string;
      partial: string;
    }) => void,
  ) {}

  async levels() {
    return thinkingCatalog.parse(
      await this.host.chat({
        type: 'chat-levels',
        requestId: crypto.randomUUID(),
      }),
    );
  }
  history(projectId: string) {
    return this.jobs.get(projectId)?.done ?? this.start(projectId);
  }
  send(params: SendInput & { runId: string }) {
    if (this.jobs.has(params.projectId)) throw new ModelFailure('busy');
    return this.start(params.projectId, params);
  }
  stop(projectId: string, runId: string) {
    const job = this.jobs.get(projectId);
    if (job?.runId === runId) job.cancel.abort();
  }
  close() {
    this.closed = true;
    for (const job of this.jobs.values()) job.cancel.abort();
  }
  private start(projectId: string, params?: SendInput & { runId: string }) {
    if (this.closed || !this.projects.list().some((p) => p.id === projectId))
      throw new ModelFailure('invalid');
    const cancel = new AbortController();
    const done = this.execute(projectId, cancel.signal, params).finally(() =>
      this.jobs.delete(projectId),
    );
    this.jobs.set(projectId, { runId: params?.runId, done, cancel });
    return done;
  }
  private async execute(
    projectId: string,
    signal: AbortSignal,
    params?: SendInput & { runId: string },
  ): Promise<ChatSnapshot> {
    const previous = this.sessions.list(projectId)[0];
    if (!previous && !params)
      return { messages: [], state: 'idle', truncated: false };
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
      return chatSnapshot.parse(
        await this.host.chat({ type: 'chat-history', requestId, dir }, signal),
      );
    const { modelId, thinking, text, runId, providerId } = params;
    const catalog = await this.levels();
    signal.throwIfAborted();
    const provider = await this.models.forChat(providerId, modelId);
    if (!levelsFor(catalog, provider.kind, modelId).includes(thinking))
      throw new ModelFailure('invalid');
    signal.throwIfAborted();
    if (!previous) {
      await mkdir(dir, { mode: 0o700 });
      signal.throwIfAborted();
      this.sessions.create(id, projectId, text.trim().slice(0, 60));
    }
    try {
      const value = await this.host.chat(
        {
          type: 'chat-send',
          requestId,
          dir,
          existing: !!previous,
          input: { provider, modelId, thinking, text },
        },
        signal,
        (partial) => {
          if (!this.closed && !signal.aborted)
            this.notify({ projectId, runId, partial });
        },
      );
      const snapshot = chatSnapshot.parse(value);
      if (!this.closed) this.sessions.mark(id, 'ready');
      return snapshot;
    } catch {
      if (!previous && !this.closed) this.sessions.mark(id, 'failed');
      throw new ModelFailure('unavailable');
    }
  }
}
