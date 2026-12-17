import type { ChatProgress } from '../../shared/chat';
import type { Status } from '../../shared/events';
import {
  type WorkerCommand,
  type WorkerReply,
  workerReply,
} from '../../shared/ipc';

import type { ProxySettings } from '../../shared/proxy';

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
      | 'chat-queue'
      | 'chat-recover'
      | 'chat-history'
      | 'chat-older'
      | 'chat-tool-detail'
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
export class Host {
  private worker?: Worker;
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
    { reply: (value: ChatReply) => void; fail: () => void }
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
  private disconnect(worker: Worker) {
    if (worker !== this.worker) return;
    this.worker = undefined;
    this.ready = false;
    for (const task of this.pending.values()) task.reject();
    this.pending.clear();
    this.proxyChange?.finish(false);
    for (const task of this.codexPending.values()) task.fail();
    this.codexPending.clear();
    for (const task of this.chats.values()) task.fail();
    this.chats.clear();
    if (!this.closing) {
      this.offline = true;
      this.notify({ type: 'offline' });
    }
  }
  private connect() {
    const worker = this.start();
    this.worker = worker;
    worker.once('exit', () => this.disconnect(worker));
    worker.on('message', (raw) => {
      if (worker !== this.worker || this.closing) return;
      const result = workerReply.safeParse(raw);
      if (!result.success) return;
      const reply = result.data;
      if (reply.type === 'ready' && !this.ready) {
        this.ready = true;
        for (const id of this.pending.keys()) this.ping(worker, id);
      } else if (reply.type === 'proxy-applied') {
        if (this.proxyChange?.id === reply.requestId)
          this.proxyChange.finish(reply.ok);
      } else if (reply.type === 'pong' && this.ready) {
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
        if (
          reply.type === 'chat-ready' ||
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
        this.disconnect(worker);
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
  async chat(
    cmd: ChatRequest,
    signal?: AbortSignal,
    progress?: (frame: ChatProgress) => void,
    onReady?: (requestId: string) => void,
  ) {
    if (cmd.type === 'chat-queue' && !this.chats.has(cmd.targetId))
      throw Error('任务已结束');
    if (!this.ready) await this.health();
    signal?.throwIfAborted();
    const worker = this.worker;
    if (!worker || this.closing) throw Error('Agent 不可用');
    const { requestId } = cmd;
    return new Promise<ChatValue>((resolve, reject) => {
      const clear = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', stop);
        this.chats.delete(requestId);
      };
      const fail = () => {
        clear();
        reject(Error('会话操作未完成'));
      };
      let stopping = false;
      const unresponsive = () => {
        if (worker !== this.worker) return;
        // 失联的写入者未释放前不能再开该库，所有在途会话都按结果未知处理。
        this.disconnect(worker);
        worker.kill();
      };
      const stop = () => {
        if (stopping) return;
        stopping = true;
        clearTimeout(timer);
        timer = setTimeout(unresponsive, this.timeout);
        try {
          worker.postMessage({ type: 'chat-stop', requestId });
        } catch {
          unresponsive();
        }
      };
      let timer = setTimeout(
        cmd.type === 'chat-queue' || cmd.type === 'chat-tool-detail'
          ? fail
          : stop,
        cmd.type === 'chat-send' || cmd.type === 'chat-recover'
          ? 600_000
          : 30_000,
      );
      signal?.addEventListener('abort', stop, { once: true });
      this.chats.set(requestId, {
        fail,
        reply: (frame) => {
          if (frame.type === 'chat-ready') onReady?.(requestId);
          else if (frame.type === 'chat-progress')
            progress?.({
              partial: frame.partial,
              ...(frame.records && { records: frame.records }),
              ...(frame.queued && { queued: frame.queued }),
            });
          else if (frame.type === 'chat-failed') {
            if (frame.reason === 'storage') {
              clear();
              reject(new SessionStorageError());
            } else fail();
          } else {
            clear();
            resolve(frame.value);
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
