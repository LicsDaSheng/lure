import { useEffect, useRef, useState } from 'react';
import type { ModelSnapshot } from '../../../shared/models';

export function useModelSnapshot() {
  const [data, setData] = useState<ModelSnapshot>();
  const [loadError, setLoadError] = useState(false);
  const reload = useRef<() => void>(() => {});
  useEffect(() => {
    let active = true;
    let revision = 0;
    const read = () => {
      const number = ++revision;
      void window.lure.models
        .get()
        .then((snapshot) => {
          if (active && number === revision) {
            setData(snapshot);
            setLoadError(false);
          }
        })
        .catch(() => {
          if (active && number === revision) setLoadError(true);
        });
    };
    reload.current = read;
    const off = window.lure.models.subscribe(read);
    read();
    return () => {
      active = false;
      reload.current = () => {};
      off();
    };
  }, []);
  return { data, loadError, reload: () => reload.current() };
}
