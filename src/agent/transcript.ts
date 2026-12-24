import type { AssistantMessage } from '@earendil-works/pi-ai';
import { isContextOverflow } from '@earendil-works/pi-ai/utils/overflow';
import {
  CompactionEntry,
  type EntryRecord,
  type LiveState,
  ROOT_CONVERSATION_ID as root,
  type ToolDiagnostic,
  ToolResultEntry,
} from '@earendil-works/pi-durable';
import {
  agentAction,
  agentRef,
  maxTaskPreview,
  sender,
} from '../../plugins/subagents/contract';
import {
  appliedChanges,
  proposedChanges,
  toolOutput,
} from '../../plugins/tools/worker';
import type { ChatSnapshot, ModelCall, ToolRecord } from '../shared/chat';
import {
  finishScript,
  liveScript,
  scriptRecord,
  scriptText,
} from './codemode-record';
import { userSummary } from './images';
import { inputChoice, visibleInput } from './skills/input';
import { skillStats } from './skills/prompt';

function outputTruncated(diagnostics: readonly ToolDiagnostic[]) {
  return diagnostics.some(
    (d) => d.code === 'full_output' || d.code === 'truncated',
  );
}

function positive(value: unknown) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
    ? value
    : undefined;
}

function taskPreview(value: unknown) {
  if (typeof value !== 'string') return;
  // Unicode 模式下只移除孤立代理项（含截断的半对）。
  return value
    .trimStart()
    .slice(0, maxTaskPreview)
    .replace(/[\uD800-\uDFFF]/gu, '')
    .trim();
}

function agentSender(entry: EntryRecord, timestamp: number) {
  if (entry.kind === 'lure.agentMessage')
    return agentRef.safeParse(entry.data).data;
  if (entry.kind !== 'lure.agentReport') return;
  const author = sender.safeParse(entry.data).data;
  if (author?.outcome) author.reportedAt = positive(timestamp);
  return author;
}

export function outputTail(text: string) {
  return text.slice(-4096).replace(/^[\uDC00-\uDFFF]/, '');
}

function commandResult(
  record: ToolRecord,
  output: string,
  diagnostics: readonly ToolDiagnostic[],
  legacy?: string,
) {
  record.preview = outputTail(output);
  const spill = diagnostics.find((d) => d.code === 'full_output');
  if (spill)
    record.fullOutputPath = spill.message
      .replace(/^Full output:\s*/, '')
      .slice(0, 4096);
  if (output.length > 4096 || record.outputLimited) record.truncated = true;

  if (record.status === 'success') {
    record.text = legacy ?? '退出码 0';
    record.description = output
      .split(/\r?\n/)
      .findLast((line) => line.trim())
      ?.trim()
      .slice(0, 512);
    return;
  }

  const exit = diagnostics.find((d) => d.code === 'exit_code')?.message;
  const code =
    exit?.match(/Command exited with code (-?\d+)/)?.[1] ??
    legacy?.match(/^(?:退出码|Command exited with code|exit) (-?\d+)/)?.[1];
  const errors = diagnostics
    .filter((d) => d.severity === 'error' && d.code !== 'exit_code')
    .map((d) => d.message)
    .join('\n');
  record.text =
    code !== undefined
      ? `exit ${code}`
      : errors.includes('Command timed out') || legacy === '命令执行超时'
        ? 'timed out'
        : errors.includes('Command aborted')
          ? 'aborted'
          : 'Failed';
  if (errors) record.commandError = errors.slice(0, 4096);
  const reason = errors.trim() || output.trim() || exit || legacy;
  record.description = reason?.split(/\r?\n/, 1)[0]?.trim().slice(0, 512);
}

// 同一条回复的可见思考合成一行。流式和提交后使用同一个键，不透传签名和脱敏块。
export function thoughtOf(
  message: Pick<AssistantMessage, 'timestamp' | 'content'>,
) {
  const text = message.content
    .flatMap((part) =>
      part.type === 'thinking' && !part.redacted && part.thinking.trim()
        ? [part.thinking.trim()]
        : [],
    )
    .join('\n\n');
  if (text)
    return {
      id: `thought:${message.timestamp}`,
      role: 'thought' as const,
      text,
    };
}

