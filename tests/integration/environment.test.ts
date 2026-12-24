import { execFileSync } from 'node:child_process';
import {
  mkdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { BACKGROUND_CONTEXT as ctx } from '@earendil-works/chord/context';
import { afterEach, assert, expect, test, vi } from 'vitest';
import { EnvironmentManager } from '../../src/agent/environment/manager';
import { migrate, migrations, openApp } from '../../src/main/database';
import { Machines, Projects, Sessions } from '../../src/main/repositories';
import { command } from '../../src/shared/ipc';
import { temp } from '../fixtures/temp';

// 只替换测试内明确指定的 SSH 边界，协议和本地 daemon 保持真实。
vi.mock(import('@earendil-works/pi-env'), async (original) => ({
  ...(await original()),
}));
const remote = {
  id: crypto.randomUUID(),
  name: '测试机器',
  host: 'test.invalid',
  revision: 1,
  home: '/home/test',
  platform: 'posix' as const,
};
const managers: EnvironmentManager[] = [];
function fixture(force = false) {
  const root = realpathSync(temp());
  const manager = new EnvironmentManager(root, { force });
  managers.push(manager);
  return { root, manager };
}
afterEach(async () => {
  await Promise.all(managers.splice(0).map((x) => x.close()));
});

test('011 升级保留项目会话，机器隔离同名路径和工作区，不能删除被引用的机器', () => {
  const root = temp();
  const old = new DatabaseSync(join(root, 'app.sqlite'));
  migrate(old, migrations.slice(0, 11));
  old.exec(
    "INSERT INTO projects(id,path,name,accessed) VALUES('old','/repo','local',1)",
  );
  new Sessions(old).create('s', 'old', '原对话');
  old.close();
  const db = openApp(root);
  try {
    const projects = new Projects(db),
      machines = new Machines(db);
    machines.add(remote);
    const id = crypto.randomUUID();
    projects.add(id, '/repo', 'repo', remote.id);
    expect(
      projects.add(crypto.randomUUID(), '/repo', 'repo', remote.id),
    ).toMatchObject({ id, machine: { id: remote.id, name: remote.name } });
    expect(projects.list()).toHaveLength(2);
    expect(new Sessions(db).get('old', 's')?.workspaceId).toBe('old');
    expect(new Sessions(db).workspace(id, id).path).toBe('/repo');
    expect(projects.machine('old')).toBeUndefined();
    expect(projects.machine(id)).toEqual(remote);
    expect(() => machines.remove(remote.id)).toThrow();
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  } finally {
    db.close();
  }
});

test('渲染进程不能指定本地工作目录、连接参数、任意命令或越界文件路径', () => {
  const valid = (params: object) =>
    command.safeParse({
      op: 'environment.run',
      params,
      requestId: crypto.randomUUID(),
    }).success;
  const file = {
    action: 'preview',
    projectId: crypto.randomUUID(),
    path: 'src/a.ts',
  };
  expect(valid(file)).toBe(true);
  for (const path of [
    '../secret',
    'a/../../file',
    '/etc/passwd',
    'C:\\secret',
    '.',
    'a\\..\\x',
  ])
    expect(valid({ ...file, path })).toBe(false);
  expect(valid({ ...file, machine: remote })).toBe(false);
  expect(valid({ ...file, cwd: '/tmp' })).toBe(false);
  expect(valid({ action: 'exec', command: 'git' })).toBe(false);
  expect(
    valid({ action: 'scan', name: 'example', host: '-oProxyCommand=bad' }),
  ).toBe(false);
});

test.each([false, true])(
  '真实 daemon 文件搜索、预览和独立命令取消，全部通过 daemon：%s',
  async (force) => {
    const { manager, root } = fixture(force);
    const cwd = join(root, 'repo');
    mkdirSync(cwd);
    writeFileSync(join(cwd, 'test-one.ts'), '你好');
    symlinkSync(root, join(cwd, 'link'), 'dir');
    writeFileSync(join(root, 'private'), 'secret');
    const target = {
      cwd,
      projectId: crypto.randomUUID(),
      workspaceId: crypto.randomUUID(),
    };
    const first = manager.environment(target);
    const second = manager.environment(target);
    expect(first.id).toBe('node:local');
    expect(first).not.toBe(second);
    const stop = new AbortController();
    const wait = first.exec(
      [process.execPath, '-e', 'setTimeout(()=>{},30000)'],
      undefined,
      { ...ctx, abortSignal: stop.signal },
    );
    const run = second.exec(
      [process.execPath, '-e', 'process.exit(4)'],
      undefined,
      ctx,
    );
    stop.abort();
    expect((await wait).ok).toBe(false);
    expect(await run).toMatchObject({ ok: true, value: { exitCode: 4 } });
    expect(
      await manager.execute({ action: 'search', target, query: 'test-one' }),
    ).toMatchObject({ entries: [{ path: 'test-one.ts' }] });
    expect(
      await manager.execute({ action: 'preview', target, path: 'test-one.ts' }),
    ).toMatchObject({ text: '你好' });
    await expect(
      manager.execute({ action: 'preview', target, path: 'link/private' }),
    ).rejects.toThrow();
    expect(readFileSync(join(root, 'private'), 'utf8')).toBe('secret');
  },
);

test('远端规范化位置验证、Git 命令和项目指令使用同一执行环境，不回退到本地', async () => {
  const { manager, root } = fixture(true);
  const target = {
    cwd: root,
    projectId: crypto.randomUUID(),
    workspaceId: crypto.randomUUID(),
  };
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root });
  expect(
    await manager.execute({
      action: 'git',
      target,
      args: ['branch', '--show-current'],
    }),
  ).toEqual({ text: 'main\n' });
  await expect(
    manager.execute({
      action: 'verify',
      target: { ...target, cwd: join(root, 'missing') },
    }),
  ).rejects.toThrow();
  await manager.close();
  expect(() => manager.environment(target)).toThrow();
});

