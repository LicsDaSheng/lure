import { ChevronRight } from 'lucide-react';
import { memo, useLayoutEffect, useRef, useState } from 'react';
import { Markdown } from '../../../../plugins/markdown/web';
import { useExpansion } from '../../../../plugins/tools/expansion';
import { thinking, thoughtIcon } from './progress';

export const ThoughtRow = memo(function ThoughtRow({
  id,
  text,
  streaming,
  expanded = false,
}: {
  id: string;
  text: string;
  streaming: boolean;
  expanded?: boolean;
}) {
  const autoOpen = expanded || streaming;
  const [open, setOpen] = useExpansion(`thought:${id}:${autoOpen}`, autoOpen);
  const [elapsed, setElapsed] = useState<number>();
  const start = useRef<number | undefined>(undefined);
  useLayoutEffect(() => {
    if (streaming) start.current = performance.now();
    const from = start.current;
    // 历史记录只有整条回复耗时，不能当作思考用时。
    if (from === undefined) return;
    const tick = () => setElapsed(performance.now() - from);
    tick();
    if (!streaming) return;
    const timer = setInterval(tick, 500);
    return () => clearInterval(timer);
  }, [streaming]);

  return (
    <article
      className="chat-thought"
      data-message-id={id}
      aria-label="模型思考"
    >
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
        {thoughtIcon}
        {streaming ? thinking.label : '思考过程'}
        {elapsed !== undefined && (
          <span title="本次界面观察到的思考用时">
            {elapsed < 1000 ? '< 1 秒' : `${(elapsed / 1000).toFixed(1)} 秒`}
          </span>
        )}
        <ChevronRight size={14} aria-hidden="true" />
      </button>
      {open && <Markdown className="chat-thought-text" text={text} />}
    </article>
  );
});
