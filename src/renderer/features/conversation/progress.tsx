import { LoaderCircle, Sparkles, WandSparkles } from 'lucide-react';
import type { ReactElement } from 'react';
import type { Layout } from './conversation-model';

export type Progress = { label: string; icon: ReactElement };

export const thoughtIcon = (
  <Sparkles size={15} className="chat-thought-icon" aria-hidden="true" />
);
export const busyIcon = (
  <LoaderCircle size={15} className="work-spin" aria-hidden="true" />
);
export const thinking = { label: '正在思考…', icon: thoughtIcon };
const generating = {
  label: '正在生成…',
  icon: (
    <WandSparkles
      size={15}
      className="chat-generating-icon"
      aria-hidden="true"
    />
  ),
};
const stopping = { label: '正在停止…', icon: busyIcon };
const discarding = { label: '正在放弃任务…', icon: busyIcon };
const resuming = { label: '正在恢复…', icon: busyIcon };

export function progressFor(run: Layout): Progress {
  if (run.stopping) return stopping;
  if (run.action === 'discard') return discarding;
  if (run.action === 'resume') return resuming;
  return generating;
}
