import {
  linkSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { readChat, sendChat } from '../../src/agent/chat';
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
function gateway(calls: [string, object][]) {
  const bodies: {
    tools?: { function: { name: string } }[];
    messages: { role: string }[];
  }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (_, init) => {
      const body = JSON.parse(String(init?.body));
      bodies.push(body);
      const tools =
        body.tools?.length &&
        !body.messages.some((m: { role: string }) => m.role === 'tool');
      const delta = tools
        ? {
            role: 'assistant',
            content: '开始处理',
            tool_calls: calls.map(([name, args], index) => ({
              index,
              id: `call_${index}`,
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
    fileAccess: true,
  });
test('仅注册项目文件工具，按顺序读改写；实时和只读历史都展示结果，不回传写入正文', async () => {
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
  expect(readFileSync(join(root, 'sub/b.txt'), 'utf8')).toBe('后续修改');
  const next = await sendChat(
    dir,
    input,
    new AbortController().signal,
    () => {},
    true,
    { projectRoot: root, fileAccess: false },
  );
  expect(next.state).toBe('idle');
  expect(bodies.at(-1)?.tools ?? []).toHaveLength(0);
});
test('越界、链接、二进制、歧义替换和受保护路径不执行，失败不阻止后续助手回答', async () => {
  const root = realpathSync(temp()),
    outside = temp();
  const other = join(outside, 'secret');
  writeFileSync(other, '不可访问');
  symlinkSync(outside, join(root, 'link'), 'dir');
  linkSync(other, join(root, 'hard'));
  mkdirSync(join(root, '.git'));
  writeFileSync(join(root, 'binary'), Buffer.from([0, 255]));
  writeFileSync(join(root, 'a'), '重复 重复');
  gateway([
    ['read', { path: other }],
    ['write', { path: '../outside', content: '越界' }],
    ['write', { path: 'link/secret', content: '越界' }],
    ['read', { path: 'hard' }],
    ['write', { path: '.git/config', content: '禁止' }],
    ['read', { path: 'binary' }],
    ['edit', { path: 'a', edits: [{ oldText: '重复', newText: '新' }] }],
  ]);
  const result = await run(root);
  const tools = result.messages.filter((m) => m.role === 'tool');
  expect(tools).toHaveLength(7);
  expect(tools.every((t) => t.status === 'failed')).toBe(true);
  expect(JSON.stringify(result)).not.toContain(other);
  expect(readFileSync(other, 'utf8')).toBe('不可访问');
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
  const { ProjectEnv } = await import('../../src/agent/tools/project');
  const root = realpathSync(temp()),
    dir = temp();
  const bodies = gateway([
    ['write', { path: 'a', content: '已完成' }],
    ['write', { path: 'b', content: '停止' }],
    ['write', { path: 'c', content: '不得继续' }],
  ]);
  const controller = new AbortController();
  const original = ProjectEnv.prototype.save;
  const save = vi
    .spyOn(ProjectEnv.prototype, 'save')
    .mockImplementation(async function (
      this: InstanceType<typeof ProjectEnv>,
      path,
      target,
      text,
      signal,
    ) {
      if (path === 'b') {
        controller.abort();
        if (signal && !signal.aborted)
          await new Promise<void>((resolve) =>
            signal.addEventListener('abort', () => resolve(), { once: true }),
          );
      }
      return original.call(this, path, target, text, signal);
    });
  try {
    const result = await sendChat(
      dir,
      input,
      controller.signal,
      () => {},
      false,
      { projectRoot: root, fileAccess: true },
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

test('保存前重新检查目录，不能经被替换的父目录在项目外创建临时文件', async () => {
  const { ProjectEnv } = await import('../../src/agent/tools/project');
  const { renameSync, utimesSync, statSync } = await import('node:fs');
  const root = realpathSync(temp()),
    outside = temp();
  const env = new ProjectEnv({ projectRoot: root, fileAccess: true }, root);
  const before = await env.load('dir/a', true);
  renameSync(join(root, 'dir'), join(root, 'moved'));
  symlinkSync(outside, join(root, 'dir'), 'dir');
  utimesSync(outside, 100, 100);
  await expect(env.save('dir/a', before, '内容')).rejects.toThrow();
  expect(statSync(outside).mtimeMs).toBe(100000);
});
