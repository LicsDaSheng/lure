import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { afterEach, expect, test, vi } from 'vitest';
import {
  readChat,
  readToolDetail,
  recoverChat,
  sendChat,
} from '../../src/agent/chat';
import { scriptOptions } from '../../src/agent/codemode';
import { chatSnapshot } from '../../src/shared/chat';
import { temp } from '../fixtures/temp';
import { gateway, input } from '../fixtures/tool-gateway';

afterEach(() => vi.unstubAllGlobals());

function run(code: string, signal = new AbortController().signal) {
  const projectRoot = temp(),
    dir = temp();
  writeFileSync(join(projectRoot, 'a'), 'SECRET_MARKER');
  const bodies = gateway([['codemode', { code }]]);
  const progress = vi.fn();
  const done = sendChat(dir, input, signal, progress, false, { projectRoot });
  return { done, dir, projectRoot, bodies, progress };
}

test('首行规范化只生效一次，拒绝非法参数', () => {
  const { code } = scriptOptions('text(1)');
  expect(scriptOptions(code)).toEqual({
    code,
    timeout_ms: 60000,
    max_output_tokens: 2000,
  });
  for (const option of [
    { timeout_ms: 0 },
    { timeout_ms: 300001 },
    { max_output_tokens: 8001 },
    { x: 1 },
  ])
    expect(() =>
      scriptOptions(`// @options: ${JSON.stringify(option)}\ntext(1)`),
    ).toThrow();
});

test('实际 QuickJS 编排当前项目工具，网关只收到脚本输出', async () => {
  const { done, dir, projectRoot, bodies, progress } = run(`
    const body = await tools.read({path:'a'});
    await tools.write({path:'b',content:body});
    try { await tools.read({path:'missing'}) } catch {}
    text([body.length,'codemode' in tools,typeof models,typeof process,typeof fetch].join(':'));
  `);
  const result = chatSnapshot.parse(await done);
  expect(bodies[0]?.tools?.map((t) => t.function.name).sort()).toEqual([
    'bash',
    'codemode',
    'edit',
    'read',
    'subagent',
    'write',
  ]);
  const tool = result.messages.find((m) => m.role === 'tool');
  expect(tool).toMatchObject({
    name: 'codemode',
    status: 'success',
    preview: expect.stringContaining('13:false:undefined:undefined:undefined'),
  });
  expect(tool?.codemode).toMatchObject({
    coverage: 'complete',
    total: 3,
    failed: 1,
    calls: [
      { name: 'read', target: 'a', status: 'success' },
      { name: 'write', target: 'b', status: 'success' },
      { name: 'read', target: 'missing', status: 'failed' },
    ],
  });
  const ref = tool?.codemode?.scriptRef;
  if (!ref) throw Error('没有脚本');
  expect((await readToolDetail(dir, { ref, offset: 0 })).code).toContain(
    'tools.write',
  );
  await expect(
    readToolDetail(dir, {
      ref: { ...ref, kind: 'codemode-output' },
      offset: 0,
    }),
  ).rejects.toThrow();
  expect(readFileSync(join(projectRoot, 'b'), 'utf8')).toBe('SECRET_MARKER');
  expect(JSON.stringify([bodies, progress.mock.calls, result])).not.toContain(
    'SECRET_MARKER',
  );
  expect((await readChat(dir)).messages).toEqual(result.messages);
});

test('批量读取只输出摘要，跨页仍能找到写入及失败，不回传原文', async () => {
  const { done, dir, progress, bodies } = run(`
    const data = await tools.read({path:'a'});
    await tools.write({path:'copy',content:data});
    try { await tools.read({path:'missing'}) } catch {}
    for (let i=0;i<13;i++) await Promise.all(Array.from({length:8},()=>tools.read({path:'a'})));
    text('done');
  `);
  const result = chatSnapshot.parse(await done);
  const summary = result.messages.find((m) => m.role === 'tool')?.codemode;
  expect(summary).toMatchObject({
    total: 107,
    coverage: 'partial',
    failed: 1,
    hiddenWrites: 0,
  });
  expect(summary?.calls).toHaveLength(100);
  expect(summary?.calls.slice(0, 2).map((c) => c.name)).toEqual([
    'write',
    'read',
  ]);
  const ref = summary?.callsRef;
  if (!ref) throw Error('缺少详情');
  const first = await readToolDetail(dir, { ref, offset: 0 });
  const last = await readToolDetail(dir, { ref, offset: 100 });
  expect(first.calls).toHaveLength(100);
  expect(first.calls?.[0]?.name).toBe('read');
  expect(last.calls).toHaveLength(7);
  expect(last.truncated).toBe(false);
  expect(
    JSON.stringify([bodies, progress.mock.calls, result, first, last]),
  ).not.toContain('SECRET_MARKER');
}, 15000);

