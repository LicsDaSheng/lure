import { type ContextType, type ReactNode, useContext } from 'react';
import { OpenAgent } from '../../../../plugins/subagents/web';
import { LoadImage } from './ChatImages';
import { TraceContext } from './TracePanel';
import { type TraceProps, TraceView } from './TraceView';

// 在内容改变高度前中止自动跟随，避免展开的开头滚出视口。
export function isTranscriptControl(target: EventTarget) {
  return (
    target instanceof Element &&
    target.closest(
      '.work-entry,.work-activity,.chat-thought,.chat-compaction,.agent-tasks [aria-expanded],.agent-message [aria-expanded]',
    )
  );
}

// 轨迹覆盖当前主、子对话，不卸载原消息和输入框，保留滚动位置与展开状态。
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
  const trace = useContext(TraceContext);
  return (
    <>
      <div
        className="conversation-body"
        id="chat-panel"
        inert={!!trace}
        aria-hidden={!!trace}
      >
        <OpenAgent.Provider value={openAgent}>{children}</OpenAgent.Provider>
      </div>
      {trace && (
        <LoadImage.Provider value={loadImage}>
          <TraceView {...props} {...trace} />
        </LoadImage.Provider>
      )}
    </>
  );
}
