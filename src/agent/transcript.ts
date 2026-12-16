import {
  type EntryRecord,
  type LiveState,
  type ToolDiagnostic,
  ToolResultEntry,
} from '@earendil-works/pi-durable';
import { type ChatSnapshot, chatChoice, type ToolRecord } from '../shared/chat';
import { relativeFile } from './project-policy';

function outputTruncated(diagnostics: readonly ToolDiagnostic[]) {
  return diagnostics.some(
    (d) => d.code === 'full_output' || d.code === 'truncated',
  );
}

function commandResult(
  record: ToolRecord,
  content: string,
  diagnostics: readonly ToolDiagnostic[],
  legacy?: string,
) {
  // 旧版会话把状态摘要放在命令输出的开头。
  const output =
    legacy && (content === legacy || content.startsWith(`${legacy}\n`))
      ? content.slice(legacy.length + 1)
      : content;
  record.preview = output.slice(-4096);
  if (output.length > 4096 || outputTruncated(diagnostics))
    record.truncated = true;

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

export function projectEntries(
  entries: readonly EntryRecord[],
  live?: LiveState,
) {
  const messages: ChatSnapshot['messages'] = [];
  const calls = new Map<string, ToolRecord>();
  let choice: ChatSnapshot['choice'];
  for (const entry of entries) {
    if (entry.kind === 'lure.input' || entry.kind === 'lure.followUp')
      choice = chatChoice.safeParse(entry.data).data;
    for (const message of entry.model ?? []) {
      const id = String(entry.id);
      if (message.role === 'user') {
        const text =
          typeof message.content === 'string'
            ? message.content
            : message.content
                .map((p) => (p.type === 'text' ? p.text : ''))
                .join('');
        messages.push({ id, role: 'user', text });
      } else if (message.role === 'assistant') {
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
          if (
            name !== 'read' &&
            name !== 'edit' &&
            name !== 'write' &&
            name !== 'bash'
          )
            continue;
          previousText = undefined;
          const path = part.arguments.path;
          const record: ToolRecord = {
            id: `${id}:${part.id}`,
            role: 'tool',
            name,
            path:
              name === 'bash'
                ? typeof part.arguments.command === 'string'
                  ? part.arguments.command.slice(0, 512)
                  : '无效命令'
                : relativeFile(path)
                  ? path
                  : '受限路径',
            status: 'unconfirmed',
            text:
              name === 'bash'
                ? '命令结果未确认'
                : name === 'read'
                  ? '读取结果未确认'
                  : '写入结果未确认',
          };
          calls.set(part.id, record);
          messages.push(record);
        }
      } else if (message.role === 'toolResult' && ToolResultEntry.is(entry)) {
        const record = calls.get(message.toolCallId);
        if (!record || record.name !== message.toolName) continue;
        calls.delete(message.toolCallId);
        // 会话被取消或打断时，工具结果未确认；区别于 Shell 返回的 Command aborted 错误。
        if (
          entry.data?.diagnostics.some(
            (d) => d.code === 'aborted' || d.code === 'interrupted',
          )
        )
          continue;
        record.status = message.isError ? 'failed' : 'success';
        const diagnostics = entry.data?.diagnostics ?? [];
        const details = message.details;
        const legacy =
          details &&
          typeof details === 'object' &&
          'summary' in details &&
          typeof details.summary === 'string'
            ? details.summary.slice(0, 160)
            : undefined;
        // Durable 将面向模型的 <harness> 诊断作为最后一个独立内容块追加。
        const output = () =>
          message.content
            .slice(0, diagnostics.length ? -1 : undefined)
            .map((p) => (p.type === 'text' ? p.text : ''))
            .join('');
        if (record.name === 'bash') {
          record.durationMs = message.durationMs;
          commandResult(record, output(), diagnostics, legacy);
          continue;
        }
        record.text =
          legacy ??
          (message.isError
            ? '工具调用失败'
            : {
                read: '已读取',
                write: '已写入',
                edit: '已修改',
              }[record.name]);
        if (outputTruncated(diagnostics)) record.text += '，输出已截断';
        if (record.name === 'read' && !message.isError) {
          const text = output();
          record.preview = text.slice(0, 4096);
          if (text.length > 4096) record.text = '已读取，预览已截断';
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
        : {
            read: '正在读取',
            edit: '正在修改',
            write: '正在写入',
            bash: '正在执行',
          }[record.name];
  }
  return { messages, choice };
}
