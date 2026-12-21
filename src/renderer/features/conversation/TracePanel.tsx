import { createContext, type Ref } from 'react';
import type { TraceProps } from './TraceView';
import './trace.css';

export const TraceOutlet = createContext<
  | (Pick<TraceProps, 'openFile' | 'locate'> & {
      target: HTMLElement;
      sessionId: string;
    })
  | null
>(null);

export function TracePanel({
  target,
  title,
  linked,
}: {
  target: Ref<HTMLDivElement>;
  title: string;
  linked: boolean;
}) {
  return (
    <div
      id="trace-panel"
      role="tabpanel"
      aria-labelledby="trace-tab"
      className="trace-panel"
    >
      {linked ? (
        <>
          <div className="trace-title" title={title}>
            {title}
          </div>
          <div className="trace-slot" ref={target} />
        </>
      ) : (
        <p className="trace-empty">暂无关联对话</p>
      )}
    </div>
  );
}
