import { type EntryRecord, ToolResultEntry } from '@earendil-works/pi-durable';
import { callsPage } from '../../src/agent/codemode-record';
import {
  chunkSize,
  type EditChanges,
  type EditRef,
  type ToolChunk,
  type ToolRequest,
} from './contract';

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

// Mirror Durable's edit argument repair, but never expose unrelated tool arguments.
function replacements(args: unknown) {
  if (!object(args)) return;
  let edits = args.edits;
  if (typeof edits === 'string') {
    try {
      edits = JSON.parse(edits);
    } catch {
      edits = undefined;
    }
  }
  const hunks: string[] = [];
  function append(edit: unknown) {
    if (!object(edit)) return;
    const { oldText, newText } = edit;
    if (typeof oldText !== 'string' || typeof newText !== 'string') return;
    const signed = (value: string, sign: string) => {
      if (!value) return '';
      const prefix = `\n${sign}`;
      return prefix + value.replace(/\r?\n$/, '').replace(/\r?\n/g, prefix);
    };
    hunks.push(`@@${signed(oldText, '-')}${signed(newText, '+')}`);
  }
  if (Array.isArray(edits)) edits.forEach(append);
  else append(edits);
  append(args);
  return hunks.join('\n');
}

function applied(details: unknown) {
  if (object(details) && typeof details.diff === 'string') return details.diff;
}

// Offsets count UTF-16 code units. Preserve line breaks exactly for copy and reassembly.
function chunk(code: string, offset: number): ToolChunk {
  if (!code && offset === 0) return { code: '', truncated: false };
  if (offset >= code.length) throw Error('内容位置无效');
  let end = Math.min(code.length, offset + chunkSize);
  let line = offset;
  for (let i = 0; i < 500; i++) {
    const next = code.indexOf('\n', line);
    if (next < 0 || next >= end) break;
    line = next + 1;
    if (i === 499) end = line;
  }
  if (end < code.length && line > offset) end = line;
  if (/[\uD800-\uDBFF]/.test(code.charAt(end - 1)) && end < code.length) end--;
  return { code: code.slice(offset, end), truncated: end < code.length };
}

function preview(
  code: string,
  source: EditChanges['source'],
  ref: EditRef,
): EditChanges {
  const first = chunk(code, 0);
  let additions = 0;
  let deletions = 0;
  for (let start = 0; start < code.length; ) {
    if (code[start] === '+') additions++;
    if (code[start] === '-') deletions++;
    const next = code.indexOf('\n', start);
    if (next < 0) break;
    start = next + 1;
  }
  return {
    source,
    code: first.code,
    additions,
    deletions,
    ...(first.truncated && { more: ref }),
  };
}

export function proposedChanges(args: unknown, ref: EditRef) {
  const code = replacements(args);
  if (code) return preview(code, 'proposed', ref);
}

export function appliedChanges(details: unknown, ref: EditRef) {
  const code = applied(details);
  if (!code) return;
  const result = preview(code, 'applied', ref);
  const line = object(details) && details.firstChangedLine;
  if (typeof line === 'number' && Number.isSafeInteger(line) && line > 0)
    result.firstChangedLine = line;
  return result;
}

// 命令预览保留末尾，offset 从末尾计，分页向前读取；其余文本从开头计。
function tail(code: string, offset: number): ToolChunk {
  const end = code.length - offset;
  if (end <= 0) throw Error('输出位置无效');
  let start = Math.max(0, end - chunkSize);
  if (start && /[\uDC00-\uDFFF]/.test(code.charAt(start))) start++;
  return { code: code.slice(start, end), truncated: start > 0 };
}

export function toolOutput(
  content: readonly { type: string; text?: string }[],
  diagnostics: boolean,
  legacy?: string,
) {
  // Durable 的最后一个诊断块只给模型；旧命令输出还带有状态前缀。
  const text = content
    .slice(0, diagnostics ? -1 : undefined)
    .map((part) => (part.type === 'text' ? part.text : ''))
    .join('');
  return legacy && (text === legacy || text.startsWith(`${legacy}\n`))
    ? text.slice(legacy.length + 1)
    : text;
}

export function readToolChunk(
  entry: EntryRecord | undefined,
  { ref, offset }: ToolRequest,
): ToolChunk {
  if (entry?.id !== ref.entryId) throw Error('没有对应的记录');
  if (ref.kind === 'context') {
    const message = entry.model?.[ref.messageIndex];
    if (message?.role === 'system' && message.sections?.lure_context)
      return chunk(message.sections.lure_context, offset);
    throw Error('没有对应的工具与全局指令');
  }
  for (const message of entry.model ?? []) {
    if (
      message.role === 'toolResult' &&
      ToolResultEntry.is(entry) &&
      message.toolCallId === ref.callId
    ) {
      const diagnostics = !!entry.data?.diagnostics.length;
      if (message.toolName === 'codemode') {
        if (ref.kind === 'codemode-output')
          return chunk(toolOutput(message.content, diagnostics), offset);
        if (ref.kind === 'codemode-calls')
          return callsPage(message.details, offset);
      }
      if (message.toolName === 'edit' && !ref.kind && !message.isError) {
        const code = applied(message.details);
        if (code) return chunk(code, offset);
      }
      if (message.toolName === 'read' && !message.isError) {
        if (ref.kind === 'read')
          return chunk(toolOutput(message.content, diagnostics), offset);
        if (ref.kind === 'image' && !offset) {
          const image = message.content.find((part) => part.type === 'image');
          if (
            image &&
            (image.mimeType === 'image/png' ||
              image.mimeType === 'image/jpeg' ||
              image.mimeType === 'image/webp' ||
              image.mimeType === 'image/gif')
          ) {
            return {
              code: '',
              truncated: false,
              image: { mimeType: image.mimeType, data: image.data },
            };
          }
        }
      }
      if (message.toolName === 'bash' && ref.kind === 'bash') {
        const legacy =
          object(message.details) && typeof message.details.summary === 'string'
            ? message.details.summary.slice(0, 160)
            : undefined;
        return tail(toolOutput(message.content, diagnostics, legacy), offset);
      }
    }
    if (message.role === 'assistant') {
      for (const part of message.content) {
        if (part.type !== 'toolCall' || part.id !== ref.callId) continue;
        if (
          part.name === 'write' &&
          ref.kind === 'write' &&
          typeof part.arguments.content === 'string'
        )
          return chunk(part.arguments.content, offset);
        if (
          part.name === 'bash' &&
          ref.kind === 'command' &&
          typeof part.arguments.command === 'string'
        )
          return chunk(part.arguments.command, offset);
        if (
          part.name === 'codemode' &&
          ref.kind === 'codemode-script' &&
          typeof part.arguments.code === 'string'
        )
          return chunk(part.arguments.code, offset);
        if (part.name !== 'edit' || ref.kind) continue;
        const code = replacements(part.arguments);
        if (code) return chunk(code, offset);
      }
    }
  }
  throw Error('没有对应的工具详情');
}
