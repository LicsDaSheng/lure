import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { openApp } from '../../src/main/database';
import { controller } from '../../src/main/ipc/controller';
import { ModelRepository } from '../../src/main/models/repository';
import { ModelService } from '../../src/main/models/service';
import {
  Machines,
  Projects,
  Sessions,
  Settings,
} from '../../src/main/repositories';
import { Library } from '../../src/main/repositories/library';
import { Host } from '../../src/main/runtime/host';
import { service } from '../../src/main/services';
import { ChatService } from '../../src/main/services/chat';
import { ConversationRpc } from '../../src/main/services/conversation-rpc';
import { EnvironmentService } from '../../src/main/services/environment';
import { ProjectService } from '../../src/main/services/projects';
import {
  conversationChannel,
  portLink,
} from '../../src/shared/conversation-rpc';
import type { Bridge, WorkerCommand } from '../../src/shared/ipc';
import { attachmentText, excerpt } from '../../src/shared/library';
import { imagePart, png } from '../fixtures/image';
import { temp } from '../fixtures/temp';

test('贯通沙箱桥接、项目会话、子进程协议和 Durable；拒绝伪造凭据和重复提交', async () => {
  const root = temp();
  const db = openApp(root);
  const projects = new Projects(db);
  const id = crypto.randomUUID();
  const projectPath = realpathSync(temp());
  projects.add(id, projectPath, '测试');
  const sessions = new Sessions(db);
  const models = new ModelService(new ModelRepository(db), {
    vault: {
      seal: (text) => Buffer.from(text).reverse(),
      open: (bytes) => Buffer.from(bytes).reverse().toString(),
    },
    usage: async () => ({
      kind: 'deepseek',
      balances: [{ currency: 'USD', total: '2.52' }],
    }),
    discover: async (_, key) =>
      key === 'fixture-deepseek'
        ? [{ id: 'deepseek-flash', name: 'Flash' }]
        : [],
    login: vi.fn(),
    codexList: vi.fn(),
    openBrowser: vi.fn(),
    notify: vi.fn(),
  });
  const providerId = models.save({
    kind: 'openai_compatible',
    name: '测试网关',
    baseUrl: 'https://fixture.invalid/v1',
    apiKey: 'fixture-key',
    modelIds: ['fixture'],
  });
  await models.refresh(providerId);
  const bus = new EventEmitter();
  const parent = new EventEmitter();
  const requests = new Map<string, string>();
  parent.on('message', ({ data }: { data: WorkerCommand }) => {
    if (data.type === 'chat-send') requests.set(data.dir, data.requestId);
  });
  const worker = Object.assign(new EventEmitter(), {
    kill: vi.fn(),
    postMessage: (data: unknown) =>
      queueMicrotask(() => parent.emit('message', { data })),
  });
  const port = Object.assign(parent, {
    postMessage: (reply: unknown) =>
      queueMicrotask(() => worker.emit('message', reply)),
  });
  const argv = process.argv;
  const host = new Host(() => worker, vi.fn());
  const reads = new ConversationRpc();
  const chat = new ChatService(
    root,
    projects,
    sessions,
    models,
    host,
    reads.publish,
    reads.finish,
    new Library(db),
  );
  const handle = controller(
    service(
      new Settings(db),
      host,
      models,
      new ProjectService(projects, async () => null),
      chat,
      undefined,
      undefined,
      undefined,
      undefined,
      new EnvironmentService(
        new Machines(db),
        projects,
        sessions,
        chat.workspaces,
        host.environment,
        vi.fn(),
      ),
    ),
  );
  await reads.start(handle);
  let disconnect: (() => Promise<void>) | undefined;
  const expose = vi.fn();
  vi.doMock('electron', () => ({
    ipcRenderer: Object.assign(bus, {
      invoke: (_: string, input: { op: string }) => {
        if (
          [
            'chat.history',
            'chat.older',
            'chat.toolDetail',
            'chat.image',
          ].includes(input.op)
        )
          throw Error('绕过 Chord');
        return handle(true, input);
      },
      postMessage: (channel: string, _: unknown, [port]: [MessagePort]) => {
        expect(channel).toBe(conversationChannel);
        reads.accept(
          portLink(port, (receive, close) => {
            port.onmessage = (event) => receive(event.data);
            port.addEventListener('close', close);
          }),
        );
      },
    }),
    contextBridge: { exposeInMainWorld: expose },
  }));
  process.argv = [...argv.slice(0, 2), temp()];
  Object.defineProperty(process, 'parentPort', {
    value: port,
    configurable: true,
  });
  let finish = () => {};
  let answer = () => {};
  const request = vi.fn<typeof fetch>().mockImplementation(
    async () =>
      new Response(
        new ReadableStream({
          start(stream) {
            finish = () => {
              stream.enqueue(
                new TextEncoder().encode(
                  `data: ${JSON.stringify({ id: 'fixture', model: 'fixture', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`,
                ),
              );
              stream.close();
            };
            const write = (delta: object) =>
              stream.enqueue(
                new TextEncoder().encode(
                  `data: ${JSON.stringify({ id: 'fixture', model: 'fixture', choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`,
                ),
              );
            if (request.mock.calls.length === 1) {
              write({ role: 'assistant', reasoning_content: '检查示例' });
              answer = () => write({ content: '正在输出' });
            } else write({ role: 'assistant', content: '正在输出' });
          },
        }),
        { headers: { 'Content-Type': 'text/event-stream' } },
      ),
  );
  vi.stubGlobal('fetch', request);
  vi.stubEnv(process.platform === 'win32' ? 'USERPROFILE' : 'HOME', root);
  try {
    const ready = host.health();
    await import('../../src/agent/index');
    await ready;
    disconnect = (await import('../../src/preload/index'))
      .closeConversationClient;
    const api: Bridge = expose.mock.calls[0]?.[1];
    await expect(api.models.usage(providerId)).rejects.toThrow('invalid');
    const deepseek = models.save({
      kind: 'deepseek',
      apiKey: 'fixture-deepseek',
    });
    await expect(api.models.usage(deepseek)).resolves.toEqual({
      kind: 'deepseek',
      balances: [{ currency: 'USD', total: '2.52' }],
    });
    expect((await api.chat.levels()).levels.length).toBeGreaterThan(0);
    expect((await api.chat.history(id)).messages).toEqual([]);
    expect(sessions.list(id)).toHaveLength(0);
    const params = {
      projectId: id,
      providerId,
      modelId: 'fixture',
      thinking: 'off' as const,
      text: '第一问',
      runId: crypto.randomUUID(),
    };
    await expect(
      api.chat.send({ ...params, projectId: crypto.randomUUID() }),
    ).rejects.toThrow('invalid');
    expect(
      await handle(true, {
        op: 'chat.send',
        requestId: crypto.randomUUID(),
        params: { ...params, key: 'injected' },
      }),
    ).toMatchObject({ ok: false, error: 'invalid' });
    await expect(api.chat.send({ ...params, fastMode: true })).rejects.toThrow(
      'invalid',
    );
    expect(sessions.list(id)).toHaveLength(0);
    models.setModelEnabled(providerId, 'fixture', false);
    await expect(api.chat.send(params)).rejects.toThrow('invalid');
    models.setModelEnabled(providerId, 'fixture', true);
    expect(api.chat).not.toHaveProperty('fileAccess');
    expect(
      await handle(true, {
        op: 'chat.fileAccess',
        requestId: crypto.randomUUID(),
        params: { projectId: id, enabled: true },
      }),
    ).toMatchObject({ ok: false, error: 'invalid' });
    const progress = vi.fn();
    const unsubscribe = api.chat.subscribe(progress);
    const streaming = request.getMockImplementation();
    const pending = api.chat.send({ ...params, thinking: 'high' });
    const thought = {
      id: expect.any(String),
      role: 'thought',
      text: '检查示例',
    };
    await vi.waitFor(() =>
      expect(progress).toHaveBeenCalledWith(
        expect.objectContaining({
          partial: '',
          thought: { ...thought, streaming: true },
        }),
      ),
    );
    expect((await api.chat.history(id, params.runId)).active?.thought).toEqual({
      ...thought,
      streaming: true,
    });
    answer();
    await vi.waitFor(() =>
      expect(progress).toHaveBeenCalledWith({
        projectId: id,
        runId: params.runId,
        sessionId: params.runId,
        sequence: expect.any(Number),
        partial: '正在输出',
        thought: { ...thought, streaming: false },
      }),
    );
    await expect(
      api.chat.send({ ...params, runId: crypto.randomUUID() }),
    ).rejects.toThrow('busy');
    await expect(api.projects.setStatus(id, 'archived')).rejects.toThrow(
      'busy',
    );
    await api.chat.stop(id, params.runId);
    expect(await pending).toMatchObject({
      state: 'aborted',
      stopReason: 'manual',
    });
    unsubscribe();
    const received = progress.mock.calls.length;
    const reopened = await api.chat.history(id);
    expect(reopened.messages[0]?.text).toBe('第一问');
    expect(reopened.stopReason).toBe('manual');
    expect(JSON.stringify(reopened)).not.toContain('fixture-key');
    expect(sessions.list(id)).toMatchObject([{ status: 'ready' }]);
    expect(request).toHaveBeenCalledOnce();
    const first = reopened.sessionId;
    expect(first).toBeTruthy();
    if (!first) throw Error('会话缺失');
    const compact = {
      projectId: id,
      sessionId: first,
      runId: crypto.randomUUID(),
      providerId,
      modelId: 'fixture',
    };
    await expect(
      api.chat.compact({ ...compact, modelId: 'wrong' }),
    ).rejects.toThrow('invalid');
    await expect(api.chat.compact(compact)).resolves.toMatchObject({
      compactResult: 'skipped',
      messages: reopened.messages,
      context: { compactions: 0 },
    });
    expect(request).toHaveBeenCalledOnce();
    expect(await api.chat.list()).toEqual([
      {
        id: first,
        projectId: id,
        title: '第一问',
        updated: expect.any(Number),
      },
    ]);
    await api.projects.setStatus(id, 'archived');
    expect(await api.projects.list()).toEqual([]);
    expect(await api.projects.list('archived')).toMatchObject([{ id }]);
    expect(await api.chat.list()).toEqual([]);
    await api.projects.setStatus(id, 'active');
    expect(await api.chat.history(id, first)).toEqual(reopened);
    expect(await api.chat.list()).toEqual([
      {
        id: first,
        projectId: id,
        title: '第一问',
        updated: expect.any(Number),
      },
    ]);
    const other = crypto.randomUUID();
    projects.add(other, realpathSync(temp()), '另一个项目');
    await expect(api.chat.history(other, first)).rejects.toThrow('invalid');
    await expect(
      api.chat.send({ ...params, projectId: other, sessionId: first }),
    ).rejects.toThrow('invalid');
    expect((await api.chat.history(id, null)).messages).toEqual([]);
    expect(sessions.list(id)).toHaveLength(1);
    request.mockImplementation(
      async () =>
        new Response(
          `data: ${JSON.stringify({ id: 'done', model: 'fixture', choices: [{ index: 0, delta: { role: 'assistant', content: '已完成' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`,
          { headers: { 'Content-Type': 'text/event-stream' } },
        ),
    );
    // Verify the effective project context all the way through Durable, not just the index.
    vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
    vi.stubEnv('GIT_CONFIG_GLOBAL', join(root, 'no-config'));
    const git = (...args: string[]) =>
      execFileSync('git', args, { cwd: projectPath });
    git('init', '-q', '-b', 'main');
    const instructions = join(projectPath, 'AGENTS.md');
    writeFileSync(instructions, 'committed-instructions');
    const folder = join(projectPath, '.lure', 'skills', 'check');
    mkdirSync(folder, { recursive: true });
    const skillFile = join(folder, 'SKILL.md');
    writeFileSync(
      skillFile,
      '---\ndescription: Worktree 技能\n---\n仅提供给模型的正文',
    );
    git('add', 'AGENTS.md', '.lure/skills/check/SKILL.md');
    git(
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.com',
      'commit',
      '-qm',
      'base',
    );
    writeFileSync(instructions, 'local-instructions');
    writeFileSync(
      skillFile,
      '---\ndescription: 主目录技能\n---\n仅提供给模型的正文',
    );
    const policy = { action: 'skillSettings' as const, projectId: id };
    await api.environment({ ...policy, patch: { project: true } });
    const fresh = await api.chat.send({
      ...params,
      runId: crypto.randomUUID(),
      sessionId: null,
      workspace: { kind: 'new' },
      text: '第二个话题',
    });
    const [tree] = (await api.projects.workspaces(id)).worktrees;
    if (!tree || !fresh.sessionId) throw Error('缺少 Worktree');
    const shared = new Library(db);
    const created = shared.agent(id, first, {
      key: 'local',
      input: { action: 'create', title: '跨工作区', body: '不应自动发送' },
    });
    const fromTree = shared.agent(id, fresh.sessionId, {
      key: 'tree',
      input: { action: 'read', id: JSON.parse(created.text).id },
    });
    expect(fromTree.text).toContain('不应自动发送');
    expect(await api.projects.gitStatus(id, fresh.sessionId)).toMatchObject({
      workspace: tree,
      branch: tree.branch,
      changedFiles: 0,
    });
    expect(await api.projects.gitStatus(id, first)).toMatchObject({
      branch: 'main',
      changedFiles: 2,
    });
    const prompt = String(request.mock.calls.at(-1)?.[1]?.body);
    expect(prompt).toContain('committed-instructions');
    expect(prompt).toContain('Worktree 技能');
    expect(prompt).not.toContain('主目录技能');
    expect(prompt).not.toContain('仅提供给模型的正文');
    const { skillListing } = await api.environment({
      action: 'skills',
      projectId: id,
      sessionId: fresh.sessionId,
    });
    if (skillListing?.status !== 'ready' || !skillListing.skills[0])
      throw Error('缺少技能');
    const { id: skillId, name, source } = skillListing.skills[0];
    const skills = [{ id: skillId, name, source }];
    expect(skillListing.skills[0].description).toBe('Worktree 技能');
    expect(JSON.stringify(skillListing)).not.toContain('仅提供给模型的正文');
    // 不能把别的工作区的引用用于首发。失败后没有残留会话。
    const wrong = {
      ...params,
      sessionId: null,
      skills,
      runId: crypto.randomUUID(),
    };
    await expect(api.chat.send(wrong)).rejects.toThrow('skill');
    expect(sessions.get(id, wrong.runId)).toBeUndefined();
    expect(prompt).not.toContain('local-instructions');
    expect(prompt).toContain(JSON.stringify(tree.path).slice(1, -1));
    expect(fresh.sessionId).not.toBe(first);
    expect(JSON.stringify(fresh.messages)).not.toContain('第一问');
    expect(JSON.stringify(request.mock.calls.at(-1)?.[1]?.body)).not.toContain(
      '第一问',
    );
    expect((await api.chat.list()).map((s) => s.title)).toEqual([
      '第二个话题',
      '第一问',
    ]);
    expect((await api.chat.history(id, first)).messages).toEqual(
      reopened.messages,
    );
    const resumed = await api.chat.send({
      ...params,
      runId: crypto.randomUUID(),
      sessionId: first,
      text: '接着讨论',
    });
    expect(resumed.sessionId).toBe(first);
    expect(String(request.mock.calls.at(-1)?.[1]?.body)).not.toContain(
      '不应自动发送',
    );
    expect((await api.chat.history(id, first)).stopReason).toBeUndefined();
    expect(JSON.stringify(resumed.messages)).not.toContain('第二个话题');
    expect((await api.chat.list()).map((s) => s.id)).toEqual([
      first,
      fresh.sessionId,
    ]);
    expect(sessions.list(id)).toHaveLength(2);
    if (!streaming || !first || !fresh.sessionId) throw Error('缺少测试会话');
    request.mockImplementation(streaming);
    const events = vi.fn();
    const off = api.chat.subscribe(events);
    // 首帧前就能提交，确认入队不必等当前回复结束。
    const target = {
      projectId: id,
      sessionId: first,
      runId: crypto.randomUUID(),
    };
    const library = new Library(db);
    const note = library.run({
      projectId: id,
      kind: 'note',
      input: {
        action: 'save',
        title: '快照',
        body: '旧内容',
        operation: crypto.randomUUID(),
      },
    }).items[0];
    if (!note) throw Error();
    const references = [excerpt(note)];
    const suffix = attachmentText(references);
    const guided = api.chat.send({
      ...params,
      ...target,
      text: '正在处理',
      references,
    });
    const steer = {
      ...target,
      operation: { mode: 'steer' as const, text: '补充说明' },
    };
    await api.chat.queue({
      ...steer,
      operation: { ...steer.operation, references },
    });
    const local = (await api.environment({ action: 'skills', projectId: id }))
      .skillListing;
    if (local?.status !== 'ready' || !local.skills[0])
      throw Error('缺少本地技能');
    const localSkill = {
      ...steer.operation,
      skills: [{ id: local.skills[0].id, name, source }],
    };
    await api.environment({ ...policy, patch: { project: false } });
    await expect(
      api.chat.queue({ ...steer, operation: localSkill }),
    ).rejects.toThrow('skill');
    await expect(
      api.chat.queue({ ...steer, projectId: other }),
    ).rejects.toThrow('invalid');
    await expect(
      api.chat.queue({ ...steer, sessionId: fresh.sessionId }),
    ).rejects.toThrow('invalid');
    await expect(
      api.chat.queue({ ...steer, runId: crypto.randomUUID() }),
    ).rejects.toThrow('invalid');
    await vi.waitFor(async () => {
      expect((await api.chat.history(id, first)).active).toMatchObject({
        id: target.runId,
        partial: '正在输出',
        queued: [{ ...steer.operation, text: steer.operation.text + suffix }],
      });
    });
    expect((await api.chat.list()).find((s) => s.id === first)?.activity).toBe(
      'running',
    );
    // 运行中仍能独立翻页，不能通过会话 ID 跨项目读取。
    const firstEntryId = Number(reopened.messages[0]?.id);
    await expect(api.chat.older(other, first, firstEntryId)).rejects.toThrow(
      'invalid',
    );
    expect(await api.chat.older(id, first, firstEntryId)).toMatchObject({
      messages: [reopened.messages[0]],
      truncated: false,
    });
    const diff = { ref: { entryId: firstEntryId, callId: 'wrong' }, offset: 0 };
    await expect(api.chat.toolDetail(other, first, diff)).rejects.toThrow(
      'invalid',
    );
    await expect(api.chat.toolDetail(id, first, diff)).rejects.toThrow();
    const callsBeforeSteer = request.mock.calls.length;
    finish();
    await vi.waitFor(async () => {
      expect(request).toHaveBeenCalledTimes(callsBeforeSteer + 1);
      expect((await api.chat.history(id, first)).active).toMatchObject({
        id: target.runId,
        partial: '正在输出',
        queued: [],
        records: [
          { role: 'assistant', text: '正在输出' },
          { role: 'user', text: steer.operation.text + suffix },
        ],
      });
    });
    expect(
      JSON.parse(String(request.mock.calls.at(-1)?.[1]?.body)).messages.at(-1),
    ).toMatchObject({ role: 'user', content: steer.operation.text + suffix });
    const followUp = (text: string) =>
      api.chat.queue({
        ...target,
        operation: { mode: 'followUp', text, references },
      });
    await followUp('下一问');
    await followUp('不再需要');
    library.run({
      projectId: id,
      kind: 'note',
      input: { action: 'remove', id: note.id, version: 1 },
    });
    await expect(followUp('已删除')).rejects.toThrow('missing');
    await vi.waitFor(async () => {
      expect((await api.chat.history(id, first)).active?.queued).toMatchObject([
        { mode: 'followUp', text: `下一问${suffix}` },
        { mode: 'followUp', text: `不再需要${suffix}` },
      ]);
    });
    const logPage = library.run({
      projectId: id,
      kind: 'note',
      input: { action: 'citations', id: note.id, page: 0 },
    });
    expect(logPage.citations).toHaveLength(3);
    expect(logPage.citations?.[0]).toMatchObject({
      sessionId: first,
      offset: 0,
      size: 3,
      version: 1,
      queued: true,
    });
    const items = (await api.chat.history(id, first)).active?.queued;
    const withdraw = (index: number) =>
      api.chat.queue({
        ...target,
        operation: { mode: 'withdraw', id: items?.[index]?.id ?? '' },
      });
    await withdraw(1);
    await expect(withdraw(1)).rejects.toThrow();
    finish();
    await vi.waitFor(async () => {
      expect(request).toHaveBeenCalledTimes(callsBeforeSteer + 2);
      expect((await api.chat.history(id, first)).active).toMatchObject({
        id: target.runId,
        partial: '正在输出',
        queued: [],
        records: [
          { role: 'assistant' },
          { role: 'user', text: steer.operation.text + suffix },
          { role: 'assistant' },
          { role: 'user', text: `下一问${suffix}` },
        ],
      });
    });
    await expect(withdraw(0)).rejects.toThrow();
    finish();
    const result = await guided;
    expect(result.state).toBe('idle');
    expect(result.messages.slice(-6).map((m) => m.text)).toEqual([
      `正在处理${suffix}`,
      '正在输出',
      steer.operation.text + suffix,
      '正在输出',
      `下一问${suffix}`,
      '正在输出',
    ]);
    await expect(api.chat.queue(steer)).rejects.toThrow('invalid');
    await expect(followUp('迟到的消息')).rejects.toThrow('invalid');
    expect((await api.chat.history(id, first)).messages).toEqual(
      result.messages,
    );
    events.mockClear();
    const runA = crypto.randomUUID(),
      runB = crypto.randomUUID();
    const a = api.chat.send({ ...params, sessionId: first, runId: runA });
    const b = api.chat.send({
      ...params,
      sessionId: fresh.sessionId,
      runId: runB,
    });
    await vi.waitFor(() =>
      // 上下文用量可以早于模型首字到达，等两路正文都开始流式输出。
      expect(
        new Set(
          events.mock.calls
            .filter(([frame]) => frame.partial === '正在输出')
            .map(([frame]) => frame.runId),
        ),
      ).toEqual(new Set([runA, runB])),
    );
    await api.chat.stop(id, runA, fresh.sessionId);
    expect(await api.chat.history(id, first)).toMatchObject({
      sessionId: first,
      active: { id: runA, partial: '正在输出', stopping: false },
    });
    // 在 Worker 边界注入重试帧，不依赖模型退避时钟。
    const frame = {
      type: 'chat-progress',
      requestId: requests.get(join(root, 'sessions', first)),
      partial: '正在输出',
    };
    const retry = {
      phase: 'waiting',
      attempt: 1,
      maxRetries: 3,
      retryAt: Date.now() + 2000,
      reason: 'service',
    };
    worker.emit('message', { ...frame, retry });
    await vi.waitFor(() =>
      expect(events).toHaveBeenCalledWith(
        expect.objectContaining({ runId: runA, retry }),
      ),
    );
    worker.emit('message', frame);
    expect((await api.chat.history(id, first)).active?.retry).toEqual(retry);
    const list = await api.chat.list();
    expect(list.find((s) => s.id === first)).toMatchObject({
      activity: 'running',
      retrying: true,
    });
    expect(list.find((s) => s.id === fresh.sessionId)).not.toHaveProperty(
      'retrying',
    );
    worker.emit('message', { ...frame, retry: null });
    expect((await api.chat.history(id, first)).active?.retry).toBeNull();
    expect((await api.chat.list()).some((s) => s.retrying)).toBe(false);
    worker.emit('message', { ...frame, retry });
    worker.emit('message', { ...frame, mainIdle: true });
    expect((await api.chat.history(id, first)).active?.retry).toBeNull();
    expect((await api.chat.list()).some((s) => s.retrying)).toBe(false);
    worker.emit('message', { ...frame, mainIdle: false });
    const withdrawn = {
      ...target,
      runId: runA,
      operation: { mode: 'followUp' as const, text: '停止时撤回' },
    };
    await api.chat.queue(withdrawn);
    await api.chat.queue({ ...steer, runId: runA });
    expect(
      (await api.chat.history(id, fresh.sessionId)).active?.queued,
    ).toBeUndefined();
    worker.emit('message', { ...frame, retry });
    const stopping = api.chat.stop(id, runA, first);
    // 捕获 Worker 确认之前的停止态，新窗口不能再看到退避中的请求。
    const stoppingView = chat.history(id, first);
    expect(chat.list().find((s) => s.id === first)).not.toHaveProperty(
      'retrying',
    );
    expect((await stoppingView).active).toMatchObject({
      stopping: true,
      retry: null,
    });
    await stopping;
    await expect(api.chat.queue(withdrawn)).rejects.toThrow('invalid');
    expect(await a).toMatchObject({ state: 'aborted', skippedFollowUps: 1 });
    const stopped = await api.chat.history(id, first);
    expect(stopped.state).toBe('idle');
    expect(
      stopped.messages.some((m) => m.text === withdrawn.operation.text),
    ).toBe(false);
    await expect(
      api.chat.send({
        ...params,
        sessionId: fresh.sessionId,
        runId: crypto.randomUUID(),
      }),
    ).rejects.toThrow('busy');
    await api.chat.stop(id, runB);
    expect((await b).state).toBe('aborted');
    // 仅快进主进程的监控时钟，模型流保持已连接但无新输出。
    vi.useFakeTimers({
      toFake: ['setInterval', 'clearInterval', 'performance'],
    });
    try {
      events.mockClear();
      const runId = crypto.randomUUID();
      const idle = api.chat.send({ ...params, sessionId: first, runId });
      await vi.waitFor(() =>
        expect(events).toHaveBeenCalledWith(
          expect.objectContaining({ runId, partial: '正在输出' }),
        ),
      );
      await vi.advanceTimersByTimeAsync(602_000);
      expect(events).toHaveBeenCalledWith(
        expect.objectContaining({ runId, stopping: true }),
      );
      await expect(idle).resolves.toMatchObject({
        state: 'aborted',
        stopReason: 'idle_timeout',
      });
      expect((await api.chat.history(id, first)).stopReason).toBe(
        'idle_timeout',
      );
    } finally {
      vi.useRealTimers();
    }
    off();
    expect(progress).toHaveBeenCalledTimes(received);
    sessions.mark(first, 'failed');
    await api.chat.history(id, first);
    expect(sessions.get(id, first)?.status).toBe('ready');
    const missing = crypto.randomUUID();
    sessions.create(missing, id, '缺失');
    await expect(api.chat.history(id, missing)).rejects.toThrow('storage');
    expect(sessions.get(id, missing)?.status).toBe('failed');
    const orphan = crypto.randomUUID();
    const orphanDir = join(root, 'sessions', orphan);
    mkdirSync(orphanDir);
    await expect(
      api.chat.send({ ...params, sessionId: null, runId: orphan }),
    ).rejects.toThrow('storage');
    expect(sessions.get(id, orphan)).toBeUndefined();
    const broken = crypto.randomUUID();
    const brokenDir = join(root, 'sessions', broken);
    mkdirSync(brokenDir);
    sessions.create(broken, id, '损坏');
    const file = join(brokenDir, 'session.sqlite');
    writeFileSync(file, '不能覆盖的内容');
    await expect(api.chat.history(id, broken)).rejects.toThrow('storage');
    expect(sessions.get(id, broken)?.status).toBe('failed');
    await expect(
      api.chat.send({
        ...params,
        sessionId: broken,
        runId: crypto.randomUUID(),
      }),
    ).rejects.toThrow('storage');
    expect(readFileSync(file, 'utf8')).toBe('不能覆盖的内容');
    const { BACKGROUND_CONTEXT: ctx } = await import(
      '@earendil-works/chord/context'
    );
    const { openHarness } = await import('../../src/agent/sessions');
    const { createModels } = await import('@earendil-works/pi-ai/models');
    const stalled = crypto.randomUUID(),
      dir = join(root, 'sessions', stalled);
    mkdirSync(dir);
    sessions.create(stalled, id, '中断');
    const harness = await openHarness(dir, { models: createModels() }, false);
    const conversation = await harness.root(ctx, {
      agent: { model: { provider: providerId, modelId: 'fixture' } },
    });
    await conversation.submit(
      {
        type: 'input',
        content: '中断',
        entry: {
          kind: 'lure.input',
          data: { providerId, modelId: 'fixture', thinking: 'off' },
        },
      },
      ctx,
    );
    await harness.close(ctx);
    const calls = request.mock.calls.length;
    const snapshot = await api.chat.history(id, stalled);
    expect(snapshot.state).toBe('recovery');
    expect(
      (await api.chat.list()).find((s) => s.id === stalled)?.activity,
    ).toBe('recovery');
    expect(sessions.get(id, stalled)?.status).toBe('ready');
    const resume = {
      sessionId: stalled,
      projectId: id,
      runId: crypto.randomUUID(),
      recoveryId: snapshot.recoveryId ?? '',
      action: 'resume' as const,
    };
    await expect(
      api.chat.recover({ ...resume, recoveryId: 'old' }),
    ).rejects.toThrow('invalid');
    await expect(
      api.chat.send({
        ...params,
        sessionId: stalled,
        runId: crypto.randomUUID(),
      }),
    ).rejects.toThrow('recovery');
    models.setModelEnabled(providerId, 'fixture', false);
    await expect(api.chat.recover(resume)).rejects.toThrow();
    expect(
      (await api.chat.recover({ ...resume, action: 'discard' })).state,
    ).toBe('aborted');
    await expect(api.chat.recover(resume)).rejects.toThrow('invalid');
    expect(request).toHaveBeenCalledTimes(calls);

    // Exercise the real image processor, Durable inbox, SQLite, read port and provider serializer.
    const photo = {
      ...params,
      sessionId: null,
      runId: crypto.randomUUID(),
      text: '',
      images: [png],
    };
    await api.models.enableModel(providerId, 'fixture', true);
    await expect(api.chat.send(photo)).rejects.toThrow('invalid');
    expect(sessions.get(id, photo.runId)).toBeUndefined();
    await expect(
      api.models.setModelVision(deepseek, 'deepseek-flash', true),
    ).rejects.toThrow('invalid');
    const vision = {
      ...photo,
      providerId: deepseek,
      modelId: 'deepseek-flash',
    };
    await api.environment({ ...policy, patch: { project: true } });
    const sent = api.chat.send(vision);
    const imageTarget = {
      projectId: id,
      sessionId: photo.runId,
      runId: photo.runId,
    };
    await api.chat.queue({
      ...imageTarget,
      operation: { mode: 'steer', text: '比对', images: [png, png] },
    });
    await api.chat.queue({
      ...imageTarget,
      operation: {
        mode: 'followUp',
        text: '',
        images: [png],
        skills: localSkill.skills,
      },
    });
    await vi.waitFor(async () => {
      const active = (await api.chat.history(id, photo.runId)).active;
      expect(active).toMatchObject({
        imageCount: 1,
        queued: [
          { mode: 'steer', text: '比对', imageCount: 2 },
          {
            mode: 'followUp',
            text: '',
            imageCount: 1,
            skills: localSkill.skills,
          },
        ],
      });
      expect(JSON.stringify(active)).not.toContain(png.data);
      expect(JSON.stringify(active)).not.toContain('仅提供给模型的正文');
    });
    const queued = (await api.chat.history(id, photo.runId)).active
      ?.queued?.[0];
    expect(
      await api.chat.image(id, photo.runId, {
        kind: 'active',
        id: photo.runId,
        index: 0,
      }),
    ).toEqual(png);
    expect(
      await api.chat.image(id, photo.runId, {
        kind: 'queued',
        id: queued?.id ?? '',
        index: 1,
      }),
    ).toEqual(png);
    const user = (content: unknown[]) => ({ role: 'user', content });
    const body = () => JSON.parse(String(request.mock.calls.at(-1)?.[1]?.body));
    expect(body().messages.at(-1)).toEqual(user([imagePart]));
    finish();
    // Durable places both queued inputs at this final boundary.
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(calls + 2));
    expect(body().messages.slice(-2)).toEqual([
      user([{ type: 'text', text: '比对' }, imagePart, imagePart]),
      user([
        { type: 'text', text: expect.stringContaining('仅提供给模型的正文') },
        imagePart,
      ]),
    ]);
    finish();
    const completed = await sent;
    expect(completed.state).toBe('idle');
    expect(JSON.stringify(completed)).not.toContain(png.data);
    const history = await api.chat.history(id, photo.runId);
    expect(history.messages.filter((m) => m.role === 'user')).toMatchObject([
      { text: '', imageCount: 1 },
      { text: '比对', imageCount: 2 },
      { text: '', imageCount: 1, skills: localSkill.skills },
    ]);
    const ref = {
      kind: 'entry' as const,
      id: history.messages[0]?.id ?? '',
      index: 0,
    };
    expect(await api.chat.image(id, photo.runId, ref)).toEqual(png);
    await expect(api.chat.image(other, photo.runId, ref)).rejects.toThrow(
      'invalid',
    );
    await expect(
      api.chat.image(id, photo.runId, { ...ref, index: 1 }),
    ).rejects.toThrow();
    expect(sessions.get(id, photo.runId)?.title).toBe('图片消息');

    // 兼容网关的设置通过独立 IPC 保存，不在发送参数里信任渲染进程的能力声明。
    await api.models.setModelVision(providerId, 'fixture', true);
    const gateway = (await api.models.get()).providers.find(
      (p) => p.id === providerId,
    );
    expect(gateway?.models[0]?.visionOverride).toBe(true);
    const gatewayRun = api.chat.send({ ...photo, runId: crypto.randomUUID() });
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(calls + 3));
    expect(body().model).toBe('fixture');
    expect(body().messages.at(-1)).toEqual(user([imagePart]));
    finish();
    expect((await gatewayRun).state).toBe('idle');
    await api.models.setModelVision(providerId, 'fixture', null);
    await expect(
      api.chat.send({ ...photo, runId: crypto.randomUUID() }),
    ).rejects.toThrow('invalid');
    expect(request).toHaveBeenCalledTimes(calls + 3);
  } finally {
    chat.close();
    await disconnect?.();
    await reads.close();
    models.close();
    worker.emit('exit');
    db.close();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.doUnmock('electron');
    process.argv = argv;
    Reflect.deleteProperty(process, 'parentPort');
  }
}, 12000);
