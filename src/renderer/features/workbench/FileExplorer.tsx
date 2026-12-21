import { useVirtualizer } from '@tanstack/react-virtual';
import {
  ChevronDown,
  ChevronRight,
  Copy,
  Folder,
  FolderOpen,
  GitBranch,
  LocateFixed,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { FileScope } from '../../../shared/files';
import { FileIcon } from './FileIcon';
import { ancestors, useFileTree } from './useFileTree';
import './files.css';

type Props = {
  scope: FileScope;
  name: string;
  root?: string;
  current?: string;
  revision: number;
  offline: boolean;
  open: (path: string, permanent?: boolean) => void;
  refresh: () => void;
};
export function FileExplorer({
  scope,
  name,
  root,
  current,
  revision,
  offline,
  open,
  refresh,
}: Props) {
  const [expanded, setExpanded] = useState(() => new Set(ancestors(current)));
  const [query, setQuery] = useState('');
  const search = query.trim();
  const [selected, select] = useState(current);
  const [target, reveal] = useState(current);
  const [meta, setMeta] = useState<{ branch: string; root?: string }>();
  const [copied, setCopied] = useState('');
  const [menu, setMenu] = useState<{ path: string; top: number }>();
  const list = useRef<HTMLDivElement>(null);
  const { rows, pending, failed, truncated } = useFileTree(
    scope,
    expanded,
    revision,
    search,
  );
  const virtual = useVirtualizer({
    count: rows.length,
    getScrollElement: () => list.current,
    estimateSize: () => 30,
    overscan: 10,
    getItemKey: (i) => rows[i]?.path ?? i,
  });
  useEffect(() => {
    let active = true;
    const { projectId, workspaceId } = scope;
    if (workspaceId === projectId)
      void window.lure.projects
        .gitStatus(projectId)
        .then((status) => {
          if (active && status.state === 'repository')
            setMeta({ branch: status.branch });
        })
        .catch(() => {});
    else
      void window.lure.projects
        .workspaces(projectId)
        .then((info) => {
          const tree = info.worktrees.find((x) => x.id === workspaceId);
          if (active && tree) setMeta({ branch: tree.branch, root: tree.path });
        })
        .catch(() => {});
    return () => {
      active = false;
    };
  }, [scope]);
  useEffect(() => {
    select(current);
    if (!current) return;
    setExpanded((old) => new Set([...old, ...ancestors(current)]));
    reveal(current);
  }, [current]);
  useEffect(() => {
    if (!target || search) return;
    const index = rows.findIndex((row) => row.path === target);
    if (index >= 0) {
      virtual.scrollToIndex(index, { align: 'auto' });
      reveal(undefined);
    }
  }, [target, rows, search, virtual]);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(''), 1800);
    return () => clearTimeout(timer);
  }, [copied]);
  function toggle(path: string) {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (!next.delete(path)) next.add(path);
      return next;
    });
  }
  async function copy(path: string, absolute: boolean) {
    setMenu(undefined);
    const base = meta?.root ?? root;
    if (absolute && !base) {
      setCopied('工作目录不可用');
      return;
    }
    const separator = base?.includes('\\') ? '\\' : '/';
    const value = absolute
      ? `${base?.replace(/[\\/]$/, '')}${separator}${path.replaceAll('/', separator)}`
      : path;
    try {
      await navigator.clipboard.writeText(value);
      setCopied(absolute ? '已复制完整路径' : '已复制相对路径');
    } catch {
      setCopied('复制失败');
    }
  }
  return (
    <div
      className="file-explorer"
      id="files-panel"
      role="tabpanel"
      aria-labelledby="files-tab"
    >
      <div className="file-heading">
        <strong title={meta?.root ?? root}>{name}</strong>
        {meta && (
          <span title={meta.branch}>
            <GitBranch size={13} />
            {meta.branch}
          </span>
        )}
        <button
          type="button"
          className="workbench-icon"
          title="定位当前文件"
          disabled={!current}
          aria-label="定位当前文件"
          onClick={() => {
            setQuery('');
            select(current);
            setExpanded((old) => new Set([...old, ...ancestors(current)]));
            reveal(current);
          }}
        >
          <LocateFixed size={15} />
        </button>
        <button
          type="button"
          className="workbench-icon"
          title="刷新文件"
          aria-label="刷新文件"
          onClick={refresh}
        >
          <RefreshCw size={15} />
        </button>
      </div>
      <label className="files-search">
        <Search size={14} />
        <input
          type="search"
          placeholder="搜索文件名"
          aria-label="搜索文件名"
          maxLength={256}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setMenu(undefined);
            list.current?.scrollTo?.(0, 0);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setQuery('');
          }}
        />
      </label>
      <div
        className="files-scroll"
        ref={list}
        onScroll={() => setMenu(undefined)}
      >
        <div style={{ height: virtual.getTotalSize(), position: 'relative' }}>
          {virtual.getVirtualItems().map((row) => {
            const item = rows[row.index];
            if (!item) return null;
            const { path, directory, depth } = item;
            const isOpen = expanded.has(path);
            const Icon = isOpen ? FolderOpen : Folder;
            const Arrow = isOpen ? ChevronDown : ChevronRight;
            return (
              <button
                type="button"
                key={row.key}
                className="file-row"
                data-active={selected === path}
                aria-expanded={directory ? isOpen : undefined}
                aria-label={path}
                title={path}
                style={{
                  transform: `translateY(${row.start}px)`,
                  paddingLeft: 10 + depth * 15 + (directory ? 0 : 18),
                }}
                onClick={() => {
                  setMenu(undefined);
                  select(path);
                  if (directory) toggle(path);
                  else open(path);
                }}
                onDoubleClick={() => {
                  if (!directory) open(path, true);
                }}
                onContextMenu={(event) => {
                  event.preventDefault();
                  select(path);
                  setMenu({
                    path,
                    top: Math.max(
                      0,
                      Math.min(
                        event.currentTarget.getBoundingClientRect().bottom -
                          (list.current?.getBoundingClientRect().top ?? 0),
                        (list.current?.clientHeight ?? 0) - 84,
                      ),
                    ),
                  });
                }}
                onKeyDown={(e) => {
                  if (
                    directory &&
                    ((e.key === 'ArrowRight' && !isOpen) ||
                      (e.key === 'ArrowLeft' && isOpen))
                  ) {
                    e.preventDefault();
                    toggle(path);
                  }
                  if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                    e.preventDefault();
                    const next =
                      e.key === 'ArrowUp'
                        ? e.currentTarget.previousElementSibling
                        : e.currentTarget.nextElementSibling;
                    if (next instanceof HTMLElement) next.focus();
                  }
                }}
              >
                {directory ? (
                  <>
                    <Arrow size={12} />
                    <Icon size={15} />
                  </>
                ) : (
                  <FileIcon path={path} />
                )}
                <span>{search ? path : path.split('/').at(-1)}</span>
              </button>
            );
          })}
        </div>
        {!rows.length && !failed && (
          <p className="tool-empty">
            {pending ? '正在读取…' : search ? '没有匹配的文件' : '目录为空'}
          </p>
        )}
      </div>
      {menu && (
        <div
          role="toolbar"
          aria-label="路径操作"
          className="path-menu"
          style={{ top: menu.top + 86 }}
          onBlur={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget)) setMenu(undefined);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setMenu(undefined);
          }}
        >
          <button type="button" onClick={() => void copy(menu.path, true)}>
            <Copy size={14} />
            复制路径
          </button>
          <button type="button" onClick={() => void copy(menu.path, false)}>
            复制相对路径
          </button>
          <button
            type="button"
            aria-label="关闭菜单"
            onClick={() => setMenu(undefined)}
          >
            <X size={14} />
          </button>
        </div>
      )}
      {(copied || failed || offline || truncated) && (
        <p role="status" className="file-status">
          {copied ||
            (failed
              ? '部分目录无法读取，请刷新重试。'
              : offline
                ? '自动更新不可用，请手动刷新。'
                : '仅显示部分结果，请缩小搜索范围。')}
        </p>
      )}
    </div>
  );
}
