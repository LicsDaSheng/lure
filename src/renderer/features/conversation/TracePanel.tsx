import { X } from 'lucide-react';
import { createContext, type ReactNode, useLayoutEffect, useRef } from 'react';
import './trace.css';

export type TraceControls = {
  title: string;
  close: () => void;
  openFile?: (path: string) => void;
  locate?: (turn: string) => void;
};
export const TraceContext = createContext<TraceControls | null>(null);

export function TracePanel({
  title,
  close,
  back,
  children,
}: Pick<TraceControls, 'title' | 'close'> & {
  back?: () => void;
  children: ReactNode;
}) {
  const button = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    button.current?.focus({ preventScroll: true });
  }, []);
  return (
    <section
      className="trace-panel"
      aria-label="轨迹"
      onKeyDown={(event) => {
        if (
          event.key === 'Escape' &&
          !event.defaultPrevented &&
          !event.nativeEvent.isComposing &&
          event.target instanceof Element &&
          !event.target.closest('dialog')
        ) {
          event.preventDefault();
          (back ?? close)();
        }
      }}
    >
      <header className="trace-header">
        <strong>轨迹</strong>
        <span className="trace-title" title={title}>
          {title}
        </span>
        <button
          ref={button}
          className="trace-close"
          type="button"
          title="关闭轨迹 (Esc)"
          aria-label="关闭轨迹"
          onClick={close}
        >
          <X size={17} aria-hidden="true" />
        </button>
      </header>
      <div className="trace-view">{children}</div>
    </section>
  );
}
