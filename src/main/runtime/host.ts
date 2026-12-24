import { isDeepStrictEqual } from 'node:util';
import type {
  ChatProgress,
  Interruption,
  StopRequest,
} from '../../shared/chat';
import type {
  EnvironmentCall,
  EnvironmentResult,
} from '../../shared/environment';
import type { Status } from '../../shared/events';
import {
  type WorkerCommand,
  type WorkerReply,
  workerReply,
} from '../../shared/ipc';
import type { NoteCall, NoteResult } from '../../shared/library';
import type { ProxySettings } from '../../shared/proxy';
import { SkillFailure } from '../../shared/skills';
import { RunWatchdog } from './run-watchdog';

type CodexRequest = Extract<
  WorkerCommand,
  { type: 'codex-login' | 'codex-list' | 'codex-renew' }
>;
type CodexReply = Extract<WorkerReply, { type: `codex-${string}` }>;
type ChatReply = Extract<WorkerReply, { type: `chat-${string}` }>;
type ChatRequest = Extract<
  WorkerCommand,
  {
    type:
      | 'chat-send'
      | 'chat-compact'
      | 'chat-queue'
      | 'chat-recover'
      | 'chat-history'
      | 'chat-manage'
      | 'chat-older'
      | 'chat-tool-detail'
      | 'chat-image'
      | 'chat-distill'
      | 'chat-probe'
      | 'chat-levels';
  }
>;
type ChatValue = Extract<ChatReply, { type: 'chat-result' }>['value'];

