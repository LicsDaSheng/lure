import { type ContextType, type ReactNode, useContext } from 'react';
import { createPortal } from 'react-dom';
import { OpenAgent } from '../../../../plugins/subagents/web';
import { LoadImage } from './ChatImages';
import { TraceOutlet } from './TracePanel';
import { type TraceProps, TraceView } from './TraceView';

// 主、子对话共用同一个出口，各自保留模型、图片、分页与工具详情的读取边界。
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
  const outlet = useContext(TraceOutlet);
  return (
    <>
      <div className="conversation-body" id="chat-panel">
        <OpenAgent.Provider value={openAgent}>{children}</OpenAgent.Provider>
      </div>
      {outlet &&
        createPortal(
          <LoadImage.Provider value={loadImage}>
            <TraceView
              key={outlet.sessionId}
              {...props}
              openFile={outlet.openFile}
              locate={outlet.locate}
            />
          </LoadImage.Provider>,
          outlet.target,
        )}
    </>
  );
}
