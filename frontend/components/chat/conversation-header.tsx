import { ChevronLeft, X } from "lucide-react";
import { Button } from "../ui/button";

export function ConversationHeader({
  title,
  project,
  path,
  status,
  onBack,
  onClose,
  closing,
}: {
  title: string;
  project: string;
  path: string;
  status: string;
  onBack?: () => void;
  onClose?: () => void;
  closing?: boolean;
}) {
  return (
    <header className="conversation-header">
      <div className="conversation-identity">
        {onBack ? (
          <button
            type="button"
            className="conversation-project"
            aria-label={`返回项目 ${project}`}
            title={`返回项目 · ${path}`}
            onClick={onBack}
          >
            <ChevronLeft size={14} aria-hidden="true" />
            <span>{project}</span>
          </button>
        ) : (
          <span className="conversation-project" title={`项目目录 · ${path}`}>
            {project}
          </span>
        )}
        <h1 title={title}>{title}</h1>
      </div>
      <span className="conversation-status">{status}</span>
      {onClose && (
        <Button
          variant="ghost"
          size="icon"
          aria-label="关闭会话"
          title="关闭会话连接"
          disabled={closing}
          onClick={onClose}
        >
          <X aria-hidden="true" />
        </Button>
      )}
    </header>
  );
}
