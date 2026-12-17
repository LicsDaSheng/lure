import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { diffLine } from './coding-words';
import type { EditChanges } from './contract';
import type { Token } from './highlight';
import './code-block.css';

type CodeProps = { code: string; source?: EditChanges['source']; path: string };

// Large expanded blocks keep selectable text, but only tokenize pages near the viewport.
export const CodeLines = memo(function CodeLines({
  code,
  source,
  path,
  className,
}: CodeProps & { className?: string }) {
  const text = source && code.endsWith('\n') ? code.slice(0, -1) : code;
  const rows = text.split('\n');
  const pages = [];
  for (let i = 0; i < rows.length; i += 200) {
    const part = rows.slice(i, i + 200).join('\n');
    pages.push(
      <Page key={i} path={path} source={source} code={part} deferred={i > 0} />,
    );
  }
  return <code className={className}>{pages}</code>;
});

const Page = memo(function Page({
  code,
  source,
  path,
  deferred,
}: CodeProps & { deferred: boolean }) {
  const node = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(
    !deferred || typeof IntersectionObserver === 'undefined',
  );
  useEffect(() => {
    if (visible || !node.current) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setVisible(true);
      },
      { rootMargin: '300px' },
    );
    observer.observe(node.current);
    return () => observer.disconnect();
  }, [visible]);
  const lines = useMemo(() => {
    let offset = 0;
    return code.split('\n').map((text) => {
      const line = {
        offset,
        ...(source
          ? diffLine(text, source)
          : { kind: 'plain', head: '', code: text }),
      };
      offset += text.length + 1;
      return line;
    });
  }, [code, source]);
  const [colors, setColors] = useState<{
    lines: typeof lines;
    rows: (Token[] | undefined)[];
  }>();
  useEffect(() => {
    if (!visible) return;
    let active = true;
    // Tokenize both sides separately so removed comments never color added lines.
    void import('./highlight')
      .then(({ highlight }) => {
        if (!active) return;
        const old: string[] = [],
          next: string[] = [];
        for (const line of lines) {
          if (line.kind === 'hunk') continue;
          if (source && line.kind !== 'add') old.push(line.code);
          if (line.kind !== 'remove') next.push(line.code);
        }
        const before = highlight(path, old),
          after = highlight(path, next);
        let a = 0,
          b = 0;
        const rows = lines.map((line) => {
          if (line.kind === 'hunk') return undefined;
          if (line.kind === 'remove') return before[a++];
          if (line.kind === 'same') a++;
          return after[b++];
        });
        setColors({ lines, rows });
      })
      .catch(() => {
        /* Unsupported or malformed code remains plain text. */
      });
    return () => {
      active = false;
    };
  }, [lines, path, visible, source]);
  return (
    <span className="tool-code-page" ref={node}>
      {!source && deferred && '\n'}
      {lines.map((line, index) => {
        const tokens = colors?.lines === lines ? colors.rows[index] : undefined;
        return (
          <span
            key={line.offset}
            className={source ? 'diff-line' : undefined}
            data-diff={source ? line.kind : undefined}
          >
            {source ? (
              <span className="diff-head">{line.head}</span>
            ) : (
              index > 0 && '\n'
            )}
            {tokens?.length
              ? tokens.map((token) => (
                  <span key={token.offset} className={token.style}>
                    {token.text}
                  </span>
                ))
              : line.code}
          </span>
        );
      })}
    </span>
  );
});
