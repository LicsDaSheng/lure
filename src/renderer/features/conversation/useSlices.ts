import { useMemo, useSyncExternalStore } from 'react';
import type { Slice } from './conversation-model';

// A group observes one consistent frame, even when several cells change together.
export function useSlices<T>(slots: Slice<T>[]) {
  const group = useMemo(() => {
    let snapshot = slots.map((slot) => slot.read());
    return {
      subscribe(listener: () => void) {
        const off = slots.map((slot) => slot.subscribe(listener));
        return () => {
          for (const release of off) release();
        };
      },
      read() {
        if (slots.some((slot, i) => slot.read() !== snapshot[i]))
          snapshot = slots.map((slot) => slot.read());
        return snapshot;
      },
    };
  }, [slots]);
  return useSyncExternalStore(group.subscribe, group.read);
}
