import { join } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { BACKGROUND_CONTEXT as ctx } from '@earendil-works/chord/context';
import { createModels } from '@earendil-works/pi-ai/models';
import { ROOT_CONVERSATION_ID as root } from '@earendil-works/pi-durable';
import { afterEach, expect, test, vi } from 'vitest';
import { Agents, member } from '../../plugins/subagents/registry';
import { deliver } from '../../plugins/subagents/tasks';
import { controlAgent } from '../../plugins/subagents/worker';
import {
  manageAgent,
  type QueueHandler,
  readChat,
  readOlder,
  recoverChat,
  sendChat,
} from '../../src/agent/chat';
import { openHarness } from '../../src/agent/sessions';
import { type ChatProgress, chatSnapshot } from '../../src/shared/chat';
import { temp } from '../fixtures/temp';
import { input } from '../fixtures/tool-gateway';

afterEach(() => vi.unstubAllGlobals());

type Request = {
  model: string;
  messages: { role: string; content: string }[];
  tools?: { function: { name: string } }[];
};
type Call = [string, object];
function simulate(
  route: (
    body: Request,
    signal?: AbortSignal | null,
  ) => string | Call[] | Promise<string | Call[]>,
) {
  const bodies: Request[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (_, init) => {
      const body = JSON.parse(String(init?.body));
      const sequence = bodies.push(body);
      const result = await route(body, init?.signal);
      const calls = Array.isArray(result);
      const delta = calls
        ? {
            role: 'assistant',
            tool_calls: result.map(([name, args], index) => ({
              index,
              id: `call_${sequence}_${index}`,
              type: 'function',
              function: { name, arguments: JSON.stringify(args) },
            })),
          }
        : { role: 'assistant', content: result };
      const chunk = (delta: object, finish_reason: string | null) =>
        `data: ${JSON.stringify({ id: 'fixture', model: body.model, choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
      return new Response(
        `${chunk(delta, null)}${chunk({}, calls ? 'tool_calls' : 'stop')}data: [DONE]\n\n`,
        { headers: { 'Content-Type': 'text/event-stream' } },
      );
    }),
  );
  return bodies;
}
const spawn = (name: string, options: object = {}): Call => [
  'subagent',
  { action: 'spawn', name, task: `任务-${name}`, ...options },
];
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
const turn = {
  ...input,
  text: '请使用子代理分析项目',
};
const project = { projectRoot: temp() };
function required<T>(value: T | undefined) {
  if (value === undefined) throw Error('缺少预期数据');
  return value;
}
const last = (body: Request) => required(body.messages.at(-1));
const tools = (body: Request) => body.tools?.map((t) => t.function.name).sort();

test('主对话先空闲，三个只读子代理并行完成，结果分别送达一次，重开可独立分页', async () => {
  const dir = temp();
  const release = deferred();
  const before = Date.now();
  const progress: ChatProgress[] = [];
  const bodies = simulate(async (b) => {
    const { role, content } = last(b);
    if (role === 'tool') return '先处理主任务';
    if (content === turn.text)
      return ['甲', '乙', '丙'].map((name) => spawn(name, { tools: ['read'] }));
    if (content.startsWith('任务-')) {
      await release.promise;
      return `检查完成-${content}`;
    }
    return '已收到报告';
  });
  const done = sendChat(
    dir,
    turn,
    new AbortController().signal,
    (f) => progress.push(f),
    false,
    project,
  );
  try {
    await vi.waitFor(() =>
      expect(
        bodies.filter((b) => last(b).content.startsWith('任务-')),
      ).toHaveLength(3),
    );
    await vi.waitFor(() =>
      expect(
        progress.some(
          (f) => f.agents?.filter((a) => a.state === 'working').length === 3,
        ),
      ).toBe(true),
    );
    expect(tools(required(bodies[0]))).toContain('subagent');
    for (const b of bodies.filter((b) => last(b).content.startsWith('任务-')))
      expect(tools(b)).toEqual(['read', 'subagent']);
  } finally {
    release.resolve();
  }
  const result = chatSnapshot.parse(await done);
  expect(result.state).toBe('idle');
  expect(result.agents).toHaveLength(3);
  expect(
    result.messages.filter((m) => m.role === 'assistant' && m.sender),
  ).toHaveLength(3);
  for (const row of required(result.agents)) {
    expect(row.state).toBe('idle');
    const page = await readOlder(dir, Number.MAX_SAFE_INTEGER, row.id);
    expect(page.messages.map((m) => m.text)).toEqual([
      `任务-${row.name}`,
      `检查完成-任务-${row.name}`,
    ]);
    const [spawn] = result.messages.flatMap((m) =>
      m.role === 'tool' && m.agent?.id === row.id ? [m] : [],
    );
    expect(spawn?.delegation?.task).toBe(`任务-${row.name}`);
    expect(spawn?.delegation?.startedAt).toBeGreaterThanOrEqual(before);
    expect(spawn?.agent?.deliveryId).toBeGreaterThan(0);
    expect(result.messages).toContainEqual(
      expect.objectContaining({
        sender: {
          id: row.id,
          name: row.name,
          outcome: 'answered',
          deliveryId: spawn?.agent?.deliveryId,
          reportedAt: expect.any(Number),
          answerId: Number(page.messages[1]?.id.split(':')[0]),
        },
      }),
    );
  }
  await expect(readOlder(dir, 100, 999)).rejects.toThrow();
  const calls = bodies.length;
  expect((await readChat(dir)).agents).toEqual(result.agents);
  expect(bodies).toHaveLength(calls);
});

test('运行时限制并发，停止一个子代理不影响另一个，按 ID 追加任务并保留历史', async () => {
  const dir = temp();
  let control: QueueHandler | undefined;
  let rows: ChatProgress['agents'];
  const bodies = simulate(async (b, signal) => {
    const { role, content } = last(b);
    if (content === turn.text)
      return ['甲', '乙', '丙', '丁', '戊'].map((name) => spawn(name));
    if (content.startsWith('任务-'))
      return new Promise<string>((_, reject) =>
        signal?.addEventListener('abort', () => reject(signal.reason), {
          once: true,
        }),
      );
    if (role === 'tool') return '已分派';
    return '已完成';
  });
  const done = sendChat(
    dir,
    turn,
    new AbortController().signal,
    (f) => {
      if (f.agents) rows = f.agents;
    },
    false,
    project,
    (q) => {
      control = q;
    },
  );
  await vi.waitFor(() =>
    expect(
      bodies.filter((b) => last(b).content.startsWith('任务-')),
    ).toHaveLength(4),
  );
  await vi.waitFor(() => expect(rows?.length).toBe(4));
  const a = required(rows?.[0]);
  const b = required(rows?.[1]);
  const dispatch = required(control);
  await dispatch({ mode: 'agent', action: 'stop', id: a.id });
  await vi.waitFor(() =>
    expect(rows?.find((x) => x.id === a.id)?.state).toBe('stopped'),
  );
  expect(rows?.find((x) => x.id === b.id)?.state).toBe('working');
  await dispatch({ mode: 'agent', action: 'archive', id: b.id });
  for (const row of required(rows).slice(2))
    await dispatch({ mode: 'agent', action: 'stop', id: row.id });
  const stopped = await done;
  expect(stopped.agents?.find((x) => x.id === b.id)?.archived).toBe(true);
  const reports = stopped.messages.flatMap((m) =>
    m.role === 'assistant' && m.sender ? [m.sender] : [],
  );
  expect(reports).toContainEqual({
    id: b.id,
    name: b.name,
    outcome: 'stopped',
    deliveryId: expect.any(Number),
    reportedAt: expect.any(Number),
  });
  const next = await sendChat(
    dir,
    {
      ...turn,
      target: b.id,
      text: '继续查资料',
    },
    new AbortController().signal,
    () => {},
    true,
    project,
  );
  expect(next.agents?.find((x) => x.id === b.id)?.archived).toBe(false);
  expect(next.messages.some((m) => m.text === '继续查资料')).toBe(false);
  expect(
    next.messages.flatMap((m) =>
      m.role === 'assistant' && m.sender ? [m.sender] : [],
    ),
  ).toEqual(reports);
  expect(
    (await readOlder(dir, Number.MAX_SAFE_INTEGER, b.id)).messages.at(-1)?.text,
  ).toBe('已完成');
});

test('只读重开和放弃不调用模型，明确恢复后不会再次创建子代理或重复回报', async () => {
  const dir = temp(),
    copy = temp(),
    discarded = temp();
  const gate = deferred();
  let started = false;
  const bodies = simulate(async (b) => {
    const { role, content } = last(b);
    if (content === turn.text) return [spawn('恢复')];
    if (content === '任务-恢复') {
      started = true;
      await gate.promise;
      return '恢复结果';
    }
    return role === 'tool' ? '等待' : '汇总';
  });
  const done = sendChat(
    dir,
    turn,
    new AbortController().signal,
    () => {},
    false,
    project,
  );
  try {
    await vi.waitFor(() => expect(started).toBe(true));
    const db = new DatabaseSync(join(dir, 'session.sqlite'), {
      readOnly: true,
    });
    try {
      for (const dest of [copy, discarded])
        await backup(db, join(dest, 'session.sqlite'));
    } finally {
      db.close();
    }
  } finally {
    gate.resolve();
  }
  await done;
  const count = bodies.length;
  const interrupted = await readChat(copy);
  expect(interrupted.state).toBe('recovery');
  expect(interrupted.agents?.[0]?.state).toBe('interrupted');
  await recoverChat(
    discarded,
    required(interrupted.recoveryId),
    'discard',
    new AbortController().signal,
  );
  expect((await readChat(discarded)).state).toBe('idle');
  expect(bodies).toHaveLength(count);
  const result = await recoverChat(
    copy,
    required(interrupted.recoveryId),
    'resume',
    new AbortController().signal,
    project,
    input.provider,
  );
  expect(result.agents).toHaveLength(1);
  expect(
    result.messages.filter((m) => m.role === 'assistant' && m.sender),
  ).toHaveLength(1);
  expect((await readChat(copy)).state).toBe('idle');
});

test.each(['wait', 'once'])('CodeMode %s 只交给脚本', async (mode) => {
  const bodies = simulate((b) => {
    const { role, content } = last(b);
    if (content === turn.text)
      return [
        [
          'codemode',
          {
            code: `const r=await tools.subagent({action:'spawn',name:'临时',task:'结构化请求',${mode}:true,schema:{type:'object',properties:{count:{type:'integer'}},required:['count']}});text(JSON.stringify(r))`,
          },
        ],
      ];
    if (content === '结构化请求') return [['reply', { count: 12 }]];
    return role === 'tool' ? '已汇总' : '不应有独立报告';
  });
  const result = await sendChat(
    temp(),
    turn,
    new AbortController().signal,
    () => {},
    false,
    project,
  );
  expect(result.agents).toMatchObject([
    { name: '临时', archived: mode === 'once' },
  ]);
  expect(last(required(bodies.at(-1))).content).toContain('"count":12');
  expect(
    result.messages.filter((m) => m.role === 'assistant' && m.sender),
  ).toHaveLength(0);
});

test('fork 继承上轮而不包含当前输入，可在授权工作区和同一服务商的另一个模型中工作', async () => {
  const dir = temp();
  const agentRoot = temp();
  const bodies = simulate((b) => {
    const { content } = last(b);
    if (content === turn.text)
      return [
        spawn('分支', {
          context: 'fork',
          model: 'alt',
          location: { folder: agentRoot },
        }),
      ];
    if (content === '任务-分支') return [['read', { path: 'AGENTS.md' }]];
    return '已完成';
  });
  const { writeFileSync } = await import('node:fs');
  writeFileSync(join(agentRoot, 'AGENTS.md'), '独立工作区');
  await sendChat(
    dir,
    { ...input, text: '首轮需求' },
    new AbortController().signal,
    () => {},
    false,
    project,
  );
  const result = await sendChat(
    dir,
    {
      ...turn,
      thinking: 'high',
    },
    new AbortController().signal,
    () => {},
    true,
    {
      ...project,
      agentModels: ['alt'],
      agentWorktrees: [{ id: crypto.randomUUID(), path: agentRoot }],
    },
  );
  const child = bodies.find((b) => last(b).content === '任务-分支');
  expect(child?.model).toBe('alt');
  expect(child).toHaveProperty('reasoning_effort', 'high');
  expect(
    bodies.some(
      (b) =>
        b.model === 'alt' &&
        last(b).role === 'tool' &&
        last(b).content.includes('独立工作区'),
    ),
  ).toBe(true);
  expect(JSON.stringify(child?.messages)).toContain('首轮需求');
  expect(JSON.stringify(child?.messages)).not.toContain(turn.text);
  expect(JSON.stringify(child?.messages)).toContain('独立工作区');
  expect(result.agents?.[0]?.forked).toBe(true);
});

test('子代理按自己的工作区和实际 read 授权获得目录，不沿用主代理的 Skill', async () => {
  const { writeFileSync, mkdirSync } = await import('node:fs');
  const projectRoot = temp(),
    agentRoot = temp();
  for (const [path, name] of [
    [projectRoot, '主技能'],
    [agentRoot, '独立技能'],
  ] as const) {
    const folder = join(path, '.lure', 'skills', name);
    mkdirSync(folder, { recursive: true });
    writeFileSync(
      join(folder, 'SKILL.md'),
      `---\ndescription: ${name}\n---\n不能自动注入`,
    );
  }
  const project = {
    projectRoot,
    agentWorktrees: [{ id: crypto.randomUUID(), path: agentRoot }],
    skillPolicy: { user: false, project: true, roam: false },
  };
  const bodies = simulate((b) =>
    last(b).content === turn.text
      ? [
          spawn('只读', {
            tools: ['read'],
            location: { folder: agentRoot },
            context: 'fork',
          }),
          spawn('通信', { tools: [], context: 'fork' }),
        ]
      : '完成',
  );
  const dir = temp();
  const signal = new AbortController().signal;
  await sendChat(dir, input, signal, vi.fn(), false, project);
  await sendChat(dir, turn, signal, vi.fn(), true, project);
  const prompt = (text: string) =>
    required(bodies.find((b) => last(b).content === text))
      .messages.filter((m) => m.role === 'system')
      .map((m) => m.content)
      .join('');
  expect(prompt(turn.text)).toContain('主技能');
  expect(prompt('任务-只读')).toContain('独立技能');
  expect(prompt('任务-只读')).not.toContain('主技能');
  expect(prompt('任务-通信')).not.toMatch(/主技能|独立技能/);
  expect(JSON.stringify(bodies)).not.toContain('不能自动注入');
});

test('子代理尝试递归创建、越权写入会被拒绝，主代理下轮仍可委派', async () => {
  const dir = temp();
  const bodies = simulate((b) => {
    const { content } = last(b);
    if (content === turn.text) return [spawn('只读', { tools: ['read'] })];
    if (content === '任务-只读')
      return [spawn('孙'), ['write', { path: 'bad', content: 'bad' }]];
    return '完成';
  });
  const result = await sendChat(
    dir,
    turn,
    new AbortController().signal,
    () => {},
    false,
    project,
  );
  expect(result.agents).toHaveLength(1);
  const { messages } = await readOlder(
    dir,
    Number.MAX_SAFE_INTEGER,
    required(result.agents?.[0]).id,
  );
  expect(
    messages.filter((m) => m.role === 'tool' && m.status === 'failed'),
  ).toHaveLength(2);
  await sendChat(
    dir,
    input,
    new AbortController().signal,
    () => {},
    true,
    project,
  );
  expect(tools(required(bodies.at(-1)))).toContain('subagent');
});

test('仅子代理工作时主对话能接受新输入，单停主对话不影响子任务，停止全部不产生新回报', async () => {
  const dir = temp();
  let control: QueueHandler | undefined;
  let waiting = false;
  const controller = new AbortController();
  const started: string[] = [],
    cancelled: string[] = [];
  const bodies = simulate(async (b, signal) => {
    const { role, content } = last(b);
    if (content === turn.text) return [spawn('后台')];
    if (role === 'tool') return '主对话已完成';
    started.push(content);
    return new Promise<string>((_, reject) =>
      signal?.addEventListener(
        'abort',
        () => {
          cancelled.push(content);
          reject(signal.reason);
        },
        { once: true },
      ),
    );
  });
  const done = sendChat(
    dir,
    turn,
    controller.signal,
    (frame) => {
      if (frame.mainIdle !== undefined) waiting = frame.mainIdle;
    },
    false,
    project,
    (queue) => {
      control = queue;
    },
  );
  try {
    await vi.waitFor(() =>
      expect(waiting && started.includes('任务-后台')).toBe(true),
    );
    const dispatch = required(control);
    await dispatch({ mode: 'steer', text: '新输入' });
    await vi.waitFor(() => expect(started).toContain('新输入'));
    await dispatch({ mode: 'agent', action: 'stopMain' });
    expect(cancelled).toEqual(['新输入']);
  } finally {
    controller.abort();
    await done;
  }
  expect(cancelled).toEqual(['新输入', '任务-后台']);
  expect((await done).state).toBe('aborted');
  expect(bodies).toHaveLength(4);
  const history = await readChat(dir);
  expect(history.recoveryId).toBeUndefined();
  expect(history.messages.filter((m) => m.text === '新输入')).toHaveLength(1);
});

test('新子对话继承主思考强度，CodeMode 嵌套工具不能绕过成员白名单', async () => {
  const { existsSync } = await import('node:fs');
  const folder = temp();
  const bodies = simulate((b) => {
    const { content } = last(b);
    if (content === turn.text)
      return [spawn('审核', { tools: ['codemode', 'read'] })];
    if (content === '任务-审核')
      return [
        [
          'codemode',
          { code: `await tools.write({path:'bad',content:'bad'});` },
        ],
      ];
    return '已完成';
  });
  const result = await sendChat(
    temp(),
    { ...turn, thinking: 'high' },
    new AbortController().signal,
    () => {},
    false,
    { projectRoot: folder },
  );
  expect(result.agents).toHaveLength(1);
  expect(existsSync(join(folder, 'bad'))).toBe(false);
  const request = required(bodies.find((b) => last(b).content === '任务-审核'));
  expect(tools(request)).toEqual(['codemode', 'read', 'subagent']);
  expect(request).toHaveProperty('reasoning_effort', 'high');
});

test('list、answer、configure 读取已完成子代理，重新分派时使用更新后的工具', async () => {
  const dir = temp();
  let step = 0;
  const requests = simulate((b) => {
    const { content, role } = last(b);
    if (content === turn.text) return [spawn('助理')];
    if (content === '任务-助理') return '第一次回答';
    if (content === '查询并调整')
      return [
        ['subagent', { action: 'list' }],
        ['subagent', { action: 'answer', name: '助理' }],
      ];
    if (role === 'tool' && b.messages.some((m) => m.content === '查询并调整')) {
      if (++step === 1)
        return [
          ['subagent', { action: 'configure', name: '助理', tools: ['write'] }],
        ];
      if (step === 2)
        return [
          ['subagent', { action: 'send', to: '助理', message: '重新分派' }],
        ];
    }
    return '结束';
  });
  const signal = new AbortController().signal;
  await sendChat(dir, turn, signal, () => {}, false, project);
  const result = await sendChat(
    dir,
    {
      ...turn,
      text: '查询并调整',
    },
    signal,
    () => {},
    true,
    project,
  );
  expect(result.agents).toMatchObject([
    { name: '助理', tools: ['write', 'subagent'] },
  ]);
  const calls = result.messages.filter((m) => m.role === 'tool');
  expect(calls.map((m) => m.agentAction)).toEqual([
    'spawn',
    'list',
    'answer',
    'configure',
    'send',
  ]);
  const assignments = calls.filter((m) => m.delegation);
  expect(assignments).toMatchObject([
    { agentAction: 'spawn', delegation: { task: '任务-助理' } },
    {
      agentAction: 'send',
      delegation: { task: '重新分派', startedAt: expect.any(Number) },
    },
  ]);
  const ids = assignments.map((m) => m.agent?.deliveryId);
  expect(ids[1]).toBeGreaterThan(0);
  expect(ids[1]).not.toBe(ids[0]);
  expect(
    result.messages.flatMap((m) =>
      m.role === 'assistant' && m.sender?.outcome === 'answered'
        ? [m.sender.deliveryId]
        : [],
    ),
  ).toEqual(ids);
  const next = required(requests.find((b) => last(b).content === '重新分派'));
  expect(tools(next)).toEqual(['subagent', 'write']);
  const toolReplies = requests.flatMap((b) =>
    b.messages.filter((m) => m.role === 'tool').map((m) => m.content),
  );
  expect(toolReplies.some((t) => t.includes('第一次回答'))).toBe(true);
  expect(
    toolReplies.some((t) => t.includes('"agents"') && t.includes('助理')),
  ).toBe(true);
  await sendChat(
    dir,
    { ...turn, text: '直接追问', target: required(result.agents?.[0]).id },
    signal,
    () => {},
    true,
    project,
  );
  expect(
    tools(required(requests.find((b) => last(b).content === '直接追问'))),
  ).toEqual(['subagent', 'write']);
});

test('归档后可复用名称，历史报告仍按原 ID 打开；有同名成员时禁止误恢复', async () => {
  const dir = temp();
  const signal = new AbortController().signal;
  const bodies = simulate((b) => {
    const { content } = last(b);
    if (content === turn.text || content === '再次委派')
      return [spawn('同名', { task: `检查-${content}` })];
    return '结束';
  });
  const first = await sendChat(dir, turn, signal, () => {}, false, project);
  const old = required(first.agents?.[0]);
  await manageAgent(dir, { action: 'archive', id: old.id });
  const second = await sendChat(
    dir,
    { ...turn, text: '再次委派' },
    signal,
    () => {},
    true,
    project,
  );
  const fresh = required(second.agents?.find((m) => !m.archived));
  expect(old.id).not.toBe(fresh.id);
  expect(
    second.messages.flatMap((m) =>
      m.role === 'assistant' && m.sender ? [m.sender.id] : [],
    ),
  ).toEqual([old.id, fresh.id]);
  const count = bodies.length;
  await expect(
    manageAgent(dir, { action: 'restore', id: old.id }),
  ).rejects.toThrow('名称已使用');
  expect(
    (await readOlder(dir, Number.MAX_SAFE_INTEGER, old.id)).messages[0]?.text,
  ).toBe(`检查-${turn.text}`);
  expect(
    (await readOlder(dir, Number.MAX_SAFE_INTEGER, fresh.id)).messages[0]?.text,
  ).toBe('检查-再次委派');
  expect(bodies).toHaveLength(count);
});

test('子代理可向主对话提问；主代理工具停止子任务后不再收到停止回报', async () => {
  const dir = temp();
  const bodies = simulate((b, signal) => {
    const { content } = last(b);
    if (content === turn.text) return [spawn('提问')];
    if (content === '任务-提问')
      return [
        ['subagent', { action: 'send', to: 'main', message: '需确认范围' }],
      ];
    if (content.endsWith('需确认范围'))
      return [['subagent', { action: 'stop', name: '提问', archive: true }]];
    if (b.messages.some((m) => m.content === '任务-提问'))
      return new Promise<string>((_, reject) => {
        if (signal?.aborted) reject(signal.reason);
        else
          signal?.addEventListener('abort', () => reject(signal.reason), {
            once: true,
          });
      });
    return '收到';
  });
  const result = await sendChat(
    dir,
    turn,
    new AbortController().signal,
    () => {},
    false,
    project,
  );
  expect(result.agents).toMatchObject([{ archived: true, name: '提问' }]);
  const stop = result.messages.find(
    (m) => m.role === 'tool' && m.agentAction === 'stop',
  );
  expect(stop).toMatchObject({ status: 'success', agent: { name: '提问' } });
  expect(stop).not.toHaveProperty('agent.outcome');
  expect(
    result.messages.filter((m) => m.role === 'assistant' && m.sender),
  ).toMatchObject([{ text: '需确认范围' }]);
  expect(
    bodies.filter((b) => last(b).content.includes('· stopped')),
  ).toHaveLength(0);
});

test('后台成员的工具进度按对话发布，不混入主对话或泄露命令输出', async () => {
  const frames: ChatProgress[] = [];
  simulate((b) => {
    const { content } = last(b);
    if (content === turn.text) return [spawn('执行员', { tools: ['bash'] })];
    if (content === '任务-执行员')
      return [['bash', { command: 'printf tool_output_only; sleep 0.3' }]];
    return '结束';
  });
  const result = await sendChat(
    temp(),
    turn,
    new AbortController().signal,
    (f) => frames.push(f),
    false,
    project,
  );
  expect(
    frames.some((f) =>
      f.agents?.some((a) => a.activeTools?.some((t) => t.name === 'bash')),
    ),
  ).toBe(true);
  expect(JSON.stringify(frames)).not.toContain('tool_output_only');
  expect(result.agents?.[0]?.activeTools).toBeUndefined();
  expect(
    result.messages.some((m) => m.role === 'tool' && m.name === 'bash'),
  ).toBe(false);
});

test('停止与投递竞争时，尚未唤醒的 Carrier 不能再次启动子对话', async () => {
  const dir = temp();
  simulate((b) => (last(b).content === turn.text ? [spawn('待命')] : '完成'));
  const result = await sendChat(
    dir,
    turn,
    new AbortController().signal,
    () => {},
    false,
    project,
  );
  const id = required(result.agents?.[0]).id;
  const harness = await openHarness(
    dir,
    { models: createModels() },
    false,
    true,
  );
  try {
    // 在尚未 resume 的 Harness 提交投递，即可确定性地截住先创建后投递的间隙。
    const carrier = await harness.commit(async (tx) => {
      const row = member(await tx.doc(Agents, root), id);
      return deliver(tx, {
        from: root,
        to: row.id,
        mode: 'person',
        text: '不得执行',
      });
    }, ctx);
    await controlAgent(harness, { mode: 'agent', id, action: 'stop' }, ctx);
    await harness.waitForTask(carrier, ctx);
  } finally {
    await harness.close(ctx);
  }
  const page = await readOlder(dir, Number.MAX_SAFE_INTEGER, id);
  expect(page.messages.map((m) => m.text)).not.toContain('不得执行');
});

test('普通请求默认提供委派工具，省略或 null 继承全部，空列表仅通信', async () => {
  const bodies = simulate((b) => {
    if (last(b).content === '分别检查文档和代码')
      return [
        spawn('默认'),
        spawn('继承', { tools: null }),
        spawn('通信', { tools: [] }),
      ];
    return '检查完成';
  });
  const result = await sendChat(
    temp(),
    { ...input, text: '分别检查文档和代码' },
    new AbortController().signal,
    () => {},
    false,
    project,
  );
  const main = required(bodies[0]);
  expect(tools(main)).toContain('subagent');
  expect(result.agents).toHaveLength(3);
  for (const label of ['默认', '继承', '通信']) {
    const child = required(
      bodies.find((b) => last(b).content === `任务-${label}`),
    );
    expect(child.model).toBe(main.model);
    if (label === '通信')
      expect(
        child.messages
          .filter((m) => m.role === 'system')
          .map((m) => m.content)
          .join(''),
      ).not.toMatch(/bash 使用|脚本默认|<codemode>/);
    expect(tools(child)).toEqual(label === '通信' ? ['subagent'] : tools(main));
  }
});

test('configure 可用 null 恢复继承；模型和目录必须在当前项目的可用范围内', async () => {
  const dir = temp();
  const signal = new AbortController().signal;
  const requests = simulate((b) => {
    const { content, role } = last(b);
    if (content === turn.text)
      return [
        spawn('助手', { tools: [] }),
        spawn('未启用', { model: 'disabled' }),
        spawn('其他目录', { location: { folder: '/unknown' } }),
      ];
    if (content === '恢复继承')
      return [
        [
          'subagent',
          {
            action: 'configure',
            name: '助手',
            tools: null,
            model: null,
            location: null,
          },
        ],
      ];
    if (role === 'tool' && b.messages.at(-3)?.content === '恢复继承')
      return [
        ['subagent', { action: 'send', to: '助手', message: '继续工作' }],
      ];
    return '完成';
  });
  const result = await sendChat(dir, turn, signal, () => {}, false, project);
  expect(result.agents).toMatchObject([{ name: '助手', tools: ['subagent'] }]);
  const failed = result.messages.filter(
    (m) => m.role === 'tool' && m.status === 'failed',
  );
  expect(failed).toHaveLength(2);
  for (const call of failed) expect(call).not.toHaveProperty('delegation');
  await sendChat(
    dir,
    { ...turn, text: '恢复继承', modelId: 'model-b' },
    signal,
    () => {},
    true,
    project,
  );
  const child = required(requests.find((b) => last(b).content === '继续工作'));
  expect(tools(child)).toEqual(tools(required(requests[0])));
  expect(child.model).toBe('model-b');
});
