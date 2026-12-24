import type { ContextRef } from '../../../../plugins/tools/contract';
import type { ChatSnapshot, ModelCall, ToolRecord } from '../../../shared/chat';
import type { SkillRef } from '../../../shared/skills';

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
  retries?: number;
  imageCount?: number;
  skills?: SkillRef[];
  contextRef?: ContextRef;
  tool?: ToolRecord;
  result?: string;
};

// 只标记工具明确报告的成功读取；命令文本和用户指定都不是读取凭据。
function isSkillRead(name: string, status: string, path?: string) {
  return (
    name === 'read' &&
    status === 'success' &&
    /(?:^|[\\/])SKILL\.md$/.test(path ?? '')
  );
}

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
  const { skillCount, skillChars } = prompt;
  if (skillCount !== undefined || skillChars !== undefined) {
    const summary = [
      '可自动发现的 Skills',
      skillCount !== undefined && `${skillCount} 个`,
      skillChars !== undefined && `${skillChars} 字符`,
    ];
    entries.push({
      id: `skills:${id}`,
      kind: 'context',
      text: `${summary.filter(Boolean).join(' · ')}${skillChars === 0 ? '（已移除）' : '（不展示指令正文）'}`,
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
      const fallback = message.imageCount ? '图片消息' : '引用资料';
      entries.push({
        id,
        kind: 'user',
        turn,
        text: parts[0] || (message.skills?.length ? '' : fallback),
        imageCount: message.imageCount,
        skills: message.skills,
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
      ? {
          call,
          durationMs: marker?.durationMs,
          modelId: marker?.modelId,
          retries: marker?.retries,
        }
      : {};
    if (message.role === 'tool') {
      if (starts && marker)
        entries.push({
          id: `model:${id}`,
          kind: 'assistant',
          text: `${marker.modelId} · 发起工具调用`,
          ...meta,
        });
      const skillRead =
        isSkillRead(message.name, message.status, message.path) ||
        message.codemode?.calls.some((call) =>
          isSkillRead(call.name, call.status, call.target),
        );
      entries.push({
        id,
        kind: 'tool',
        text: `${skillRead ? '已读取 SKILL.md · ' : ''}${toolInput(message)}`,
        // 列表只保留读取事实和 CodeMode 摘要；原文件仍可在工具详情查看。
        result: skillRead
          ? message.codemode && message.text
          : toolResult(message),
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
