import {
  type EntryRecord,
  type LiveState,
  ToolResultEntry,
} from '@earendil-works/pi-durable';
import { type ChatSnapshot, chatChoice, type ToolRecord } from '../shared/chat';
import { relativeFile } from './project-policy';

export function projectEntries(
  entries: readonly EntryRecord[],
  live?: LiveState,
) {
  const messages: ChatSnapshot['messages'] = [];
  const calls = new Map<string, ToolRecord>();
  let choice: ChatSnapshot['choice'];
  for (const entry of entries) {
    if (entry.kind === 'lure.input')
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
        const exit = diagnostics
          .find((d) => d.code === 'exit_code')
          ?.message.match(/code (-?\d+)/)?.[1];
        const timeout = diagnostics.some((d) =>
          d.message.includes('Command timed out'),
        );
        record.text =
          legacy ??
          (exit
            ? `退出码 ${exit}`
            : timeout
              ? '命令执行超时'
              : message.isError
                ? '工具调用失败'
                : {
                    read: '已读取',
                    write: '已写入',
                    edit: '已修改',
                    bash: '退出码 0',
                  }[record.name]);
        if (
          diagnostics.some(
            (d) => d.code === 'full_output' || d.code === 'truncated',
          )
        )
          record.text += '，输出已截断';
        if (
          record.name === 'bash' ||
          (record.name === 'read' && !message.isError)
        ) {
          const content = message.content
            .slice(0, diagnostics.length ? -1 : undefined)
            .map((p) => (p.type === 'text' ? p.text : ''))
            .join('');
          const prefix = `${record.text}\n`;
          const text =
            legacy && record.name === 'bash' && content.startsWith(prefix)
              ? content.slice(prefix.length)
              : content;
          if (record.name === 'bash' && (!content || content === record.text))
            continue;
          record.preview = text.slice(0, 4096);
          if (text.length > 4096)
            record.text =
              record.name === 'bash'
                ? `${record.text}，预览已截断`
                : '已读取，预览已截断';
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