test('远程工作区在目标机器创建、复用和校验，连接失败不使用本地同名项目', async () => {
  const { WorkspaceService } = await import(
    '../../src/main/services/workspaces'
  );
  const { manager, root } = fixture(true);
  const folder = join(root, 'repo');
  mkdirSync(folder);
  writeFileSync(join(folder, 'a'), 'base');
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      [
        '-c',
        'user.name=Test',
        '-c',
        'user.email=test@example.invalid',
        ...args,
      ],
      { cwd: folder },
    );
  git('init', '-q', '-b', 'main');
  git('add', '.');
  git('commit', '-qm', 'init');
  const local = temp();
  const db = openApp(local);
  const projectId = crypto.randomUUID();
  const sessionId = crypto.randomUUID();
  try {
    const machine = { ...remote, home: root };
    new Machines(db).add(machine);
    const projects = new Projects(db);
    projects.add(projectId, folder, 'repo', machine.id);
    const sessions = new Sessions(db);
    let online = true;
    const api = new WorkspaceService(local, projects, sessions, async (job) => {
      if (!online || !('target' in job)) throw Error('离线');
      expect(job.target.machine).toEqual(machine);
      return manager.execute({
        ...job,
        target: { ...job.target, machine: undefined },
      });
    });
    const ws = await api.createSession(
      projectId,
      sessionId,
      '远程',
      new AbortController().signal,
      { kind: 'new' },
    );
    expect(ws.path.startsWith(join(root, '.lure', 'worktree'))).toBe(true);
    expect(await api.status(projectId, sessionId)).toMatchObject({
      branch: ws.branch,
      changedFiles: 0,
    });
    expect(await api.options(projectId)).toMatchObject({ worktrees: [ws] });
    expect(await api.resolve(projectId, sessionId)).toEqual(ws);
    online = false;
    await expect(api.resolve(projectId, sessionId)).rejects.toThrow();
  } finally {
    db.close();
  }
});

