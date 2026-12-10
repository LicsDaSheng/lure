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
}: {
  notice?: string;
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
      <form
        className="chat-composer"
        aria-label="消息输入区"
        onSubmit={(event) => {
          event.preventDefault();
          onSend();
        }}
      >
        <textarea
          ref={input}
          data-chat-input
          aria-label="发送给 Pi 的消息"
          placeholder="向 Pi 提问，或描述你想完成的任务…"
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
              onSend();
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
          <button
            type={busy ? "button" : "submit"}
            className="chat-submit"
            aria-label={busy ? "停止" : "发送"}
            title={busy ? "停止生成" : "发送消息"}
            disabled={busy ? !alive : !ready || !draft.trim()}
            onClick={busy ? onStop : undefined}
          >
            {busy ? (
              <Square size={13} fill="currentColor" />
            ) : (
              <ArrowUp size={17} />
            )}
          </button>
        </div>
      </form>
    </div>
  );
}
