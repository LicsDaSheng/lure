import { join } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { afterEach, expect, test, vi } from 'vitest';
import { distill, readChat, recoverChat, sendChat } from '../../src/agent/chat';
import type { NoteAccess } from '../../src/agent/notes';
import { openApp } from '../../src/main/database';
import { Projects, Sessions } from '../../src/main/repositories';
import { Library } from '../../src/main/repositories/library';
import { temp } from '../fixtures/temp';
import { gateway, input, orderedGateway } from '../fixtures/tool-gateway';

afterEach(() => vi.unstubAllGlobals());
test('2D 笔记回执超时不能标记为失败或成功', async () => {
  const dir = temp();
  orderedGateway([['notes_create', { title: '标题', body: '正文' }]]);
  await sendChat(
    dir,
    input,
    new AbortController().signal,
    vi.fn(),
    false,
    { projectRoot: temp() },
    undefined,
    undefined,
    async () => ({ status: 'unknown', summary: '待核对', text: '没有回执' }),
  );
  expect(
    (await readChat(dir)).messages.find((m) => m.role === 'tool'),
  ).toMatchObject({
    status: 'unconfirmed',
    text: expect.stringContaining('待核对'),
  });
});

test.each(['direct', 'codemode'])(
  '2D %s 在应用库写入后、会话收到回执前截取快照，恢复同一次工具调用只创建一条',
  async (mode) => {
    const dir = temp(),
      crashed = temp(),
      project = { projectRoot: temp() },
      root = temp();
    const projectId = crypto.randomUUID(),
      sessionId = crypto.randomUUID();
    const db = openApp(root);
    const keys: string[] = [];
    const signal = new AbortController().signal;
    const args = { title: '结论', body: '保留一次' };
    if (mode === 'codemode') {
      orderedGateway([
        [
          'codemode',
          { code: `await tools.notes_create(${JSON.stringify(args)});` },
        ],
      ]);
    } else orderedGateway([['notes_create', args]]);
    try {
      new Projects(db).add(projectId, project.projectRoot, '项目');
      new Sessions(db).create(sessionId, projectId, '对话');
      const library = new Library(db);
      const access: NoteAccess = async (call) => {
        keys.push(call.key);
        const receipt = library.agent(projectId, sessionId, call);
        if (keys.length === 1) {
          const storage = new DatabaseSync(join(dir, 'session.sqlite'), {
            readOnly: true,
          });
          try {
            await backup(storage, join(crashed, 'session.sqlite'));
          } finally {
            storage.close();
          }
        }
        return receipt;
      };
      await sendChat(
        dir,
        input,
        signal,
        vi.fn(),
        false,
        project,
        undefined,
        undefined,
        access,
      );
      const pending = await readChat(crashed);
      expect(pending.state).toBe('recovery');
      expect(pending.messages.find((m) => m.role === 'tool')).toMatchObject({
        status: 'unconfirmed',
      });
      if (mode === 'codemode') {
        const discarded = temp();
        const storage = new DatabaseSync(join(crashed, 'session.sqlite'), {
          readOnly: true,
        });
        try {
          await backup(storage, join(discarded, 'session.sqlite'));
        } finally {
          storage.close();
        }
        expect(
          (
            await recoverChat(
              discarded,
              pending.recoveryId ?? '',
              'discard',
              signal,
            )
          ).state,
        ).toBe('aborted');
        expect((await readChat(discarded)).recoveryId).toBeUndefined();
      }
      const resumed = await recoverChat(
        crashed,
        pending.recoveryId ?? '',
        'resume',
        signal,
        project,
        input.provider,
        undefined,
        undefined,
        undefined,
        access,
      );
      expect(resumed.messages.find((m) => m.role === 'tool')).toMatchObject({
        status: 'success',
      });
      expect(keys).toHaveLength(2);
      expect(keys[1]).toBe(keys[0]);
      expect(
        library.run({
          projectId,
          kind: 'note',
          input: { action: 'search', query: '', page: 0 },
        }).total,
      ).toBe(1);
    } finally {
      db.close();
    }
  },
);
test('同一次发送中的直接调用和脚本共用知识授权及搜索次数', async () => {
  const projectRoot = temp(),
    db = openApp(temp());
  const projectId = crypto.randomUUID(),
    sessionId = crypto.randomUUID();
  try {
    new Projects(db).add(projectId, projectRoot, '项目');
    new Sessions(db).create(sessionId, projectId, '会话');
    const grant = new Library(db).forRun(projectId, sessionId);
    expect(grant.agentKnowledge).toBe(true);
    orderedGateway([
      ['knowledge_search', { query: 'test' }],
      [
        'codemode',
        {
          code: `for(let i=0;i<3;i++) {
      try {await tools.knowledge_search({query:'test'})}catch{}
    }`,
        },
      ],
    ]);
    const result = await sendChat(
      temp(),
      input,
      new AbortController().signal,
      vi.fn(),
      false,
      { projectRoot, agentKnowledge: true },
      undefined,
      undefined,
      async (call) => grant.access(call),
    );
    expect(
      result.messages.find((m) => m.role === 'tool' && m.name === 'codemode'),
    ).toMatchObject({ status: 'success', codemode: { total: 3, failed: 1 } });
  } finally {
    db.close();
  }
});