test('右侧文件树和标签只访问 SSH 目标，不能读取或监听本机同名目录', async () => {
  const { FileService } = await import('../../src/main/services/files');
  const { WorkspaceService } = await import(
    '../../src/main/services/workspaces'
  );
  const { manager, root } = fixture(true);
  const local = realpathSync(temp());
  writeFileSync(join(local, 'same.ts'), '本机内容');
  writeFileSync(join(root, 'same.ts'), '远程内容');
  writeFileSync(join(root, 'remote.ts'), 'a'.repeat(70000));
  const data = temp();
  const db = openApp(data);
  const projects = new Projects(db);
  const projectId = crypto.randomUUID();
  const scope = { projectId, workspaceId: projectId };
  new Machines(db).add(remote);
  projects.add(projectId, local, '远程项目', remote.id);
  // 模拟两台机器有相同的绝对路径，目标机的读写使用隔离的真实 daemon。
  const api = new WorkspaceService(data, projects, new Sessions(db), (job) => {
    if (!('target' in job)) throw Error('缺少目标');
    expect(job.target).toEqual({ ...scope, cwd: local, machine: remote });
    return manager.execute({
      ...job,
      target: { ...job.target, machine: undefined, cwd: root },
    });
  });
  const files = new FileService(api, vi.fn());
  const read = () => files.run({ ...scope, action: 'read', path: 'same.ts' });
  try {
    await expect(read()).resolves.toMatchObject({ text: '远程内容' });
    await expect(
      files.run({ ...scope, action: 'list', path: '' }),
    ).resolves.toMatchObject({
      entries: [{ path: 'remote.ts' }, { path: 'same.ts' }],
    });
    await expect(
      files.run({ ...scope, action: 'search', query: 'remote' }),
    ).resolves.toMatchObject({
      entries: [{ path: 'remote.ts' }],
    });
    await expect(
      files.run({ ...scope, action: 'read', path: 'remote.ts' }),
    ).resolves.toMatchObject({ partial: true });
    await expect(
      files.run({ ...scope, action: 'watch', token: crypto.randomUUID() }),
    ).rejects.toThrow();
    await manager.close();
    await expect(read()).rejects.toThrow();
  } finally {
    await files.stop();
    db.close();
  }
});

test('持久终端分离后重新连接保留输出，其他工作区不能获得输入权', async () => {
  if (process.platform === 'win32') return;
  const { manager, root } = fixture();
  const target = {
    cwd: root,
    projectId: crypto.randomUUID(),
    workspaceId: crypto.randomUUID(),
  };
  const open = () =>
    manager.execute({ action: 'terminal', target, cols: 80, rows: 24 });
  const first = await open();
  assert(first.handle);
  let handle = first.handle;
  try {
    await expect(
      manager.execute({
        action: 'input',
        target: { ...target, workspaceId: crypto.randomUUID() },
        handle,
        data: 'bad',
      }),
    ).rejects.toThrow();
    await manager.execute({
      action: 'input',
      target,
      handle,
      data: 'echo lure-$((134+19))\r',
    });
    await manager.execute({ action: 'detach', target, handle });
    const next = await open();
    assert(next.handle);
    handle = next.handle;
    let output = '';
    for (let i = 0; i < 10 && !output.includes('lure-153'); i++)
      output += Buffer.from(
        (await manager.execute({ action: 'read', target, handle })).data ?? '',
        'base64',
      ).toString();
    expect(output).toContain('lure-153');
  } finally {
    await manager.execute({ action: 'terminate', target, handle });
  }
});

test('仅 SSH 允许显式转发，监听地址仅为本机回环，工作区不能关闭别人的转发', async () => {
  const { manager, root } = fixture();
  const target = {
    cwd: root,
    projectId: crypto.randomUUID(),
    workspaceId: crypto.randomUUID(),
  };
  await expect(
    manager.execute({ action: 'forward', target, port: 8080 }),
  ).rejects.toThrow();
  const ssh = { ...target, machine: remote };
  const { forwards } = await manager.execute({
    action: 'forward',
    target: ssh,
    port: 8080,
  });
  expect(forwards?.[0]?.local).toBeGreaterThan(0);
  const handle = forwards?.[0]?.handle;
  assert(handle);
  await expect(
    manager.execute({
      action: 'stopForward',
      target: { ...ssh, workspaceId: crypto.randomUUID() },
      handle,
    }),
  ).rejects.toThrow();
  expect(
    await manager.execute({ action: 'stopForward', target: ssh, handle }),
  ).toEqual({ forwards: [] });
});

