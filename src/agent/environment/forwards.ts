import { spawn } from 'node:child_process';
import { createServer, type Socket } from 'node:net';
import { type SshTarget, sshArguments } from '@earendil-works/pi-env';
import type { ExecutionTarget } from '../../shared/environment';

// 不开启公网监听或任意目的地址。每个本地客户端只连接已信任机器的回环端口。
export class Forwards {
  private entries = new Map<
    string,
    { scope: string; port: number; local: number; close: () => void }
  >();
  private closed = false;
  private scope(t: ExecutionTarget) {
    return `${t.machine?.id}:${t.projectId}:${t.workspaceId}`;
  }
  list(target: ExecutionTarget) {
    return {
      forwards: [...this.entries]
        .filter(([, e]) => e.scope === this.scope(target))
        .map(([handle, { port, local }]) => ({ handle, port, local })),
    };
  }
  async open(
    target: ExecutionTarget,
    ssh: SshTarget,
    port: number,
    signal?: AbortSignal,
  ) {
    const scope = this.scope(target);
    const sockets = new Set<Socket>();
    const args = sshArguments(ssh);
    const server = createServer((socket) => {
      const child = spawn('ssh', ['-W', `127.0.0.1:${port}`, ...args], {
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'ignore'],
      });
      sockets.add(socket);
      const end = () => socket.destroy();
      child.on('error', end);
      child.stdin.on('error', end);
      child.stdout.on('error', end);
      socket.on('error', end);
      socket.on('close', () => {
        sockets.delete(socket);
        child.kill();
      });
      socket.pipe(child.stdin);
      child.stdout.pipe(socket);
    });
    server.maxConnections = 32;
    const close = () => {
      server.close();
      for (const socket of sockets) socket.destroy();
    };
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const address = server.address();
    if (
      !address ||
      typeof address === 'string' ||
      this.closed ||
      signal?.aborted
    ) {
      close();
      throw Error('端口不可用');
    }
    this.entries.set(crypto.randomUUID(), {
      scope,
      port,
      local: address.port,
      close,
    });
    return this.list(target);
  }
  stop(target: ExecutionTarget, handle: string) {
    const entry = this.entries.get(handle);
    if (!entry || entry.scope !== this.scope(target))
      throw Error('不存在的端口');
    entry.close();
    this.entries.delete(handle);
    return this.list(target);
  }
  close() {
    this.closed = true;
    for (const entry of this.entries.values()) entry.close();
    this.entries.clear();
  }
}
