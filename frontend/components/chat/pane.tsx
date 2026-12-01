import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
} from "react";
import { ArrowDown, MessageSquare, RotateCcw, X } from "lucide-react";
import type { ChatSessions } from "../../lib/chat";
import { Button } from "../ui/button";
import { ChatTimeline } from "./timeline";
import { ChatComposer } from "./composer";
import { SessionHistory } from "./session-list";
import { ReadingContext } from "./reading-state";
import { ExtensionRequest } from "./extension-request";
export function ChatPane({
  path,
  active,
  sessions,
  onClose,
  onError,
}: {
  path: string;
  active: boolean;
  sessions: ChatSessions;
  onClose: () => void;
  onError: (message: string) => void;
}) {
  const [, refresh] = useReducer((n) => n + 1, 0);
  const [away, setAway] = useState(false);
  const viewport = useRef<HTMLDivElement>(null);

  const following = useRef(true);
  const inspectionFrame = useRef(0);
  useEffect(() => () => cancelAnimationFrame(inspectionFrame.current), []);
  const visible = useRef(active);
  visible.current = active;
  useEffect(() => {
    const unsubscribe = sessions.subscribe(path, refresh);
    void sessions.open(path);
    return unsubscribe;
  }, [path, sessions]);
  const session = sessions.get(path);
  const reading = session?.reading;
  const currentReading = useRef(reading);
  useLayoutEffect(() => {
    currentReading.current = reading;
    following.current = reading?.following ?? true;
    if (viewport.current) viewport.current.scrollTop = reading?.top ?? 0;
    setAway(!following.current);
  }, [reading]);
  useEffect(() => {
    const refreshHistory = () => {
      if (active) void sessions.refreshHistory(path);
    };
    window.addEventListener("focus", refreshHistory);
    if (active) refreshHistory();
    return () => window.removeEventListener("focus", refreshHistory);
  }, [active, sessions, path]);
  const scrollBottom = useCallback(() => {
    if (viewport.current)
      viewport.current.scrollTop = viewport.current.scrollHeight;
    following.current = true;
    if (currentReading.current) {
      currentReading.current.following = true;
      currentReading.current.top = viewport.current?.scrollTop ?? 0;
    }
    setAway(false);
  }, []);
  useEffect(() => {
    if (!viewport.current || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (visible.current && following.current) scrollBottom();
    });
    observer.observe(viewport.current);
    return () => observer.disconnect();
  }, [scrollBottom]);
  useLayoutEffect(() => {
    if (active && following.current) scrollBottom();
  }, [active, session?.items, session?.requests.length, scrollBottom]);

  const retryMessage = useCallback(
    (text: string) => {
      sessions.setDraft(path, text);
      viewport.current?.parentElement
        ?.querySelector<HTMLTextAreaElement>("[data-chat-input]")
        ?.focus();
    },
    [path, sessions],
  );
  const send = () => {
    const text = session?.draft ?? "";
    following.current = true;
    void sessions.prompt(path, text);
  };
  const ready = session?.status === "ready";
  const busy = session?.busy === true;
  return (
    <section
      aria-label="Pi 对话"
      aria-hidden={!active}
      className={
        active
          ? "chat-workspace absolute inset-0 flex min-w-0 flex-col"
          : "hidden"
      }
    >
      <div className="flex h-10 shrink-0 items-center gap-2 px-5 text-xs text-muted-foreground">
        <MessageSquare size={14} />
        <span>对话模式</span>
        <span className="ml-auto">
          {session?.requests.length
            ? "等待回应"
            : busy
              ? "Pi 正在工作"
              : ready
                ? "就绪"
                : session?.status === "starting"
                  ? "正在启动…"
                  : session?.status === "loading"
                    ? "正在恢复对话…"
                    : session?.status === "stopping"
                      ? "正在关闭…"
                      : session?.status === "exited"
                        ? "Pi 已退出"
                        : "连接异常"}
        </span>
        <Button
          variant="ghost"
          size="icon"
          title="关闭项目工作区"
          aria-label="关闭对话并返回首页"
          onClick={onClose}
        >
          <X />
        </Button>
      </div>
      <div className="chat-body">
        <SessionHistory path={path} session={session} sessions={sessions} />
        <div className="chat-main">
          <div
            ref={viewport}
            className="chat-viewport min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-6"
            onClickCapture={(event) => {
              if (
                !(event.target instanceof Element) ||
                !event.target.closest("[data-chat-disclosure]")
              )
                return;
              const element = viewport.current;
              if (!element) return;
              const top = element.scrollTop;
              following.current = false;
              if (reading) {
                reading.top = top;
                reading.following = false;
              }
              cancelAnimationFrame(inspectionFrame.current);
              inspectionFrame.current = requestAnimationFrame(() => {
                if (!visible.current) return;
                element.scrollTop = top;
                following.current =
                  element.scrollHeight -
                    element.scrollTop -
                    element.clientHeight <
                  48;
                if (reading) {
                  reading.top = element.scrollTop;
                  reading.following = following.current;
                }
                setAway(!following.current);
              });
            }}
            onScroll={() => {
              const element = viewport.current;
              if (!element) return;
              following.current =
                element.scrollHeight -
                  element.scrollTop -
                  element.clientHeight <
                48;
              if (reading) {
                reading.top = element.scrollTop;
                reading.following = following.current;
              }
              setAway(!following.current);
            }}
          >
            <div className="mx-auto w-full max-w-[46rem]">
              {!session?.items.length && (
                <div className="flex min-h-52 flex-col items-center justify-center gap-3 text-muted-foreground">
                  <MessageSquare size={28} strokeWidth={1} />
                  <p className="text-xl font-medium text-foreground">
                    今天想完成什么？
                  </p>
                  <p className="max-w-md text-center text-xs leading-6">
                    Pi 在当前项目中运行。消息与工具结果显示在这里，原生 TUI
                    扩展请使用终端模式。
                  </p>
                </div>
              )}
              <ReadingContext.Provider value={reading}>
                <ChatTimeline
                  key={session?.sessionKey}
                  items={session?.items ?? []}
                  path={path}
                  onError={onError}
                  onRetry={retryMessage}
                />
              </ReadingContext.Provider>
              {busy && (
                <div
                  role="status"
                  className="my-4 flex items-center gap-2 text-xs text-muted-foreground"
                >
                  <span className="size-1.5 rounded-full bg-primary" />
                  Pi 正在处理…
                </div>
              )}
              {session?.requests.map((request) => (
                <ExtensionRequest
                  key={request.id}
                  request={request}
                  onRespond={(response) =>
                    sessions.respond(path, request.id, response)
                  }
                />
              ))}
            </div>
          </div>
          <div className="chat-composer-dock relative shrink-0 px-4 pb-3 pt-2 sm:px-6">
            {away && (
              <Button
                className="absolute -top-9 left-1/2 -translate-x-1/2"
                variant="outline"
                size="sm"
                onClick={scrollBottom}
              >
                <ArrowDown />
                回到最新消息
              </Button>
            )}
            <div className="mx-auto max-w-[46rem]">
              {session?.notice && (
                <p
                  role="status"
                  className="mb-2 text-xs leading-5 text-muted-foreground"
                >
                  {session.notice}
                </p>
              )}
              {(session?.error || session?.status === "exited") && (
                <div
                  role="alert"
                  className="mb-3 rounded-lg border bg-card p-3 text-xs leading-5"
                >
                  <p className="break-words">
                    {session.error || `Pi 已退出，退出码 ${session.code}`}
                  </p>
                  <Button
                    className="mt-2"
                    variant="outline"
                    size="sm"
                    disabled={session.status === "stopping"}
                    onClick={() =>
                      void sessions
                        .restart(path)
                        .catch((error) => onError(String(error)))
                    }
                  >
                    <RotateCcw />
                    重新连接
                  </Button>
                </div>
              )}
              <ChatComposer
                path={path}
                active={active}
                draft={session?.draft ?? ""}
                ready={ready}
                busy={busy || !!session?.requests.length}
                alive={!!session?.alive && !session?.operation}
                onDraft={(value) => sessions.setDraft(path, value)}
                onSend={send}
                onStop={() => void sessions.abort(path)}
              />
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
