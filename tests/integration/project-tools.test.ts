import {
  mkdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { BACKGROUND_CONTEXT as ctx } from '@earendil-works/chord/context';
import { createModels } from '@earendil-works/pi-ai/models';
import { ROOT_CONVERSATION_ID } from '@earendil-works/pi-durable';
import { ExecutionError } from '@earendil-works/pi-durable/env';
import { NodeExecutionEnv } from '@earendil-works/pi-durable/env/node';
import { afterEach, expect, test, vi } from 'vitest';
import { readChat, readOlder, sendChat } from '../../src/agent/chat';
import { openHarness } from '../../src/agent/sessions';
import { temp } from '../fixtures/temp';

const input = {
  provider: {
    kind: 'openai_compatible' as const,
    id: crypto.randomUUID(),
    key: 'fixture',
    baseUrl: 'https://fixture.invalid/v1',
  },
  modelId: 'fixture',
  thinking: 'off' as const,
  text: '处理项目文件',
};
function gateway(
  calls: [string, object][],
  rounds = 1,
  unavailable = new Set<number>(),
) {
  const bodies: {
    tools?: { function: { name: string } }[];
    messages: { role: string }[];
  }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (_, init) => {
      const body = JSON.parse(String(init?.body));
      bodies.push(body);
      if (unavailable.has(bodies.length)) {
        return Response.json(
          { error: { message: 'Service temporarily unavailable' } },
          { status: 503 },
        );
      }
      const tools =
        body.tools?.length &&
        body.messages.filter((m: { role: string }) => m.role === 'tool')
          .length < rounds;
      const delta = tools
        ? {
            role: 'assistant',
            content: '开始处理',
            tool_calls: calls.map(([name, args], index) => ({
              index,
              id: `call_${bodies.length}_${index}`,
              type: 'function',
              function: { name, arguments: JSON.stringify(args) },
            })),
          }
        : { role: 'assistant', content: '已完成' };
      const chunk = (delta: object, finish_reason: string | null) =>
        `data: ${JSON.stringify({ id: 'fixture', model: 'fixture', choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
      return new Response(
        `${chunk(delta, null)}${chunk({}, tools ? 'tool_calls' : 'stop')}data: [DONE]\n\n`,
        { headers: { 'Content-Type': 'text/event-stream' } },
      );
    }),
  );
  return bodies;
}
afterEach(() => vi.unstubAllGlobals());
const run = (root: string, dir = temp(), progress = vi.fn()) =>
  sendChat(dir, input, new AbortController().signal, progress, false, {
    projectRoot: root,
  });
test('单轮超过一页时仍能回溯原始输入，跨页工具记录保留执行结果', async () => {
  const root = realpathSync(temp());
  const dir = temp();
  writeFileSync(join(root, 'file.txt'), '测试内容');
  const requests = gateway(
    Array.from({ length: 10 }, () => ['read', { path: 'file.txt' }]),
    100,
  );
  const latest = await run(root, dir);
  if (latest.olderEntryId === undefined) throw Error('缺少分页游标');
  const count = requests.length;
  const earlier = await readOlder(dir, latest.olderEntryId);
  expect(earlier.truncated).toBe(false);
  expect(earlier.messages[0]).toMatchObject({ role: 'user', text: input.text });
  const tools = [...earlier.messages, ...latest.messages].filter(
    (m) => m.role === 'tool',
  );
  expect(tools).toHaveLength(100);
  expect(
    tools.every((t) => t.preview === '测试内容' && t.status === 'success'),
  ).toBe(true);
  expect(requests).toHaveLength(count);
});

test('默认注册项目工具，按顺序读改写；实时和只读历史都展示结果，不回传写入正文', async () => {
  const root = realpathSync(temp()),
    dir = temp();
  writeFileSync(join(root, 'a.txt'), '原文');
  const bodies = gateway([
    ['read', { path: 'a.txt' }],
    [
      'edit',
      { path: 'a.txt', edits: [{ oldText: '原文', newText: '已修改' }] },
    ],
    ['write', { path: 'sub/b.txt', content: '不要回传正文' }],
  ]);
  const progress = vi.fn();
  const result = await run(root, dir, progress);
  expect(bodies[0]?.tools?.map((t) => t.function.name).sort()).toEqual([
    'bash',
    'edit',
    'read',
    'write',
  ]);
  expect(result.messages).toMatchObject([
    { role: 'user' },
    { role: 'assistant', text: '开始处理' },
    {
      role: 'tool',
      name: 'read',
      path: 'a.txt',
      status: 'success',
      preview: '原文',
    },
    { role: 'tool', name: 'edit', status: 'success' },
    { role: 'tool', name: 'write', status: 'success' },
    { role: 'assistant', text: '已完成' },
  ]);
  expect(readFileSync(join(root, 'a.txt'), 'utf8')).toBe('已修改');
  expect(readFileSync(join(root, 'sub/b.txt'), 'utf8')).toBe('不要回传正文');
  expect(JSON.stringify(progress.mock.calls)).toContain('a.txt');
  expect(JSON.stringify([result, progress.mock.calls])).not.toContain(
    '不要回传正文',
  );
  writeFileSync(join(root, 'sub/b.txt'), '后续修改');
  expect(await readChat(dir)).toEqual(result);
  expect(bodies).toHaveLength(2);
  expect(JSON.stringify(bodies[1]?.messages)).toContain(
    'Successfully wrote to sub/b.txt',
  );
  expect(readFileSync(join(root, 'sub/b.txt'), 'utf8')).toBe('后续修改');
  const next = await sendChat(
    dir,
    input,
    new AbortController().signal,
    () => {},
    true,
    undefined,
  );
  expect(next.state).toBe('idle');
  expect(bodies.at(-1)?.tools ?? []).toHaveLength(0);
});
test('跨目录读写和编辑支持绝对路径与上级路径，历史保留调用路径', async () => {
  const workspace = realpathSync(temp());
  const root = join(workspace, 'project');
  const other = join(workspace, 'other.txt');
  const dir = temp();
  mkdirSync(root);
  const bodies = gateway([
    ['write', { path: '../other.txt', content: '原文' }],
    ['edit', { path: other, edits: [{ oldText: '原文', newText: '修改后' }] }],
    ['read', { path: other }],
  ]);
  const result = await run(root, dir);
  expect(JSON.stringify(bodies[0]?.messages)).not.toMatch(
    /仅可操作当前项目|仅处理 UTF-8 文本|使用相对路径/,
  );
  expect(result.messages.filter((m) => m.role === 'tool')).toMatchObject([
    { path: '../other.txt', status: 'success' },
    { path: other, status: 'success' },
    { path: other, status: 'success', preview: '修改后' },
  ]);
  expect(readFileSync(other, 'utf8')).toBe('修改后');
  expect(await readChat(dir)).toEqual(result);
});

test('歧义替换由 SDK 拒绝，失败不阻止后续助手回答', async () => {
  const root = realpathSync(temp());
  writeFileSync(join(root, 'a'), '重复 重复');
  gateway([
    ['edit', { path: 'a', edits: [{ oldText: '重复', newText: '新' }] }],
  ]);
  const result = await run(root);
  expect(result.messages.find((m) => m.role === 'tool')?.status).toBe('failed');
  expect(readFileSync(join(root, 'a'), 'utf8')).toBe('重复 重复');
  expect(result.state).toBe('idle');
});
test('两个项目并行，读取同名文件互不串目录，预览限长', async () => {
  const roots = [realpathSync(temp()), realpathSync(temp())];
  gateway([['read', { path: 'a' }]]);
  const results = await Promise.all(
    roots.map((root, i) => {
      writeFileSync(join(root, 'a'), String(i).repeat(6000));
      return run(root);
    }),
  );
  results.forEach((r, i) => {
    const item = r.messages.find((m) => m.role === 'tool');
    expect(item?.preview?.[0]).toBe(String(i));
    expect(item?.preview?.length).toBeLessThanOrEqual(4096);
    expect(item?.text).toContain('截断');
  });
});

test('写入中停止时不派发后续工具，未确认的写入不标记成功，历史重开不重放', async () => {
  const root = realpathSync(temp()),
    dir = temp();
  const bodies = gateway([
    ['write', { path: 'a', content: '已完成' }],
    ['write', { path: 'b', content: '停止' }],
    ['write', { path: 'c', content: '不得继续' }],
  ]);
  const controller = new AbortController();
  const original = NodeExecutionEnv.prototype.writeFile;
  const save = vi
    .spyOn(NodeExecutionEnv.prototype, 'writeFile')
    .mockImplementation(async function (
      this: NodeExecutionEnv,
      path,
      text,
      context,
    ) {
      const signal = context.abortSignal;
      if (path === join(root, 'b')) {
        controller.abort();
        if (signal && !signal.aborted)
          await new Promise<void>((resolve) =>
            signal.addEventListener('abort', () => resolve(), { once: true }),
          );
      }
      return original.call(this, path, text, context);
    });
  try {
    const result = await sendChat(
      dir,
      input,
      controller.signal,
      () => {},
      false,
      { projectRoot: root },
    );
    expect(result.state).toBe('aborted');
    expect(result.messages.filter((m) => m.role === 'tool')).toMatchObject([
      { path: 'a', status: 'success' },
      { path: 'b', status: 'unconfirmed' },
      { path: 'c', status: 'unconfirmed' },
    ]);
    expect((await readChat(dir)).messages).toEqual(result.messages);
    expect(save).toHaveBeenCalledTimes(2);
    expect(bodies).toHaveLength(1);
  } finally {
    save.mockRestore();
  }
});

test('父目录被替换为链接后，文件写入跟随链接', async () => {
  const root = realpathSync(temp()),
    outside = realpathSync(temp());
  mkdirSync(join(root, 'dir'));
  gateway([
    ['write', { path: 'dir/a', content: '原文' }],
    ['bash', { command: `mv dir moved && ln -s '${outside}' dir` }],
    ['write', { path: 'dir/a', content: '新内容' }],
  ]);
  const result = await run(root);
  expect(result.messages.filter((m) => m.role === 'tool')).toMatchObject([
    { status: 'success' },
    { status: 'success' },
    { status: 'success' },
  ]);
  expect(readFileSync(join(root, 'moved/a'), 'utf8')).toBe('原文');
  expect(readFileSync(join(outside, 'a'), 'utf8')).toBe('新内容');
});
test('项目命令返回输出、错误与退出码，历史重开不重复执行', async () => {
  const root = realpathSync(temp()),
    dir = temp();
  gateway([
    ['bash', { command: 'printf hello >> result; cat result' }],
    ['bash', { command: 'printf "\\n  bad\\nsecond\\n" >&2; exit 7' }],
    ['bash', { command: './deploy.sh --dry-run' }],
    ['bash', { command: 'exit 1' }],
  ]);
  const result = await run(root, dir);
  const records = result.messages.filter((m) => m.role === 'tool');
  expect(records).toMatchObject([
    { name: 'bash', status: 'success', preview: 'hello', text: '退出码 0' },
    {
      status: 'failed',
      preview: '\n  bad\nsecond\n',
      text: 'exit 7',
      description: 'bad',
    },
    {
      status: 'failed',
      text: 'exit 127',
      durationMs: expect.any(Number),
      description: expect.stringContaining('./deploy.sh'),
    },
    {
      status: 'failed',
      text: 'exit 1',
      preview: '',
      description: 'Command exited with code 1',
    },
  ]);
  expect(records[2]?.preview?.trim()).toBe(records[2]?.description);
  expect(JSON.stringify(records[2])).not.toMatch(
    /Command exited|<harness>|\[error\]/,
  );
  expect(records[3]?.commandError).toBeUndefined();
  expect(await readChat(dir)).toEqual(result);
  expect(readFileSync(join(root, 'result'), 'utf8')).toBe('hello');
});
test('本机 Shell 使用项目工作目录和开发工具路径，文件工具也能读取项目外链接', async () => {
  const root = realpathSync(temp()),
    bin = realpathSync(temp());
  writeFileSync(join(bin, 'fixture-tool'), '#!/bin/sh\nprintf "%s" "$PWD"', {
    mode: 0o755,
  });
  symlinkSync(join(bin, 'fixture-tool'), join(root, 'link'));
  vi.stubEnv('SHELL', '/bin/sh');
  vi.stubEnv('PATH', `${bin}:${process.env.PATH}`);
  try {
    gateway([
      ['bash', { command: 'printf "%s:" "$0"; fixture-tool' }],
      ['bash', { command: 'cat link' }],
      ['read', { path: 'link' }],
    ]);
    const result = await run(root);
    expect(result.messages.filter((m) => m.role === 'tool')).toMatchObject([
      { status: 'success', preview: `/bin/sh:${root}` },
      { status: 'success', preview: expect.stringContaining('#!/bin/sh') },
      { status: 'success', preview: expect.stringContaining('#!/bin/sh') },
    ]);
  } finally {
    vi.unstubAllEnvs();
  }
});
test('命令超时和输出截断会通知模型，不影响后续工具', async () => {
  const bodies = gateway([
    ['bash', { command: 'echo starting; sleep 2', timeout: 0.2 }],
    ['bash', { command: 'printf "%70000s" x' }],
    ['bash', { command: 'echo done; exit 9' }],
  ]);
  const result = await run(realpathSync(temp()));
  const records = result.messages.filter((m) => m.role === 'tool');
  expect(records).toMatchObject([
    {
      status: 'failed',
      text: 'timed out',
      preview: 'starting\n',
      description: 'Command timed out after 0.2 seconds',
      commandError: 'Command timed out after 0.2 seconds',
    },
    { status: 'success', text: '退出码 0', truncated: true, description: 'x' },
    { status: 'failed', text: 'exit 9', description: 'done' },
  ]);
  expect(records[1]?.preview).toHaveLength(4096);
  expect(records[1]?.preview?.endsWith('x')).toBe(true);
  const messages = JSON.stringify(
    bodies[1]?.messages.filter((m) => m.role === 'tool'),
  );
  expect(messages).toContain('Full output:');
  expect(messages).toContain('Command exited with code 9');
});
test('Shell 中止和启动错误保留具体原因，不显示诊断包装', async () => {
  const exec = vi
    .spyOn(NodeExecutionEnv.prototype, 'exec')
    .mockResolvedValueOnce({
      ok: false,
      error: new ExecutionError('aborted', 'aborted'),
    })
    .mockResolvedValueOnce({
      ok: false,
      error: new ExecutionError('spawn_error', 'Cannot start shell'),
    });
  try {
    gateway([
      ['bash', { command: 'first' }],
      ['bash', { command: 'second' }],
    ]);
    const result = await run(realpathSync(temp()));
    expect(result.messages.filter((m) => m.role === 'tool')).toMatchObject([
      {
        text: 'aborted',
        preview: '',
        description: 'Command aborted',
        commandError: 'Command aborted',
      },
      {
        text: 'Failed',
        preview: '',
        description: 'Cannot start shell',
        commandError: 'Cannot start shell',
      },
    ]);
  } finally {
    exec.mockRestore();
  }
});
test('工具调用默认上限为 200 轮，超过十二轮后仍可完成', async () => {
  const root = realpathSync(temp());
  const dir = temp();
  writeFileSync(join(root, 'a'), '内容');
  const bodies = gateway([['read', { path: 'a' }]], 13);
  expect((await run(root, dir)).state).toBe('idle');
  expect(bodies).toHaveLength(14);
  const harness = await openHarness(dir, { models: createModels() }, true);
  try {
    const conversation = await harness.conversation(ROOT_CONVERSATION_ID, ctx);
    expect((await conversation?.agent(ctx))?.maxTurns).toBe(200);
  } finally {
    await harness.close(ctx);
  }
});
test('steer 在工具轮结束后依次加入下一次模型请求，不等整个任务结束', async () => {
  const projectRoot = realpathSync(temp());
  writeFileSync(join(projectRoot, 'a'), '内容');
  const bodies = gateway([['read', { path: 'a' }]], 2);
  const pending: Promise<void>[] = [];
  const result = await sendChat(
    temp(),
    input,
    new AbortController().signal,
    vi.fn(),
    false,
    { projectRoot },
    (queue) =>
      pending.push(
        queue({ mode: 'followUp', text: '写文档' }),
        queue({ mode: 'steer', text: '先看内容' }),
        queue({ mode: 'steer', text: '再做总结' }),
        queue({ mode: 'followUp', text: '写测试' }),
      ),
  );
  await Promise.all(pending);
  expect(result.state).toBe('idle');
  expect(bodies).toHaveLength(5);
  for (const [i, content] of ['先看内容', '再做总结'].entries()) {
    expect(bodies[i + 1]?.messages.slice(-2)).toMatchObject([
      { role: 'tool' },
      { role: 'user', content },
    ]);
  }
  for (const [i, content] of ['写文档', '写测试'].entries()) {
    expect(bodies[i + 3]?.messages.slice(-2)).toMatchObject([
      { role: 'assistant', content: '已完成' },
      { role: 'user', content },
    ]);
  }
  expect(
    result.messages.filter((m) => m.role === 'user').map((m) => m.text),
  ).toEqual([input.text, '先看内容', '再做总结', '写文档', '写测试']);
});

test('触顶后重开可用原工具结果继续，清除旧上限且不重发输入', async () => {
  const project = { projectRoot: realpathSync(temp()) },
    dir = temp();
  writeFileSync(join(project.projectRoot, 'a'), '内容');
  const bodies = gateway([['read', { path: 'a' }]], 3);
  const signal = new AbortController().signal;
  const first = await sendChat(
    dir,
    { ...input, maxTurns: 1 },
    signal,
    vi.fn(),
    false,
    project,
    (queue) => void queue({ mode: 'followUp', text: '触顶后不应执行' }),
  );
  expect(first).toMatchObject({
    state: 'failed',
    skippedFollowUps: 1,
    failure: 'turn_limit',
    turns: 1,
  });
  const history = await readChat(dir);
  expect(history.continueId).toEqual(expect.any(String));
  const next = { ...input, continueId: history.continueId };
  const result = await sendChat(dir, next, signal, vi.fn(), true, project);
  expect(result.state).toBe('idle');
  expect(bodies).toHaveLength(4);
  expect(bodies[1]?.messages.at(-1)?.role).toBe('tool');
  expect(result.messages.filter((m) => m.role === 'user')).toHaveLength(1);
  await expect(
    sendChat(dir, next, signal, vi.fn(), true, project),
  ).rejects.toThrow();
});

test('模型临时故障自动重试成功，不重复执行已完成的工具', async () => {
  const projectRoot = realpathSync(temp());
  writeFileSync(join(projectRoot, 'a'), '内容');
  const bodies = gateway([['read', { path: 'a' }]], 1, new Set([2]));
  const result = await run(projectRoot);
  expect(result.state).toBe('idle');
  expect(bodies).toHaveLength(3);
  expect(bodies[2]?.messages).toEqual(bodies[1]?.messages);
  expect(result.messages.filter((m) => m.role === 'tool')).toHaveLength(1);
});

test('模型自动重试耗尽后可重开会话手动继续，不重发输入或重跑工具', async () => {
  const projectRoot = realpathSync(temp());
  const dir = temp();
  writeFileSync(join(projectRoot, 'a'), '内容');
  const bodies = gateway([['read', { path: 'a' }]], 1, new Set([2, 3, 4, 5]));
  const result = await run(projectRoot, dir);
  expect(bodies).toHaveLength(5);
  expect(result).toMatchObject({ state: 'failed', failure: 'model_error' });
  const history = await readChat(dir);
  const continueId = history.continueId;
  expect(continueId).toEqual(expect.any(String));
  expect(continueId).toBe(result.continueId);
  expect(history.recoveryId).toBeUndefined();
  expect(bodies).toHaveLength(5);
  const continued = await sendChat(
    dir,
    { ...input, continueId },
    new AbortController().signal,
    vi.fn(),
    true,
    { projectRoot },
  );
  expect(continued.state).toBe('idle');
  expect(bodies).toHaveLength(6);
  expect(bodies.slice(1).map((body) => body.messages)).toEqual(
    Array.from({ length: 5 }, () => bodies[1]?.messages),
  );
  expect(continued.messages.filter((m) => m.role === 'user')).toHaveLength(1);
  expect(continued.messages.filter((m) => m.role === 'tool')).toHaveLength(1);
}, 25000);
