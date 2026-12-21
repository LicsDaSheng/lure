import { Check, RefreshCw } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Markdown } from '../../../../plugins/markdown/web';
import { CodeLines } from '../../../../plugins/tools/diff-lines';
import type { FileContent, FileScope } from '../../../shared/files';
import { FileIcon } from './FileIcon';
import type { FileTab, Position } from './tabs';

export function FileViewer({
  tab,
  position,
  scope,
  revision,
  refresh,
  cite,
  keep,
}: {
  tab: FileTab;
  position: Position;
  scope: FileScope;
  revision: number;
  refresh: () => void;
  cite?: () => void;
  keep: () => void;
}) {
  const [value, setValue] = useState<FileContent>();
  const [failure, setFailure] = useState(false);
  const markdown = /\.(md|markdown)$/i.test(tab.path);
  const [raw, setRaw] = useState(position.raw ?? !markdown);
  const content = useRef<HTMLDivElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: revision 是外部文件变更和手动刷新信号。
  useEffect(() => {
    let live = true;
    void window.lure.files.read(scope, tab.path).then(
      (data) => {
        if (!live) return;
        setFailure(false);
        setValue(data);
      },
      () => {
        if (live) {
          setFailure(true);
          setValue(undefined);
        }
      },
    );
    return () => {
      live = false;
    };
  }, [tab.path, scope, revision]);
  const text = value && 'text' in value ? value.text : undefined;
  useLayoutEffect(() => {
    if (text !== undefined && content.current) {
      content.current.scrollTop = position.top ?? 0;
      content.current.scrollLeft = position.left ?? 0;
    }
  }, [position, text]);
  return (
    <section className="file-viewer" aria-label="只读文件预览">
      <header className="file-heading">
        <FileIcon path={tab.path} />
        <strong title={tab.path}>{tab.path}</strong>
        <span>
          {value && 'text' in value && value.partial
            ? '只读 · 仅预览前 64 KiB'
            : '只读'}
        </span>
        {cite && (
          <button
            type="button"
            title="将相对路径插入对话"
            disabled={text === undefined}
            onClick={cite}
          >
            引用路径
          </button>
        )}
        {tab.preview && (
          <button type="button" onClick={keep} title="保留标签">
            <Check size={14} />
            保留
          </button>
        )}
        {markdown && (
          <button
            type="button"
            aria-pressed={!raw}
            onClick={() => {
              position.raw = !raw;
              setRaw(!raw);
            }}
          >
            {raw ? '预览' : '源码'}
          </button>
        )}
        <button
          type="button"
          className="workbench-icon"
          aria-label="重新读取文件"
          onClick={refresh}
        >
          <RefreshCw size={14} />
        </button>
      </header>
      <div
        className="file-content"
        ref={content}
        onScroll={(e) => {
          position.top = e.currentTarget.scrollTop;
          position.left = e.currentTarget.scrollLeft;
        }}
      >
        {failure ? (
          <p role="alert">
            无法读取此文件。请检查文件是否仍在工作目录内，或刷新重试。
          </p>
        ) : value && 'reason' in value ? (
          <p>
            {value.reason === 'large'
              ? '文件超过 1 MiB，暂不预览。'
              : '二进制或非 UTF-8 文件，暂不预览。'}
          </p>
        ) : text === undefined ? (
          <p>正在读取…</p>
        ) : !text ? (
          <p>空文件</p>
        ) : raw ? (
          <pre>
            {text.length > 200000 ? (
              text
            ) : (
              <CodeLines path={tab.path} code={text} />
            )}
          </pre>
        ) : (
          <Markdown className="file-markdown" text={text} />
        )}
      </div>
    </section>
  );
}
