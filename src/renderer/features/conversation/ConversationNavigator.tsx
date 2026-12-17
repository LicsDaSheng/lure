import {
  memo,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { ConversationModel } from './conversation-model';
import { type NavigationTurn, navigationTurns } from './navigator-model';
import { useConversationNavigator } from './useConversationNavigator';
import './navigator.css';

type Props = {
  log: RefObject<HTMLDivElement | null>;
  onJump: (id: string) => void;
};

export const ConversationNavigator = memo(function ConversationNavigator({
  model,
  ...props
}: Props & { model: ConversationModel }) {
  const layout = useSyncExternalStore(
    model.layout.subscribe,
    model.layout.read,
  );
  const turns = useMemo(() => navigationTurns(layout), [layout]);
  return turns.length >= 3 ? <Scale {...props} turns={turns} /> : null;
});

function Scale({ log, turns, onJump }: Props & { turns: NavigationTurn[] }) {
  const current = useConversationNavigator(log, turns);
  const index = turns.findIndex((turn) => turn.id === current);
  const rail = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLButtonElement>(null);
  const timer = useRef<number>(undefined);
  const [previewId, setPreviewId] = useState<string>();
  const preview = turns.find((turn) => turn.id === previewId);

  useEffect(() => {
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      window.clearTimeout(timer.current);
      setPreviewId(undefined);
    };
    window.addEventListener('keydown', onEscape);
    return () => {
      window.removeEventListener('keydown', onEscape);
      window.clearTimeout(timer.current);
    };
  }, []);

  function enter(id: string) {
    window.clearTimeout(timer.current);
    if (preview) setPreviewId(id);
    else timer.current = window.setTimeout(() => setPreviewId(id), 120);
  }
  function leave() {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setPreviewId(undefined), 180);
  }
  function jump(id: string) {
    window.clearTimeout(timer.current);
    setPreviewId(undefined);
    onJump(id);
  }

  useLayoutEffect(() => {
    const list = rail.current;
    const tick = list?.children[index];
    if (!list || !(tick instanceof HTMLElement)) return;
    const reveal = () => {
      if (list.matches(':hover')) return;
      const end = tick.offsetTop + tick.offsetHeight;
      if (tick.offsetTop < list.scrollTop) list.scrollTop = tick.offsetTop;
      else if (end > list.scrollTop + list.clientHeight)
        list.scrollTop = end - list.clientHeight;
    };
    reveal();
    if (typeof ResizeObserver === 'undefined') return;
    const resize = new ResizeObserver(reveal);
    resize.observe(list);
    return () => resize.disconnect();
  }, [index]);

  useLayoutEffect(() => {
    const list = rail.current;
    const button = card.current;
    const viewport = list?.parentElement;
    const tick = list?.querySelector<HTMLElement>('[data-preview]');
    if (!preview || !list || !button || !viewport || !tick) return;
    const position = () => {
      const center =
        list.offsetTop +
        tick.offsetTop +
        tick.offsetHeight / 2 -
        list.scrollTop;
      const max = viewport.clientHeight - button.offsetHeight - 8;
      button.style.top = `${Math.max(8, Math.min(center - button.offsetHeight / 2, max))}px`;
    };
    position();
    const resize =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(position)
        : undefined;
    resize?.observe(viewport);
    resize?.observe(button);
    list.addEventListener('scroll', position);
    return () => {
      resize?.disconnect();
      list.removeEventListener('scroll', position);
    };
  }, [preview]);

  return (
    <nav className="conversation-navigator" aria-label="对话导航">
      <div className="navigator-scale" ref={rail}>
        {turns.map(({ id, number, question }, i) => (
          <button
            key={id}
            type="button"
            className="navigator-tick"
            aria-label={`跳转到第 ${number} 轮：${question.slice(0, 80)}`}
            aria-current={i === index ? 'location' : undefined}
            data-distance={Math.min(Math.abs(i - index), 4)}
            data-preview={previewId === id || undefined}
            onMouseEnter={() => enter(id)}
            onMouseLeave={leave}
            onClick={() => jump(id)}
          />
        ))}
      </div>
      {preview && (
        <button
          type="button"
          className="navigator-preview"
          ref={card}
          onMouseEnter={() => window.clearTimeout(timer.current)}
          onMouseLeave={leave}
          onClick={() => jump(preview.id)}
        >
          <span className="navigator-question">{preview.question}</span>
          {preview.answer ? (
            <span className="navigator-answer">
              <ReactMarkdown
                allowedElements={[]}
                unwrapDisallowed
                skipHtml
                remarkPlugins={[remarkGfm]}
              >
                {preview.answer.slice(0, 2048)}
              </ReactMarkdown>
            </span>
          ) : preview.generating ? (
            <span className="navigator-answer">正在生成…</span>
          ) : null}
        </button>
      )}
    </nav>
  );
}
