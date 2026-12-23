import { BACKGROUND_CONTEXT as ctx } from '@earendil-works/chord/context';
import { createModels } from '@earendil-works/pi-ai/models';
import { afterEach, expect, test, vi } from 'vitest';
import {
  compactChat,
  readChat,
  recoverChat,
  sendChat,
} from '../../src/agent/chat';
import { openHarness } from '../../src/agent/sessions';
import { openApp } from '../../src/main/database';
import { Projects } from '../../src/main/repositories';
import { Library } from '../../src/main/repositories/library';
import { type ChatProgress, chatSnapshot } from '../../src/shared/chat';
import { excerpt } from '../../src/shared/library';
import { temp } from '../fixtures/temp';

const provider = {
  kind: 'openai_compatible' as const,
  id: crypto.randomUUID(),
  key: 'fixture-secret',
  baseUrl: 'https://fixture.invalid/v1',
};
const choice = {
  providerId: provider.id,
  modelId: 'fixture',
  thinking: 'off' as const,
};
const signal = new AbortController().signal;
const old = `旧问题${'a'.repeat(45000)}`;
const recent = `近期问题${'b'.repeat(45000)}`;
const summary = '## Goal\n保留目标';

afterEach(() => vi.unstubAllGlobals());
function fixture() {
  const dir = temp();
  const requests: string[] = [];
  const prompts: string[] = [];
  const frames: ChatProgress[] = [];
  const options = { tokens: 0, overflow: false, fail: false, delay: false };
  vi.stubGlobal('fetch', async (_: unknown, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    const compact = JSON.stringify(body.messages).includes(
      'context summarization assistant',
    );
    requests.push(compact ? 'compact' : 'answer');
    prompts.push(JSON.stringify(body.messages));
    if (compact && options.fail)
      return Response.json(
        { error: { message: 'private failure' } },
        { status: 400 },
      );
    if (compact && options.delay)
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, 150);
        init.signal?.addEventListener('abort', () => {
          clearTimeout(timer);
          reject(Error('aborted'));
        });
      });
    if (!compact && options.overflow) {
      options.overflow = false;
      return Response.json(
        {
          error: {
            message: 'Your input exceeds the context window of this model',
          },
        },
        { status: 400 },
      );
    }
    const content = compact ? summary : '已回答';
    const usage = options.tokens
      ? {
          prompt_tokens: options.tokens - 1,
          completion_tokens: 1,
          total_tokens: options.tokens,
        }
      : undefined;
    const entry = {
      id: 'fixture',
      model: 'fixture',
      choices: [
        {
          index: 0,
          delta: { role: 'assistant', content },
          finish_reason: 'stop',
        },
      ],
      usage,
    };
    return new Response(`data: ${JSON.stringify(entry)}\n\ndata: [DONE]\n\n`, {
      headers: { 'Content-Type': 'text/event-stream' },
    });
  });
  const send = (text: string) =>
    sendChat(
      dir,
      { provider, modelId: choice.modelId, thinking: choice.thinking, text },
      signal,
      (frame) => frames.push(frame),
      requests.length > 0,
    );
  const compact = (stop = signal) => compactChat(dir, choice, provider, stop);
  return { dir, requests, prompts, frames, options, send, compact };
}

test('2E 压缩与切换模型后不重读笔记，不注入未选资料，历史仍有完整引用', async () => {
  const { dir, send, compact, prompts } = fixture();
  const db = openApp(temp());
  const projectId = crypto.randomUUID();
  try {
    new Projects(db).add(projectId, temp(), '项目');
    const library = new Library(db);
    const save = (body: string) =>
      library.run({
        projectId,
        kind: 'note',
        input: {
          action: 'save',
          operation: crypto.randomUUID(),
          title: '测试资料',
          body,
        },
      }).items[0];
    const item = save('当时引用的原文');
    if (!item) throw Error();
    save('从未选择的资料');
    const text = library.submit(projectId, old, [excerpt(item)]);
    await send(text);
    library.run({
      projectId,
      kind: 'note',
      input: {
        action: 'save',
        operation: crypto.randomUUID(),
        base: { id: item.id, version: 1 },
        title: item.title,
        body: '不应回填的新正文',
      },
    });
    await send(recent);
    expect((await compact()).compactResult).toBe('done');
    await sendChat(
      dir,
      { provider, modelId: 'changed', thinking: 'off', text: '继续任务' },
      signal,
      vi.fn(),
      true,
    );
    expect(prompts.at(-1)).toContain('保留目标');
    expect(prompts.join('')).not.toMatch(/不应回填的新正文|从未选择的资料/);
    expect((await readChat(dir)).messages[0]?.text).toBe(text);
  } finally {
    db.close();
  }
});

test('手动压缩：无可压缩内容时不发请求；成功只追加摘要，原始历史与用量可重开', async () => {
  const { dir, send, compact, requests, prompts } = fixture();
  await send('短问题');
  expect((await compact()).compactResult).toBe('skipped');
  expect(requests).toEqual(['answer']);
  await send(old);
  const before = await send(recent);
  const after = chatSnapshot.parse(await compact());
  expect(after.compactResult).toBe('done');
  expect(after.messages.slice(0, -1)).toEqual(before.messages);
  expect(after.messages.at(-1)).toMatchObject({
    role: 'compaction',
    reason: 'manual',
    text: summary,
  });
  expect(after.context?.compactions).toBe(1);
  expect(after.context?.tokens).toBeLessThan(before.context?.tokens ?? 0);
  expect(await readChat(dir)).toMatchObject({
    state: 'idle',
    choice,
    context: after.context,
    messages: after.messages,
  });
  expect(requests).toEqual(['answer', 'answer', 'answer', 'compact']);
  await send('接下来呢');
  expect(prompts.at(-1)).toContain('保留目标');
  expect(prompts.at(-1)).toContain('近期问题');
  expect(prompts.at(-1)).not.toContain('旧问题');
});

