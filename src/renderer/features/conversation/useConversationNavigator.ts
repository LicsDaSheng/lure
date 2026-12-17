import { type RefObject, useEffect, useState } from 'react';
import type { NavigationTurn } from './navigator-model';

export function atBottom(box: HTMLElement) {
  return box.scrollHeight - box.clientHeight - box.scrollTop <= 1;
}

export function useConversationNavigator(
  log: RefObject<HTMLDivElement | null>,
  turns: NavigationTurn[],
) {
  const [current, setCurrent] = useState(turns.at(-1)?.id);
  useEffect(() => {
    const box = log.current;
    if (!box) return;
    const ids = new Set(turns.map((turn) => turn.id));
    const sections = Array.from(
      box.querySelectorAll<HTMLElement>('.chat-turn[data-turn-id]'),
    ).filter((section) => ids.has(section.dataset.turnId ?? ''));
    let observer: IntersectionObserver | undefined;
    let bottom = false;
    let line = 0;
    const read = () => {
      bottom = atBottom(box);
      if (bottom) {
        setCurrent(sections.at(-1)?.dataset.turnId);
        return;
      }
      // Pick the last question above the line, including when the line is in a gap.
      let low = 0;
      let high = sections.length;
      const y = box.scrollTop + line;
      while (low < high) {
        const mid = (low + high) >>> 1;
        if ((sections[mid]?.offsetTop ?? 0) <= y) low = mid + 1;
        else high = mid;
      }
      setCurrent(sections[Math.max(0, low - 1)]?.dataset.turnId);
    };
    const observe = () => {
      observer?.disconnect();
      const height = box.clientHeight;
      line = Math.round(height * 0.18);
      if (height && typeof IntersectionObserver !== 'undefined') {
        observer = new IntersectionObserver(read, {
          root: box,
          rootMargin: `0px 0px ${line - height}px 0px`,
        });
        for (const section of sections) observer.observe(section);
      }
      read();
    };
    // Multiple short turns may fit below the reading line without crossing it.
    const scroll = () => {
      if (!observer || atBottom(box) !== bottom) read();
    };
    observe();
    const resize =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(observe)
        : undefined;
    resize?.observe(box);
    box.addEventListener('scroll', scroll);
    return () => {
      box.removeEventListener('scroll', scroll);
      observer?.disconnect();
      resize?.disconnect();
    };
  }, [log, turns]);
  return current;
}
