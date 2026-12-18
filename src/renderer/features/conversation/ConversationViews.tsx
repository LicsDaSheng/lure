import { type ContextType, type ReactNode, useContext } from 'react';
import { LibraryContext } from '../library/References';
import { LoadImage } from './ChatImages';
import { type TraceProps, TraceView } from './TraceView';
import './trace.css';

export function ConversationViews({
  children,
  loadImage,
  ...props
}: TraceProps & {
  children: ReactNode;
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
        {children}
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