test.each(['threshold', 'overflow', 'background'] as const)(
  '自动压缩 %s：等待摘要落盘，超限后仅重试一次，界面不增加假提问',
  async (mode) => {
    const { send, dir, frames, requests, options } = fixture();
    await send('早期任务');
    await send(old);
    options.tokens =
      mode === 'threshold' ? 120000 : mode === 'background' ? 96000 : 50000;
    expect((await send(recent)).context?.tokens).toBe(options.tokens);
    options.tokens = 0;
    options.overflow = mode === 'overflow';
    options.delay = true;
    const result = await send('继续');
    expect(result.state).toBe('idle');
    expect(result.context?.compactions).toBe(1);
    expect(result.messages.filter((m) => m.role === 'user')).toHaveLength(4);
    const reason = mode === 'overflow' ? 'overflow' : 'threshold';
    expect(result.messages.find((m) => m.role === 'compaction')).toMatchObject({
      reason,
      text: summary,
    });
    expect(frames.some((f) => f.context?.compacting === reason)).toBe(true);
    expect(frames.some((f) => f.retry)).toBe(false);
    expect(requests.filter((r) => r === 'compact')).toHaveLength(1);
    expect(requests.filter((r) => r === 'answer')).toHaveLength(
      mode === 'overflow' ? 5 : 4,
    );
    expect(await readChat(dir)).toMatchObject({
      state: 'idle',
      choice,
      context: result.context,
    });
  },
);

test('旧库中断的长轮次跨页查找原始模型，只读打开不执行，恢复不重复提交', async () => {
  const { dir, requests } = fixture();
  const harness = await openHarness(dir, { models: createModels() }, false);
  try {
    const root = await harness.root(ctx, {
      agent: {
        model: { provider: provider.id, modelId: choice.modelId },
        compaction: { enabled: false },
      },
    });
    await root.commit(async (tx) => {
      for (let i = 0; i < 105; i++) {
        await tx.appendEntry(root.id, {
          ...(i ? { kind: 'pi.user' } : { kind: 'lure.input', data: choice }),
          model: [{ role: 'user', content: `输入${i}`, timestamp: Date.now() }],
        });
      }
    }, ctx);
    await root.submit({ type: 'continue' }, ctx);
  } finally {
    await harness.close(ctx);
  }
  const pending = await readChat(dir);
  expect(pending).toMatchObject({ choice, truncated: true, state: 'recovery' });
  expect(pending.messages.some((m) => m.text === '输入0')).toBe(false);
  expect(requests).toHaveLength(0);
  const result = await recoverChat(
    dir,
    pending.recoveryId ?? '',
    'resume',
    signal,
    undefined,
    provider,
  );
  expect(result.state).toBe('idle');
  expect(requests).toEqual(['answer']);
});

test('没有可压缩前缀时提供超限提示，不反复发送同一请求', async () => {
  const { send, requests, options, dir } = fixture();
  options.overflow = true;
  const failed = chatSnapshot.parse(await send('单次输入'));
  expect(failed.failure).toBe('context_overflow');
  expect((await readChat(dir)).failure).toBe('context_overflow');
  expect(JSON.stringify(failed)).not.toContain('Your input exceeds');
  expect(requests).toEqual(['answer']);
});

test('阻塞压缩失败不会继续发送超长请求，手动压缩后仍可继续原任务', async () => {
  const { send, compact, options, requests } = fixture();
  await send('早期任务');
  await send(old);
  options.tokens = 120000;
  await send(recent);
  options.fail = true;
  const failed = await send('继续');
  expect(failed.state).toBe('failed');
  expect(failed.context?.failed).toBe(true);
  expect(failed.continueId).toBeTruthy();
  expect(requests.slice(3)).toEqual(['compact']);
  options.fail = false;
  const after = await compact();
  expect(after.compactResult).toBe('done');
  expect(after.continueId).toBe(failed.continueId);
});

test('压缩取消、失败不丢历史，不暴露网关错误，重试后清除失败标记', async () => {
  const { send, compact, dir, options, requests } = fixture();
  await send(old);
  const before = await send(recent);
  const stop = new AbortController();
  options.delay = true;
  const pending = compact(stop.signal);
  await vi.waitFor(() => expect(requests.at(-1)).toBe('compact'));
  stop.abort();
  expect((await pending).compactResult).toBe('aborted');
  options.delay = false;
  options.fail = true;
  const failed = await compact();
  expect(failed).toMatchObject({
    compactResult: 'failed',
    context: { failed: true, compactions: 0 },
    messages: before.messages,
  });
  expect(JSON.stringify(failed)).not.toMatch(/private failure|fixture-secret/);
  expect((await readChat(dir)).state).toBe('idle');
  options.fail = false;
  expect((await compact()).context?.failed).toBeUndefined();
});
