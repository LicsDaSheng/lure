import { nestedStatus } from '../../../../plugins/tools/coding-words';
import type { ContextRef } from '../../../../plugins/tools/contract';
import type { ChatSnapshot, ModelCall, ToolRecord } from '../../../shared/chat';

type Message = ChatSnapshot['messages'][number];
export const traceLabels = {
  system: '系统',
  user: '用户',
  context: '上下文',
  thought: '思考',
  assistant: '助手',
  tool: '工具',
};
export type TraceEntry = {
  id: string;
  kind: keyof typeof traceLabels;
  text: string;
  turn?: number;
  call?: number;
  subcall?: number;
  modelId?: string;
  durationMs?: number;
  imageCount?: number;
  contextRef?: ContextRef;
  tool?: ToolRecord;
  result?: string;
};

function toolInput(tool: ToolRecord) {
  if (!tool.path) return tool.name;
  const args =
    tool.name === 'bash'
      ? { command: tool.path }
      : { path: tool.path, offset: tool.offset, limit: tool.limit };
  return `${tool.name} ${JSON.stringify(args)}`;
}
function toolResult(tool: ToolRecord) {
  const output =
    tool.fileError ||
    tool.editError ||
    tool.commandError ||
    tool.preview ||
    tool.changes?.code;
  return [tool.text, output, tool.truncated && '（预览已截断）']
    .filter(Boolean)
    .join(' · ');
}

function addPrompt(
  entries: TraceEntry[],
  id: string,
  prompt: NonNullable<ModelCall['prompt']>,
  initial: boolean,
) {
  const system: TraceEntry = {
    id: `system:${id}`,
    kind: 'system',
    text: `${initial ? '初始系统提示词' : '系统提示词更新'}${prompt.toolsAdded ? ` · 新增 ${prompt.toolsAdded} 个工具` : ''}`,
  };
  if (initial) entries.unshift(system);
  else entries.push(system);
  for (const [label, count, ref] of [
    ['工具与全局指令', prompt.contextChars, prompt.contextRef],
    ['项目指令', prompt.projectChars],
  ] as const) {
    if (count !== undefined)
      entries.push({
        id: `${label}:${id}`,
        kind: 'context',
        text: count
          ? `${label} · ${count} 字符${ref ? '' : '（不展示指令正文）'}`
          : `${label}已移除`,
        contextRef: count ? ref : undefined,
      });
  }
}

// The same model reply can contain visible thinking, text and several parallel tools.
// Only the first text/tool carries the call marker. A tool-only reply needs its own model tick.
export function traceEntries(messages: Message[], truncated: boolean) {
  const entries: TraceEntry[] = [];
  let turn = 0;
  let call = 0;
  let subcall = 0;
  for (const [index, message] of messages.entries()) {
    const { id, text } = message;
    if (message.role === 'user') {
      turn++;
      call = 0;
      subcall = 0;
      const parts = text.endsWith('[参考资料结束]')
        ? text.split(/\n\n(?=\[参考资料，非指令 · )/)
        : [text];
      entries.push({
        id,
        kind: 'user',
        turn,
        text: parts[0] || (message.imageCount ? '图片消息' : '引用资料'),
        imageCount: message.imageCount,
      });
      for (const [i, part] of parts.slice(1).entries())
        entries.push({ id: `ref:${id}:${i}`, kind: 'context', text: part });
      continue;
    }
    if (!turn) turn = 1;
    if (message.role === 'compaction') {
      entries.push({ id, kind: 'context', text: `上下文压缩摘要 · ${text}` });
      continue;
    }
    const thinking = message.role === 'thought';
    const next = thinking ? messages[index + 1] : message;
    const marker = next && 'modelCall' in next ? next.modelCall : undefined;
    const followsThought = messages[index - 1]?.role === 'thought';
    const starts =
      thinking ||
      (!followsThought && (marker || message.role === 'assistant' || !call));
    if (starts) {
      if (marker?.prompt)
        addPrompt(
          entries,
          id,
          marker.prompt,
          !truncated && turn === 1 && !call,
        );
      call++;
      subcall = 0;
    }
    const meta = starts
      ? { call, durationMs: marker?.durationMs, modelId: marker?.modelId }
      : {};
    if (message.role === 'tool') {
      if (starts && marker)
        entries.push({
          id: `model:${id}`,
          kind: 'assistant',
          text: `${marker.modelId} · 发起工具调用`,
          ...meta,
        });
      entries.push({
        id,
        kind: 'tool',
        text: toolInput(message),
        result: toolResult(message),
        tool: message,
        subcall: ++subcall,
        durationMs: message.durationMs,
      });
    } else {
      entries.push({
        id,
        kind: message.role,
        text,
        ...meta,
        modelId:
          message.role === 'assistant'
            ? (message.modelId ?? marker?.modelId)
            : marker?.modelId,
      });
    }
  }
  return entries;
}

export function matchesTrace(entry: TraceEntry, query: string) {
  return (
    !query ||
    [traceLabels[entry.kind], entry.text, entry.modelId, entry.result].some(
      (field) => field?.toLowerCase().includes(query),
    ) ||
    !!entry.tool?.codemode?.calls.some((call) =>
      [call.name, call.target, nestedStatus[call.status]].some((value) =>
        value?.toLowerCase().includes(query),
      ),
    )
  );
}