interface Worker {
  on(event: 'message', callback: (value: unknown) => void): unknown;
  once(event: 'exit', callback: () => void): unknown;
  postMessage(data: unknown): void;
  kill(): unknown;
}
export class SessionStorageError extends Error {}
export class ChatInterrupted extends Error {
  constructor(readonly reason: Interruption) {
    super(reason);
  }
}
export class Host {
  private worker?: Worker;
  private environmentCalls = new Map<
    string,
    (value?: EnvironmentResult) => void
  >();
  private watchdog?: RunWatchdog;
  private draining = new Map<string, { dir: string; release: () => void }>();
  private ready = false;
  private offline = false;
  private pending = new Map<
    string,
    { resolve: () => void; reject: () => void }
  >();
  private closing = false;
  private proxyChange?: { id: string; finish: (ok: boolean) => void };
  private chats = new Map<
    string,
    {
      reply: (value: ChatReply) => void;
      fail: (reason?: Interruption) => void;
      stopping: () => boolean;
      notes?: (call: NoteCall) => NoteResult;
    }
  >();
  private codexPending = new Map<
    string,
    { reply: (message: CodexReply) => void; fail: () => void }
  >();
  constructor(
    private start: () => Worker,
    private notify: (event: Status) => void,
    private timeout = 15000,
  ) {}
  private disconnect(worker: Worker, reason: Interruption = 'worker_crashed') {
    if (worker !== this.worker) return;
    this.watchdog?.close();
    this.watchdog = undefined;
    this.draining.clear();
    for (const finish of this.environmentCalls.values()) finish();
    this.worker = undefined;
    this.ready = false;
    for (const task of this.pending.values()) task.reject();
    this.pending.clear();
    this.proxyChange?.finish(false);
    for (const task of this.codexPending.values()) task.fail();
    this.codexPending.clear();
    for (const task of this.chats.values()) task.fail(reason);
    this.chats.clear();
    if (!this.closing) {
      this.offline = true;
      this.notify({ type: 'offline' });
    }
  }
  private connect() {
    const worker = this.start();
    this.worker = worker;
    this.watchdog = new RunWatchdog(
      (id) => this.ping(worker, id),
      () => {
        if (worker !== this.worker) return;
        this.disconnect(worker, 'heartbeat_timeout');
        worker.kill();
      },
    );
    worker.once('exit', () => this.disconnect(worker));
    worker.on('message', (raw) => {
      if (worker !== this.worker || this.closing) return;
      const result = workerReply.safeParse(raw);
      if (!result.success) return;
      const reply = result.data;
      if (reply.type === 'environment-result') {
        this.environmentCalls.get(reply.requestId)?.(reply.value);
        return;
      }
      if (reply.type === 'ready' && !this.ready) {
        this.ready = true;
        for (const id of this.pending.keys()) this.ping(worker, id);
      } else if (reply.type === 'note-call') {
        const chat = this.chats.get(reply.targetId);
        const result =
          chat && !chat.stopping() ? chat.notes?.(reply.call) : undefined;
        try {
          worker.postMessage({
            type: 'note-result',
            requestId: reply.requestId,
            result: result ?? {
              status: 'failed',
              summary: '无权访问',
              text: '无权访问',
            },
          });
        } catch {
          this.disconnect(worker);
          worker.kill();
        }
      } else if (reply.type === 'proxy-applied') {
        if (this.proxyChange?.id === reply.requestId)
          this.proxyChange.finish(reply.ok);
      } else if (reply.type === 'pong' && this.ready) {
        this.watchdog?.pong(reply.requestId);
        if (this.offline && this.pending.has(reply.requestId)) {
          this.offline = false;
          this.notify({ type: 'online' });
        }
        this.pending.get(reply.requestId)?.resolve();
        this.pending.delete(reply.requestId);
      } else if (
        this.ready &&
        reply.type !== 'ready' &&
        reply.type !== 'pong'
      ) {
        if (reply.type === 'chat-result' || reply.type === 'chat-failed') {
          const writer = this.draining.get(reply.requestId);
          if (writer) {
            writer.release();
            this.draining.delete(reply.requestId);
            return;
          }
        }
        if (
          reply.type === 'chat-ready' ||
          reply.type === 'chat-activity' ||
          reply.type === 'chat-progress' ||
          reply.type === 'chat-result' ||
          reply.type === 'chat-failed'
        )
          this.chats.get(reply.requestId)?.reply(reply);
        else this.codexPending.get(reply.requestId)?.reply(reply);
      }
    });
    return worker;
  }
  environment: EnvironmentCall = async (job, signal) => {
    signal?.throwIfAborted();
    if (!this.ready) await this.health();
    signal?.throwIfAborted();
    const worker = this.worker;
    if (!worker || this.closing) throw Error('Agent 不可用');
    const requestId = crypto.randomUUID();
    return new Promise<EnvironmentResult>((resolve, reject) => {
      const finish = (result?: EnvironmentResult) => {
        clearTimeout(timer);
        this.environmentCalls.delete(requestId);
        signal?.removeEventListener('abort', cancel);
        if (result) resolve(result);
        else reject(Error('执行环境不可用'));
      };
      const cancel = () => {
        finish();
        try {
          worker.postMessage({ type: 'environment-cancel', requestId });
        } catch {
          /* 进程已退出 */
        }
      };
      const timer = setTimeout(cancel, job.action === 'git' ? 150000 : 90000);
      this.environmentCalls.set(requestId, finish);
      signal?.addEventListener('abort', cancel, { once: true });
      try {
        worker.postMessage({ type: 'environment', requestId, job });
      } catch {
        finish();
      }
    });
  };
  private ping(worker: Worker, requestId: string) {
    try {
      worker.postMessage({ type: 'ping', requestId });
    } catch {
      this.disconnect(worker);
      worker.kill();
    }
  }
  async health() {
    if (this.closing) throw Error('正在退出');
    const worker = this.worker ?? this.connect();
    const id = crypto.randomUUID();
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.disconnect(worker, 'heartbeat_timeout');
        worker.kill();
      }, this.timeout);
      this.pending.set(id, {
        resolve: () => {
          clearTimeout(timer);
          resolve();
        },
        reject: () => {
          clearTimeout(timer);
          reject(Error('连接中断'));
        },
      });
      if (this.ready) this.ping(worker, id);
    });
  }
  async applyProxy(config: ProxySettings) {
    if (!this.ready) await this.health();
    const worker = this.worker;
    if (!worker || this.closing || this.proxyChange)
      throw Error('Agent 不可用');
    const requestId = crypto.randomUUID();
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        // 回执超时意味着进程的代理状态未知，下次必须从已提交的配置启动。
        this.disconnect(worker);
        worker.kill();
      }, this.timeout);
      this.proxyChange = {
        id: requestId,
        finish: (ok) => {
          clearTimeout(timer);
          this.proxyChange = undefined;
          if (ok) resolve();
          else reject(Error('Agent 未应用代理'));
        },
      };
      try {
        worker.postMessage({ type: 'proxy-apply', requestId, config });
      } catch {
        this.proxyChange.finish(false);
      }
    });
  }
  resetProxyWorker() {
    if (!this.worker || this.closing) return;
    const worker = this.worker;
    this.disconnect(worker);
    worker.kill();
  }
  // 宽限期耗尽后只保留写入目录和心跳，不继续持有调用方、进度快照和模型凭据。
  private retainWriter(requestId: string, dir: string) {
    if (!this.watchdog) return;
    this.draining.set(requestId, { dir, release: this.watchdog.watch().clear });
  }
  isDraining(dir: string) {
    for (const writer of this.draining.values())
      if (writer.dir === dir) return true;
    return false;
  }
  async chat(
    cmd: ChatRequest,
    signal?: AbortSignal,
    progress?: (frame: ChatProgress) => void,
    onReady?: (requestId: string) => void,
    onIdleTimeout?: () => void,
    notes?: (call: NoteCall) => NoteResult,
  ) {
    if (
      cmd.type === 'chat-queue' &&
      this.chats.get(cmd.targetId)?.stopping() !== false
    )
      throw Error('任务已结束');
    if ('dir' in cmd && this.isDraining(cmd.dir))
      throw new ChatInterrupted('stop_timeout');
    if (!this.ready) await this.health();
    signal?.throwIfAborted();
    const worker = this.worker;
    if (!worker || this.closing) throw Error('Agent 不可用');
    const { requestId } = cmd;
    const running =
      cmd.type === 'chat-send' ||
      cmd.type === 'chat-compact' ||
      (cmd.type === 'chat-recover' && cmd.action === 'resume');
    return new Promise<ChatValue>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      let stopping: StopRequest | undefined;
      let ready = false;
      let partial = '';
      let thought: ChatProgress['thought'];
      let retry: ChatProgress['retry'];
      let records: ChatProgress['records'] = [];
      const clear = () => {
        clearTimeout(timer);
        watch?.clear();
        signal?.removeEventListener('abort', manual);
        this.chats.delete(requestId);
      };
      const fail = (reason?: Interruption) => {
        clear();
        reject(
          reason && running
            ? new ChatInterrupted(reason)
            : Error('会话操作未完成'),
        );
      };
      const disconnect = () => {
        if (worker !== this.worker) return;
        this.disconnect(worker);
        worker.kill();
      };
      const stop = (reason: StopRequest) => {
        if (stopping) return;
        stopping = reason;
        watch?.stopping();
        clearTimeout(timer);
        // 未确认不等于已停止。保留写入者和心跳，直到终态或进程退出，不误杀其它会话。
        timer = setTimeout(
          running
            ? () => {
                this.retainWriter(requestId, cmd.dir);
                fail('stop_timeout');
              }
            : disconnect,
          this.timeout,
        );
        try {
          worker.postMessage({
            type: 'chat-stop',
            requestId,
            ...(running && { reason }),
          });
        } catch {
          disconnect();
        }
      };
      const manual = () => stop('manual');
      const watch = running
        ? this.watchdog?.watch(() => {
            stop('idle_timeout');
            onIdleTimeout?.();
          })
        : undefined;
      if (!running)
        timer = setTimeout(
          cmd.type === 'chat-queue' ||
            cmd.type === 'chat-distill' ||
            cmd.type === 'chat-probe' ||
            cmd.type === 'chat-tool-detail' ||
            cmd.type === 'chat-image'
            ? () => fail()
            : manual,
          30_000,
        );
      signal?.addEventListener('abort', manual, { once: true });
      this.chats.set(requestId, {
        fail,
        stopping: () => !!stopping,
        notes,
        reply: (frame) => {
          if (
            stopping &&
            frame.type !== 'chat-result' &&
            frame.type !== 'chat-failed'
          )
            return;
          if (frame.type === 'chat-ready') {
            if (!ready) {
              ready = true;
              watch?.progress();
              onReady?.(requestId);
            }
          } else if (frame.type === 'chat-activity') {
            watch?.activity(frame.sequence, frame.toolWaitMs);
          } else if (frame.type === 'chat-progress') {
            if (
              frame.partial !== partial ||
              (frame.thought !== undefined &&
                !isDeepStrictEqual(thought, frame.thought)) ||
              (frame.retry !== undefined &&
                !isDeepStrictEqual(retry, frame.retry)) ||
              (frame.records && !isDeepStrictEqual(records, frame.records))
            )
              watch?.progress();
            partial = frame.partial;
            if (frame.thought !== undefined) thought = frame.thought;
            if (frame.retry !== undefined) retry = frame.retry;
            records = frame.records ?? records;
            progress?.({
              partial,
              ...(frame.thought !== undefined && { thought: frame.thought }),
              ...(frame.retry !== undefined && { retry: frame.retry }),
              ...(frame.records && { records: frame.records }),
              ...(frame.agents && { agents: frame.agents }),
              ...(frame.mainIdle !== undefined && { mainIdle: frame.mainIdle }),
              ...(frame.queued && { queued: frame.queued }),
              ...(frame.context && { context: frame.context }),
            });
          } else if (frame.type === 'chat-failed') {
            if (frame.reason) {
              clear();
              reject(
                frame.reason === 'storage'
                  ? new SessionStorageError()
                  : new SkillFailure(frame.reason),
              );
            } else fail(stopping ? 'stop_timeout' : undefined);
          } else {
            clear();
            const value = frame.value;
            if (
              running &&
              stopping &&
              value &&
              typeof value === 'object' &&
              'state' in value &&
              value.state === 'aborted'
            )
              value.stopReason = stopping;
            resolve(value);
          }
        },
      });
      try {
        worker.postMessage(cmd);
      } catch {
        fail();
      }
    });
  }
  async codex(
    cmd: CodexRequest,
    signal: AbortSignal,
    progress?: (reply: CodexReply) => void,
  ) {
    signal.throwIfAborted();
    await this.health();
    signal.throwIfAborted();
    const worker = this.worker;
    if (!worker || this.closing) throw Error('Agent 不可用');
    const { requestId } = cmd;
    return new Promise<
      Extract<CodexReply, { type: 'codex-result' | 'codex-failed' }>
    >((resolve, reject) => {
      const clear = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', abort);
        this.codexPending.delete(requestId);
      };
      const fail = () => {
        clear();
        reject(Error('Agent 不可用'));
      };
      const abort = () => {
        if (this.worker === worker && !this.closing) {
          try {
            worker.postMessage({ type: 'codex-cancel', requestId });
          } catch {
            /* 进程可能已退出 */
          }
        }
        fail();
      };
      const timer = setTimeout(
        abort,
        cmd.type === 'codex-login' ? 310_000 : this.timeout,
      );
      signal.addEventListener('abort', abort, { once: true });
      this.codexPending.set(requestId, {
        fail,
        reply: (message) => {
          if (
            message.type === 'codex-result' ||
            message.type === 'codex-failed'
          ) {
            clear();
            resolve(message);
          } else progress?.(message);
        },
      });
      try {
        worker.postMessage(cmd);
      } catch {
        fail();
      }
    });
  }
  submitCodex(requestId: string, value: string) {
    if (this.closing || !this.worker || !this.codexPending.has(requestId))
      throw Error('授权已结束');
    this.worker.postMessage({ type: 'codex-manual', requestId, value });
  }
  async close() {
    this.closing = true;
    this.watchdog?.close();
    const worker = this.worker;
    if (!worker) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        worker.kill();
        this.disconnect(worker);
        resolve();
      }, 3000);
      worker.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
      try {
        worker.postMessage({ type: 'close' });
      } catch {
        worker.kill();
      }
    });
  }
}
