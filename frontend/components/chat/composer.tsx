import { useLayoutEffect, useRef, type ReactNode } from "react";
import { ArrowUp, Folder, Square } from "lucide-react";
export function ChatComposer({
  draft,
  path,
  active,
  ready,
  busy,
  alive,
  onDraft,
  onSend,
  onStop,
  modelPicker,
  notice,
  steerError,
}: {
  notice?: string;
  steerError?: string;
  modelPicker?: ReactNode;
  draft: string;
  path: string;
  active: boolean;
  ready: boolean;
  busy: boolean;
  alive: boolean;
  onDraft: (text: string) => void;
  onSend: () => void;
  onStop: () => void;
}) {
  const input = useRef<HTMLTextAreaElement>(null);
  const canSend = ready && !!draft.trim();
  const sendLabel = busy ? "发送补充消息" : "发送";
  useLayoutEffect(() => {
    const node = input.current;
    if (!node || !active) return;
    node.style.height = "0px";
    node.style.height = Math.min(200, Math.max(64, node.scrollHeight)) + "px";
  }, [draft, active]);
  useLayoutEffect(() => {
    if (active) input.current?.focus();
  }, [active]);
  return (
    <div className="chat-composer-shell">
      <div
        className="chat-composer-context"
        role="group"
        aria-label="当前项目与状态"
      >
        <span className="flex min-w-0 items-center gap-1.5" title={path}>
          <Folder size={12} className="shrink-0" />
          <span className="truncate">
            {path.split(/[\\/]/).filter(Boolean).at(-1) || path}
          </span>
        </span>
        {notice && (
          <span
            role="status"
            className="ml-auto min-w-0 text-right break-words"
          >
            {notice}
          </span>
        )}
      </div>
      {steerError && (
        <p role="alert" className="break-words px-2 pb-2 text-xs text-error">
          {steerError}
        </p>
      )}
      <form
        className="chat-composer"
        aria-label="消息输入区"
        onSubmit={(event) => {
          event.preventDefault();
          if (canSend) onSend();
        }}
      >
        <textarea
          ref={input}
          data-chat-input
          aria-label="发送给 Pi 的消息"
          placeholder={
            busy ? "补充当前任务的要求…" : "向 Pi 提问，或描述你想完成的任务…"
          }
          className="chat-composer-input"
          rows={2}
          value={draft}
          onChange={(event) => onDraft(event.target.value)}
          onKeyDown={(event) => {
            if (
              event.key === "Enter" &&
              !event.shiftKey &&
              !event.nativeEvent.isComposing &&
              event.nativeEvent.keyCode !== 229
            ) {
              event.preventDefault();
              if (canSend) onSend();
            }
          }}
        />
        <div className="chat-composer-controls">
          {modelPicker ?? (
            <span className="chat-provider-label">
              <span className="size-1.5 rounded-full bg-current opacity-50" />
              Pi
              <span className="font-normal text-muted-foreground">
                本地运行
              </span>
            </span>
          )}
          <div className="chat-composer-actions">
            {busy && (
              <button
                type="button"
                className="chat-submit chat-stop"
                aria-label="停止"
                title="停止生成"
                disabled={!alive}
                onClick={onStop}
              >
                <Square size={13} fill="currentColor" />
              </button>
            )}
            <button
              type="submit"
              className="chat-submit"
              aria-label={sendLabel}
              title={busy ? sendLabel : "发送消息"}
              disabled={!canSend}
            >
              <ArrowUp size={17} />
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
