import {
  type EntryRecord,
  type LiveState,
  ToolResultEntry,
} from '@earendil-works/pi-durable';
import { type ChatSnapshot, chatChoice, type FileRecord } from '../shared/chat';
import { relativeFile } from './tools/project';

export function projectEntries(
  entries: readonly EntryRecord[],
  live?: LiveState,
) {
  const messages: ChatSnapshot['messages'] = [];
  const calls = new Map<string, FileRecord>();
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
          if (name !== 'read' && name !== 'edit' && name !== 'write') continue;
          previousText = undefined;
          const path = part.arguments.path;
          const record: FileRecord = {
            id: `${id}:${part.id}`,
            role: 'tool',
            name,
            path: relativeFile(path) ? path : '受限路径',
            status: 'unconfirmed',
            text: name === 'read' ? '读取结果未确认' : '写入结果未确认',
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
        const details = message.details;
        record.text =
          details &&
          typeof details === 'object' &&
          'summary' in details &&
          typeof details.summary === 'string'
            ? details.summary.slice(0, 160)
            : message.isError
              ? '工具调用失败'
              : '已完成';
        if (record.name === 'read' && !message.isError) {
          const text = message.content
            .map((p) => (p.type === 'text' ? p.text : ''))
            .join('');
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
        : { read: '正在读取', edit: '正在修改', write: '正在写入' }[
            record.name
          ];
  }
  return { messages, choice };
}
