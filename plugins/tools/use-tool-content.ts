import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
} from 'react';
import type { DetailRef, LoadToolDetail, ToolChunk } from './contract';

export const FullToolContent = createContext(false);

// No preview means a lazy first page (write/image). A preview can be live, so don't
// freeze it into state: only immutable pages read from a committed entry are cached.
export function useToolContent(
  ref: DetailRef | undefined,
  load: LoadToolDetail | undefined,
  preview?: string,
) {
  const { entryId, callId, kind } = ref ?? {};
  const loadPage = useCallback(
    (offset: number) => {
      if (!load || entryId === undefined || callId === undefined)
        throw Error('没有可用的记录');
      return load({ ref: { entryId, callId, ...(kind && { kind }) }, offset });
    },
    [load, entryId, callId, kind],
  );
  return usePagedContent(ref && loadPage, preview, kind === 'bash');
}

export function usePagedContent(
  loadPage?: (offset: number) => Promise<ToolChunk>,
  preview?: string,
  fromEnd = false,
) {
  const full = useContext(FullToolContent);
  const [page, setPage] = useState<ToolChunk>();
  const [state, setState] = useState<'loading' | 'failed'>();
  const request = useCallback(
    async (previous: string) => {
      if (!loadPage) throw Error('没有可用的记录');
      const next = await loadPage(previous.length);
      if (next.calls) throw Error('工具详情类型不匹配');
      return {
        ...next,
        code: fromEnd ? next.code + previous : previous + next.code,
      };
    },
    [loadPage, fromEnd],
  );
  // 详情面板打开时先补一页预览，超大输出仍分段读取，不一次拉完整个文件。
  const initial = preview === undefined && !!loadPage;
  const start = initial ? '' : full && loadPage ? preview : undefined;
  useEffect(() => {
    if (start === undefined) return;
    let active = true;
    setState('loading');
    void request(start).then(
      (next) => {
        if (active) {
          setPage(next);
          setState(undefined);
        }
      },
      () => {
        if (active) setState('failed');
      },
    );
    return () => {
      active = false;
    };
  }, [start, request]);
  const code = page?.code ?? preview ?? '';
  const more = page?.truncated ?? !!loadPage;
  async function fetchMore() {
    if (!more || state === 'loading') return;
    setState('loading');
    try {
      setPage(await request(code));
      setState(undefined);
      return true;
    } catch {
      setState('failed');
      return false;
    }
  }
  return {
    full,
    code,
    image: page?.image,
    more,
    state,
    fetchMore,
    waiting: initial && !page,
  };
}
export type ToolContent = ReturnType<typeof useToolContent>;
