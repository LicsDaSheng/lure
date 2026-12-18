import type { LiveState } from '@earendil-works/pi-durable';
import type { EditRef, NestedCall } from '../../plugins/tools/contract';
import type { ToolRecord } from '../shared/chat';
import { scriptOptions } from './codemode';

type Summary = NonNullable<ToolRecord['codemode']>;
const pageSize = 100;
export function scriptRecord(ref: EditRef, code: unknown): Summary {
  const initial: Summary = {
    scriptRef: { ...ref, kind: 'codemode-script' },
    coverage: 'unavailable',
    total: 0,
    failed: 0,
    cancelled: 0,
    unconfirmed: 0,
    hiddenWrites: 0,
    calls: [],
  };
  if (typeof code === 'string') {
    try {
      const options = scriptOptions(code);
      initial.timeoutMs = options.timeout_ms;
      initial.maxOutputTokens = options.max_output_tokens;
    } catch {
      /* 被策略拒绝的原始脚本仍然可供查阅。 */
    }
  }
  return initial;
}

// 参数可能含正文、查询、凭据，或只是被截断的 JSON。仅投影可验证的文件路径。
function target(name: string, args: unknown) {
  if (name === 'bash') return 'Shell 命令';
  if (!['read', 'write', 'edit'].includes(name)) return;
  if (typeof args === 'string') {
    try {
      args = JSON.parse(args);
    } catch {
      return;
    }
  }
  if (
    args &&
    typeof args === 'object' &&
    'path' in args &&
    typeof args.path === 'string'
  )
    return args.path.slice(0, 160).replace(/[\uD800-\uDBFF]$/, '');
}

export function storedCalls(details: unknown) {
  if (
    !details ||
    typeof details !== 'object' ||
    !('calls' in details) ||
    !Array.isArray(details.calls)
  )
    return;
  const calls: NestedCall[] = [];
  const seen = new Set<number>();
  for (const item of details.calls) {
    if (!item || typeof item !== 'object') continue;
    const { id, name, status, durationMs, args } = item;
    if (
      !Number.isSafeInteger(id) ||
      id <= 0 ||
      seen.has(id) ||
      typeof name !== 'string' ||
      !name ||
      name.length > 256
    )
      continue;
    seen.add(id);
    calls.push({
      id,
      name,
      target: target(name, args),
      status:
        status === 'ok'
          ? 'success'
          : status === 'error'
            ? 'failed'
            : status === 'cancelled'
              ? 'cancelled'
              : 'unconfirmed',
      durationMs:
        Number.isFinite(durationMs) && durationMs >= 0 ? durationMs : undefined,
    });
  }
  return { calls, partial: calls.length !== details.calls.length };
}

export function callsPage(details: unknown, offset: number) {
  const list = storedCalls(details);
  if (!list || offset >= list.calls.length) throw Error('没有对应的子调用');
  return {
    code: '' as const,
    calls: list.calls.slice(offset, offset + pageSize),
    truncated: offset + pageSize < list.calls.length,
  };
}

function writes(call: NestedCall) {
  return ['bash', 'write', 'edit', 'notes_create', 'notes_update'].includes(
    call.name,
  );
}
function important(call: NestedCall) {
  return (
    writes(call) || ['failed', 'cancelled', 'unconfirmed'].includes(call.status)
  );
}
function summarize(summary: Summary, calls: NestedCall[], partial = false) {
  summary.total = calls.length;
  summary.failed = calls.filter((c) => c.status === 'failed').length;
  summary.cancelled = calls.filter((c) => c.status === 'cancelled').length;
  summary.unconfirmed = calls.filter((c) => c.status === 'unconfirmed').length;
  summary.coverage =
    partial || calls.length > pageSize ? 'partial' : 'complete';
  if (calls.length <= pageSize) {
    summary.calls = calls;
    return;
  }
  const keep = new Set(calls.filter(important).slice(-pageSize));
  for (let i = calls.length - 1; i >= 0 && keep.size < pageSize; i--) {
    const call = calls[i];
    if (call) keep.add(call);
  }
  summary.calls = calls.filter((c) => keep.has(c));
  summary.hiddenWrites = calls.filter((c) => !keep.has(c) && writes(c)).length;
}

export function finishScript(
  record: ToolRecord,
  details: unknown,
  ref: EditRef,
) {
  const summary = record.codemode;
  if (!summary) return;
  const list = storedCalls(details);
  if (list) {
    summarize(summary, list.calls, list.partial);
    if (list.calls.length > pageSize)
      summary.callsRef = { ...ref, kind: 'codemode-calls' };
  }
  if (
    details &&
    typeof details === 'object' &&
    'fullOutputPath' in details &&
    typeof details.fullOutputPath === 'string'
  )
    record.outputLimited = true;
}

export function liveScript(
  record: ToolRecord,
  live: LiveState,
  parent: NonNullable<LiveState['tools']>[number],
) {
  if (!record.codemode || parent.taskId === undefined) return;
  const calls: NestedCall[] = [];
  const prefix = `${parent.callId}/c`;
  for (const slot of live.nestedTools ?? []) {
    if (
      slot.parentTaskId !== parent.taskId ||
      slot.parentCallId !== parent.callId ||
      !slot.callId.startsWith(prefix)
    )
      continue;
    const id = Number(slot.callId.slice(prefix.length));
    if (!Number.isSafeInteger(id) || id <= 0) continue;
    const status =
      slot.status === 'done'
        ? slot.summary
          ? slot.summary.isError
            ? 'failed'
            : 'success'
          : 'unconfirmed'
        : slot.status === 'running'
          ? 'running'
          : 'pending';
    calls.push({
      id,
      name: slot.name,
      target: target(slot.name, slot.arguments),
      status,
      durationMs: slot.summary?.durationMs,
    });
  }
  summarize(
    record.codemode,
    calls.sort((a, b) => a.id - b.id),
  );
}

export function scriptText(record: ToolRecord) {
  const summary = record.codemode;
  if (!summary || summary.coverage === 'unavailable') return;
  const { failed, cancelled, unconfirmed, total } = summary;
  record.text = [
    record.text,
    `${total} 次调用`,
    failed && `${failed} 项失败`,
    cancelled && `${cancelled} 项取消`,
    unconfirmed && `${unconfirmed} 项未确认`,
  ]
    .filter(Boolean)
    .join(' · ');
}
