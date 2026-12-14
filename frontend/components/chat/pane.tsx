import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
} from "react";
import { ArrowDown, Ellipsis, RotateCcw } from "lucide-react";
import type { ChatSessions } from "../../lib/chat";
import { sessionTitle } from "../../lib/workspace";
import { useProjectGit } from "../../lib/use-project-git";
import { Button } from "../ui/button";
import { ChatTimeline } from "./timeline";
import { ModelPicker } from "./model-picker";
import { ChatComposer } from "./composer";
import { PreviewEnabled } from "./image-budget";
import { ExtensionRequest } from "./extension-request";
import { ConversationHeader } from "./conversation-header";
export function ChatPane({
  path,
  reference,
  title,
  projectName,
  active,
  sessions,
  initialDraft,
  onBack,
  onClose,
  onError,
}: {
  path: string;
  reference?: string;
  title?: string;
  projectName: string;
  active: boolean;
  sessions: ChatSessions;
  initialDraft?: string;
  onBack?: () => void;
  onClose: () => void;
  onError: (message: string) => void;
}) {
  const key = reference ? JSON.stringify([path, reference]) : path;
  const [, refresh] = useReducer((n) => n + 1, 0);
  const [away, setAway] = useState(false);
  const viewport = useRef<HTMLDivElement>(null);
  const messageContent = useRef<HTMLDivElement>(null);

  const following = useRef(true);
  const visible = useRef(active);
  visible.current = active;
  useEffect(() => {
    const unsubscribe = sessions.subscribe(key, refresh);
    if (reference) sessions.enter(key, { project: path, reference });
    else void sessions.open(key);
    if (initialDraft) sessions.setDraft(key, initialDraft);
    return () => {
      unsubscribe();
      if (reference) sessions.leave(key);
    };
  }, [key, path, reference, sessions, initialDraft]);
  const session = sessions.get(key);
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
      if (active) void sessions.refreshHistory(key);
    };
    window.addEventListener("focus", refreshHistory);
    if (active) refreshHistory();
    return () => window.removeEventListener("focus", refreshHistory);
  }, [active, sessions, key]);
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
    if (messageContent.current) observer.observe(messageContent.current);
    return () => observer.disconnect();
  }, [scrollBottom]);
  useLayoutEffect(() => {
    if (active && following.current) scrollBottom();
  }, [active, session?.items, session?.requests.length, scrollBottom]);

  const retryMessage = useCallback(
    (text: string) => {
      sessions.setDraft(key, text);
      viewport.current?.parentElement
        ?.querySelector<HTMLTextAreaElement>("[data-chat-input]")
        ?.focus();
    },
    [key, sessions],
  );
  const send = () => {
    following.current = true;
    void sessions.submitDraft(key);
  };
  const loading =
    !session || session.status === "starting" || session.status === "loading";
  const ready = session?.status === "ready";
  const busy = session?.busy === true;
  const sleeping = session?.status === "sleeping";
  const restoringSettings = loading && !!session?.loadSettingsWhenReady;
  const openThinkingSettings = useCallback(
    (refresh?: boolean) => sessions.openThinkingSettings(key, refresh),
    [key, sessions],
  );
  const git = useProjectGit(path, active, session?.completedTurns ?? 0);
  return (
    <PreviewEnabled.Provider value={active && session?.status !== "sleeping"}>
      <section
        aria-label="Pi 对话"
        aria-hidden={!active}
        className={
          active
            ? "chat-workspace absolute inset-0 flex min-w-0 flex-col"
            : "hidden"
        }
      >
        <ConversationHeader
          title={sessionTitle(session?.sessionName, title)}
          project={projectName}
          path={path}
          status={
            session?.status === "stopping"
              ? "正在关闭…"
              : session?.requests.length
                ? "等待回应"
                : loading
                  ? session?.status === "loading"
                    ? "正在恢复…"
                    : "正在启动…"
                  : busy
                    ? "Pi 正在工作"
                    : ready
                      ? "就绪"
                      : session?.status === "exited"
                        ? "Pi 已退出"
                        : session?.status === "sleeping"
                          ? "已休眠"
                          : "连接异常"
          }
          onBack={onBack}
          onClose={onClose}
          closing={session?.status === "stopping"}
        />
        <div className="chat-body">
          <div className="chat-main">
            <div
              ref={viewport}
              aria-busy={loading}
              className="chat-viewport min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-6"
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
              <div
                ref={messageContent}
                className="mx-auto w-full max-w-[72rem]"
              >
                {session?.status === "sleeping" && (
                  <p className="mb-3 text-xs text-muted-foreground">
                    已休眠，重新进入、打开模型选择器或发送消息可恢复原会话。
                  </p>
                )}
                {ready && !session?.items.length && (
                  <div className="flex min-h-52 items-center justify-center">
                    <p className="text-xl font-medium text-foreground">
                      要在{projectName}中构建什么？
                    </p>
                  </div>
                )}
                {!loading && session?.displayLimited && (
                  <div
                    role="separator"
                    aria-label="部分正文未显示"
                    title="部分正文未显示"
                    className="mb-3 flex items-center gap-2 text-muted-foreground"
                  >
                    <span className="h-px flex-1 bg-border" />
                    <Ellipsis size={16} aria-hidden="true" />
                    <span className="h-px flex-1 bg-border" />
                  </div>
                )}
                {!loading && (
                  <ChatTimeline
                    key={session?.sessionKey}
                    virtualized={!!reference}
                    items={session?.items ?? []}
                    path={path}
                    onError={onError}
                    onRetry={retryMessage}
                  />
                )}
                {busy && !loading && (
                  <div
                    role="status"
                    className="my-4 flex items-center gap-2 text-xs text-info"
                  >
                    <span className="size-1.5 rounded-full bg-current" />
                    Pi 正在处理…
                  </div>
                )}
                {session?.requests.map((request) => (
                  <ExtensionRequest
                    key={request.id}
                    request={request}
                    onRespond={(response) =>
                      sessions.respond(key, request.id, response)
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
              <div className="mx-auto w-full max-w-[72rem]">
                {(session?.error || session?.status === "exited") && (
                  <div
                    role="alert"
                    className="mb-3 rounded-lg border bg-card p-3 text-xs leading-5"
                  >
                    <p className="break-words text-error">
                      {session.error || `Pi 已退出，退出码 ${session.code}`}
                    </p>
                    <Button
                      className="mt-2"
                      variant="outline"
                      size="sm"
                      disabled={session.status === "stopping"}
                      onClick={() =>
                        void sessions
                          .restart(key)
                          .catch((error) => onError(String(error)))
                      }
                    >
                      <RotateCcw />
                      重新连接
                    </Button>
                  </div>
                )}
                {session?.needsSync && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => sessions.resync(key)}
                  >
                    重新同步正文
                  </Button>
                )}
                <ChatComposer
                  path={path}
                  notice={session?.notice}
                  quotaStatus={
                    active && session?.model?.provider === "openai-codex"
                      ? session.quotaStatus
                      : undefined
                  }
                  git={git}
                  steerError={session?.steerError}
                  active={active}
                  draft={session?.draft ?? ""}
                  images={session?.images}
                  imageSaving={!!session?.imageSaving}
                  imageError={session?.imageError}
                  onPasteImages={(files) => sessions.pasteImages(key, files)}
                  onRemoveImage={(id) => sessions.removeImage(key, id)}
                  ready={
                    (session?.status === "sleeping" ||
                      (ready && !!session?.alive)) &&
                    !session?.submitted &&
                    !session?.deliveryUnknown &&
                    !session?.operation &&
                    !session?.modelSwitching &&
                    !session?.thinking.switching &&
                    session?.steering === undefined &&
                    !session?.requests.length
                  }
                  busy={busy || !!session?.requests.length}
                  alive={!!session?.alive && !session?.operation}
                  modelPicker={
                    <ModelPicker
                      models={session?.models ?? []}
                      model={session?.model ?? null}
                      truncated={session?.modelsTruncated}
                      thinking={session?.thinking}
                      loading={restoringSettings || !!session?.modelsLoading}
                      switching={!!session?.modelSwitching}
                      sleeping={sleeping}
                      disabled={
                        (!ready && !sleeping && !restoringSettings) ||
                        busy ||
                        !!session?.submitted ||
                        session?.steering !== undefined ||
                        !!session?.operation ||
                        !!session?.requests.length
                      }
                      error={session?.modelError}
                      onSelect={(model) => void sessions.setModel(key, model)}
                      onThinking={(level) =>
                        void sessions.setThinkingLevel(key, level)
                      }
                      onOpen={() => sessions.openModelSettings(key)}
                      onOpenThinking={openThinkingSettings}
                      onRefresh={() => sessions.openModelSettings(key, true)}
                    />
                  }
                  onDraft={(value) => sessions.setDraft(key, value)}
                  onSend={send}
                  onStop={() => void sessions.abort(key)}
                />
              </div>
            </div>
          </div>
        </div>
      </section>
    </PreviewEnabled.Provider>
  );
}
