import {
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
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
import { toolChunk, toolRequest } from '../../plugins/tools/contract';
import { RunActivity } from '../../src/agent/activity';
import {
  readChat,
  readOlder,
  readToolDetail,
  sendChat,
} from '../../src/agent/chat';
import { openHarness } from '../../src/agent/sessions';
import { chatSnapshot } from '../../src/shared/chat';
import { temp } from '../fixtures/temp';

import { gateway, input, orderedGateway } from '../fixtures/tool-gateway';

afterEach(() => vi.unstubAllGlobals());
const run = (root: string, dir = temp(), progress = vi.fn()) =>
  sendChat(dir, input, new AbortController().signal, progress, false, {
    projectRoot: root,
  });
test('每轮请求动态加载指令，重开或切换为非项目对话不沿用已失效规则', async () => {
  const home = temp();
  vi.stubEnv(process.platform === 'win32' ? 'USERPROFILE' : 'HOME', home);
  try {
    const projectRoot = realpathSync(temp());
    const dir = temp();
    const system = join(home, '.lure', 'SYSTEM.md');
    const agents = join(projectRoot, 'AGENTS.md');
    const append = join(projectRoot, '.pi', 'APPEND_SYSTEM.md');
    mkdirSync(join(projectRoot, '.pi'));
    mkdirSync(join(home, '.lure'));
    writeFileSync(agents, '项目初始规则');
    writeFileSync(join(projectRoot, 'a'), '测试内容');
    const bodies = gateway((completed) => {
      if (completed === 0) {
        writeFileSync(system, '全局规则');
        writeFileSync(append, '项目补充规则');
        writeFileSync(agents, '项目更新规则');
        return [['read', { path: 'a' }]];
      }
      return [];
    });
    const progress = vi.fn();
    const result = chatSnapshot.parse(await run(projectRoot, dir, progress));
    expect(result.state).toBe('idle');
    expect(
      JSON.stringify([result.messages, progress.mock.calls]),
    ).not.toContain('规则');
    const calls = result.messages.flatMap((message) =>
      'modelCall' in message && message.modelCall ? [message.modelCall] : [],
    );
    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatchObject({
      modelId: input.modelId,
      durationMs: expect.any(Number),
      prompt: {
        contextChars: expect.any(Number),
        projectChars: expect.any(Number),
        toolsAdded: 6,
      },
    });
    expect(calls[1]?.prompt?.contextChars).toBeGreaterThan(
      calls[0]?.prompt?.contextChars ?? 0,
    );
    expect((await readChat(dir)).messages).toEqual(result.messages);
    const prompt = (i: number) =>
      bodies[i]?.messages
        .filter((m) => m.role === 'system')
        .map((m) => m.content)
        .join('\n');
    expect(prompt(0)).toContain('项目初始规则');
    expect(prompt(0)).not.toContain('全局规则');
    expect(prompt(1)).toMatch(
      /项目根目录是工具.*全局规则.*项目补充规则.*项目更新规则/s,
    );
    expect(readFileSync(system, 'utf8')).toBe('全局规则');
    expect(prompt(1)).not.toContain('项目初始规则');

    const signal = new AbortController().signal;
    rmSync(system);
    await sendChat(dir, input, signal, vi.fn(), true, { projectRoot });
    expect(prompt(2)).not.toContain('全局规则');
    expect(prompt(2)).toMatch(/项目补充规则.*项目更新规则/s);
    writeFileSync(system, '新的全局规则');
    await sendChat(dir, input, signal, vi.fn(), true);
    expect(prompt(3)).toContain('新的全局规则');
    expect(prompt(3)).not.toMatch(/项目根目录是工具|项目补充规则|项目更新规则/);

    // 文件已更改，仍按各次系统消息读取当时的分区，不附带项目指令。
    const initial = calls[0]?.prompt?.contextRef;
    const updated = calls[1]?.prompt?.contextRef;
    if (!initial || !updated) throw Error('缺少上下文引用');
    const load = async (ref: typeof initial) =>
      toolChunk.parse(
        await readToolDetail(dir, toolRequest.parse({ ref, offset: 0 })),
      );
    const first = await load(initial);
    const second = await load(updated);
    expect(first.code).toContain('项目根目录是工具');
    expect(first.code).not.toContain('规则');
    expect(second.code).toMatch(/项目根目录是工具.*全局规则.*项目补充规则/s);
    expect(second.code).not.toMatch(/项目更新规则|新的全局规则/);
    for (const [i, chunk] of [first, second].entries()) {
      expect(chunk.code.length).toBe(calls[i]?.prompt?.contextChars);
      expect(prompt(i)).toContain(chunk.code);
    }
    await expect(load({ ...initial, messageIndex: 999 })).rejects.toThrow();
    expect(
      toolRequest.safeParse({
        ref: { ...initial, section: 'lure_project' },
        offset: 0,
      }).success,
    ).toBe(false);
  } finally {
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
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
  expect(latest.choice).toMatchObject({
    providerId: input.provider.id,
    modelId: input.modelId,
  });
  expect((await readChat(dir)).choice).toEqual(latest.choice);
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

test('默认注册项目工具，并行读改写不同文件；实时和只读历史都展示结果，不回传写入正文', async () => {
  const root = realpathSync(temp()),
    dir = temp();
  writeFileSync(join(root, 'a.txt'), '原文');
  writeFileSync(join(root, 'read.txt'), '读取内容');
  const bodies = gateway([
    ['read', { path: 'read.txt' }],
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
    'codemode',
    'edit',
    'read',
    'subagent',
    'write',
  ]);
  expect(result.messages).toMatchObject([
    { role: 'user' },
    { role: 'assistant', text: '开始处理' },
    {
      role: 'tool',
      name: 'read',
      path: 'read.txt',
      status: 'success',
      preview: '读取内容',
    },
    {
      role: 'tool',
      name: 'edit',
      status: 'success',
      changes: {
        source: 'applied',
        code: '-1 原文\n+1 已修改',
        firstChangedLine: 1,
        additions: 1,
        deletions: 1,
      },
    },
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
test('详情只读历史快照：写入正文和图片按需加载，读取从头续取，长命令输出从末尾回溯', async () => {
  const root = realpathSync(temp()),
    dir = temp();
  const data =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aZ6sAAAAASUVORK5CYII=';
  const text = `${'X'.repeat(4095)}😀后续内容`;
  const written = '正文不进入快照\n'.repeat(530);
  const command = `printf 'first%42000s😀%4095s' x y # ${'long'.repeat(180)}`;
  writeFileSync(join(root, 'pixel.png'), Buffer.from(data, 'base64'));
  writeFileSync(join(root, 'read.ts'), `ignore\n${text}\nignore`);
  gateway([
    ['write', { path: 'output.ts', content: written }],
    ['read', { path: 'pixel.png' }],
    ['read', { path: 'read.ts', offset: 2, limit: 1 }],
    ['bash', { command }],
    ['read', { path: 'missing.txt' }],
  ]);
  const result = chatSnapshot.parse(await run(root, dir));
  const [write, image, read, bash, error] = result.messages.filter(
    (m) => m.role === 'tool',
  );
  expect(JSON.stringify(result)).not.toContain('正文不进入快照');
  expect(JSON.stringify(result)).not.toContain(data);
  expect(read).toMatchObject({
    offset: 2,
    limit: 1,
    durationMs: expect.any(Number),
  });
  expect(error?.fileError).toContain('ENOENT');
  if (
    !write?.detailRef ||
    !read?.detailRef ||
    !image?.detailRef ||
    !bash?.detailRef ||
    !bash.commandRef
  )
    throw Error('缺少历史引用');
  writeFileSync(join(root, 'output.ts'), '已更换');
  writeFileSync(join(root, 'read.ts'), '已更换');
  writeFileSync(join(root, 'pixel.png'), '已更换');
  const load = async (ref: typeof write.detailRef, offset = 0) =>
    toolChunk.parse(
      await readToolDetail(dir, toolRequest.parse({ ref, offset })),
    );
  const first = await load(write.detailRef);
  expect(first.truncated).toBe(true);
  expect(
    first.code + (await load(write.detailRef, first.code.length)).code,
  ).toBe(written);
  expect((await load(image.detailRef)).image).toEqual({
    mimeType: 'image/png',
    data,
  });
  expect(
    read.preview + (await load(read.detailRef, read.preview?.length)).code,
  ).toBe(text);
  expect(bash.path + (await load(bash.commandRef, bash.path.length)).code).toBe(
    command,
  );
  const last = bash.preview ?? '';
  const mid = await load(bash.detailRef, last.length);
  const start = await load(bash.detailRef, last.length + mid.code.length);
  expect(start.code + mid.code + last).toBe(
    `first${'x'.padStart(42000)}😀${'y'.padStart(4095)}`,
  );
  await expect(load({ ...write.detailRef, kind: 'command' })).rejects.toThrow();
  await expect(
    load({ ...image.detailRef, callId: 'forged' }),
  ).rejects.toThrow();
  expect(
    toolRequest.safeParse({
      ref: { ...write.detailRef, path: 'other' },
      offset: 0,
    }).success,
  ).toBe(false);
});

test('长命令在运行中更新输出，不等退出，状态不变也能收到下一帧', async () => {
  const root = realpathSync(temp());
  gateway([
    [
      'bash',
      {
        timeout: 1200,
        command:
          'printf first; sleep 0.6; printf second; sleep 0.6; printf end',
      },
    ],
  ]);
  const progress = vi.fn();
  const publish = vi.fn();
  const result = await sendChat(
    temp(),
    input,
    new AbortController().signal,
    progress,
    false,
    { projectRoot: root },
    undefined,
    new RunActivity(publish),
  );
  const remaining = publish.mock.calls.map(([, ms]) => ms);
  expect(remaining.some((ms) => ms > 1_190_000)).toBe(true);
  expect(remaining.at(-1)).toBe(0);
  for (const preview of ['first', 'firstsecond'])
    expect(progress).toHaveBeenCalledWith(
      expect.objectContaining({
        records: expect.arrayContaining([
          expect.objectContaining({ name: 'bash', status: 'running', preview }),
        ]),
      }),
    );
  expect(result.messages.find((m) => m.role === 'tool')?.preview).toBe(
    'firstsecondend',
  );
});

test('项目引用和外部绝对路径原样发给模型，read 后才返回文件正文', async () => {
  const projectRoot = realpathSync(temp());
  const relative = 'local file.txt';
  const external = join(realpathSync(temp()), 'external.txt');
  writeFileSync(join(projectRoot, relative), '项目文件正文');
  writeFileSync(external, '外部文件正文');
  const text = `对比 @"${relative}" 和 @${JSON.stringify(external)}`;
  const bodies = gateway([
    ['read', { path: relative }],
    ['read', { path: external }],
  ]);
  await sendChat(
    temp(),
    { ...input, text },
    new AbortController().signal,
    vi.fn(),
    false,
    { projectRoot },
  );
  expect(bodies).toHaveLength(2);
  const user = bodies[0]?.messages.find((m) => m.role === 'user');
  expect(user?.content).toBe(text);
  expect(JSON.stringify(bodies[0])).not.toMatch(/项目文件正文|外部文件正文/);
  const results = JSON.stringify(
    bodies[1]?.messages.filter((m) => m.role === 'tool'),
  );
  expect(results).toContain('项目文件正文');
  expect(results).toContain('外部文件正文');
});

test('跨目录读写和编辑支持绝对路径与上级路径，历史保留调用路径', async () => {
  const workspace = realpathSync(temp());
  const root = join(workspace, 'project');
  const other = join(workspace, 'other.txt');
  const dir = temp();
  mkdirSync(root);
  const bodies = orderedGateway([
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

test('未知工具保留调用和错误但不透传任意参数，重开后仍然可见', async () => {
  const root = realpathSync(temp()),
    dir = temp();
  gateway([['future_tool', { token: 'secret-not-for-ui' }]]);
  const result = chatSnapshot.parse(await run(root, dir));
  expect(result.messages.find((m) => m.role === 'tool')).toMatchObject({
    name: 'future_tool',
    status: 'failed',
    path: '',
  });
  expect(JSON.stringify(result)).not.toContain('secret-not-for-ui');
  expect((await readChat(dir)).messages).toEqual(result.messages);
});

test('歧义替换由 SDK 拒绝，失败不阻止后续助手回答', async () => {
  const root = realpathSync(temp());
  writeFileSync(join(root, 'a'), '重复 重复');
  gateway([
    ['edit', { path: 'a', edits: [{ oldText: '重复', newText: '新' }] }],
  ]);
  const result = await run(root);
  expect(result.messages.find((m) => m.role === 'tool')).toMatchObject({
    status: 'failed',
    editError: expect.any(String),
    changes: { source: 'proposed', code: '@@\n-重复\n+新' },
  });
  expect(readFileSync(join(root, 'a'), 'utf8')).toBe('重复 重复');
  expect(result.state).toBe('idle');
});
test('编辑执行中展示计划，成功后以有行号的实际变更替换', async () => {
  const root = realpathSync(temp());
  writeFileSync(join(root, 'a.ts'), 'const n = 1;');
  gateway([
    ['edit', { path: 'a.ts', edits: [{ oldText: '1', newText: '2' }] }],
  ]);
  const original = NodeExecutionEnv.prototype.writeFile;
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const save = vi
    .spyOn(NodeExecutionEnv.prototype, 'writeFile')
    .mockImplementation(async function (
      this: NodeExecutionEnv,
      path,
      text,
      context,
    ) {
      await gate;
      return original.call(this, path, text, context);
    });
  const progress = vi.fn();
  const pending = run(root, temp(), progress);
  try {
    await vi.waitFor(
      () =>
        expect(progress).toHaveBeenCalledWith(
          expect.objectContaining({
            records: expect.arrayContaining([
              expect.objectContaining({
                name: 'edit',
                status: 'running',
                changes: expect.objectContaining({
                  source: 'proposed',
                  code: '@@\n-1\n+2',
                }),
              }),
            ]),
          }),
        ),
      { timeout: 2500 },
    );
  } finally {
    release();
    save.mockRestore();
  }
  const result = await pending;
  expect(result.messages.find((m) => m.role === 'tool')?.changes).toMatchObject(
    { source: 'applied', code: '-1 const n = 1;\n+1 const n = 2;' },
  );
});

test('大编辑的统计和续读来自原始工具结果，不重读磁盘或泄露其他调用', async () => {
  const root = realpathSync(temp()),
    dir = temp();
  writeFileSync(join(root, 'a'), 'original');
  const newText = Array.from({ length: 650 }, (_, i) => `value ${i}`).join(
    '\n',
  );
  gateway([['edit', { path: 'a', edits: [{ oldText: 'original', newText }] }]]);
  const result = await run(root, dir);
  const changes = result.messages.find((m) => m.role === 'tool')?.changes;
  if (!changes?.more) throw Error('缺少续读标识');
  expect(changes.additions).toBe(650);
  expect(changes.deletions).toBe(1);
  expect(changes.code).not.toContain('value 649');
  writeFileSync(join(root, 'a'), 'external');
  expect(await readChat(dir)).toEqual(result);
  const req = { ref: changes.more, offset: changes.code.length };
  const next = await readToolDetail(dir, req);
  expect(next.truncated).toBe(false);
  expect((changes.code + next.code).split('\n')).toHaveLength(651);
  expect(next.code.endsWith('+650 value 649')).toBe(true);
  await expect(
    readToolDetail(dir, { ...req, ref: { ...req.ref, callId: 'missing' } }),
  ).rejects.toThrow();
  expect(readFileSync(join(root, 'a'), 'utf8')).toBe('external');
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

test('同轮写入并行启动，停止时保留上轮成功结果，未确认的写入在历史重开时不重放', async () => {
  const root = realpathSync(temp()),
    dir = temp();
  const bodies = gateway((completed) => {
    if (!completed) return [['write', { path: 'a', content: '已完成' }]];
    if (completed === 1)
      return [
        ['write', { path: 'b', content: '停止' }],
        ['write', { path: 'c', content: '停止' }],
      ];
    return [];
  });
  const controller = new AbortController();
  const pending = new Set<string>();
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
      if (path !== join(root, 'a')) {
        // 只有两个写入都进入执行后才取消，避免依赖调度先后或固定延时。
        pending.add(path);
        if (pending.size === 2) controller.abort();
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
    expect(pending).toEqual(new Set([join(root, 'b'), join(root, 'c')]));
    expect(save).toHaveBeenCalledTimes(3);
    expect(bodies).toHaveLength(2);
  } finally {
    controller.abort();
    save.mockRestore();
  }
});

test('父目录被替换为链接后，文件写入跟随链接', async () => {
  const root = realpathSync(temp()),
    outside = realpathSync(temp());
  mkdirSync(join(root, 'dir'));
  orderedGateway([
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
  expect(records[1]?.fullOutputPath).toBeTruthy();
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
  const progress = vi.fn();
  const dir = temp();
  const result = chatSnapshot.parse(await run(projectRoot, dir, progress));
  expect(result.state).toBe('idle');
  const retries = progress.mock.calls.flatMap(([frame]) =>
    frame.retry !== undefined ? [frame.retry] : [],
  );
  expect(retries).toEqual([
    {
      phase: 'waiting',
      attempt: 1,
      maxRetries: 3,
      retryAt: expect.any(Number),
      reason: 'service',
    },
    { phase: 'retrying', attempt: 1, maxRetries: 3 },
    null,
  ]);
  expect(JSON.stringify(progress.mock.calls)).not.toContain(
    'Service temporarily unavailable',
  );
  expect(result.messages.at(-1)).toMatchObject({ modelCall: { retries: 1 } });
  expect((await readChat(dir)).messages).toEqual(result.messages);
  expect(bodies).toHaveLength(3);
  expect(bodies[2]?.messages).toEqual(bodies[1]?.messages);
  expect(result.messages.filter((m) => m.role === 'tool')).toHaveLength(1);
});

test('退避时停止会取消下一次模型请求，不显示失败和继续入口', async () => {
  const bodies = gateway([], 0, new Set([1]));
  const cancel = new AbortController();
  const result = await sendChat(temp(), input, cancel.signal, (frame) => {
    if (frame.retry?.phase === 'waiting') cancel.abort();
  });
  expect(result.state).toBe('aborted');
  expect(result.failure).toBeUndefined();
  expect(result.continueId).toBeUndefined();
  expect(result.retries).toBeUndefined();
  expect(bodies).toHaveLength(1);
});

test('模型自动重试耗尽后可重开会话手动继续，不重发输入或重跑工具', async () => {
  const projectRoot = realpathSync(temp());
  const dir = temp();
  writeFileSync(join(projectRoot, 'a'), '内容');
  const bodies = gateway([['read', { path: 'a' }]], 1, new Set([2, 3, 4, 5]));
  const result = await run(projectRoot, dir);
  expect(bodies).toHaveLength(5);
  const failure = {
    state: 'failed',
    failure: 'model_error',
    modelError: 'service',
    retries: 3,
  };
  expect(result).toMatchObject(failure);
  const history = await readChat(dir);
  expect(history).toMatchObject(failure);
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
  expect(continued.retries).toBeUndefined();
  expect(continued.messages.at(-1)).not.toMatchObject({
    modelCall: { retries: expect.any(Number) },
  });
  expect(bodies).toHaveLength(6);
  expect(bodies.slice(1).map((body) => body.messages)).toEqual(
    Array.from({ length: 5 }, () => bodies[1]?.messages),
  );
  expect(continued.messages.filter((m) => m.role === 'user')).toHaveLength(1);
  expect(continued.messages.filter((m) => m.role === 'tool')).toHaveLength(1);
}, 25000);

test('强制 daemon 环境下发送和项目规则使用同一位置；远程环境缺失时拒绝提交', async () => {
  const { EnvironmentManager } = await import(
    '../../src/agent/environment/manager'
  );
  const { RemoteExecutionEnv } = await import('@earendil-works/pi-env');
  const root = realpathSync(temp());
  const dir = temp();
  const manager = new EnvironmentManager(temp(), { force: true });
  const project = {
    projectRoot: root,
    machine: {
      id: crypto.randomUUID(),
      host: 'test.invalid',
      name: 'GPU-01',
      home: root,
      platform: 'posix' as const,
      revision: 1,
    },
  };
  const signal = new AbortController().signal;
  const bodies = orderedGateway([
    ['read', { path: 'AGENTS.md' }],
    ['bash', { command: 'echo test' }],
  ]);
  writeFileSync(join(root, 'AGENTS.md'), '目标机规则');
  const read = vi.spyOn(RemoteExecutionEnv.prototype, 'readTextFile');
  try {
    await expect(
      sendChat(dir, input, signal, vi.fn(), false, project),
    ).rejects.toThrow();
    expect(bodies).toHaveLength(0);
    vi.spyOn(manager, 'connection').mockReturnValue(manager.connection());
    const result = await sendChat(
      dir,
      input,
      signal,
      vi.fn(),
      false,
      project,
      undefined,
      new RunActivity(vi.fn()),
      undefined,
      manager,
    );
    expect(result.state).toBe('idle');
    expect(read).toHaveBeenCalled();
    expect(bodies[0]?.messages.map((x) => x.content).join('')).toMatch(
      /GPU-01.*目标机规则/s,
    );
  } finally {
    read.mockRestore();
    await manager.close();
  }
});
