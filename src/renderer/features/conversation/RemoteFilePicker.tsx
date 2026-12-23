import { Check, Folder, FolderOpen } from 'lucide-react';
import { useState } from 'react';
import { createPortal } from 'react-dom';
import type { FileScope } from '../../../shared/files';
import { Panel } from '../environment/Panel';
import { FileIcon } from '../workbench/FileIcon';
import { useFileTree } from '../workbench/useFileTree';

function toggle(paths: Set<string>, path: string) {
  const next = new Set(paths);
  if (!next.delete(path)) next.add(path);
  return next;
}

// 只查询目标工作区的目录和文件名，不在 SSH 会话中打开本机文件选择器。
export function RemoteFilePicker({
  machine,
  scope,
  close,
  insert,
}: {
  machine: string;
  scope: FileScope;
  close: () => void;
  insert: (paths: string[]) => void;
}) {
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState(new Set<string>());
  const [selected, setSelected] = useState(new Set<string>());
  const [revision, refresh] = useState(0);
  const search = query.trim();
  const { rows, pending, failed, truncated } = useFileTree(
    scope,
    expanded,
    revision,
    search,
  );

  // 脱离消息表单，避免搜索框回车时误发草稿。
  return createPortal(
    <Panel title={`选择远程文件 · ${machine}`} close={close}>
      <input
        type="search"
        aria-label="搜索远程文件"
        placeholder="搜索工作区文件"
        maxLength={256}
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      <div className="chat-file-choices">
        {rows.map(({ path, directory, depth }) => {
          const opened = expanded.has(path);
          const FolderIcon = opened ? FolderOpen : Folder;
          return (
            <button
              type="button"
              key={path}
              title={path}
              aria-label={path}
              aria-expanded={directory ? opened : undefined}
              aria-pressed={directory ? undefined : selected.has(path)}
              style={{ paddingLeft: 8 + depth * 16 }}
              onClick={() =>
                directory
                  ? setExpanded(toggle(expanded, path))
                  : setSelected(toggle(selected, path))
              }
            >
              {directory ? <FolderIcon size={15} /> : <FileIcon path={path} />}
              <span>{search ? path : path.split('/').at(-1)}</span>
              {selected.has(path) && <Check size={15} aria-hidden="true" />}
            </button>
          );
        })}
        {pending && <p role="status">加载中…</p>}
        {failed && (
          <div className="env-actions">
            <p role="alert">无法获取远程文件，请检查连接与权限。</p>
            <button type="button" onClick={() => refresh(revision + 1)}>
              重试
            </button>
          </div>
        )}
        {!pending && !failed && !rows.length && <p>没有匹配的文件</p>}
        {truncated && <p>只显示部分结果，请缩小搜索范围。</p>}
      </div>
      <div className="env-actions">
        <p>仅发送路径，Agent 按需读取。</p>
        <button
          type="button"
          className="env-primary chat-file-confirm"
          disabled={!selected.size}
          onClick={() => {
            close();
            insert([...selected]);
          }}
        >
          添加引用（{selected.size}）
        </button>
      </div>
    </Panel>,
    document.body,
  );
}