export function projectionKey(
  entries: readonly EntryRecord[],
  live: LiveState,
) {
  return JSON.stringify([
    entries.map((entry) => entry.id),
    live.nestedTools?.map((tool) => [
      tool.parentTaskId,
      tool.taskId,
      tool.status,
      tool.summary?.isError,
      tool.summary?.durationMs,
    ]),
    live.tools?.map((tool) => [
      tool.callId,
      tool.status,
      tool.name === 'bash' && tool.output ? outputTail(tool.output) : undefined,
      tool.droppedBytes,
      tool.droppedLines,
    ]),
  ]);
}

export function projectEntries(
  entries: readonly EntryRecord[],
  live?: LiveState,
) {
  const messages: ChatSnapshot['messages'] = [];
  const calls = new Map<string, ToolRecord>();
  // 新建和复用成员都由主对话成功投递的回执确认，工具参数只取有界预览。
  const assignments = new Map<ToolRecord, { to: string; task: string }>();
  // 成功的历史调用只处理实际差异，不再生成一份参数预览。
  const proposals = new Map<ToolRecord, () => ToolRecord['changes']>();
  let choice: ChatSnapshot['choice'];
  let prompt: ModelCall['prompt'];
  let overflow = false;
  // 同一次模型调用的失败尝试和最终回复由同一任务追加。手动继续会换任务，
  // 不跨任务合计，也不把上下文溢出后的压缩计为网络重试。
  let failedAttempts: { taskId: number; count: number } | undefined;
  for (const entry of entries) {
    // Durable 用 user 消息携带摘要；它不是用户输入，也不能产生新的导航轮次。
    if (CompactionEntry.is(entry)) {
      overflow = false;
      const summary = entry.model?.[0];
      if (summary?.role === 'user') {
        const { text } = userSummary(summary.content);
        messages.push({
          id: String(entry.id),
          role: 'compaction',
          reason: entry.data.reason,
          text: text.match(/<summary>\n([\s\S]*)\n<\/summary>$/)?.[1] ?? text,
        });
      }
      continue;
    }
    if (entry.kind === 'lure.input' || entry.kind === 'lure.followUp')
      choice = inputChoice(entry.data);
    for (const [messageIndex, message] of (entry.model ?? []).entries()) {
      const id = String(entry.id);
      if (message.role === 'system') {
        // 引用实际变更所在的系统消息，详情不重读当前的指令文件。
        const context = message.sections?.lure_context;
        prompt = {
          contextChars: context?.length,
          contextRef: context
            ? { kind: 'context', entryId: entry.id, messageIndex }
            : undefined,
          projectChars: message.sections?.lure_project?.length,
          ...skillStats(message.sections?.lure_skills),
          toolsAdded: message.toolsAdded?.length ?? 0,
        };
      } else if (message.role === 'user') {
        overflow = false;
        const author = agentSender(entry, message.timestamp);
        if (author) {
          const { text } = userSummary(message.content);
          messages.push({
            id,
            role: 'assistant',
            sender: author,
            text: text.replace(/^\[子代理 .*?\]\n/, ''),
          });
        } else
          messages.push({
            id,
            role: 'user',
            ...visibleInput(message.content, entry),
          });
      } else if (message.role === 'assistant') {
        overflow = message.stopReason === 'error' && isContextOverflow(message);
        const retries =
          failedAttempts && failedAttempts.taskId === entry.byTaskId
            ? failedAttempts.count
            : 0;
        failedAttempts =
          entry.byTaskId !== undefined &&
          !overflow &&
          message.stopReason === 'error'
            ? { taskId: entry.byTaskId, count: retries + 1 }
            : undefined;
        const thought = thoughtOf(message);
        if (thought) messages.push(thought);
        const start = messages.length;
        let previousText: ChatSnapshot['messages'][number] | undefined;
        for (const [index, part] of message.content.entries()) {
          if (part.type === 'text' && part.text) {
            if (previousText) previousText.text += part.text;
            else {
              previousText = {
                id: `${id}:${index}`,
                role: 'assistant',
                text: part.text,
                modelId: message.model,
              };
              messages.push(previousText);
            }
          }
          if (part.type !== 'toolCall') continue;
          const { name } = part;
          if (!name || name.length > 256) continue;
          previousText = undefined;
          // 未知插件只显示名称、状态和受限文本结果，不透传任意参数。
          const file = name === 'read' || name === 'write' || name === 'edit';
          const target =
            name === 'bash'
              ? part.arguments.command
              : file
                ? part.arguments.path
                : '';
          const ref = { entryId: entry.id, callId: part.id };
          const record: ToolRecord = {
            id: `${id}:${part.id}`,
            role: 'tool',
            name,
            path:
              typeof target === 'string' && target
                ? target.slice(0, 512).replace(/[\uD800-\uDBFF]$/, '')
                : name === 'bash'
                  ? '无效命令'
                  : file
                    ? '无效路径'
                    : '',
            status: 'unconfirmed',
            text: '结果未确认',
          };
          if (name === 'subagent') {
            const action = agentAction.safeParse(part.arguments?.action).data;
            if (action) record.agentAction = action;
            if (
              entry.conversationId === root &&
              (action === 'spawn' || action === 'send')
            ) {
              const args = part.arguments;
              const to = action === 'spawn' ? args.name : args.to;
              const task = taskPreview(
                action === 'spawn' ? args.task : args.message,
              );
              if (typeof to === 'string' && to.trim() && to !== 'main' && task)
                assignments.set(record, { to, task });
            }
          }
          if (name === 'codemode')
            record.codemode = scriptRecord(ref, part.arguments.code);
          if (name === 'read') {
            record.offset = positive(part.arguments.offset);
            record.limit = positive(part.arguments.limit);
          }
          if (name === 'write' && typeof part.arguments.content === 'string')
            record.detailRef = { ...ref, kind: 'write' };
          if (
            name === 'bash' &&
            typeof target === 'string' &&
            target.length > 512
          )
            record.commandRef = { ...ref, kind: 'command' };
          if (name === 'edit')
            proposals.set(record, () => proposedChanges(part.arguments, ref));
          calls.set(part.id, record);
          messages.push(record);
        }
        const first = messages[start];
        if (first?.role === 'assistant' || first?.role === 'tool') {
          first.modelCall = {
            modelId: message.model,
            ...(retries &&
              message.stopReason !== 'error' &&
              message.stopReason !== 'aborted' && { retries }),
            durationMs: message.durationMs,
            prompt,
          };
          prompt = undefined;
        }
      } else if (message.role === 'toolResult' && ToolResultEntry.is(entry)) {
        const record = calls.get(message.toolCallId);
        if (!record || record.name !== message.toolName) continue;
        calls.delete(message.toolCallId);
        if (record.codemode)
          finishScript(record, message.details, {
            entryId: entry.id,
            callId: message.toolCallId,
          });
        // 会话被取消或打断时，工具结果未确认；区别于 Shell 返回的 Command aborted 错误。
        if (
          entry.data?.diagnostics.some(
            (d) =>
              d.code === 'aborted' ||
              d.code === 'interrupted' ||
              d.code === 'abandoned',
          )
        )
          continue;
        const diagnostics = entry.data?.diagnostics ?? [];
        const details = message.details;
        if (record.name === 'subagent' && !message.isError) {
          const agent = agentRef.safeParse(details).data;
          if (agent) {
            record.agent = agent;
            record.path = agent.name;
            const assignment = assignments.get(record);
            if (
              assignment?.to === agent.name &&
              agent.id !== root &&
              agent.deliveryId
            )
              record.delegation = {
                task: assignment.task,
                startedAt: positive(message.timestamp),
              };
          }
        }
        if (
          record.name.startsWith('notes_') &&
          details &&
          typeof details === 'object' &&
          'status' in details &&
          details.status === 'unknown'
        ) {
          record.text = '结果待核对，请先查看项目笔记';
          continue;
        }
        record.status = message.isError ? 'failed' : 'success';
        const legacy =
          details &&
          typeof details === 'object' &&
          'summary' in details &&
          typeof details.summary === 'string'
            ? details.summary.slice(0, 160)
            : undefined;
        record.durationMs = message.durationMs;
        const ref = { entryId: entry.id, callId: message.toolCallId };
        if (outputTruncated(diagnostics)) record.outputLimited = true;
        const output = () =>
          toolOutput(
            message.content,
            !!diagnostics.length,
            record.name === 'bash' ? legacy : undefined,
          );
        if (record.codemode) {
          record.text = message.isError ? '脚本失败' : '脚本完成';
          const text = output();
          const fallback = diagnostics.find(
            (d) => d.severity === 'error',
          )?.message;
          record.preview = (text || fallback || '')
            .slice(0, 4096)
            .replace(/[\uD800-\uDBFF]$/, '');
          if (text.length > 4096)
            record.detailRef = { ...ref, kind: 'codemode-output' };
          if (text.length > 4096 || record.outputLimited)
            record.truncated = true;
          continue;
        }
        if (record.name === 'bash') {
          const text = output();
          commandResult(record, text, diagnostics, legacy);
          if (text.length > 4096) record.detailRef = { ...ref, kind: 'bash' };
          continue;
        }
        const verb =
          record.name === 'read'
            ? '已读取'
            : record.name === 'write'
              ? '已写入'
              : record.name === 'edit'
                ? '已修改'
                : '已完成';
        record.text = legacy ?? (message.isError ? '工具调用失败' : verb);
        if (record.outputLimited) record.text += '，输出已截断';
        if (message.isError) {
          const reason =
            diagnostics
              .filter((d) => d.severity === 'error')
              .map((d) => d.message)
              .join('\n') || output();
          if (record.name === 'edit') record.editError = reason.slice(0, 4096);
          else if (record.name === 'read' || record.name === 'write')
            record.fileError = reason.slice(0, 4096);
          else record.preview = reason.slice(0, 4096);
          continue;
        }
        if (record.name === 'edit') {
          proposals.delete(record);
          const changes = appliedChanges(details, ref);
          if (changes) record.changes = changes;
        } else if (
          record.name === 'read' &&
          message.content.some((part) => part.type === 'image')
        ) {
          record.detailRef = { ...ref, kind: 'image' };
        } else if (record.name !== 'write') {
          const text = output();
          record.preview = text.slice(0, 4096).replace(/[\uD800-\uDBFF]$/, '');
          if (text.length > 4096 || record.outputLimited)
            record.truncated = true;
          if (text.length > 4096 && record.name === 'read') {
            record.detailRef = { ...ref, kind: 'read' };
            record.text = '已读取，预览已截断';
          }
        }
      }
    }
  }
  for (const slot of live?.tools ?? []) {
    const record = calls.get(slot.callId);
    if (!record || slot.status === 'done') continue;
    record.status = slot.status === 'pending' ? 'pending' : 'running';
    record.text =
      record.status === 'pending'
        ? '等待执行'
        : record.name === 'read'
          ? '正在读取'
          : record.name === 'edit'
            ? '正在修改'
            : record.name === 'write'
              ? '正在写入'
              : '正在执行';
    if (record.codemode && live) liveScript(record, live, slot);
    if (record.name === 'bash') {
      const output = slot.output ?? '';
      record.preview = outputTail(output);
      record.truncated =
        output.length > 4096 || !!slot.droppedBytes || !!slot.droppedLines;
      record.description = record.preview
        .split(/\r?\n/)
        .findLast((line) => line.trim())
        ?.trim()
        .slice(0, 512);
    }
  }
  for (const [record, proposed] of proposals) {
    const changes = proposed();
    if (changes) record.changes = changes;
  }
  for (const message of messages)
    if (message.role === 'tool' && message.codemode) scriptText(message);
  return { messages, choice, overflow, failedAttempts };
}
