import { writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { zstdDecompressSync } from 'node:zlib';
import { BACKGROUND_CONTEXT as ctx } from '@earendil-works/chord/context';
import { expect, test, vi } from 'vitest';
import { readChat, readOlder, sendChat } from '../../src/agent/chat';
import { offline, selection } from '../../src/agent/models';
import { openHarness } from '../../src/agent/sessions';
import { imagePart, png } from '../fixtures/image';
import { temp } from '../fixtures/temp';

test('长对话按记录 ID 回溯到第一问，期间追加消息不造成重复或遗漏', async () => {
  const dir = temp();
  const source = offline();
  const harness = await openHarness(dir, source, false);
  try {
    const root = await harness.root(ctx, { agent: { model: selection } });
    const questions = Array.from({ length: 103 }, (_, i) => `第 ${i + 1} 问`);
    for (const content of questions) {
      const input = await root.submit({ type: 'input', content }, ctx);
      await input.wait(ctx);
    }
    const latest = await readChat(dir);
    expect(latest.truncated).toBe(true);
    expect(latest.messages[0]?.role).toBe('user');
    const extra = await root.submit(
      { type: 'input', content: '新增消息' },
      ctx,
    );
    await extra.wait(ctx);
    let cursor = latest.olderEntryId;
    const messages = [...latest.messages];
    let pages = 1;
    while (cursor !== undefined) {
      const page = await readOlder(dir, cursor);
      expect(page.truncated).toBe(page.olderEntryId !== undefined);
      if (page.olderEntryId !== undefined)
        expect(page.olderEntryId).toBeLessThan(cursor);
      cursor = page.olderEntryId;
      messages.unshift(...page.messages);
      pages++;
    }
    expect(pages).toBeGreaterThanOrEqual(3);
    expect(messages.map((m) => m.text)).toEqual(
      questions.flatMap((q) => [q, '离线验证成功']),
    );
    expect(source.count()).toBe(questions.length + 1);
  } finally {
    await harness.close(ctx);
  }
}, 15000);

test('Durable 发送用户输入、展示增量回复、切换模型和思考强度，重开可读', async () => {
  const bodies: {
    model: string;
    reasoning_effort?: string;
    messages: { role: string; content: string }[];
  }[] = [];
  let finish = () => {};
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    bodies.push(JSON.parse(Buffer.concat(chunks).toString()));
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const chunk = (delta: object, reason: string | null) =>
      `data: ${JSON.stringify({ id: 'fixture-chat', object: 'chat.completion.chunk', created: 1, model: 'fixture', choices: [{ index: 0, delta, finish_reason: reason }] })}\n\n`;
    if (bodies.length === 1)
      res.write(
        chunk({ role: 'assistant', reasoning_content: '检查上下文' }, null),
      );
    res.write(chunk({ role: 'assistant', content: '测试回复' }, null));
    finish = () =>
      res.end(`${chunk({ content: '已完成' }, 'stop')}data: [DONE]\n\n`);
    if (bodies.length > 1) finish();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw Error('测试网关未启动');
  const directory = temp();
  const provider = {
    kind: 'openai_compatible' as const,
    id: crypto.randomUUID(),
    baseUrl: `http://127.0.0.1:${addr.port}/v1`,
    key: 'fixture-only',
  };
  const first = new AbortController();
  try {
    const progress: string[] = [];
    let thoughtId: string | undefined;
    const pending = sendChat(
      directory,
      { provider, modelId: 'model-a', thinking: 'low', text: '第一条输入' },
      first.signal,
      (frame) => {
        progress.push(frame.partial);
        if (frame.thought) thoughtId = frame.thought.id;
      },
    );
    await vi.waitFor(() => expect(progress).toContain('测试回复'), {
      timeout: 5000,
    });
    finish();
    expect(thoughtId).toBeDefined();
    const thought = { id: thoughtId, role: 'thought', text: '检查上下文' };
    expect((await pending).messages).toMatchObject([
      { role: 'user', text: '第一条输入' },
      thought,
      { role: 'assistant', text: '测试回复已完成' },
    ]);
    await sendChat(
      directory,
      { provider, modelId: 'model-b', thinking: 'high', text: '第二条输入' },
      first.signal,
      () => {},
      true,
    );
    expect(bodies.map((item) => [item.model, item.reasoning_effort])).toEqual([
      ['model-a', 'low'],
      ['model-b', 'high'],
    ]);
    expect(bodies[1]?.messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ role: 'user', content: '第一条输入' }),
        expect.objectContaining({ role: 'user', content: '第二条输入' }),
      ]),
    );
    const history = await readChat(directory);
    expect(history.messages).toHaveLength(5);
    expect(history.messages[1]).toEqual(thought);
  } finally {
    first.abort();
    finish();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}, 15000);

