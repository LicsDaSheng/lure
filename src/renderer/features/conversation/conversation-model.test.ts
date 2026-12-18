import { expect, test, vi } from 'vitest';
import type { ActiveRun, ChatSnapshot, ToolRecord } from '../../../shared/chat';
import { ConversationModel } from './conversation-model';

const bash: ToolRecord = {
  id: 'a',
  role: 'tool',
  name: 'bash',
  path: 'ls',
  text: '执行',
  status: 'running',
  preview: '1',
};
const other = { ...bash, id: 'b' };
const run: ActiveRun = {
  id: 'r',
  text: '问题',
  sequence: 1,
  partial: '开始',
  stopping: false,
  records: [bash, other],
};

test('同一会话的多个视图只收到所订阅的切片，输出不唤醒摘要、其他卡片或时间线', () => {
  const history: ChatSnapshot['messages'] = [
    { id: 'h', role: 'user', text: '旧问题' },
  ];
  const model = new ConversationModel();
  model.update(history, run);
  const layout = vi.fn();
  model.layout.subscribe(layout);
  const [user, a, b, text] = model.layout.read().turns[1] ?? [];
  if (!user || !a || !b || !text || !a.summary) throw Error('缺少工具行');
  const first = vi.fn(),
    anotherView = vi.fn(),
    second = vi.fn(),
    status = vi.fn(),
    answer = vi.fn();
  a.content.subscribe(first);
  const release = a.content.subscribe(anotherView);
  a.summary.subscribe(status);
  b.content.subscribe(second);
  text.content.subscribe(answer);
  model.update(history, { ...run, partial: '开始分析' });
  expect(answer).toHaveBeenCalledOnce();
  expect(first).not.toHaveBeenCalled();
  const changed = {
    ...run,
    partial: '开始分析',
    records: [{ ...bash, preview: '12' }, other],
  };
  model.update(history, changed);
  expect(first).toHaveBeenCalledOnce();
  expect(anotherView).toHaveBeenCalledOnce();
  expect(status).not.toHaveBeenCalled();
  release();
  model.update(history, {
    ...changed,
    records: [{ ...bash, status: 'success' }, other],
  });
  expect(anotherView).toHaveBeenCalledOnce();
  expect(first).toHaveBeenCalledTimes(2);
  expect(status).toHaveBeenCalledOnce();
  expect(second).not.toHaveBeenCalled();
  expect(answer).toHaveBeenCalledOnce();
  expect(layout).not.toHaveBeenCalled();
});

test('中断恢复实时覆盖历史工具行，切换或结束时不重复追加', () => {
  const model = new ConversationModel();
  const before: ToolRecord = {
    ...bash,
    name: 'codemode',
    status: 'unconfirmed',
  };
  const history = [before];
  model.update(history);
  model.update(history, {
    ...run,
    action: 'resume',
    partial: '',
    records: [{ ...before, status: 'running' }],
  });
  expect(model.layout.read().turns.flat()).toHaveLength(1);
  expect(model.row(before.id)?.content.read()).toMatchObject({
    status: 'running',
  });
  model.update(history);
  expect(model.row(before.id)?.content.read()).toEqual(before);
});

test('思考、排队和正文与历史行隔离；一帧内的变更先写入后通知', () => {
  const model = new ConversationModel();
  const history: ChatSnapshot['messages'] = [
    { id: 'h', role: 'assistant', text: '旧回复' },
  ];
  const thinking = {
    ...run,
    partial: '',
    thought: {
      id: 't',
      role: 'thought' as const,
      text: '准备',
      streaming: true,
    },
  };
  model.update(history, thinking);
  const layout = model.layout.read();
  const thought = layout.turns.at(-1)?.at(-1);
  if (!thought) throw Error('缺少思考行');
  const notify = vi.fn(() =>
    expect(thought.content.read().text).toBe('准备检查'),
  );
  model.queue.subscribe(notify);
  model.update(history, {
    ...thinking,
    thought: { ...thinking.thought, text: '准备检查' },
    queued: [{ id: '1', text: '追问', mode: 'followUp' }],
  });
  expect(notify).toHaveBeenCalledOnce();
  expect(model.layout.read()).toBe(layout);
  model.update(history, run);
  expect(model.layout.read().turns[0]).toBe(layout.turns[0]);
  model.update(history);
  expect(model.layout.read().turns).toHaveLength(1);
  expect(model.run).toBeUndefined();
});