test('4D 模型辅助只发送已选择的原文，不带项目上下文或工具', async () => {
  const bodies = gateway([]);
  const result = await distill(input.provider, input.modelId, '选定正文');
  expect(result.suggestion).toEqual('已完成');
  expect(bodies[0]?.messages.filter((m) => m.role === 'user')).toMatchObject([
    { content: '选定正文' },
  ]);
  expect(bodies[0]?.tools?.length ?? 0).toBe(0);
  expect(JSON.stringify(bodies[0]?.messages)).not.toContain('项目根目录是工具');
});

test('授权只提供工具，模型未调用时不检索，普通发送不携带知识', async () => {
  const bodies = gateway([]);
  const access = vi.fn<NoteAccess>();
  await sendChat(
    temp(),
    input,
    new AbortController().signal,
    vi.fn(),
    false,
    { projectRoot: temp(), agentKnowledge: true },
    undefined,
    undefined,
    access,
  );
  expect(access).not.toHaveBeenCalled();
  expect(bodies).toHaveLength(1);
  expect(bodies[0]?.messages.filter((m) => m.role === 'user')).toMatchObject([
    { content: input.text },
  ]);
});

test('中断后撤销检索权限，恢复不重放读取，下一轮模型不可再用知识工具', async () => {
  const dir = temp(),
    crashed = temp(),
    projectRoot = temp(),
    signal = new AbortController().signal;
  const bodies = orderedGateway([['knowledge_search', { query: '工作树' }]]);
  await sendChat(
    dir,
    input,
    signal,
    vi.fn(),
    false,
    { projectRoot, agentKnowledge: true },
    undefined,
    undefined,
    async () => {
      const storage = new DatabaseSync(join(dir, 'session.sqlite'), {
        readOnly: true,
      });
      try {
        await backup(storage, join(crashed, 'session.sqlite'));
      } finally {
        storage.close();
      }
      return {
        status: 'ok',
        summary: '已找到',
        text: '不应发送给恢复后的模型',
      };
    },
  );
  const pending = await readChat(crashed);
  expect(pending.state).toBe('recovery');
  const access = vi.fn<NoteAccess>();
  const resumed = await recoverChat(
    crashed,
    pending.recoveryId ?? '',
    'resume',
    signal,
    { projectRoot, agentKnowledge: false },
    input.provider,
    undefined,
    undefined,
    undefined,
    access,
  );
  expect(resumed.state).toBe('idle');
  expect(access).not.toHaveBeenCalled();
  expect(bodies.length).toBeGreaterThan(2);
  expect(JSON.stringify(bodies.at(-1)?.messages)).not.toContain(
    '不应发送给恢复后的模型',
  );
  expect(
    bodies.at(-1)?.tools?.some((t) => t.function.name.startsWith('knowledge_')),
  ).toBe(false);
});

test('只读知识工具失败不妨碍对话，关闭后同一会话不再提供工具', async () => {
  const dir = temp(),
    projectRoot = temp();
  const bodies = orderedGateway([['knowledge_search', { query: '工作树' }]]);
  const signal = new AbortController().signal;
  const fail = vi.fn<NoteAccess>().mockResolvedValue({
    status: 'failed',
    summary: '知识检索不可用',
    text: '知识检索不可用，请继续处理任务。',
  });
  const turn = (enabled: boolean) =>
    sendChat(
      dir,
      input,
      signal,
      vi.fn(),
      !enabled,
      { projectRoot, agentKnowledge: enabled },
      undefined,
      undefined,
      fail,
    );
  const result = await turn(true);
  expect(result.messages.at(-1)?.text).toBe('已完成');
  expect(result.messages.find((m) => m.role === 'tool')).toMatchObject({
    name: 'knowledge_search',
    status: 'failed',
  });
  expect(bodies[0]?.messages[0]?.content).toContain('knowledge_search');
  await turn(false);
  expect(
    bodies.at(-1)?.tools?.some((t) => t.function.name.startsWith('knowledge_')),
  ).toBe(false);
  expect(bodies.at(-1)?.messages[0]?.content).not.toContain('knowledge_search');
  expect(fail).toHaveBeenCalledTimes(1);
});

test('2A 笔记工具经受控调用，保留创建及冲突历史，不自动发送正文', async () => {
  const dir = temp();
  const projectRoot = temp();
  const id = crypto.randomUUID();
  const progress = vi.fn();
  const bodies = orderedGateway([
    ['notes_create', { title: '标题', body: '答案' }],
    ['notes_update', { id, version: 1, title: '标题', body: '新答案' }],
  ]);
  const result = await sendChat(
    dir,
    input,
    new AbortController().signal,
    progress,
    false,
    { projectRoot },
    undefined,
    undefined,
    async ({ input }) =>
      input.action === 'create'
        ? { status: 'ok', text: id, summary: '已创建 标题 v1' }
        : { status: 'conflict', text: '版本冲突', summary: '版本冲突' },
  );
  expect(JSON.stringify(bodies[0]?.messages)).not.toContain('答案');
  expect(result.messages.filter((m) => m.role === 'tool')).toMatchObject([
    { name: 'notes_create', status: 'success', text: '已创建 标题 v1' },
    { name: 'notes_update', status: 'failed', text: '版本冲突' },
  ]);
  expect(JSON.stringify(progress.mock.calls)).toContain('notes_create');
  expect((await readChat(dir)).messages).toEqual(result.messages);
});
