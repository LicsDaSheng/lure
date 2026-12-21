import { useState } from 'react';
import { CodeBlock } from './code-block';
import type { CardProps } from './coding-cards';
import { duration, nestedStatus } from './coding-words';
import type { NestedCall } from './contract';
import { useToolContent } from './use-tool-content';

function NestedCalls({ message, load }: CardProps) {
  const [all, setAll] = useState<NestedCall[]>();
  const [state, setState] = useState<'loading' | 'failed'>();
  const summary = message.codemode;
  if (!summary || summary.coverage === 'unavailable')
    return <p className="work-note">子调用详情不可用</p>;
  const { callsRef, total, hiddenWrites } = summary;
  const calls = all ?? summary.calls;
  async function more() {
    if (!callsRef || !load || state === 'loading') return;
    setState('loading');
    try {
      const page = await load({ ref: callsRef, offset: all?.length ?? 0 });
      if (!page.calls?.length) throw Error('详情不可用');
      setAll([...(all ?? []), ...page.calls]);
      setState(undefined);
    } catch {
      setState('failed');
    }
  }
  return (
    <section className="work-nested" aria-label="嵌套工具调用">
      <div>
        工具调用 ·{' '}
        {calls.length < total
          ? `展示 ${calls.length} / ${total}`
          : `${total} 次`}
        {!all && hiddenWrites > 0 && ` · ${hiddenWrites} 项写入或命令未展示`}
        {summary.coverage === 'partial' &&
          !callsRef &&
          calls.length === total &&
          ' · 记录不完整'}
      </div>
      <ol>
        {calls.map((call) => (
          <li key={call.id} data-status={call.status}>
            <code>
              {call.name} {call.target}
            </code>
            <span>
              {nestedStatus[call.status]}
              {call.durationMs !== undefined &&
                ` · ${duration(call.durationMs)}`}
            </span>
            {(call.name === 'notes_create' || call.name === 'notes_update') &&
              ['failed', 'unconfirmed', 'cancelled'].includes(call.status) && (
                <small>写入结果需核对，请先查看笔记</small>
              )}
          </li>
        ))}
      </ol>
      {callsRef && load && calls.length < total && (
        <button type="button" disabled={state === 'loading'} onClick={more}>
          {state === 'loading'
            ? '正在加载…'
            : state === 'failed'
              ? '重试'
              : all
                ? '加载更多调用'
                : '按顺序查看全部调用'}
        </button>
      )}
    </section>
  );
}

export function CodemodeDetail({ message, load }: CardProps) {
  const meta = message.codemode;
  const script = useToolContent(meta?.scriptRef, load);
  const result = useToolContent(message.detailRef, load, message.preview);
  return (
    <>
      {meta && (
        <CodeBlock label="JavaScript 原始脚本" data={script} path="script.js" />
      )}
      {meta?.timeoutMs && (
        <div className="work-note">
          期限 {meta.timeoutMs / 1000} 秒 · 输出预算 {meta.maxOutputTokens}{' '}
          tokens
          {!script.waiting &&
            !/^\s*\/\/ @options:/.test(script.code) &&
            ' · 已补充首行选项，报错行号可能多 1 行'}
        </div>
      )}
      <NestedCalls message={message} load={load} />
      {message.preview !== undefined && (
        <CodeBlock
          label={message.status === 'failed' ? '脚本错误' : '脚本结果'}
          data={result}
          limited={message.outputLimited}
        />
      )}
    </>
  );
}
