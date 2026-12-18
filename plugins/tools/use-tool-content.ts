import { useCallback, useEffect, useState } from 'react';
import type { DetailRef, LoadToolDetail, ToolChunk } from './contract';

// No preview means a lazy first page (write/image). A preview can be live, so don't
// freeze it into state: only immutable pages read from a committed entry are cached.
export function useToolContent(
  ref: DetailRef | undefined,
  load: LoadToolDetail | undefined,
  preview?: string,
) {
  const [page, setPage] = useState<ToolChunk>();
  const [state, setState] = useState<'loading' | 'failed'>();
  const { entryId, callId, kind } = ref ?? {};
  const request = useCallback(
    async (previous: string) => {
      if (!load || entryId === undefined || callId === undefined)
        throw Error('没有可用的记录');
      const next = await load({
        ref: { entryId, callId, ...(kind && { kind }) },
        offset: previous.length,
      });
      if (next.calls) throw Error('工具详情类型不匹配');
      return {
        ...next,
        code: kind === 'bash' ? next.code + previous : previous + next.code,
      };
    },
    [load, entryId, callId, kind],
  );
  const initial = preview === undefined && !!ref;
  useEffect(() => {
    if (!initial) return;
    let active = true;
    setState('loading');
    void request('').then(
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
  }, [initial, request]);
  const code = page?.code ?? preview ?? '';
  const more = page?.truncated ?? !!ref;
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
    code,
    image: page?.image,
    more,
    state,
    fetchMore,
    waiting: initial && !page,
  };
}
export type ToolContent = ReturnType<typeof useToolContent>;
