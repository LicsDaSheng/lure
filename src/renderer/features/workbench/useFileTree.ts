import { useEffect, useMemo, useRef, useState } from 'react';
import type { FileEntry, FileListing, FileScope } from '../../../shared/files';

type Row = FileEntry & { depth: number };
type Status = { revision: number; listing?: FileListing; failed?: boolean };
export function ancestors(path?: string) {
  const parts = path?.split('/') ?? [];
  return parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join('/'));
}
export function useFileTree(
  scope: FileScope,
  expanded: Set<string>,
  revision: number,
  search: string,
) {
  const cache = useRef(new Map<string, Status>());
  const [updated, redraw] = useState(0);
  const [result, setResult] = useState<{
    query: string;
    listing?: FileListing;
    failed?: boolean;
  }>();
  useEffect(() => {
    let live = true;
    if (search) {
      const timer = setTimeout(() => {
        void window.lure.files.search(scope, search).then(
          (listing) => {
            if (live) setResult({ query: search, listing });
          },
          () => {
            if (live) setResult({ query: search, failed: true });
          },
        );
      }, 220);
      return () => {
        live = false;
        clearTimeout(timer);
      };
    }
    const dirs = ['', ...expanded].filter(
      (path) => cache.current.get(path)?.revision !== revision,
    );
    async function load() {
      while (live && dirs.length) {
        const path = dirs.shift();
        if (path === undefined) return;
        try {
          const listing = await window.lure.files.list(scope, path);
          if (!live) return;
          cache.current.set(path, { revision, listing });
        } catch {
          if (!live) return;
          cache.current.set(path, { revision, failed: true });
        }
        redraw((n) => n + 1);
      }
    }
    for (let i = 0; i < 4; i++) void load();
    return () => {
      live = false;
    };
  }, [scope, expanded, revision, search]);
  return useMemo(() => {
    const rows: Row[] = [];
    let pending = false,
      failed = false,
      truncated = false;
    function visit(data: Omit<Status, 'revision'> | undefined, depth: number) {
      if (!data) {
        pending = true;
        return;
      }
      if (data.failed) failed = true;
      if (data.listing?.truncated) truncated = true;
      for (const item of data.listing?.entries ?? []) {
        rows.push({ ...item, depth });
        if (!search && item.directory && expanded.has(item.path))
          visit(cache.current.get(item.path), depth + 1);
      }
    }
    visit(
      search
        ? result?.query === search
          ? result
          : undefined
        : cache.current.get(''),
      0,
    );
    return { rows, pending, failed, truncated, updated };
  }, [expanded, search, result, updated]);
}
