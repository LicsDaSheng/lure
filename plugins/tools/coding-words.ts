import type { ToolRecord } from '../../src/shared/chat';
import type { EditChanges } from './contract';

export const nestedStatus = {
  pending: '等待',
  running: '执行中',
  success: '成功',
  failed: '失败',
  cancelled: '已取消',
  unconfirmed: '未确认',
};

export function fileName(path: string) {
  return path.split(/[\\/]/).filter(Boolean).at(-1) || path;
}
export function fileDescription(tool: ToolRecord) {
  const parts = fileName(tool.path) === tool.path ? [] : [tool.path];
  if (tool.limit) {
    const start = tool.offset ?? 1;
    parts.push(`第 ${start}–${start + tool.limit - 1} 行`);
  } else if (tool.offset) parts.push(`从第 ${tool.offset} 行开始`);
  if (tool.changes?.firstChangedLine)
    parts.push(`首处修改：第 ${tool.changes.firstChangedLine} 行`);
  return parts.join(' · ');
}
export function fileFailure(tool: ToolRecord) {
  const reason =
    (tool.fileError || tool.editError || '').trim().split('\n')[0] ?? '';
  if (/^ENOENT:|Error code: not_found\.$/.test(reason)) return '文件不存在';
  if (/^E(ACCES|PERM):|Error code: permission_denied\.$/.test(reason))
    return '权限不足';
  if (/^EISDIR:|Error code: is_directory\.$/.test(reason)) return '目标是目录';
  return reason ? `失败：${reason}` : tool.text;
}
export function isSearch(command: string) {
  return /^\s*(?:rg|grep|egrep|fgrep|find|fd|ag|ack|git\s+grep)(?:\s|$)/.test(
    command,
  );
}
export function duration(ms: number) {
  return ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`;
}

export function canHighlight(code: string, lines?: string[]) {
  return (
    code.length <= 65536 &&
    (lines ?? code.split('\n')).every((line) => line.length <= 4096)
  );
}

export function changeLabel(status: string, changes: EditChanges) {
  if (changes.source === 'applied') return '实际变更';
  if (status === 'failed') return '尝试的变更（执行失败）';
  if (status === 'unconfirmed') return '计划变更（结果未确认）';
  return '计划变更';
}

// Durable's display diff uses a padded number; requested replacements have only a sign.
export function diffLine(text: string, source: EditChanges['source']) {
  const match =
    source === 'applied'
      ? /^([-+ ])( *\d+ )(.*)$/s.exec(text)
      : /^([-+])()(.*)$/s.exec(text);
  if (!match) return { kind: 'hunk', head: '', code: text };
  const [, sign, number, code] = match;
  return {
    kind: sign === '+' ? 'add' : sign === '-' ? 'remove' : 'same',
    head: `${sign}${number}`,
    code: code ?? '',
  };
}