function mcpCommand(root: string) {
  const file = join(root, 'mcp.cjs');
  writeFileSync(
    file,
    `
    require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
      const {id,method}=JSON.parse(line);
      if(id===undefined)return;
      const result=method==='initialize'
        ? {protocolVersion:'2025-06-18',capabilities:{tools:{}},serverInfo:{name:'test',version:'1'}}
        : method==='tools/list'
        ? {tools:[{name:'here',description:'当前目录',inputSchema:{type:'object',properties:{}}}]}
        : {content:[{type:'text',text:process.cwd()}]};
      console.log(JSON.stringify({jsonrpc:'2.0',id,result}));
    })`,
  );
  return [process.execPath, file];
}

test('MCP 通过 daemon 管道在工作目录启动，工具不安全重放，关闭后无活动进程', async () => {
  const { openMcp } = await import('../../src/agent/environment/mcp');
  const { manager, root } = fixture();
  const mcp = await openMcp(manager.connection(), root, mcpCommand(root));
  try {
    expect(mcp.extension.tools?.[0]).toMatchObject({
      name: 'mcp__project__here',
      replay: 'unsafe',
    });
    expect(await mcp.call('here', {}, ctx)).toMatchObject({
      output: [{ type: 'text', text: root }],
    });
  } finally {
    await mcp.close();
  }
});

test('机器确认、添加项目、工作区授权与归档后拒绝访问', async () => {
  const { EnvironmentService } = await import(
    '../../src/main/services/environment'
  );
  const { WorkspaceService } = await import(
    '../../src/main/services/workspaces'
  );
  const dir = temp();
  const db = openApp(dir);
  const projects = new Projects(db),
    sessions = new Sessions(db);
  const token = crypto.randomUUID();
  const calls: string[] = [];
  const dispatch: import('../../src/shared/environment').EnvironmentCall =
    async (job) => {
      calls.push(job.action);
      switch (job.action) {
        case 'trust':
          expect(job.token).toBe(token);
          return { machine: remote };
        case 'place':
          expect(job.machine).toEqual(remote);
          return { text: '/repo' };
        case 'verify':
          return {};
        case 'preview':
          expect(job.target.machine).toEqual(remote);
          expect(job.target.cwd).toBe('/repo');
          return { text: 'remote' };
        default:
          throw Error('未授权');
      }
    };
  const service = new EnvironmentService(
    new Machines(db),
    projects,
    sessions,
    new WorkspaceService(dir, projects, sessions, dispatch),
    dispatch,
    async () => false,
  );
  try {
    await service.run({ action: 'trust', token });
    expect((await service.run({ action: 'list' })).machines).toEqual([remote]);
    const { project } = await service.run({
      action: 'open',
      machineId: remote.id,
      folder: '/repo',
    });
    assert(project);
    const projectId = project.id;
    expect(project?.name).toBe('repo');
    expect(
      await service.run({ action: 'preview', projectId, path: 'a' }),
    ).toEqual({ text: 'remote' });
    await expect(
      service.run({
        action: 'preview',
        projectId,
        path: 'a',
        sessionId: crypto.randomUUID(),
      }),
    ).rejects.toThrow();
    expect(
      await service.run({ action: 'mcp', projectId, argv: ['echo', 'hi'] }),
    ).toEqual({ cancelled: true, argv: null });
    expect(projects.program(projectId)).toBeUndefined();
    projects.setStatus(projectId, 'archived');
    await expect(
      service.run({ action: 'preview', projectId, path: 'a' }),
    ).rejects.toThrow();
    expect(calls.filter((x) => x === 'preview')).toHaveLength(1);
  } finally {
    db.close();
  }
});

