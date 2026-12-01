import { useState } from "react";
import { Plus, RefreshCw, History } from "lucide-react";
import type { ChatSession, ChatSessions, SessionSummary } from "../../lib/chat";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from "../ui/dialog";

export function SessionListCard({
  entries,
  current,
  currentName,
  loading,
  error,
  skipped,
  operation,
  disabled,
  onRefresh,
  onSelect,
}: {
  entries?: SessionSummary[];
  current?: string;
  currentName?: string;
  loading: boolean;
  error?: string;
  skipped?: number;
  operation?: string;
  disabled?: boolean;
  onRefresh: () => void;
  onSelect: (reference: string | null) => void;
}) {
  return (
    <div
      className="chat-history-card"
      aria-label="项目对话历史"
      aria-busy={loading}
    >
      <div className="flex items-center gap-1 p-2 pl-3">
        <h2 className="mr-auto text-xs font-medium">对话</h2>
        <Button
          variant="ghost"
          size="icon"
          aria-label="新建对话"
          title="新建对话"
          disabled={disabled || !!operation}
          onClick={() => onSelect(null)}
        >
          <Plus />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          aria-label="刷新历史列表"
          title="刷新历史列表"
          disabled={loading || !!operation || disabled}
          onClick={onRefresh}
        >
          <RefreshCw />
        </Button>
      </div>
      <div className="chat-history-items">
        {!current && (
          <div
            className="mx-2 mb-1 rounded-lg bg-accent px-3 py-2 text-xs"
            aria-current="true"
          >
            {currentName || "当前对话"}
            <span className="ml-1 text-muted-foreground">· 当前</span>
          </div>
        )}
        {entries?.map((entry) => {
          const title = entry.name || entry.summary || "未命名对话";
          return (
            <button
              key={entry.reference}
              type="button"
              className="chat-history-item"
              aria-current={current === entry.reference ? "true" : undefined}
              disabled={disabled || !!operation}
              title={title + "\n" + new Date(entry.modified).toLocaleString()}
              onClick={() => onSelect(entry.reference)}
            >
              <span className="truncate">{title}</span>
              {operation === entry.reference && (
                <span className="shrink-0 text-[10px]">恢复中…</span>
              )}
            </button>
          );
        })}
      </div>
      <div
        className="px-3 pb-2 text-[11px] leading-5 text-muted-foreground"
        role="status"
      >
        {loading && (entries ? "刷新中…" : "正在加载历史…")}
        {!loading && entries?.length === 0 && !error && "没有历史会话"}
        {!!skipped && <p>{skipped} 个文件无法读取或格式不受支持</p>}
        {error && (
          <p className="break-words">
            {error}
            <button
              className="ml-1 text-primary underline"
              disabled={loading}
              onClick={onRefresh}
            >
              重试
            </button>
          </p>
        )}
        {operation === "new" && "正在新建对话…"}
      </div>
    </div>
  );
}
export function SessionHistory({
  path,
  session,
  sessions,
}: {
  path: string;
  session?: ChatSession;
  sessions: ChatSessions;
}) {
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState<{ reference: string | null }>();
  const select = (reference: string | null) => {
    if (session?.busy || session?.requests.length) setConfirm({ reference });
    else {
      setOpen(false);
      void sessions.changeSession(path, reference, false);
    }
  };
  const card = (
    <SessionListCard
      entries={session?.history?.sessions}
      current={session?.history?.currentReference}
      currentName={session?.sessionName}
      loading={session?.historyLoading ?? false}
      error={session?.historyError}
      skipped={session?.history?.skipped}
      operation={session?.operation}
      disabled={
        !session?.alive ||
        session.status === "starting" ||
        session.status === "stopping" ||
        (session.status === "loading" && !session.operation)
      }
      onRefresh={() => void sessions.refreshHistory(path)}
      onSelect={select}
    />
  );
  return (
    <>
      <aside className="chat-history-wide">{card}</aside>
      <div className="chat-history-compact">
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            setOpen(true);
            void sessions.refreshHistory(path);
          }}
        >
          <History />
          对话历史
        </Button>
      </div>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogTitle>项目对话历史</DialogTitle>
          <DialogDescription className="mb-3 text-xs text-muted-foreground">
            从当前项目的 Pi 会话中选择恢复
          </DialogDescription>
          {card}
        </DialogContent>
      </Dialog>
      <Dialog
        open={!!confirm}
        onOpenChange={(open) => {
          if (!open) setConfirm(undefined);
        }}
      >
        <DialogContent>
          <DialogTitle>停止当前任务？</DialogTitle>
          <DialogDescription className="my-4 text-sm text-muted-foreground">
            新建或切换前需要停止当前任务并清空等待队列。只有确认 Pi
            空闲后才会继续。
          </DialogDescription>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setConfirm(undefined)}>
              取消
            </Button>
            <Button
              onClick={() => {
                if (!confirm) return;
                const reference = confirm.reference;
                setConfirm(undefined);
                setOpen(false);
                void sessions.changeSession(path, reference, true);
              }}
            >
              停止并继续
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
