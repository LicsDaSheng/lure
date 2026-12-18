import { Check, Copy } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import type { EditChanges } from './contract';
import { CodeLines } from './diff-lines';
import type { ToolContent } from './use-tool-content';

function CopyButton({ code, partial }: { code: string; partial: boolean }) {
  const [status, setStatus] = useState('');
  useEffect(() => {
    if (!status) return;
    const timer = setTimeout(() => setStatus(''), 1800);
    return () => clearTimeout(timer);
  }, [status]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(code);
      setStatus('已复制');
    } catch {
      setStatus('复制失败');
    }
  }
  const Icon = status === '已复制' ? Check : Copy;
  return (
    <button type="button" onClick={copy} aria-live="polite">
      <Icon size={13} aria-hidden="true" />
      {status || (partial ? '复制已加载内容' : '复制')}
    </button>
  );
}

export function LoadButton({
  data,
  label = '加载更多',
  onLoaded,
}: {
  data: ToolContent;
  label?: string;
  onLoaded?: () => void;
}) {
  if (!data.more) return null;
  return (
    <button
      type="button"
      disabled={data.state === 'loading'}
      onClick={async () => {
        if (await data.fetchMore()) onLoaded?.();
      }}
    >
      {data.state === 'loading'
        ? '正在加载…'
        : data.state === 'failed'
          ? '加载失败，点击重试'
          : label}
    </button>
  );
}

// All cards share one bounded view. Folding only affects drawing, never copying.
export function CodeBlock({
  label,
  data,
  path,
  source,
  prompt,
  error,
  limited,
}: {
  label: string;
  data: ToolContent;
  path?: string;
  source?: EditChanges['source'];
  prompt?: ToolContent;
  error?: string;
  limited?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const shown = prompt ? 10 : 12;
  const { code } = data;
  const lines = useMemo(
    () => (code.endsWith('\n') ? code.slice(0, -1) : code).split('\n'),
    [code],
  );
  const cut = !data.full && lines.length > shown;
  const drawn =
    cut && !expanded
      ? (prompt ? lines.slice(-shown) : lines.slice(0, shown)).join('\n')
      : code;
  const prefix = prompt ? `$ ${prompt.code}${code ? '\n' : ''}` : '';
  const partial = !!(limited || data.more || prompt?.more);
  if (data.waiting)
    return (
      <div className="tool-code-actions">
        <LoadButton data={data} />
      </div>
    );
  return (
    <div className={source ? 'tool-code tool-diff' : 'tool-code'}>
      <div className="tool-code-header">
        <span>
          {label}
          {limited && (prompt ? ' · 仅保留末尾输出' : ' · 输出已截断')}
        </span>
        <CopyButton code={prefix + code} partial={partial} />
      </div>
      <pre>
        {prompt && <span className="tool-prompt">{prefix}</span>}
        {path && drawn ? (
          <CodeLines path={path} code={drawn} source={source} />
        ) : (
          drawn || (!prompt && '（空内容）')
        )}
      </pre>
      {error && <div className="work-command-error">{error}</div>}
      {(cut || data.more || prompt?.more) && (
        <div className="tool-code-actions">
          {cut && (
            <button
              type="button"
              aria-expanded={expanded}
              onClick={() => setExpanded(!expanded)}
            >
              {expanded
                ? `收起至${prompt ? '末尾' : '前'} ${shown} 行`
                : `展开${partial ? '已加载的' : '全部'} ${lines.length} 行`}
            </button>
          )}
          {prompt && <LoadButton data={prompt} label="加载更多命令" />}
          <LoadButton
            data={data}
            label={prompt ? '加载更早输出' : '预览已截断，加载更多'}
            onLoaded={() => setExpanded(true)}
          />
        </div>
      )}
    </div>
  );
}
