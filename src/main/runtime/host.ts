import type { Status } from '../../shared/events';
import { workerReply } from '../../shared/ipc';

interface Worker {
  on(event: 'message', callback: (value: unknown) => void): unknown;
  once(event: 'exit', callback: () => void): unknown;
  postMessage(data: unknown): void;
  kill(): unknown;
}
export class Host {
  private worker?: Worker;
  private ready = false;
  private pending = new Map<
    string,
    { resolve: () => void; reject: () => void }
  >();
  private closing = false;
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
    if (!this.closing) this.notify({ type: 'offline' });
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
      } else if (reply.type === 'pong' && this.ready) {
        this.pending.get(reply.requestId)?.resolve();
        this.pending.delete(reply.requestId);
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