function completion() {
  return new Response(
    `data: ${JSON.stringify({ id: 'done', model: 'fixture', choices: [{ index: 0, delta: { role: 'assistant', content: '已完成' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`,
    { headers: { 'Content-Type': 'text/event-stream' } },
  );
}

test('无密钥兼容网关可以完成对话，不发送认证头或回退到环境变量', async () => {
  const request = vi.fn<typeof fetch>().mockResolvedValue(completion());
  vi.stubGlobal('fetch', request);
  vi.stubEnv('OPENAI_API_KEY', 'must-not-use');
  try {
    const result = await sendChat(
      temp(),
      {
        provider: {
          id: crypto.randomUUID(),
          kind: 'openai_compatible',
          baseUrl: 'http://gateway.invalid/openai/v1',
          key: '',
        },
        modelId: 'fixture',
        text: '测试',
        thinking: 'off',
      },
      new AbortController().signal,
      vi.fn(),
    );
    expect(request).toHaveBeenCalledOnce();
    const [url, init] = request.mock.calls[0] ?? [];
    expect(String(url)).toBe(
      'http://gateway.invalid/openai/v1/chat/completions',
    );
    expect(init?.redirect).toBe('error');
    const headers = new Headers(init?.headers);
    for (const name of ['Authorization', 'api-key', 'x-api-key'])
      expect(headers.has(name)).toBe(false);
    expect(result.state).toBe('idle');
  } finally {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  }
});

const imageTurn = {
  provider: {
    id: crypto.randomUUID(),
    kind: 'openai_compatible' as const,
    baseUrl: 'https://gateway.invalid/v1',
    key: 'fixture',
  },
  modelId: 'fixture',
  text: '看图',
  images: [png],
  thinking: 'off' as const,
};

test('兼容网关按模型 ID 为首发图文和排队的图片生成 image_url', async () => {
  // 首轮响应等到图片处理、入队完成，避免与 followUp 提交竞速。
  let admit: (pending: Promise<void>) => void;
  const queued = new Promise<void>((resolve) => {
    admit = resolve;
  });
  const request = vi.fn<typeof fetch>(async () => {
    await queued;
    return completion();
  });
  vi.stubGlobal('fetch', request);
  try {
    const result = await sendChat(
      temp(),
      {
        ...imageTurn,
        provider: { ...imageTurn.provider, visionModels: ['fixture'] },
      },
      new AbortController().signal,
      vi.fn(),
      false,
      { projectRoot: temp(), agentModels: ['other'] },
      (queue) => admit(queue({ mode: 'followUp', text: '', images: [png] })),
    );
    expect(result.state).toBe('idle');
    expect(
      request.mock.calls.map(([, init]) =>
        JSON.parse(String(init?.body)).messages.at(-1),
      ),
    ).toEqual([
      { role: 'user', content: [{ type: 'text', text: '看图' }, imagePart] },
      { role: 'user', content: [imagePart] },
    ]);
  } finally {
    vi.unstubAllGlobals();
  }
});

test.each([
  { visionModels: undefined },
  { visionModels: [] },
  { visionModels: ['other'] },
])(
  '兼容网关图片能力 $visionModels 不含当前模型时拒绝请求',
  async ({ visionModels }) => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(completion());
    vi.stubGlobal('fetch', request);
    try {
      await expect(
        sendChat(
          temp(),
          { ...imageTurn, provider: { ...imageTurn.provider, visionModels } },
          new AbortController().signal,
          vi.fn(),
          false,
          { projectRoot: temp(), agentModels: ['other'] },
        ),
      ).rejects.toThrow('当前模型不支持图片输入');
      expect(request).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  },
);