test('无 daemon 仍可执行本地文件操作和有界搜索，但强制模式不能静默降级', async () => {
  const cwd = realpathSync(temp()),
    daemons = join(cwd, 'missing');
  expect(() => new EnvironmentManager(cwd, { daemons, force: true })).toThrow();
  const manager = new EnvironmentManager(cwd, { daemons });
  managers.push(manager);
  const target = {
    cwd,
    projectId: crypto.randomUUID(),
    workspaceId: crypto.randomUUID(),
  };
  mkdirSync(join(cwd, 'docs'));
  mkdirSync(join(cwd, 'node_modules'));
  writeFileSync(join(cwd, 'node_modules', 'secret.ts'), 'secret');
  writeFileSync(join(cwd, 'docs', 'empty.ts'), '');
  expect(
    (await manager.execute({ action: 'search', target, query: '.ts' })).entries,
  ).toEqual([{ path: 'docs/empty.ts', directory: false }]);
  expect(
    (await manager.execute({ action: 'browse', path: 'docs', target })).entries,
  ).toEqual([{ path: 'docs/empty.ts', directory: false }]);
  expect(
    await manager.execute({ action: 'preview', target, path: 'docs/empty.ts' }),
  ).toEqual({ text: '', partial: false });
  await expect(
    manager.execute({ action: 'terminal', target, cols: 80, rows: 25 }),
  ).rejects.toThrow();
});

test('文件预览拒绝二进制，截断中文时不输出半个字符，不枚举链接和 Git 元数据', async () => {
  const { manager, root: cwd } = fixture(true);
  const target = {
    cwd,
    projectId: crypto.randomUUID(),
    workspaceId: crypto.randomUUID(),
  };
  writeFileSync(join(cwd, 'binary'), Buffer.from([0, 1]));
  writeFileSync(join(cwd, 'text'), '文'.repeat(22000));
  mkdirSync(join(cwd, '.git'));
  symlinkSync(join(cwd, '.git'), join(cwd, 'metadata'), 'dir');
  const { entries } = await manager.execute({ action: 'browse', target });
  expect(entries?.map((e) => e.path)).toEqual(['binary', 'text']);
  await expect(
    manager.execute({ action: 'preview', target, path: 'binary' }),
  ).rejects.toThrow();
  const content = await manager.execute({
    action: 'preview',
    target,
    path: 'text',
  });
  expect(content.partial).toBe(true);
  expect(content.text?.length).toBe(21845);
  expect(content.text).not.toContain('�');
});

test('SSH 授权令牌一次有效，同机器共用连接，过期版本不得复用或回退本机', async () => {
  const sdk = await import('@earendil-works/pi-env');
  const { manager, root } = fixture(true);
  const scan = vi
    .spyOn(sdk, 'scanHostKey')
    .mockImplementation(async (target) => ({
      lines: [`${target.hostKeyAlias} ssh-ed25519 dGVzdA==`],
      fingerprints: ['测试指纹'],
    }));
  const connect = vi.spyOn(sdk, 'sshConnection').mockImplementation(() => ({
    connection: new sdk.Connection({ command: [sdk.localDaemon()] }),
    remote: () => undefined,
  }));
  try {
    const { token } = await manager.execute({
      action: 'scan',
      name: '机器',
      host: 'test.invalid',
    });
    assert(token);
    const { machine } = await manager.execute({ action: 'trust', token });
    assert(machine);
    expect(machine.name).toBe('机器');
    expect(scan).toHaveBeenCalledTimes(1);
    await expect(manager.execute({ action: 'trust', token })).rejects.toThrow();
    expect(
      await manager.execute({ action: 'place', machine, folder: root }),
    ).toEqual({ text: root });
    expect(await manager.execute({ action: 'test', machine })).toEqual({});
    expect(connect).toHaveBeenCalledTimes(1);
    const next = { ...machine, revision: 2 };
    await expect(
      manager.execute({
        action: 'test',
        machine: { ...next, home: join(root, 'old-home') },
      }),
    ).rejects.toThrow();
    expect(connect).toHaveBeenCalledTimes(2);
    expect(() => manager.environment({ cwd: root, machine })).toThrow();
    await manager.execute({ action: 'forget', machine: next });
  } finally {
    scan.mockRestore();
    connect.mockRestore();
  }
});

