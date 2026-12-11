import { memo, useMemo } from "react";
import type { ChatItem } from "../../lib/chat";
import { projectTurns, type TimelineEntry } from "../../lib/chat-timeline";
import { Markdown } from "./markdown";
import { WorkLog } from "./work-log";
import { UserMessageBody } from "./user-message-body";
import { NearbyContent } from "./nearby-content";
import { CopyButton, CopyReadyContext } from "./copy-button";
const Answer = memo(
  function Answer({
    entry,
    isFinalAnswer,
    path,
    onError,
  }: {
    entry: Extract<TimelineEntry, { kind: "message" }>;
    isFinalAnswer: boolean;
    path: string;
    onError: (error: string) => void;
  }) {
    return (
      <article className="chat-answer" aria-label="Pi 回复">
        <h3 className="sr-only">Pi</h3>
        <Markdown text={entry.text} path={path} onError={onError} />
        {(isFinalAnswer ||
          entry.completion === "interrupted" ||
          entry.completion === "error") && (
          <div className="chat-answer-actions">
            {isFinalAnswer && <CopyButton text={entry.text} label="复制回答" />}
            {entry.completion === "interrupted" && (
              <span className="text-xs text-cancelled">已停止</span>
            )}
            {entry.completion === "error" && (
              <span className="text-xs text-error">回复未完成</span>
            )}
          </div>
        )}
      </article>
    );
  },
  (a, b) =>
    a.path === b.path &&
    a.onError === b.onError &&
    a.entry.text === b.entry.text &&
    a.isFinalAnswer === b.isFinalAnswer &&
    a.entry.completion === b.entry.completion,
);
const UserMessage = memo(function UserMessage({
  item,
  path,
  onRetry,
}: {
  item: ChatItem;
  path: string;
  onRetry: (text: string) => void;
}) {
  return (
    <article aria-label="你的消息" className="chat-user-message group">
      <h3 className="sr-only">你</h3>
      <UserMessageBody text={item.text} project={path} />
      <div className="chat-user-actions">
        {item.delivery === "sending" ? (
          <span className="text-[11px] text-muted-foreground">正在提交…</span>
        ) : item.delivery === "failed" ? (
          <button
            type="button"
            className="text-xs text-error underline"
            onClick={() => onRetry(item.text)}
          >
            未发送成功，放回输入框
          </button>
        ) : (
          <CopyButton text={item.text} label="复制消息" />
        )}
      </div>
    </article>
  );
});
export function ChatTimeline({
  items,
  path,
  onError,
  onRetry,
  virtualized = false,
}: {
  items: ChatItem[];
  virtualized?: boolean;
  path: string;
  onError: (error: string) => void;
  onRetry: (text: string) => void;
}) {
  const turns = useMemo(() => projectTurns(items), [items]);
  return (
    <div className="chat-timeline">
      {turns.map((turn, index) => {
        const user = turn.user && (
          <UserMessage item={turn.user} path={path} onRetry={onRetry} />
        );
        return (
          <CopyReadyContext.Provider key={turn.id} value={turn.copyReady}>
            <section
              className="chat-turn"
              aria-label={`第 ${index + 1} 轮对话`}
            >
              {user &&
                (virtualized ? <NearbyContent>{user}</NearbyContent> : user)}
              {turn.entries.map((entry) => {
                const body =
                  entry.kind === "work" ? (
                    <WorkLog
                      key={entry.id}
                      activity={entry.activity}
                      path={path}
                      onError={onError}
                    />
                  ) : (
                    <Answer
                      key={entry.id}
                      entry={entry}
                      isFinalAnswer={entry.id === turn.finalAnswerId}
                      path={path}
                      onError={onError}
                    />
                  );
                return virtualized ? (
                  <NearbyContent key={entry.id}>{body}</NearbyContent>
                ) : (
                  body
                );
              })}
            </section>
          </CopyReadyContext.Provider>
        );
      })}
    </div>
  );
}
