import { type ContextType, type ReactNode, useContext } from 'react';
import { OpenAgent } from '../../../../plugins/subagents/web';
import { LibraryContext } from '../library/References';
import { LoadImage } from './ChatImages';
import { type TraceProps, TraceView } from './TraceView';
import './trace.css';

export function ConversationViews({
  children,
  openAgent,
  loadImage,
  ...props
}: TraceProps & {
  children: ReactNode;
  openAgent?: (id: number) => void;
  loadImage: ContextType<typeof LoadImage>;
}) {
  const tracing = !!useContext(LibraryContext)?.tracing;
  return (
    <>
      {/* Keep the log laid out so its scroll anchor, open steps and draft survive inspection. */}
      <div
        className="conversation-body"
        role="tabpanel"
        id="chat-panel"
        aria-labelledby="chat-tab"
        inert={tracing}
        aria-hidden={tracing}
      >
        <OpenAgent.Provider value={openAgent}>{children}</OpenAgent.Provider>
      </div>
      <div
        className="trace-panel"
        role="tabpanel"
        id="trace-panel"
        aria-labelledby="trace-tab"
        hidden={!tracing}
      >
        {tracing && (
          <LoadImage.Provider value={loadImage}>
            <TraceView {...props} />
          </LoadImage.Provider>
        )}
      </div>
    </>
  );
}
