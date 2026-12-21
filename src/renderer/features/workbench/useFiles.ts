import { useCallback, useEffect, useMemo, useState } from 'react';
import type { FileScope } from '../../../shared/files';

// 目录树和预览共享当前工作区的一份监听，最后一个消费者退出后注销。
export function useFiles(
  projectId: string,
  workspaceId: string | undefined,
  enabled: boolean,
) {
  const scope = useMemo<FileScope | undefined>(
    () => (workspaceId ? { projectId, workspaceId } : undefined),
    [projectId, workspaceId],
  );
  const [revision, setRevision] = useState(0);
  const [offline, setOffline] = useState(false);
  const refresh = useCallback(() => setRevision((n) => n + 1), []);
  useEffect(() => {
    if (!scope || !enabled) return;
    setOffline(false);
    const off = window.lure.files.watch(scope, refresh, () => setOffline(true));
    window.addEventListener('focus', refresh);
    return () => {
      off();
      window.removeEventListener('focus', refresh);
    };
  }, [scope, enabled, refresh]);
  return { scope, revision, refresh, offline };
}
