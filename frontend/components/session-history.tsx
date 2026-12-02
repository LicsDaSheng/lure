import { useEffect, useReducer, useState } from "react";
import {
  Folder,
  Layers,
  MessageSquare,
  Plus,
  RefreshCw,
  Search,
} from "lucide-react";
import type { Project } from "../lib/bridge";
import type { ChatSession, ChatSessions } from "../lib/chat";
import { Button } from "./ui/button";
import { HistoryLoading } from "./history-loading";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from "./ui/dialog";

export function SessionHistory({
  project,
  session,
  sessions,
}: {
  project: Project;
  session?: ChatSession;
  sessions: ChatSessions;
}) {
  const [, refresh] = useReducer((n) => n + 1, 0);
  useEffect(
    () => sessions.subscribe(project.path, refresh),
    [sessions, project.path],
  );
  const [query, setQuery] = useState("");
  const [confirm, setConfirm] = useState<{ reference: string | null }>();
  const error = session?.historyError;
  const loading =
    !!session?.historyLoading ||
    (!session?.history &&
      !error &&
      (!session ||
        session.status === "starting" ||
        session.status === "loading"));
  const disabled =
    !session?.alive ||
    !!session.operation ||
    session.status === "starting" ||
    session.status === "stopping" ||
    session.status === "loading";
  const select = (reference: string | null) => {
    if (disabled) return;
    if (session?.busy || session?.requests.length) setConfirm({ reference });
    else void sessions.changeSession(project.path, reference, false);
  };
  const items =
    session?.history?.sessions.filter((item) =>
      [item.name, item.summary].some((value) =>
        value?.toLocaleLowerCase().includes(query.toLocaleLowerCase()),
      ),
    ) ?? [];
  return (
    <>
      <aside className="history-sidebar" aria-label="当前项目历史对话">
        <div className="history-tools">
          <label className="history-search">
            <Search size={17} />
            <input
              type="search"
              aria-label="搜索当前项目对话"
              placeholder="搜索对话"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
          <Button
            variant="outline"
            size="icon"
            aria-label="刷新历史对话"
            title="刷新历史对话"
            onClick={() => void sessions.refreshHistory(project.path)}
          >
            <RefreshCw />
          </Button>
        </div>
        <Button
          variant="secondary"
          className="mb-3"
          disabled={disabled}
          onClick={() => select(null)}
        >
          <Plus />
          新建对话
        </Button>
        <div className="history-heading">
          <span>
            <Layers size={18} />
            历史记录
          </span>
          <span className="history-count">
            {session?.history ? session.history!.sessions.length : "—"} 条
          </span>
        </div>
        <div className="history-scroll" aria-busy={loading}>
          {loading && <HistoryLoading />}
          {!loading && error && (
            <div className="history-notice" role="alert">
              <p className="text-error">无法读取历史对话</p>
              <p>{error}</p>
              <Button
                variant="ghost"
                onClick={() => void sessions.refreshHistory(project.path)}
              >
                重试
              </Button>
            </div>
          )}
          {!loading && session?.history && !items.length && (
            <p className="history-notice">
              {query ? "没有匹配的对话" : "当前项目暂无历史对话"}
            </p>
          )}
          {session?.error && (
            <p role="alert" className="history-notice">
              {session?.error}
            </p>
          )}
          {session?.operation && (
            <p role="status" className="history-notice">
              正在切换… 请回应对话区中的 Pi 确认。
            </p>
          )}
          <ul aria-label="历史对话列表">
            {items.map((item) => (
              <li key={item.reference}>
                <button
                  type="button"
                  className="history-item"
                  aria-label={
                    "切换到 " + (item.name || item.summary || "未命名对话")
                  }
                  disabled={disabled}
                  onClick={() => select(item.reference)}
                  aria-current={
                    session?.history?.currentReference === item.reference
                      ? "true"
                      : undefined
                  }
                  title={item.name || item.summary || "未命名对话"}
                >
                  <MessageSquare size={16} />
                  <div>
                    <div className="history-item-title">
                      <strong>
                        {item.name || item.summary || "未命名对话"}
                      </strong>
                      <time dateTime={new Date(item.modified).toISOString()}>
                        {new Date(item.modified).toLocaleDateString("zh-CN", {
                          month: "2-digit",
                          day: "2-digit",
                        })}
                      </time>
                    </div>
                    {item.summary && <p>{item.summary}</p>}
                  </div>
                </button>
              </li>
            ))}
          </ul>
          {!!session?.history?.skipped && (
            <p className="history-notice">
              已跳过 {session!.history!.skipped} 个无法读取的会话文件
            </p>
          )}
        </div>
        <p className="history-help">点击会话直接恢复 · 切换由 Pi 处理</p>
        <div className="history-project" title={project.path}>
          <span className="history-folder">
            <Folder size={22} />
          </span>
          <div>
            <strong>{project.name}</strong>
            <p>{project.path}</p>
          </div>
        </div>
      </aside>
      <Dialog
        open={!!confirm}
        onOpenChange={(open) => {
          if (!open) setConfirm(undefined);
        }}
      >
        <DialogContent>
          <DialogTitle>停止当前任务？</DialogTitle>
          <DialogDescription className="my-4">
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
                const { reference } = confirm;
                setConfirm(undefined);
                void sessions.changeSession(project.path, reference, true);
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