test('SSH 技能目录、首轮自动发现和正文展开共用目标机环境，不接受本机的同名引用', async () => {
  const sdk = await import('@earendil-works/pi-env');
  const { manager, root } = fixture(true);
  const { input, gateway } = await import('../fixtures/tool-gateway');
  const { sendChat } = await import('../../src/agent/chat');
  const connect = vi.spyOn(sdk, 'sshConnection').mockImplementation(() => ({
    connection: new sdk.Connection({ command: [sdk.localDaemon()] }),
    remote: () => undefined,
  }));
  const local = join(root, 'client'),
    home = join(root, 'ssh');
  vi.stubEnv(process.platform === 'win32' ? 'USERPROFILE' : 'HOME', local);
  const machine = {
    ...remote,
    home,
    platform:
      process.platform === 'win32' ? ('windows' as const) : ('posix' as const),
  };
  const policy = { user: true, project: false, roam: false };
  const target = { cwd: root, projectId: 'project', workspaceId: 'project' };
  const bodies = gateway([]);
  try {
    for (const [place, tool, name, desc] of [
      [local, '.lure', 'demo', '本机独有'],
      [home, '.lure', 'demo', '远端独有'],
      [local, '.claude', 'client', '本机独有 Claude Code'],
      [home, '.dsh', 'server', '远端独有 DeepSeek Harness'],
    ] as const) {
      const folder = join(place, tool, 'skills', name);
      mkdirSync(folder, { recursive: true });
      writeFileSync(
        join(folder, 'SKILL.md'),
        `---\ndescription: ${desc}说明\n---\n${desc}正文`,
      );
    }
    const list = async (ssh: boolean) => {
      const { skillListing } = await manager.execute({
        action: 'skills',
        target: ssh ? { ...target, machine } : target,
        policy,
      });
      assert(skillListing?.status === 'ready' && skillListing.skills[0]);
      expect(skillListing.skills.map((item) => item.name)).toEqual([
        'demo',
        ssh ? 'server' : 'client',
      ]);
      const { id, source, name, description } = skillListing.skills[0];
      expect(description).toBe(ssh ? '远端独有说明' : '本机独有说明');
      return { id, source, name };
    };
    const localRef = await list(false),
      remoteRef = await list(true);
    const run = (ref: typeof localRef) =>
      sendChat(
        temp(),
        { ...input, skills: [ref] },
        new AbortController().signal,
        vi.fn(),
        false,
        { projectRoot: root, machine, skillPolicy: policy },
        undefined,
        undefined,
        undefined,
        manager,
      );
    await expect(run(localRef)).rejects.toThrow('skill');
    expect((await run(remoteRef)).state).toBe('idle');
    expect(bodies).toHaveLength(1);
    expect(JSON.stringify(bodies)).toContain('远端独有说明');
    expect(JSON.stringify(bodies)).toContain('远端独有正文');
    expect(JSON.stringify(bodies)).toContain('远端独有 DeepSeek Harness说明');
    expect(JSON.stringify(bodies)).not.toContain(
      '远端独有 DeepSeek Harness正文',
    );
    expect(JSON.stringify(bodies)).not.toContain('本机独有');
    expect(connect).toHaveBeenCalledTimes(1);
  } finally {
    connect.mockRestore();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});

test('项目 MCP 工具进入模型工具表，并行聊天使用各自目录，离线只读重开不启动服务', async () => {
  const { manager, root } = fixture();
  const { input, gateway } = await import('../fixtures/tool-gateway');
  const { sendChat, readChat } = await import('../../src/agent/chat');
  const argv = mcpCommand(root);
  const bodies = gateway([['mcp__project__here', {}]]);
  try {
    const sessions = await Promise.all(
      ['first', 'second'].map(async (name) => {
        const dir = temp(),
          projectRoot = join(root, name);
        mkdirSync(projectRoot);
        const result = await sendChat(
          dir,
          input,
          new AbortController().signal,
          vi.fn(),
          false,
          { projectRoot, mcp: argv },
          undefined,
          undefined,
          undefined,
          manager,
        );
        expect(result.state).toBe('idle');
        expect(JSON.stringify(result.messages)).toContain(name);
        return { dir, projectRoot, result };
      }),
    );
    expect(bodies).toHaveLength(4);
    expect(bodies[0]?.tools?.map((t) => t.function.name)).toContain(
      'mcp__project__here',
    );
    for (const { projectRoot } of sessions)
      expect(
        bodies.some((body) =>
          body.messages.some(
            (msg) => msg.role === 'tool' && msg.content.includes(projectRoot),
          ),
        ),
      ).toBe(true);
    await manager.close();
    for (const { dir, result } of sessions)
      expect((await readChat(dir)).messages).toEqual(result.messages);
  } finally {
    vi.unstubAllGlobals();
  }
});

test('机器入库冲突只撤销刚接受的信任，已登记机器仍可测试和移除', async () => {
  const { EnvironmentService } = await import(
    '../../src/main/services/environment'
  );
  const { WorkspaceService } = await import(
    '../../src/main/services/workspaces'
  );
  const dir = temp(),
    db = openApp(dir),
    projects = new Projects(db),
    sessions = new Sessions(db),
    machines = new Machines(db);
  const duplicate = { ...remote, id: crypto.randomUUID() };
  const token = crypto.randomUUID();
  const dispatch = vi.fn<
    import('../../src/shared/environment').EnvironmentCall
  >(async (job) => {
    if (job.action === 'scan') return { token, fingerprints: ['SHA256:示例'] };
    if (job.action === 'trust') return { machine: duplicate };
    return {};
  });
  const service = new EnvironmentService(
    machines,
    projects,
    sessions,
    new WorkspaceService(dir, projects, sessions, dispatch),
    dispatch,
    async () => false,
  );
  try {
    machines.add(remote);
    expect(
      (
        await service.run({
          action: 'scan',
          name: remote.name,
          host: remote.host,
        })
      ).token,
    ).toBe(token);
    await expect(service.run({ action: 'trust', token })).rejects.toThrow();
    expect(dispatch).toHaveBeenLastCalledWith({
      action: 'forget',
      machine: duplicate,
    });
    expect(machines.list()).toEqual([remote]);
    await service.run({ action: 'test', machineId: remote.id });
    expect(dispatch).toHaveBeenLastCalledWith({
      action: 'test',
      machine: remote,
    });
    await service.run({ action: 'remove', machineId: remote.id });
    expect(dispatch).toHaveBeenLastCalledWith({
      action: 'forget',
      machine: remote,
    });
    expect(machines.list()).toEqual([]);
    await expect(
      service.run({ action: 'test', machineId: remote.id }),
    ).rejects.toThrow();
  } finally {
    db.close();
  }
});

test('本机项目 MCP 配置须原生确认，验证会话归属后才向已连接终端发送输入', async () => {
  const { EnvironmentService } = await import(
    '../../src/main/services/environment'
  );
  const { WorkspaceService } = await import(
    '../../src/main/services/workspaces'
  );
  const dir = temp(),
    db = openApp(dir),
    projects = new Projects(db),
    sessions = new Sessions(db);
  const projectId = crypto.randomUUID(),
    sessionId = crypto.randomUUID(),
    handle = crypto.randomUUID(),
    cwd = realpathSync(temp());
  const dispatch = vi.fn<
    import('../../src/shared/environment').EnvironmentCall
  >(async () => ({}));
  const confirm = vi.fn(async () => true);
  const service = new EnvironmentService(
    new Machines(db),
    projects,
    sessions,
    new WorkspaceService(dir, projects, sessions, dispatch),
    dispatch,
    confirm,
  );
  try {
    const argv = ['node', 'server.js'];
    projects.add(projectId, cwd, '测试');
    sessions.create(sessionId, projectId, '会话');
    await service.run({ action: 'mcp', argv, projectId });
    expect(confirm).toHaveBeenCalledWith(`本机 · ${cwd}`, argv);
    expect(await service.run({ action: 'program', projectId })).toEqual({
      argv,
    });
    await service.run({ action: 'mcp', argv: null, projectId });
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(projects.program(projectId)).toBeUndefined();
    const input = {
      action: 'input' as const,
      data: 'a',
      handle,
      sessionId,
      projectId,
    };
    await expect(
      service.run({ ...input, workspaceId: crypto.randomUUID() }),
    ).rejects.toThrow();
    expect(dispatch).not.toHaveBeenCalled();
    await service.run(input);
    expect(dispatch).toHaveBeenCalledWith({
      action: 'input',
      data: 'a',
      handle,
      target: { projectId, workspaceId: projectId, cwd },
    });
  } finally {
    db.close();
  }
});
