import type { JsonValue } from '@earendil-works/chord/json';
import type { AssistantMessage } from '@earendil-works/pi-ai';
import {
  type ConversationId,
  type EntryId,
  type EntryRecord,
  ROOT_CONVERSATION_ID as root,
  ToolResultEntry,
} from '@earendil-works/pi-durable';
import { expect, test } from 'vitest';
import { toolRecord } from '../shared/chat';
import { projectEntries, thoughtOf } from './transcript';

test('仅合并可见的思考文本，不传递签名、脱敏块或空白占位', () => {
  const hidden = [
    { type: 'thinking' as const, thinking: '不可见', redacted: true },
    { type: 'thinking' as const, thinking: '  ', thinkingSignature: 'opaque' },
  ];
  expect(thoughtOf({ timestamp: 123, content: hidden })).toBeUndefined();
  expect(
    thoughtOf({
      timestamp: 123,
      content: [
        {
          type: 'thinking',
          thinking: '第一段',
          thinkingSignature: 'signature',
        },
        ...hidden,
        { type: 'thinking', thinking: '第二段' },
        { type: 'text', text: '回答' },
      ],
    }),
  ).toEqual({ id: 'thought:123', role: 'thought', text: '第一段\n\n第二段' });
});

function tool(
  args: Record<string, JsonValue>,
  {
    name = 'subagent',
    conversationId = root,
    receipt,
    isError = false,
  }: {
    name?: string;
    conversationId?: ConversationId;
    receipt?: { id: number; name: string; deliveryId?: number };
    isError?: boolean;
  } = {},
) {
  const content: AssistantMessage['content'] = [
    { type: 'toolCall', id: 'call', name, arguments: args },
  ];
  const entries: EntryRecord[] = [
    {
      id: 1 as EntryId,
      conversationId,
      kind: 'assistant',
      model: [
        { role: 'assistant', model: 'test', content } as AssistantMessage,
      ],
    },
  ];
  if (receipt)
    entries.push({
      id: 2 as EntryId,
      conversationId,
      kind: ToolResultEntry.kind,
      model: [
        {
          role: 'toolResult',
          toolCallId: 'call',
          toolName: name,
          content: [],
          details: receipt,
          isError,
          timestamp: 345,
          durationMs: 8,
        },
      ],
    });
  return toolRecord.parse(projectEntries(entries).messages[0]);
}

const prefix = `🧭${'查'.repeat(237)}`;
test('仅 subagent 投影有效操作；spawn 预览不透传其他参数或拆分代理对', () => {
  const args = {
    action: 'spawn',
    name: '助理',
    task: ` ${prefix}🔎超长尾部`,
    message: '不得透传',
    tools: ['bash'],
  };
  const receipt = { id: 2, name: '助理', deliveryId: 10 };
  const assigned = tool(args, { receipt });
  expect(assigned.agentAction).toBe('spawn');
  expect(assigned.delegation).toEqual({ task: prefix, startedAt: 345 });
  expect(JSON.stringify(assigned)).not.toMatch(/不得透传|bash|超长尾部/);
  expect(tool(args)).not.toHaveProperty('delegation');
  expect(tool({ ...args, task: '  \udc00  ' }, { receipt })).not.toHaveProperty(
    'delegation',
  );
  expect(tool({ ...args, task: 123 }, { receipt })).not.toHaveProperty(
    'delegation',
  );
  for (const other of [
    tool({ ...args, action: 'other' }),
    tool(args, { name: 'custom' }),
  ]) {
    expect(other).not.toHaveProperty('agentAction');
    expect(other).not.toHaveProperty('delegation');
  }
});

test('主对话 send 仅凭匹配的成功回执展示消息预览', () => {
  const receipt = { id: 2, name: '助理', deliveryId: 12 };
  const args = {
    action: 'send',
    to: '助理',
    message: ` ${prefix}🔎超长尾部`,
    task: '不能取 task',
  };
  const sent = tool(args, { receipt });
  expect(sent.agent).toEqual(receipt);
  expect(sent.delegation).toEqual({ task: prefix, startedAt: 345 });
  expect(JSON.stringify(sent)).not.toMatch(/不能取 task|超长尾部/);
  for (const record of [
    tool(args),
    tool(args, { receipt, isError: true }),
    tool(args, { receipt, conversationId: 3 as ConversationId }),
    tool({ ...args, to: 'main' }, { receipt: { id: 1, name: 'main' } }),
    tool({ ...args, to: '其他' }, { receipt }),
    tool({ ...args, to: null }, { receipt }),
    tool({ ...args, message: 123 }, { receipt }),
    tool({ ...args, message: '  ' }, { receipt }),
  ]) {
    expect(record.agentAction).toBe('send');
    expect(record).not.toHaveProperty('delegation');
    expect(JSON.stringify(record)).not.toContain(prefix);
  }
});

test('回报时间取自用户消息；普通通信不附带回报信息', () => {
  const agent = { id: 2, name: '检查' };
  function project(outcome?: string) {
    const { messages } = projectEntries([
      {
        id: 5 as EntryId,
        conversationId: root,
        kind: outcome ? 'lure.agentReport' : 'lure.agentMessage',
        data: outcome
          ? {
              ...agent,
              deliveryId: 12,
              outcome,
              ...(outcome === 'answered' && { answerId: 4 }),
            }
          : agent,
        model: [{ role: 'user', content: '消息', timestamp: 345 }],
      },
    ]);
    const message = messages[0];
    return message?.role === 'assistant' ? message.sender : undefined;
  }
  const report = { ...agent, deliveryId: 12, reportedAt: 345 };
  expect(project('answered')).toEqual({
    ...report,
    outcome: 'answered',
    answerId: 4,
  });
  for (const outcome of ['failed', 'stopped'])
    expect(project(outcome)).toEqual({ ...report, outcome });
  expect(project()).toEqual(agent);
});
