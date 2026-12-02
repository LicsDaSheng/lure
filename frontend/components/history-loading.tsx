import { LoaderCircle } from "lucide-react";

export function HistoryLoading() {
  return (
    <div role="status" aria-label="加载历史对话" className="history-loading">
      <LoaderCircle
        className="history-loading-spinner"
        size={16}
        aria-hidden="true"
      />
      <span>正在加载历史对话…</span>
    </div>
  );
}
