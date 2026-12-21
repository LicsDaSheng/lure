import { createHash } from 'node:crypto';
import {
  attachTerminal,
  type Connection,
  closeTerminal,
  listTerminals,
  openTerminal,
  type RemoteTerminal,
} from '@earendil-works/pi-env';
import type {
  EnvironmentJob,
  EnvironmentResult,
  ExecutionTarget,
} from '../../shared/environment';

type Attachment = {
  scope: string;
  pty: RemoteTerminal;
  finish: () => void;
  pull: () => Promise<EnvironmentResult>;
};
// 终端由远端 holder 持有，窗口关闭只分离，显式结束才销毁。每个工作区保留一个终端。
export class Terminals {
  private attached = new Map<string, Attachment>();
  private opening = new Set<string>();
  private closed = false;
  constructor(private root: string) {}
  private scope(target: ExecutionTarget) {
    return createHash('sha256')
      .update(
        [
          this.root,
          target.machine?.id ?? 'local',
          target.projectId,
          target.workspaceId,
          target.cwd,
        ].join('\0'),
      )
      .digest('hex');
  }
  async open(
    connection: Connection,
    target: ExecutionTarget,
    cols: number,
    rows: number,
    signal?: AbortSignal,
  ) {
    const scope = this.scope(target);
    if (this.closed || this.opening.has(scope)) throw Error('正在连接终端');
    this.opening.add(scope);
    try {
      for (const [id, item] of this.attached)
        if (item.scope === scope) this.detach(id, item);
      const [prior] = await listTerminals(connection, scope);
      signal?.throwIfAborted();
      if (this.closed) throw Error('已关闭');
      let ended = false;
      let queued = 0;
      let wake: (() => void) | undefined;
      const chunks: Buffer[] = [];
      const onData = (bytes: Uint8Array) => {
        const data = Buffer.from(bytes);
        chunks.push(data);
        queued += data.length;
        while (queued > 4 * 1024 * 1024 && chunks.length > 1)
          queued -= chunks.shift()?.length ?? 0;
        wake?.();
      };
      const pty = prior
        ? await attachTerminal(connection, { scope, id: prior.id, onData })
        : await openTerminal(connection, {
            cwd: target.cwd,
            cols,
            rows,
            keep: { scope },
            onData,
          });
      const finish = () => {
        ended = true;
        wake?.();
      };
      void pty.exited.then(finish, finish);
      if (this.closed || signal?.aborted) {
        if (prior) pty.detach();
        else pty.close();
        throw Error('连接取消');
      }
      if (prior) pty.resize(cols, rows);
      const handle = crypto.randomUUID();
      const pull = async () => {
        if (!ended && !queued)
          await new Promise<void>((resolve) => {
            wake?.();
            const timer = setTimeout(done, 1500);
            function done() {
              clearTimeout(timer);
              wake = undefined;
              resolve();
            }
            wake = done;
          });
        const data = Buffer.concat(chunks, queued).toString('base64');
        chunks.length = 0;
        queued = 0;
        return { data, ended };
      };
      this.attached.set(handle, { scope, pty, finish, pull });
      return { handle };
    } finally {
      this.opening.delete(scope);
    }
  }
  async command(
    connection: Connection,
    job: Extract<
      EnvironmentJob,
      { action: 'read' | 'input' | 'resize' | 'detach' | 'terminate' }
    >,
  ): Promise<EnvironmentResult> {
    const item = this.attached.get(job.handle);
    if (!item || item.scope !== this.scope(job.target))
      throw Error('终端已分离');
    switch (job.action) {
      case 'read':
        return item.pull();
      case 'input':
        item.pty.write(job.data);
        break;
      case 'resize':
        item.pty.resize(job.cols, job.rows);
        break;
      case 'terminate':
        if (item.pty.kept)
          await closeTerminal(connection, item.scope, item.pty.kept);
        else item.pty.close();
        this.detach(job.handle, item);
        break;
      case 'detach':
        this.detach(job.handle, item);
        break;
    }
    return {};
  }
  private detach(handle: string, item: Attachment) {
    this.attached.delete(handle);
    item.finish();
    item.pty.detach();
  }
  close() {
    this.closed = true;
    for (const [id, item] of this.attached) this.detach(id, item);
  }
}
