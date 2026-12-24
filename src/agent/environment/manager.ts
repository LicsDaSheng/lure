import { existsSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import {
  BACKGROUND_CONTEXT,
  type Context,
  withAbortSignal,
} from '@earendil-works/chord/context';
import { type ExecutionEnv, getOrThrow } from '@earendil-works/pi-durable/env';
import { NodeExecutionEnv } from '@earendil-works/pi-durable/env/node';
import {
  acceptHostKey,
  Connection,
  forgetHostKey,
  LocalExecutionEnv,
  localDaemon,
  packagedDaemon,
  RemoteExecutionEnv,
  type RemotePlatform,
  type SshTarget,
  scanHostKey,
  sshConnection,
} from '@earendil-works/pi-env';
import type {
  EnvironmentJob,
  EnvironmentResult,
  ExecutionTarget,
  Machine,
} from '../../shared/environment';
import { SkillCatalog } from '../skills/catalog';
import { browse, directory, FileIndexes, preview } from './files';
import { Forwards } from './forwards';
import { Terminals } from './terminals';

type Address = Pick<Machine, 'id' | 'name' | 'host' | 'port' | 'user'>;
type Pending = { address: Address; lines: string[]; expires: number };

export class EnvironmentManager {
  private connections = new Map<
    string,
    { revision: number; connection: Connection }
  >();
  private scans = new Map<string, Pending>();
  private indexes = new FileIndexes();
  readonly skills = new SkillCatalog();
  private terminals: Terminals;
  private forwards = new Forwards();
  private closed = false;
  private local: string | undefined;
  constructor(
    private root: string,
    private options: { force?: boolean; daemons?: string } = {},
  ) {
    this.terminals = new Terminals(root);
    try {
      const path = this.binary();
      if (existsSync(path)) this.local = path;
    } catch {
      // SDK 未提供当前平台的可执行文件时保留 Node 执行与 SSH 能力。
    }
    if (options.force && !this.local) throw Error('缺少本机 pi-env');
  }
  private binary = (remote?: Pick<RemotePlatform, 'arch' | 'platform'>) => {
    const file = remote ? packagedDaemon(remote) : localDaemon();
    // 使用 SDK 的平台和架构映射；安装包中的真实二进制在 ASAR 之外。
    return this.options.daemons
      ? join(this.options.daemons, basename(dirname(file)), basename(file))
      : file;
  };
  ssh(machine: Address): SshTarget {
    return {
      host: machine.host,
      user: machine.user,
      port: machine.port,
      hostKeyAlias: `lure-${machine.id}`,
      knownHostsFile: join(this.root, 'ssh', `${machine.id}.known_hosts`),
    };
  }
  connection(machine?: Machine) {
    if (this.closed) throw Error('环境已关闭');
    const key = machine?.id ?? 'local';
    const revision = machine?.revision ?? 0;
    const old = this.connections.get(key);
    if (old) {
      if (old.revision === revision) return old.connection;
      if (old.revision > revision) throw Error('连接配置已过期');
      void old.connection.close();
      this.indexes.close();
      this.skills.close(key);
    }
    let connection: Connection;
    if (machine)
      connection = sshConnection({
        ...this.ssh(machine),
        binary: this.binary,
      }).connection;
    else {
      if (!this.local) throw Error('当前平台没有 pi-env');
      connection = new Connection({ command: [this.local] });
    }
    this.connections.set(key, { revision, connection });
    return connection;
  }
  environment({
    cwd,
    machine,
  }: Pick<ExecutionTarget, 'cwd' | 'machine'>): ExecutionEnv {
    if (this.closed) throw Error('环境已关闭');
    if (machine)
      return new RemoteExecutionEnv({
        connection: this.connection(machine),
        id: `lure:ssh:${machine.id}`,
        cwd,
      });
    const local = {
      cwd,
      shellPath: process.platform === 'win32' ? undefined : process.env.SHELL,
    };
    if (!this.local) return new NodeExecutionEnv(local);
    const connection = this.connection();
    return this.options.force
      ? new RemoteExecutionEnv({ ...local, id: 'node:local', connection })
      : new LocalExecutionEnv({ ...local, connection });
  }
  private async forget(machine: Machine) {
    const old = this.connections.get(machine.id);
    this.connections.delete(machine.id);
    this.indexes.close();
    this.skills.close(machine.id);
    await old?.connection.close();
    await forgetHostKey(this.ssh(machine));
  }
  private async inspect(machine: Machine, ctx: Context) {
    const info = await this.connection(machine).info(ctx.abortSignal);
    const platform =
      info.separator === '\\' ? ('windows' as const) : ('posix' as const);
    const home = await directory(
      this.environment({ machine, cwd: info.home }),
      info.home,
      ctx,
    );
    return { ...machine, platform, home };
  }
  async execute(
    job: EnvironmentJob,
    signal?: AbortSignal,
  ): Promise<EnvironmentResult> {
    const ctx = signal
      ? withAbortSignal(signal, BACKGROUND_CONTEXT)
      : BACKGROUND_CONTEXT;
    signal?.throwIfAborted();
    if (this.closed) throw Error('环境已关闭');
    switch (job.action) {
      case 'scan': {
        const { action: _, ...input } = job;
        const address = { ...input, id: crypto.randomUUID() };
        const { lines, fingerprints } = await scanHostKey(this.ssh(address));
        signal?.throwIfAborted();
        if (!fingerprints.length || this.closed) throw Error('没有主机指纹');
        this.scans.clear();
        const token = crypto.randomUUID();
        this.scans.set(token, { address, lines, expires: Date.now() + 120000 });
        return { token, fingerprints };
      }
      case 'trust': {
        const draft = this.scans.get(job.token);
        this.scans.delete(job.token);
        if (!draft || draft.expires < Date.now()) throw Error('请重新检查指纹');
        const machine: Machine = {
          ...draft.address,
          revision: 1,
          platform: 'posix',
          home: '/',
        };
        await acceptHostKey(this.ssh(machine), draft.lines);
        try {
          return { machine: await this.inspect(machine, ctx) };
        } catch (error) {
          await this.forget(machine);
          throw error;
        }
      }
      case 'forget':
        await this.forget(job.machine);
        return {};
      case 'test':
      case 'place': {
        const current = await this.inspect(job.machine, ctx);
        if (
          current.platform !== job.machine.platform ||
          current.home !== job.machine.home
        )
          throw Error('机器账户或系统已变化');
        if (job.action !== 'place') return {};
        const env = this.environment({ machine: current, cwd: current.home });
        return {
          text: await directory(
            env,
            getOrThrow(await env.absolutePath(job.folder, ctx)),
            ctx,
          ),
        };
      }
    }
    const { target } = job;
    const env = this.environment(target);
    const { cwd } = target;
    switch (job.action) {
      case 'skills':
        return {
          skillListing: await this.skills.list(
            env,
            target.machine,
            job.policy,
            signal,
            job.refresh,
          ),
        };
      case 'verify':
        if ((await directory(env, cwd, ctx)) !== cwd)
          throw Error('目录已被替换');
        return {};
      case 'canonical':
        return { text: getOrThrow(await env.canonicalPath(cwd, ctx)) };
      case 'readLink':
        return { text: getOrThrow(await env.readTextFile(cwd, ctx)) };
      case 'reserve':
      case 'mkdir':
        getOrThrow(
          await env.createDir(cwd, { recursive: job.action === 'mkdir' }, ctx),
        );
        return {};
      case 'rmdir':
        getOrThrow(await env.remove(cwd, { recursive: false }, ctx));
        return {};
      case 'git':
        return git(env, job.args, ctx);
      case 'browse':
        return browse(env, target, job.path, ctx);
      case 'search':
        return this.indexes.query(env, job.query, ctx);
      case 'preview':
        return preview(env, target, job.path, ctx);
      case 'terminal':
        return this.terminals.open(
          this.connection(target.machine),
          target,
          job.cols,
          job.rows,
          signal,
        );
      case 'read':
      case 'resize':
      case 'input':
      case 'detach':
      case 'terminate':
        return this.terminals.command(this.connection(target.machine), job);
      case 'forward':
        if (!target.machine) throw Error('只允许 SSH 机器');
        return this.forwards.open(
          target,
          this.ssh(target.machine),
          job.port,
          signal,
        );
      case 'forwards':
        return this.forwards.list(target);
      case 'stopForward':
        return this.forwards.stop(target, job.handle);
    }
  }
  async close() {
    this.closed = true;
    this.terminals.close();
    this.forwards.close();
    this.scans.clear();
    this.indexes.close();
    this.skills.close();
    await Promise.allSettled(
      [...this.connections.values()].map((x) => x.connection.close()),
    );
    this.connections.clear();
  }
}
async function git(env: ExecutionEnv, args: string[], ctx: Context) {
  let text = '',
    err = '';
  const limit = 8 * 1024 * 1024;
  const result = getOrThrow(
    await env.exec(
      [
        'git',
        '--no-optional-locks',
        '-c',
        'core.fsmonitor=false',
        '-c',
        'core.hooksPath=/dev/null',
        ...args,
      ],
      {
        timeout: args[0] === 'worktree' ? 120 : 10,
        env: { LC_ALL: 'C', GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0' },
        onOutput: (chunk, _, { stream }) => {
          if (stream === 'stdout') text += chunk;
          else err += chunk;
          if (text.length + err.length > limit) throw Error('Git 输出过大');
        },
      },
      ctx,
    ),
  );
  if (result.exitCode) {
    if (err.startsWith('fatal: not a git repository'))
      return { text: '', partial: true };
    throw Error('Git 命令失败');
  }
  return { text };
}