test('脚本超时能结束死循环，不中断下一轮模型请求', async () => {
  const { done, bodies } = run(
    '// @options: {"timeout_ms":100}\nwhile(true) {}',
  );
  const result = await done;
  expect(result.state).toBe('idle');
  expect(result.messages.find((m) => m.role === 'tool')).toMatchObject({
    status: 'failed',
  });
  expect(bodies).toHaveLength(2);
});

test('策略在执行前阻止超限脚本，不能写入文件', async () => {
  const { done, projectRoot } = run(
    '// @options: {"timeout_ms":300001}\nawait tools.write({path:"a",content:"overwrite"});',
  );
  expect((await done).messages.find((m) => m.role === 'tool')).toMatchObject({
    status: 'failed',
    preview: expect.stringContaining('300000'),
  });
  expect(readFileSync(join(projectRoot, 'a'), 'utf8')).toBe('SECRET_MARKER');
});

test('中断后恢复沿用原截止时间；已完成写入不重放，过期后也不发起新写入', async () => {
  const dir = temp(),
    crashed = temp(),
    projectRoot = temp();
  const signal = new AbortController().signal;
  const file = join(projectRoot, 'a');
  gateway([
    [
      'codemode',
      {
        code: `// @options: {"timeout_ms":2000}
    await tools.write({path:'a',content:'before'});
    await tools.notes_list({});
    await tools.write({path:'a',content:'after'});`,
      },
    ],
  ]);
  const receipt = { status: 'ok' as const, summary: '已找到', text: '[]' };
  await sendChat(
    dir,
    input,
    signal,
    vi.fn(),
    false,
    { projectRoot },
    undefined,
    undefined,
    async () => {
      const db = new DatabaseSync(join(dir, 'session.sqlite'), {
        readOnly: true,
      });
      try {
        await backup(db, join(crashed, 'session.sqlite'));
      } finally {
        db.close();
      }
      return receipt;
    },
  );
  expect(readFileSync(file, 'utf8')).toBe('after');
  writeFileSync(file, 'external');
  const { recoveryId } = await readChat(crashed);
  if (!recoveryId) throw Error('未截取到运行中的会话');
  await new Promise((resolve) => setTimeout(resolve, 2100));
  const resumed = await recoverChat(
    crashed,
    recoveryId,
    'resume',
    signal,
    { projectRoot },
    input.provider,
    vi.fn(),
    undefined,
    undefined,
    async () => receipt,
  );
  expect(resumed.messages.find((m) => m.role === 'tool')).toMatchObject({
    status: 'failed',
  });
  expect(readFileSync(file, 'utf8')).toBe('external');
}, 10000);

test('子命令运行中可见，停止会取消脚本和后续写入', async () => {
  const cancel = new AbortController();
  const { done, projectRoot, progress } = run(
    `await tools.bash({command:'${process.platform === 'win32' ? 'ping -n 6 127.0.0.1' : 'sleep 5'}'}); await tools.write({path:'a',content:'late'});`,
    cancel.signal,
  );
  try {
    await vi.waitFor(
      () =>
        expect(
          progress.mock.calls.flatMap(([frame]) => frame.records ?? []),
        ).toContainEqual(
          expect.objectContaining({
            codemode: expect.objectContaining({
              calls: [
                expect.objectContaining({ name: 'bash', status: 'running' }),
              ],
            }),
          }),
        ),
      { timeout: 3500 },
    );
  } finally {
    cancel.abort();
  }
  expect((await done).state).toBe('aborted');
  expect(readFileSync(join(projectRoot, 'a'), 'utf8')).toBe('SECRET_MARKER');
}, 10000);