test('停止生成会结束在途请求，重开不会自动续跑', async () => {
  const dir = temp();
  const cancel = new AbortController();
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(
      `data: ${JSON.stringify({ id: 'test', model: 'fixture', choices: [{ index: 0, delta: { role: 'assistant', content: '生成中' }, finish_reason: null }] })}\n\n`,
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('未启动测试网关');
  try {
    const result = await sendChat(
      dir,
      {
        provider: {
          id: crypto.randomUUID(),
          kind: 'openai_compatible',
          baseUrl: `http://127.0.0.1:${address.port}/v1`,
          key: 'fixture',
        },
        modelId: 'fixture',
        thinking: 'off',
        text: '请停止',
      },
      cancel.signal,
      () => cancel.abort(),
    );
    expect(result.state).toBe('aborted');
    const history = await readChat(dir);
    expect(history.messages[0]).toMatchObject({ role: 'user', text: '请停止' });
    expect(history.state).not.toBe('recovery');
  } finally {
    cancel.abort();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('DeepSeek 仅允许 SDK 档位，网关失败时不重复发请求或把服务端错误带到界面', async () => {
  const { capabilities } = await import('../../src/agent/chat');
  const model = capabilities().levels.find(
    (item) => item.kind === 'deepseek' && item.levels.includes('high'),
  );
  if (!model) throw Error('缺少测试模型');
  const request = vi
    .fn<typeof fetch>()
    .mockResolvedValue(
      Response.json(
        { error: { message: 'fixture-private-error' } },
        { status: 401 },
      ),
    );
  vi.stubGlobal('fetch', request);
  try {
    const dir = temp();
    const provider = {
      id: crypto.randomUUID(),
      kind: 'deepseek' as const,
      baseUrl: 'https://api.deepseek.com',
      key: 'fixture-deepseek',
    };
    const input = {
      provider,
      modelId: model.modelId,
      text: '测试',
      thinking: 'high' as const,
    };
    const signal = new AbortController().signal;
    await expect(
      sendChat(dir, { ...input, thinking: 'xhigh' }, signal, () => {}),
    ).rejects.toThrow('不支持该思考强度');
    expect(request).not.toHaveBeenCalled();
    const result = await sendChat(dir, input, signal, () => {});
    expect(result.state).toBe('failed');
    expect(request).toHaveBeenCalledOnce();
    expect(JSON.stringify(result)).not.toContain('fixture-private-error');
    expect(JSON.parse(String(request.mock.calls[0]?.[1]?.body))).toMatchObject({
      reasoning_effort: 'high',
      thinking: { type: 'enabled' },
    });
  } finally {
    vi.unstubAllGlobals();
  }
});

test.each([undefined, true, false])(
  'Codex 提交图文并按快速模式 %s 选择服务等级',
  async (fastMode) => {
    const { capabilities } = await import('../../src/agent/chat');
    const model = capabilities().levels.find(
      (item) =>
        item.kind === 'openai_codex' &&
        item.fastMode &&
        item.vision &&
        item.levels.includes('high'),
    );
    if (!model) throw Error('缺少 Codex 目录');
    const access = `fixture.${Buffer.from(JSON.stringify({ 'https://api.openai.com/auth': { chatgpt_account_id: 'account-fixture' } })).toString('base64url')}.fixture`;
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        Response.json({ error: { message: 'fixture-error' } }, { status: 401 }),
      );
    vi.stubGlobal('fetch', request);
    vi.stubGlobal(
      'WebSocket',
      class {
        constructor() {
          throw Error('测试禁止网络连接');
        }
      },
    );
    try {
      const dir = temp();
      const result = await sendChat(
        dir,
        {
          fastMode,
          provider: {
            id: crypto.randomUUID(),
            kind: 'openai_codex',
            baseUrl: null,
            key: access,
          },
          modelId: model.modelId,
          text: '测试',
          images: [png],
          thinking: 'high',
        },
        new AbortController().signal,
        () => {},
      );
      expect(result.state).toBe('failed');
      expect(request).toHaveBeenCalledOnce();
      const [url, init] = request.mock.calls[0] ?? [];
      expect(String(url)).toMatch(
        /^https:\/\/chatgpt\.com\/backend-api\/codex\/responses/,
      );
      const body =
        init?.body instanceof Uint8Array
          ? zstdDecompressSync(init.body).toString()
          : String(init?.body);
      const payload = JSON.parse(body);
      expect(payload.service_tier).toBe(fastMode ? 'priority' : undefined);
      expect(payload.reasoning.effort).toBe('high');
      expect(!!(await readChat(dir)).choice?.fastMode).toBe(!!fastMode);
      expect(payload.input.at(-1)).toMatchObject({
        role: 'user',
        content: [
          { type: 'input_text', text: '测试' },
          {
            type: 'input_image',
            image_url: `data:image/png;base64,${png.data}`,
          },
        ],
      });
      const headers = new Headers(init?.headers);
      expect(headers.get('authorization')).toBe(`Bearer ${access}`);
      expect(headers.get('chatgpt-account-id')).toBe('account-fixture');
      expect(JSON.stringify(result)).not.toContain(access);
    } finally {
      vi.unstubAllGlobals();
    }
  },
);

test('第一轮成功后后续任务失败，返回失败原因且不执行剩余消息', async () => {
  const dir = temp();
  const request = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      new Response(
        `data: ${JSON.stringify({ id: 'done', model: 'fixture', choices: [{ index: 0, delta: { role: 'assistant', content: '完成第一轮' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`,
        { headers: { 'Content-Type': 'text/event-stream' } },
      ),
    )
    .mockResolvedValueOnce(
      Response.json({ error: { message: 'failed' } }, { status: 401 }),
    );
  vi.stubGlobal('fetch', request);
  const admitted: Promise<void>[] = [];
  try {
    const result = await sendChat(
      dir,
      {
        provider: {
          id: crypto.randomUUID(),
          kind: 'openai_compatible',
          baseUrl: 'https://fixture.invalid/v1',
          key: 'fixture',
        },
        text: '第一轮',
        modelId: 'fixture',
        thinking: 'off',
      },
      new AbortController().signal,
      vi.fn(),
      false,
      undefined,
      (queue) => {
        admitted.push(
          queue({ mode: 'followUp', text: '会失败' }),
          queue({ mode: 'followUp', text: '应撤回' }),
        );
      },
    );
    await Promise.all(admitted);
    expect(result).toMatchObject({
      state: 'failed',
      failure: 'model_error',
      modelError: 'auth',
      skippedFollowUps: 1,
    });
    expect(request).toHaveBeenCalledTimes(2);
    const history = await readChat(dir);
    expect(history.state).toBe('failed');
    expect(history.modelError).toBe('auth');
    expect(history.retries).toBeUndefined();
    expect(
      history.messages.filter((m) => m.role === 'user').map((m) => m.text),
    ).toEqual(['第一轮', '会失败']);
  } finally {
    vi.unstubAllGlobals();
  }
});

test.each(['resume', 'discard'] as const)(
  '中断后只读检查，确认 %s 不重复提交',
  async (action) => {
    const { BACKGROUND_CONTEXT: ctx } = await import(
      '@earendil-works/chord/context'
    );
    const { openHarness } = await import('../../src/agent/sessions');
    const { recoverChat } = await import('../../src/agent/chat');
    const { createModels } = await import('@earendil-works/pi-ai/models');
    const dir = temp();
    const choice = {
      providerId: crypto.randomUUID(),
      modelId: 'fixture',
      thinking: 'off' as const,
    };
    const provider = {
      id: choice.providerId,
      kind: 'openai_compatible' as const,
      key: 'test',
      baseUrl: 'https://fixture.invalid/v1',
    };
    const request = vi
      .fn<typeof fetch>()
      .mockImplementation(
        async () =>
          new Response(
            `data: ${JSON.stringify({ id: 'done', model: 'fixture', choices: [{ index: 0, delta: { role: 'assistant', content: '恢复完成' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`,
            { headers: { 'Content-Type': 'text/event-stream' } },
          ),
      );
    vi.stubGlobal('fetch', request);
    try {
      const projectRoot = temp();
      const harness = await openHarness(dir, { models: createModels() }, false);
      const root = await harness.root(ctx, {
        agent: {
          model: { provider: provider.id, modelId: 'fixture' },
          instructions: '旧版内置工具说明',
        },
      });
      // 同时提交，模拟第一轮未结束且已有后续消息的中断点。
      await Promise.all([
        root.submit(
          {
            type: 'input',
            content: '只发送一次',
            entry: { kind: 'lure.input', data: choice },
          },
          ctx,
        ),
        root.submit(
          {
            type: 'input',
            content: '排队的消息',
            whenBusy: 'followUp',
            whenIdle: 'reject',
          },
          ctx,
        ),
      ]);
      await harness.close(ctx);
      const pending = await readChat(dir);
      expect(pending.state).toBe('recovery');
      expect(pending.pendingFollowUps).toBe(1);
      expect(pending.recoveryId).toBeTruthy();
      const signal = new AbortController().signal;
      await expect(
        sendChat(
          dir,
          { provider, modelId: 'fixture', thinking: 'off', text: '另发' },
          signal,
          () => {},
          true,
        ),
      ).rejects.toThrow('待恢复');
      await expect(
        recoverChat(dir, 'stale', action, signal, undefined, provider),
      ).rejects.toThrow();
      expect(request).not.toHaveBeenCalled();
      writeFileSync(join(projectRoot, 'AGENTS.md'), '中断后新增的项目规则');
      const result = await recoverChat(
        dir,
        pending.recoveryId ?? '',
        action,
        signal,
        { projectRoot },
        action === 'resume' ? provider : undefined,
      );
      expect(result.state).toBe(action === 'resume' ? 'idle' : 'aborted');
      expect(request).toHaveBeenCalledTimes(action === 'resume' ? 2 : 0);
      for (const [, init] of request.mock.calls) {
        expect(init?.body).toContain('中断后新增的项目规则');
        expect(init?.body).not.toContain('旧版内置工具说明');
      }
      expect((await readChat(dir)).state).toBe('idle');
      expect(
        result.messages.filter((m) => m.role === 'user').map((m) => m.text),
      ).toEqual(
        action === 'resume' ? ['只发送一次', '排队的消息'] : ['只发送一次'],
      );
      expect(result.skippedFollowUps).toBe(action === 'resume' ? undefined : 1);
    } finally {
      vi.unstubAllGlobals();
    }
  },
);
